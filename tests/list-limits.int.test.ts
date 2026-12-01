/**
 * Black-box: public list endpoints clamp `limit` (and `since`) to a positive bounded range.
 * `GET /api/runs?limit=-1` used to reach SQL `LIMIT -1` (= unlimited in SQLite).
 */
import { describe, expect, it } from "vitest";
import { api } from "./platform-helpers.ts";

const BAD = ["-1", "0", "-999999", "1e12", "abc", "", "2.7", "Infinity", "NaN"];

describe("list endpoints clamp limit to a positive bounded integer", () => {
  for (const path of ["/api/runs", "/api/kb"]) {
    for (const value of BAD) {
      it(`${path}?limit=${value} → 200 and at most the page size`, async () => {
        const r = await api("GET", `${path}?limit=${encodeURIComponent(value)}`);
        expect(r.status).toBe(200);
        const items = path === "/api/runs" ? r.json.runs : (r.json.records ?? r.json.items);
        expect(Array.isArray(items)).toBe(true);
        expect(items.length).toBeLessThanOrEqual(100);
      });
    }
  }
});
