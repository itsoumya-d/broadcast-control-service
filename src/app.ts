import Fastify, { FastifyInstance } from "fastify";
import { z } from "zod";
import { Database } from "./db.js";
import { BroadcastService, NotFoundError, ValidationError } from "./service.js";
const channelSchema = z.object({ code: z.string().min(1), name: z.string().min(1) });
const graphicSchema = z.object({ code: z.string().min(1), name: z.string().min(1), kind: z.enum(["lower_third", "scoreboard", "ticker"]), payload: z.record(z.unknown()).default({}) });
const rundownSchema = z.object({ channel_id: z.number().int().positive(), graphic_id: z.number().int().positive(), position: z.number().int().positive() });
const actorSchema = z.object({ actor: z.string().min(1) });
const payloadSchema = z.object({ payload: z.record(z.unknown()), actor: z.string().min(1) });
const vitalObsSchema = z.object({
  timestamp: z.string().min(1),
  systolic_bp: z.number().optional(),
  diastolic_bp: z.number().optional(),
  fasting_glucose_mg_dl: z.number().optional(),
  hba1c_pct: z.number().optional(),
  egfr_ml_min: z.number().optional(),
});
const riskRequestSchema = z.object({
  patient_id: z.union([z.string(), z.number()]).optional(),
  observations: z.array(vitalObsSchema).min(1),
});
export function buildApp(db: Database, apiKey: string): FastifyInstance {
  const app = Fastify({ logger: false }); const service = new BroadcastService(db);
  app.addHook("preHandler", async (request, reply) => { if (request.url === "/health") return; if (request.headers["x-api-key"] !== apiKey) reply.code(401).send({ error: "missing or invalid API key" }); });
  const handle = (e: unknown) => { if (e instanceof NotFoundError) return { status: 404, body: { error: e.message } }; if (e instanceof ValidationError) return { status: 422, body: { error: e.message } }; if (e instanceof z.ZodError) return { status: 422, body: { error: e.issues } }; return { status: 422, body: { error: e instanceof Error ? e.message : "invalid request" } }; };
  app.get("/health", async () => ({ status: "ok" }));
  app.post("/channels", async (request, reply) => { try { const b = channelSchema.parse(request.body); return reply.code(201).send(await service.createChannel(b.code, b.name)); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/graphics", async (request, reply) => { try { const b = graphicSchema.parse(request.body); return reply.code(201).send(await service.createGraphic(b.code, b.name, b.kind, b.payload)); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/rundown", async (request, reply) => { try { const b = rundownSchema.parse(request.body); return reply.code(201).send(await service.addRundown(b.channel_id, b.graphic_id, b.position)); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/rundown/:id/preview", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); const b = actorSchema.parse(request.body); return await service.preview(id, b.actor); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/rundown/:id/take", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); const b = actorSchema.parse(request.body); return await service.take(id, b.actor); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/channels/:id/clear", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); const b = actorSchema.parse(request.body); return await service.clear(id, b.actor); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.post("/graphics/:id/payload", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); const b = payloadSchema.parse(request.body); return await service.updatePayload(id, b.payload, b.actor); } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.get("/channels/:id/state", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); return { state: await service.state(id) }; } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.get("/rundown/:id/activities", async (request, reply) => { try { const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id); return { activities: await service.activities(id) }; } catch (e) { const r = handle(e); return reply.code(r.status).send(r.body); } });
  app.get("/channels/:id/reliability", async (request, reply) => {
    try {
      const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id);
      const query = z.object({ slo_target: z.coerce.number().min(0.5).max(0.9999).optional() }).parse(request.query);
      return await service.getChannelReliability(id, query.slo_target);
    } catch (e) {
      const r = handle(e);
      return reply.code(r.status).send(r.body);
    }
  });
  app.get("/compliance/packs", async () => ({ packs: service.getCompliancePacks() }));
  app.get("/compliance/packs/:country", async (request, reply) => {
    try {
      const country = (request.params as { country: string }).country;
      return service.getCompliancePack(country);
    } catch (e) {
      const r = handle(e);
      return reply.code(r.status).send(r.body);
    }
  });
  app.post("/channels/:id/compliance/evaluate", async (request, reply) => {
    try {
      const id = z.coerce.number().int().positive().parse((request.params as { id: string }).id);
      const query = z.object({ country: z.string().optional() }).parse(request.query);
      const body = z
        .object({
          kind: z.string().optional(),
          duration_seconds: z.number().nonnegative().optional(),
          has_captioning: z.boolean().optional(),
          is_emergency: z.boolean().optional(),
          priority: z.number().int().optional(),
        })
        .parse(request.body);
      return await service.evaluateChannelCompliance(id, body, query.country);
    } catch (e) {
      const r = handle(e);
      return reply.code(r.status).send(r.body);
    }
  });
  app.post("/analytics/longitudinal-risk", async (request, reply) => {
    try {
      const b = riskRequestSchema.parse(request.body);
      return reply.code(200).send(service.assessRisk(b.observations, b.patient_id));
    } catch (e) {
      const r = handle(e);
      return reply.code(r.status).send(r.body);
    }
  });
  return app;
}
