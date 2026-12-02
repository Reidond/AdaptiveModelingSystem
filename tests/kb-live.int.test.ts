/**
 * Black-box: the live probe of the knowledge base list, `GET /api/kb?after=<createdAt>:<id>` — the
 * records stored after a cursor, in the usual response shape, with a clamped `limit` and its own
 * per-client rate limit (so open pages that poll it cannot use up the compute budget).
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Json } from "./helpers.ts";
import { api, createRun, freshIp, isDevServer, SMALL, waitForRun } from "./platform-helpers.ts";

const RUN_TIMEOUT = 150_000;
let dev = false;
beforeAll(async () => {
  dev = await isDevServer();
});

const enc = encodeURIComponent;
const cursorOf = (r: Json): string => `${r.createdAt}:${r.id}`;

describe("GET /api/kb?after=", () => {
  it("rejects a malformed cursor", async () => {
    for (const after of ["abc", ":x", "x:y", "NaN:x", "Infinity:x"]) {
      const r = await api("GET", `/api/kb?after=${enc(after)}`);
      expect(r.status, after).toBe(400);
      expect(r.json.error.code).toBe("validation_error");
    }
  });

  it("answers a cursor from the future with an empty page of the usual shape", async () => {
    const r = await api("GET", `/api/kb?after=${enc("9999999999999:")}`);
    expect(r.status).toBe(200);
    expect(r.json.records).toEqual([]);
    expect(r.json.nextCursor).toBeNull();
    // `total` still counts the whole knowledge base, whatever the paging bounds are
    const all = await api("GET", "/api/kb?limit=1");
    expect(r.json.total).toBe(all.json.total);
    expect(Object.keys(r.json).sort()).toEqual(Object.keys(all.json).sort());
  });

  it("returns exactly the records stored after the cursor, newest first, and pages through them", {
    timeout: 2 * RUN_TIMEOUT,
  }, async () => {
    const head = (await api("GET", "/api/kb?limit=1")).json;
    const cursor = head.records[0] ? cursorOf(head.records[0]) : "0:";

    // nothing was stored since: an empty page
    const quiet = await api("GET", `/api/kb?after=${enc(cursor)}`);
    expect(quiet.json.records).toEqual([]);
    expect(quiet.json.total).toBe(head.total);

    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const created = await createRun(SMALL.P1?.spec, { execution: "edge", maxIterations: 2 });
      const id = created.json.id as string;
      expect((await waitForRun(id)).status).toBe("succeeded");
      ids.push(`kb-${id}`);
    }

    const news = await api("GET", `/api/kb?after=${enc(cursor)}`);
    expect(news.status).toBe(200);
    expect(news.json.records.map((r: Json) => r.id)).toEqual([...ids].reverse());
    expect(news.json.total).toBe(head.total + 2);
    expect(news.json.nextCursor).toBeNull();
    for (const r of news.json.records) {
      expect(r.problem).toBe("P1");
      expect(r.strategy.method).toBeTruthy();
      expect(r.createdAt).toBeGreaterThanOrEqual(head.records[0]?.createdAt ?? 0);
    }

    // the cursor of the newest record is the new head: nothing newer
    const newest = news.json.records[0];
    const none = await api("GET", `/api/kb?after=${enc(cursorOf(newest))}`);
    expect(none.json.records).toEqual([]);
    expect(none.json.total).toBe(head.total + 2);

    // limit = 1 returns the newest and a cursor; following it (`cursor`, still bounded by `after`) gives the other
    const one = await api("GET", `/api/kb?after=${enc(cursor)}&limit=1`);
    expect(one.json.records.map((r: Json) => r.id)).toEqual([ids[1]]);
    expect(one.json.nextCursor).toBeTruthy();
    const next = await api(
      "GET",
      `/api/kb?after=${enc(cursor)}&limit=1&cursor=${enc(one.json.nextCursor)}`,
    );
    expect(next.json.records.map((r: Json) => r.id)).toEqual([ids[0]]);
    expect(next.json.nextCursor).toBeNull();

    // the problem filter applies to the probe too (`total` counts that problem only)
    const p1 = await api("GET", `/api/kb?after=${enc(cursor)}&problem=P1`);
    expect(p1.json.records).toHaveLength(2);
    const p5 = await api("GET", `/api/kb?after=${enc(cursor)}&problem=P5`);
    expect(p5.json.records).toEqual([]);
  });

  it("clamps limit like the plain list (the earlier tests left records)", async () => {
    for (const limit of ["-1", "0"]) {
      const r = await api("GET", `/api/kb?after=${enc("0:")}&limit=${enc(limit)}`);
      expect(r.status, limit).toBe(200);
      expect(r.json.records, limit).toHaveLength(1);
    }
    for (const limit of ["1e12", "9999", "Infinity", "abc", ""]) {
      const r = await api("GET", `/api/kb?after=${enc("0:")}&limit=${enc(limit)}`);
      expect(r.status, limit).toBe(200);
      expect(r.json.records.length, limit).toBeGreaterThanOrEqual(1);
      expect(r.json.records.length, limit).toBeLessThanOrEqual(100);
    }
  });

  it("has its own rate limit and does not use up the compute budget or the plain list", async (ctx) => {
    if (!dev) ctx.skip(); // needs a chosen client address (a deployment sees the real one)
    const ip = freshIp();
    const codes: number[] = [];
    // 120 per minute per client: 250 requests span at most two fixed windows, so some are refused
    for (let batch = 0; batch < 5; batch++) {
      const res = await Promise.all(
        Array.from({ length: 50 }, () =>
          api("GET", `/api/kb?after=${enc("9999999999999:")}`, undefined, { ip }),
        ),
      );
      for (const r of res) codes.push(r.status);
    }
    expect(codes.filter((c) => c === 200).length).toBeGreaterThan(20);
    expect(codes).toContain(429);
    expect(codes.every((c) => c === 200 || c === 429)).toBe(true);

    const refused = await api("GET", `/api/kb?after=${enc("9999999999999:")}`, undefined, { ip });
    expect(refused.status).toBe(429);
    expect(refused.json.error.code).toBe("rate_limited");
    expect(refused.headers.get("retry-after")).toBeTruthy();

    // the same client still has its plain list and its compute budget
    expect((await api("GET", "/api/kb?limit=1", undefined, { ip })).status).toBe(200);
    const analyze = await api("POST", "/api/analyze", { problem: "P1" }, { ip });
    expect(analyze.status).toBe(200);
  });
});
