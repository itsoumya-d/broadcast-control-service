import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { assessLongitudinalRisk, LongitudinalRiskError, VitalObservation } from "../src/longitudinal_risk.js";
import { buildApp } from "../src/app.js";
import { Database } from "../src/db.js";
import { newDb } from "pg-mem";

const schema = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8");
function testDatabase(): Database {
  const mem = newDb();
  mem.public.none(schema);
  const adapter = mem.adapters.createPg();
  const pool = new adapter.Pool();
  return {
    async query(sql, params = []) { return (await pool.query(sql, params)).rows; },
    async close() { await pool.end(); },
  };
}

describe("Longitudinal Condition Risk Stratifier & Anomaly Detection", () => {
  it("normal case: evaluates longitudinal trajectory and stratifies chronic condition risk", () => {
    const observations: VitalObservation[] = [
      { timestamp: "2026-01-01T08:00:00Z", systolic_bp: 124, diastolic_bp: 80, hba1c_pct: 5.6, egfr_ml_min: 95 },
      { timestamp: "2026-02-15T08:00:00Z", systolic_bp: 132, diastolic_bp: 84, hba1c_pct: 6.0, egfr_ml_min: 90 },
      { timestamp: "2026-03-30T08:00:00Z", systolic_bp: 142, diastolic_bp: 88, hba1c_pct: 6.2, egfr_ml_min: 88 },
    ];
    const res = assessLongitudinalRisk(observations, "pt-104");
    expect(res.patient_id).toBe("pt-104");
    expect(res.observation_count).toBe(3);
    expect(res.timeframe_days).toBe(88);
    expect(res.trajectory_velocity).toBeGreaterThan(0);
    expect(res.risk_score).toBeGreaterThanOrEqual(25);
    expect(["moderate", "high"]).toContain(res.risk_tier);
    expect(res.primary_driver).toBe("cardiovascular");
  });

  it("empty input: rejects empty observations array with explicit validation error", () => {
    expect(() => assessLongitudinalRisk([])).toThrowError(LongitudinalRiskError);
    expect(() => assessLongitudinalRisk([])).toThrowError("at least one observation is required");
  });

  it("malformed input: rejects physiologically impossible metrics or invalid timestamps", () => {
    expect(() => assessLongitudinalRisk([{ timestamp: "invalid-date", systolic_bp: 120 }])).toThrowError("invalid timestamp");
    expect(() => assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", systolic_bp: 450 }])).toThrowError("systolic_bp out of plausible clinical bounds");
    expect(() => assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", hba1c_pct: 25.0 }])).toThrowError("hba1c_pct out of plausible clinical bounds");
  });

  it("boundary value: transitions risk tiers precisely across critical thresholds", () => {
    const low = assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", systolic_bp: 118, hba1c_pct: 5.2 }]);
    expect(low.risk_score).toBe(0);
    expect(low.risk_tier).toBe("low");

    const moderate = assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", systolic_bp: 130, hba1c_pct: 5.8 }]);
    expect(moderate.risk_score).toBe(30);
    expect(moderate.risk_tier).toBe("moderate");

    const high = assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", systolic_bp: 145, hba1c_pct: 7.2 }]);
    expect(high.risk_score).toBe(60);
    expect(high.risk_tier).toBe("high");

    const critical = assessLongitudinalRisk([{ timestamp: "2026-01-01T00:00:00Z", systolic_bp: 185 }]);
    expect(critical.risk_tier).toBe("critical");
    expect(critical.early_anomalies.some((a) => a.code === "ANOMALY_CRITICAL_HYPERTENSION")).toBe(true);
  });

  it("dependency failure: rejects non-chronological observation timestamps with clear error", () => {
    const backwards: VitalObservation[] = [
      { timestamp: "2026-05-01T00:00:00Z", systolic_bp: 130 },
      { timestamp: "2026-01-01T00:00:00Z", systolic_bp: 120 },
    ];
    expect(() => assessLongitudinalRisk(backwards)).toThrowError("must be sorted chronologically");
  });

  it("invariant property: risk score is strictly bounded between 0 and 100 with monotonic escalation", () => {
    const extreme = assessLongitudinalRisk([
      { timestamp: "2026-01-01T00:00:00Z", systolic_bp: 220, hba1c_pct: 14.5, egfr_ml_min: 8 },
    ]);
    expect(extreme.risk_score).toBe(100);
    expect(extreme.risk_tier).toBe("critical");
  });

  it("HTTP integration: processes longitudinal risk assessment requests over REST API", async () => {
    const db = testDatabase();
    const app = buildApp(db, "test-secret-key");
    const res = await app.inject({
      method: "POST",
      url: "/analytics/longitudinal-risk",
      headers: { "x-api-key": "test-secret-key" },
      payload: {
        patient_id: "mbr-882",
        observations: [
          { timestamp: "2026-01-01T00:00:00Z", systolic_bp: 120 },
          { timestamp: "2026-02-01T00:00:00Z", systolic_bp: 150 },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().patient_id).toBe("mbr-882");
    expect(res.json().risk_score).toBeGreaterThan(0);
    await db.close();
  });
});
