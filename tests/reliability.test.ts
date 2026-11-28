import { readFileSync } from "node:fs";
import { newDb } from "pg-mem";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Database } from "../src/db.js";
import { assessChannelReliability } from "../src/reliability.js";

const schema = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8");
function testDatabase(): Database {
  const mem = newDb();
  mem.public.none(schema);
  const adapter = mem.adapters.createPg();
  const pool = new adapter.Pool();
  return {
    async query(sql, params = []) { return (await pool.query(sql, params)).rows; },
    async close() { await pool.end(); }
  };
}

describe("Site Reliability Practices & Channel Telemetry", () => {
  let app: ReturnType<typeof buildApp>;
  let db: Database;
  const headers = { "x-api-key": "test-key" };

  beforeEach(() => {
    db = testDatabase();
    app = buildApp(db, "test-key");
  });

  async function createFixture() {
    const c = await app.inject({ method: "POST", url: "/channels", headers, payload: { code: "REL1", name: "Reliability Main" } });
    const g = await app.inject({ method: "POST", url: "/graphics", headers, payload: { code: "G1", name: "Score", kind: "scoreboard", payload: {} } });
    const r = await app.inject({ method: "POST", url: "/rundown", headers, payload: { channel_id: c.json().id, graphic_id: g.json().id, position: 1 } });
    return { channelId: c.json().id as number, rundownId: r.json().id as number };
  }

  it("1. normal case: calculates healthy status and SLO metrics for active channel", async () => {
    const { channelId, rundownId } = await createFixture();
    await app.inject({ method: "POST", url: `/rundown/${rundownId}/preview`, headers, payload: { actor: "director" } });
    await app.inject({ method: "POST", url: `/rundown/${rundownId}/take`, headers, payload: { actor: "director" } });

    const res = await app.inject({ method: "GET", url: `/channels/${channelId}/reliability`, headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.channel_id).toBe(channelId);
    expect(body.status).toBe("healthy");
    expect(body.sli_achieved).toBe(1.0);
    expect(body.error_budget_remaining).toBe(1.0);
    expect(body.active_live_count).toBe(1);
    expect(body.total_activities).toBe(2);
    expect(body.issues).toEqual([]);
  });

  it("2. empty input: channel with zero activities produces clean default metrics without divide-by-zero", async () => {
    const c = await app.inject({ method: "POST", url: "/channels", headers, payload: { code: "EMPTY", name: "Empty Channel" } });
    const channelId = c.json().id;

    const res = await app.inject({ method: "GET", url: `/channels/${channelId}/reliability`, headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total_activities).toBe(0);
    expect(body.active_live_count).toBe(0);
    expect(body.sli_achieved).toBe(1.0);
    expect(body.status).toBe("healthy");
  });

  it("3. malformed input: rejects invalid channel ID and out-of-range slo_target", async () => {
    const resId = await app.inject({ method: "GET", url: "/channels/not-a-number/reliability", headers });
    expect(resId.statusCode).toBe(422);

    const { channelId } = await createFixture();
    const resSloHigh = await app.inject({ method: "GET", url: `/channels/${channelId}/reliability?slo_target=1.5`, headers });
    expect(resSloHigh.statusCode).toBe(422);

    const resSloLow = await app.inject({ method: "GET", url: `/channels/${channelId}/reliability?slo_target=0.1`, headers });
    expect(resSloLow.statusCode).toBe(422);
  });

  it("4. boundary value: accurately evaluates exact boundary slo_target 0.9999", async () => {
    const { channelId } = await createFixture();
    const res = await app.inject({ method: "GET", url: `/channels/${channelId}/reliability?slo_target=0.9999`, headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.slo_target).toBe(0.9999);
    expect(body.error_budget_remaining).toBe(1.0);
  });

  it("5. dependency failure: non-existent channel returns 404 with clear error", async () => {
    const res = await app.inject({ method: "GET", url: "/channels/9999/reliability", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("channel not found");
  });

  it("6. invariant property: active_live_count must not exceed 1, otherwise flagged as unhealthy", () => {
    // Direct unit test of invariant check in reliability logic
    const corruptedStateReport = assessChannelReliability(1, 2, [{ action: "preview" }, { action: "take" }]);
    expect(corruptedStateReport.status).toBe("unhealthy");
    expect(corruptedStateReport.active_live_count).toBe(2);
    expect(corruptedStateReport.issues.some(i => i.includes("invariant violation"))).toBe(true);
    expect(corruptedStateReport.sli_achieved).toBeLessThanOrEqual(0.5);
  });

  it("7. auth enforcement: requires x-api-key header", async () => {
    const res = await app.inject({ method: "GET", url: "/channels/1/reliability" });
    expect(res.statusCode).toBe(401);
  });
});
