import { readFileSync } from "node:fs";
import { newDb } from "pg-mem";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Database } from "../src/db.js";
const schema = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8");
function testDatabase(): Database { const mem = newDb(); mem.public.none(schema); const adapter = mem.adapters.createPg(); const pool = new adapter.Pool(); return { async query(sql, params = []) { return (await pool.query(sql, params)).rows; }, async close() { await pool.end(); } }; }

describe("broadcast control service", () => {
  let app: ReturnType<typeof buildApp>; const headers = { "x-api-key": "test-key" };
  beforeEach(() => { app = buildApp(testDatabase(), "test-key"); });
  async function setup() {
    const c = await app.inject({ method: "POST", url: "/channels", headers, payload: { code: "CH1", name: "Match Day" } });
    const g = await app.inject({ method: "POST", url: "/graphics", headers, payload: { code: "G1", name: "Lower third", kind: "lower_third", payload: { line1: "Arsenal" } } });
    const r = await app.inject({ method: "POST", url: "/rundown", headers, payload: { channel_id: c.json().id, graphic_id: g.json().id, position: 1 } });
    return { channel: c.json(), graphic: g.json(), rundown: r.json() };
  }
  const action = (url: string, body: object = { actor: "director" }) => app.inject({ method: "POST", url, headers, payload: body });

  it("serves health without auth", async () => { expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200); });
  it("rejects missing API key", async () => { expect((await app.inject({ method: "POST", url: "/channels", payload: {} })).statusCode).toBe(401); });
  it("creates a channel", async () => { expect((await setup()).channel.code).toBe("CH1"); });
  it("rejects duplicate channel", async () => {
    await setup();
    const r = await app.inject({ method: "POST", url: "/channels", headers, payload: { code: "CH1", name: "Again" } });
    expect(r.statusCode).toBe(422);
  });
  it("creates a graphic", async () => { expect((await setup()).graphic.code).toBe("G1"); });
  it("rejects an invalid graphic kind", async () => {
    const r = await app.inject({ method: "POST", url: "/graphics", headers, payload: { code: "G2", name: "Bad", kind: "hologram" } });
    expect(r.statusCode).toBe(422);
  });
  it("adds a rundown item", async () => { expect((await setup()).rundown.status).toBe("queued"); });
  it("rejects duplicate rundown position", async () => {
    const s = await setup();
    const r = await app.inject({ method: "POST", url: "/rundown", headers, payload: { channel_id: s.channel.id, graphic_id: s.graphic.id, position: 1 } });
    expect(r.statusCode).toBe(422);
  });
  it("previews an item", async () => {
    const s = await setup();
    const r = await action(`/rundown/${s.rundown.id}/preview`);
    expect(r.json().status).toBe("preview");
  });
  it("requires preview before take", async () => {
    const s = await setup();
    const r = await action(`/rundown/${s.rundown.id}/take`);
    expect(r.statusCode).toBe(422);
  });
  it("takes a previewed item live", async () => {
    const s = await setup();
    await action(`/rundown/${s.rundown.id}/preview`);
    const r = await action(`/rundown/${s.rundown.id}/take`);
    expect(r.json().status).toBe("live");
  });
  it("is idempotent on repeated take", async () => {
    const s = await setup();
    await action(`/rundown/${s.rundown.id}/preview`);
    await action(`/rundown/${s.rundown.id}/take`);
    const r = await action(`/rundown/${s.rundown.id}/take`);
    expect(r.json().unchanged).toBe(true);
  });
  it("replaces the live item on take", async () => {
    const s = await setup();
    const g2 = await app.inject({ method: "POST", url: "/graphics", headers, payload: { code: "G2", name: "Score", kind: "scoreboard", payload: {} } });
    const r2 = await app.inject({ method: "POST", url: "/rundown", headers, payload: { channel_id: s.channel.id, graphic_id: g2.json().id, position: 2 } });
    await action(`/rundown/${s.rundown.id}/preview`);
    await action(`/rundown/${s.rundown.id}/take`);
    await action(`/rundown/${r2.json().id}/preview`);
    await action(`/rundown/${r2.json().id}/take`);
    const state = await app.inject({ method: "GET", url: `/channels/${s.channel.id}/state`, headers });
    const live = state.json().state.filter((i: { status: string }) => i.status === "live");
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe(r2.json().id);
  });
  it("clears the live item", async () => {
    const s = await setup();
    await action(`/rundown/${s.rundown.id}/preview`);
    await action(`/rundown/${s.rundown.id}/take`);
    const r = await action(`/channels/${s.channel.id}/clear`);
    expect(r.json().cleared).toBe(1);
  });
  it("updates graphic payload", async () => {
    const s = await setup();
    const r = await action(`/graphics/${s.graphic.id}/payload`, { payload: { line1: "Chelsea" }, actor: "director" });
    const state = await app.inject({ method: "GET", url: `/channels/${s.channel.id}/state`, headers });
    expect(state.json().state[0].payload.line1).toBe("Chelsea");
  });
  it("records activities", async () => {
    const s = await setup();
    await action(`/rundown/${s.rundown.id}/preview`);
    const r = await app.inject({ method: "GET", url: `/rundown/${s.rundown.id}/activities`, headers });
    expect(r.json().activities[0].action).toBe("preview");
  });
  it("returns 404 for missing rundown", async () => {
    const r = await app.inject({ method: "GET", url: "/rundown/999/activities", headers });
    expect(r.statusCode).toBe(404);
  });
  it("runs the full preview-take-clear workflow", async () => {
    const s = await setup();
    await action(`/rundown/${s.rundown.id}/preview`);
    await action(`/rundown/${s.rundown.id}/take`);
    await action(`/channels/${s.channel.id}/clear`);
    const state = await app.inject({ method: "GET", url: `/channels/${s.channel.id}/state`, headers });
    expect(state.json().state[0].status).toBe("cleared");
  });
});
