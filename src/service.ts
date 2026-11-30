import { Database } from "./db.js";
import { assessChannelReliability, ReliabilityReport } from "./reliability.js";
import {
  evaluateCompliance,
  loadCompliancePack,
  listCompliancePacks,
  ComplianceEvaluation,
  CompliancePack,
} from "./compliance.js";
import {
  assessLongitudinalRisk,
  LongitudinalRiskAssessment,
  VitalObservation,
} from "./longitudinal_risk.js";
export class NotFoundError extends Error {}
export class ValidationError extends Error {}
export class ConflictError extends Error {}

const KINDS = ["lower_third", "scoreboard", "ticker"];

export class BroadcastService {
  constructor(private readonly db: Database) {}
  private async activity(id: number, action: string, actor: string, detail = "") {
    await this.db.query("INSERT INTO activities (rundown_id, action, actor, detail) VALUES ($1,$2,$3,$4)", [id, action, actor, detail]);
  }
  async createChannel(code: string, name: string) {
    if (!code.trim() || !name.trim()) throw new ValidationError("channel code and name are required");
    if ((await this.db.query("SELECT id FROM channels WHERE code=$1", [code])).length) throw new ValidationError("channel code already exists");
    return (await this.db.query<{ id: number; code: string }>("INSERT INTO channels (code,name) VALUES ($1,$2) RETURNING id, code", [code, name]))[0];
  }
  async createGraphic(code: string, name: string, kind: string, payload: object) {
    if (!code.trim() || !name.trim() || !KINDS.includes(kind)) throw new ValidationError("graphic code, name and valid kind are required");
    if ((await this.db.query("SELECT id FROM graphics WHERE code=$1", [code])).length) throw new ValidationError("graphic code already exists");
    return (await this.db.query<{ id: number; code: string }>("INSERT INTO graphics (code,name,kind,payload) VALUES ($1,$2,$3,$4) RETURNING id, code", [code, name, kind, JSON.stringify(payload)]))[0];
  }
  async addRundown(channelId: number, graphicId: number, position: number) {
    if (!(await this.db.query("SELECT id FROM channels WHERE id=$1", [channelId])).length) throw new NotFoundError("channel not found");
    if (!(await this.db.query("SELECT id FROM graphics WHERE id=$1", [graphicId])).length) throw new NotFoundError("graphic not found");
    if ((await this.db.query("SELECT id FROM rundown WHERE channel_id=$1 AND position=$2", [channelId, position])).length) throw new ValidationError("rundown position already used");
    return (await this.db.query<{ id: number; status: string }>("INSERT INTO rundown (channel_id,graphic_id,position,updated_at) VALUES ($1,$2,$3,$4) RETURNING id, status", [channelId, graphicId, position, new Date().toISOString()]))[0];
  }
  async preview(rundownId: number, actor: string) {
    const row = await this.db.query<{ id: number; channel_id: number; status: string }>("SELECT id, channel_id, status FROM rundown WHERE id=$1", [rundownId]);
    if (!row.length) throw new NotFoundError("rundown item not found");
    if (row[0].status === "live") throw new ValidationError("item is already live");
    await this.db.query("UPDATE rundown SET status='preview', updated_at=$1 WHERE channel_id=$2 AND status IN ('queued','preview')", [new Date().toISOString(), row[0].channel_id]);
    await this.db.query("UPDATE rundown SET status='preview' WHERE id=$1", [rundownId]);
    await this.activity(rundownId, "preview", actor);
    return { id: rundownId, status: "preview" };
  }
  async take(rundownId: number, actor: string) {
    const row = await this.db.query<{ id: number; channel_id: number; status: string }>("SELECT id, channel_id, status FROM rundown WHERE id=$1", [rundownId]);
    if (!row.length) throw new NotFoundError("rundown item not found");
    if (row[0].status === "live") return { id: rundownId, status: "live", unchanged: true };
    if (row[0].status !== "preview") throw new ValidationError("item must be previewed before take");
    await this.db.query("UPDATE rundown SET status='cleared', updated_at=$1 WHERE channel_id=$2 AND status='live'", [new Date().toISOString(), row[0].channel_id]);
    await this.db.query("UPDATE rundown SET status='live', updated_at=$1 WHERE id=$2", [new Date().toISOString(), rundownId]);
    await this.activity(rundownId, "take", actor);
    return { id: rundownId, status: "live", unchanged: false };
  }
  async clear(channelId: number, actor: string) {
    const live = await this.db.query<{ id: number }>("SELECT id FROM rundown WHERE channel_id=$1 AND status='live'", [channelId]);
    if (!live.length) return { cleared: 0 };
    await this.db.query("UPDATE rundown SET status='cleared', updated_at=$1 WHERE channel_id=$2 AND status='live'", [new Date().toISOString(), channelId]);
    await this.activity(live[0].id, "clear", actor);
    return { cleared: live.length };
  }
  async updatePayload(graphicId: number, payload: object, actor: string) {
    if (!(await this.db.query("SELECT id FROM graphics WHERE id=$1", [graphicId])).length) throw new NotFoundError("graphic not found");
    await this.db.query("UPDATE graphics SET payload=$1 WHERE id=$2", [JSON.stringify(payload), graphicId]);
    return { id: graphicId };
  }
  async state(channelId: number) {
    if (!(await this.db.query("SELECT id FROM channels WHERE id=$1", [channelId])).length) throw new NotFoundError("channel not found");
    const rows = await this.db.query<{ id: number; position: number; status: string; graphic_id: number; name: string; kind: string; payload: string }>("SELECT r.id, r.position, r.status, r.graphic_id, g.name, g.kind, g.payload FROM rundown r JOIN graphics g ON g.id=r.graphic_id WHERE r.channel_id=$1 ORDER BY r.position", [channelId]);
    return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  }
  async activities(rundownId: number) {
    if (!(await this.db.query("SELECT id FROM rundown WHERE id=$1", [rundownId])).length) throw new NotFoundError("rundown item not found");
    return this.db.query("SELECT action, actor, detail, at FROM activities WHERE rundown_id=$1 ORDER BY id", [rundownId]);
  }
  async getChannelReliability(channelId: number, sloTarget?: number): Promise<ReliabilityReport> {
    const channel = await this.db.query<{ id: number }>("SELECT id FROM channels WHERE id=$1", [channelId]);
    if (!channel.length) throw new NotFoundError("channel not found");
    const live = await this.db.query<{ id: number }>("SELECT id FROM rundown WHERE channel_id=$1 AND status='live'", [channelId]);
    const activities = await this.db.query<{ action: string; detail: string }>(
      "SELECT a.action, a.detail FROM activities a JOIN rundown r ON r.id = a.rundown_id WHERE r.channel_id=$1",
      [channelId]
    );
    return assessChannelReliability(channelId, live.length, activities, sloTarget);
  }
  getCompliancePacks(): string[] {
    return listCompliancePacks();
  }
  getCompliancePack(country?: string): CompliancePack {
    return loadCompliancePack(country);
  }
  async evaluateChannelCompliance(
    channelId: number,
    item: {
      kind?: string;
      duration_seconds?: number;
      has_captioning?: boolean;
      is_emergency?: boolean;
      priority?: number;
    },
    country?: string
  ): Promise<ComplianceEvaluation> {
    const channel = await this.db.query<{ id: number }>("SELECT id FROM channels WHERE id=$1", [channelId]);
    if (!channel.length) throw new NotFoundError("channel not found");
    return evaluateCompliance(item, country);
  }
  assessRisk(observations: VitalObservation[], patientId?: string | number): LongitudinalRiskAssessment {
    return assessLongitudinalRisk(observations, patientId);
  }
}
