/**
 * Black-box tests of the HTTP API of a running Worker (local `cf dev`, or `E2E_BASE_URL`).
 */
import { describe, expect, inject, it } from "vitest";
import type { Json } from "./helpers.ts";

const base = inject("baseUrl");

async function get(pathname: string) {
  const res = await fetch(`${base}${pathname}`);
  return { res, json: (await res.json()) as Json };
}

async function post(pathname: string, body: unknown, raw = false) {
  const res = await fetch(`${base}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? (body as string) : JSON.stringify(body),
  });
  return { res, json: (await res.json()) as Json };
}

describe("GET /api/health", () => {
  it("reports identity and exercises every binding", async () => {
    const { res, json } = await get("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(json.name).toBe("ams");
    expect(json.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(typeof json.gitSha).toBe("string");
    expect(json.gitSha.length).toBeGreaterThan(0);
    expect(typeof json.mode).toBe("string");
    expect(Number.isNaN(Date.parse(json.time))).toBe(false);

    for (const key of ["db", "blobs", "runs"] as const) {
      expect(json.bindings[key].status, `${key}: ${JSON.stringify(json.bindings[key])}`).toBe("ok");
    }
    expect(json.ok).toBe(true);
  });

  it("proves D1 is migrated, R2 accepts writes and the Durable Object persists in SQLite", async () => {
    const { json } = await get("/api/health");
    expect(json.bindings.db.detail.migrated).toBe(true);
    expect(json.bindings.db.detail.missing).toEqual([]);
    expect(json.bindings.db.detail.tables).toBeGreaterThanOrEqual(7);
    expect(json.bindings.blobs.detail.size).toBeGreaterThan(0);
    expect(json.bindings.blobs.status).toBe("ok");
    expect(json.bindings.runs.detail.storage).toBe("sqlite");
    expect(json.bindings.runs.detail.status).toBe("idle");

    // The DO keeps a ping counter in its SQLite storage: it grows across requests.
    const again = await get("/api/health");
    expect(again.json.bindings.runs.detail.pings).toBeGreaterThan(json.bindings.runs.detail.pings);
  });
});

describe("GET /api/health is read-only for R2 in steady state", () => {
  it("does not rewrite the probe object on every request", async () => {
    await get("/api/health"); // ensures the probe object exists (first call may write it)
    const first = (await get("/api/health")).json.bindings.blobs;
    await new Promise((r) => setTimeout(r, 25));
    const second = (await get("/api/health")).json.bindings.blobs;
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    expect(second.detail.wrote).toBe(false);
    expect(second.detail.uploaded).toBe(first.detail.uploaded);
    expect(second.detail.size).toBe(first.detail.size);
  });
});

describe("GET /api/health under concurrent first requests", () => {
  it("every concurrent probe reports ok (a lost R2 write race must not turn into an error)", async () => {
    const responses = await Promise.all(Array.from({ length: 16 }, () => get("/api/health")));
    for (const { res, json } of responses) {
      expect(res.status).toBe(200);
      expect(json.bindings.blobs.status, JSON.stringify(json.bindings.blobs)).toBe("ok");
      expect(json.ok).toBe(true);
    }
  });
});

describe("GET /api/meta/*", () => {
  it("serves the problem catalog P1–P6", async () => {
    const { res, json } = await get("/api/meta/problems");
    expect(res.status).toBe(200);
    expect(json.map((p: { id: string }) => p.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
    expect(json[0].name.uk).toContain("дифузія");
    expect(json[0].defaultSpec.problem).toBe("P1");
    expect(json[0].paramSchema.properties.D).toBeDefined();
  });

  it("serves the method catalog with executable flags", async () => {
    const { res, json } = await get("/api/meta/methods");
    expect(res.status).toBe(200);
    const flag = (id: string) => json.find((m: { id: string }) => m.id === id)?.executable;
    expect(flag("FDM")).toBe(true);
    expect(flag("AdaptiveFDM")).toBe(true);
    expect(flag("TMM")).toBe(true);
    // M2c: the finite-element methods are executable; FVM, BEM and RCWA stay catalog references.
    expect(flag("FEM")).toBe(true);
    expect(flag("AdaptiveFEM")).toBe(true);
    for (const id of ["FVM", "BEM", "RCWA"]) expect(flag(id), id).toBe(false);
  });
});

describe("POST /api/validate", () => {
  it("returns 200 and the normalized spec for a valid problem", async () => {
    const { res, json } = await post("/api/validate", { problem: "P5" });
    expect(res.status).toBe(200);
    expect(json.valid).toBe(true);
    expect(json.spec.problem).toBe("P5");
    expect(json.spec.params.lambda).toEqual([400, 800]);
    expect(json.spec.params.layers).toHaveLength(3);
    expect(json.spec.tolerance).toBe(0.001);
  });

  it("keeps explicit overrides", async () => {
    const { json } = await post("/api/validate", {
      problem: "P4",
      params: { gamma: 1.5, grid: 32 },
      objectives: { alpha: 2 },
    });
    expect(json.spec.params.gamma).toBe(1.5);
    expect(json.spec.params.grid).toBe(32);
    expect(json.spec.params.Lx).toBe(1);
    expect(json.spec.objectives).toEqual({ alpha: 2, beta: 0.1, gamma: 0.1 });
  });

  it("returns 400 with Zod issues for invalid input", async () => {
    const { res, json } = await post("/api/validate", {
      problem: "P1",
      params: { D: -1, times: [] },
    });
    expect(res.status).toBe(400);
    expect(json.valid).toBe(false);
    expect(json.error.code).toBe("validation_error");
    const paths = json.error.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(["params.D", "params.times"]));
    for (const issue of json.error.issues) {
      expect(issue).toEqual({
        path: expect.any(String),
        code: expect.any(String),
        message: expect.any(String),
      });
    }
  });

  it("returns 400 for an unknown problem id", async () => {
    const { res, json } = await post("/api/validate", { problem: "P42" });
    expect(res.status).toBe(400);
    expect(json.error.issues[0].path).toBe("problem");
  });

  it("returns 400 invalid_json for a malformed body", async () => {
    const { res, json } = await post("/api/validate", "{nope", true);
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("invalid_json");
  });

  it("accepts every default spec published by the catalog (round trip)", async () => {
    const { json: catalog } = await get("/api/meta/problems");
    for (const p of catalog) {
      const { res, json } = await post("/api/validate", p.defaultSpec);
      expect(res.status, p.id).toBe(200);
      expect(json.spec, p.id).toEqual(p.defaultSpec);
    }
  });
});

describe("errors and routing", () => {
  it("returns a stable JSON 404 for unknown API routes", async () => {
    const { res, json } = await get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(json).toEqual({ error: { code: "not_found", message: expect.any(String) } });
  });

  it("serves the SPA shell for client-side routes", async () => {
    const res = await fetch(`${base}/about`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('<div id="root">');
  });
});
