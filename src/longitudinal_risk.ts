export interface VitalObservation {
  timestamp: string;
  systolic_bp?: number;
  diastolic_bp?: number;
  fasting_glucose_mg_dl?: number;
  hba1c_pct?: number;
  egfr_ml_min?: number;
}

export type RiskTier = "low" | "moderate" | "high" | "critical";

export interface EarlyAnomalyFlag {
  code: string;
  metric: string;
  severity: "info" | "warning" | "urgent";
  message: string;
}

export interface LongitudinalRiskAssessment {
  patient_id?: string | number;
  observation_count: number;
  timeframe_days: number;
  risk_score: number;
  risk_tier: RiskTier;
  primary_driver: string;
  trajectory_velocity: number;
  early_anomalies: EarlyAnomalyFlag[];
  recommended_action: "routine_monitoring" | "accelerate_followup" | "clinical_review_prompt";
}

export class LongitudinalRiskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LongitudinalRiskError";
  }
}

export function assessLongitudinalRisk(
  observations: VitalObservation[],
  patientId?: string | number
): LongitudinalRiskAssessment {
  if (!Array.isArray(observations) || observations.length === 0) {
    throw new LongitudinalRiskError("at least one observation is required for risk assessment");
  }

  const parsed = observations.map((obs, idx) => {
    const ts = new Date(obs.timestamp).getTime();
    if (isNaN(ts)) throw new LongitudinalRiskError(`invalid timestamp at observation index ${idx}: ${obs.timestamp}`);
    if (obs.systolic_bp !== undefined && (obs.systolic_bp < 40 || obs.systolic_bp > 300)) {
      throw new LongitudinalRiskError(`systolic_bp out of plausible clinical bounds (40-300): ${obs.systolic_bp}`);
    }
    if (obs.diastolic_bp !== undefined && (obs.diastolic_bp < 30 || obs.diastolic_bp > 200)) {
      throw new LongitudinalRiskError(`diastolic_bp out of plausible clinical bounds (30-200): ${obs.diastolic_bp}`);
    }
    if (obs.hba1c_pct !== undefined && (obs.hba1c_pct < 3.0 || obs.hba1c_pct > 20.0)) {
      throw new LongitudinalRiskError(`hba1c_pct out of plausible clinical bounds (3.0-20.0): ${obs.hba1c_pct}`);
    }
    if (obs.egfr_ml_min !== undefined && (obs.egfr_ml_min < 0 || obs.egfr_ml_min > 200)) {
      throw new LongitudinalRiskError(`egfr_ml_min out of plausible clinical bounds (0-200): ${obs.egfr_ml_min}`);
    }
    return { ...obs, timeMs: ts };
  });

  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i].timeMs < parsed[i - 1].timeMs) {
      throw new LongitudinalRiskError("observations must be sorted chronologically by timestamp");
    }
  }

  const firstTime = parsed[0].timeMs;
  const lastTime = parsed[parsed.length - 1].timeMs;
  const timeframeDays = Math.max(0, Math.round((lastTime - firstTime) / (1000 * 60 * 60 * 24)));

  const anomalies: EarlyAnomalyFlag[] = [];
  const contributions = { cardiovascular: 0, metabolic: 0, renal: 0 };
  const latest = parsed[parsed.length - 1];

  if (latest.systolic_bp !== undefined) {
    if (latest.systolic_bp >= 180) {
      contributions.cardiovascular += 50;
      anomalies.push({ code: "ANOMALY_CRITICAL_HYPERTENSION", metric: "systolic_bp", severity: "urgent", message: `Acute hypertensive elevation: ${latest.systolic_bp} mmHg` });
    } else if (latest.systolic_bp >= 140) contributions.cardiovascular += 35;
    else if (latest.systolic_bp >= 130) contributions.cardiovascular += 20;
    else if (latest.systolic_bp >= 120) contributions.cardiovascular += 10;
  }

  if (latest.hba1c_pct !== undefined) {
    if (latest.hba1c_pct >= 10.0) {
      contributions.metabolic += 55;
      anomalies.push({ code: "ANOMALY_SEVERE_UNCONTROLLED_HBA1C", metric: "hba1c_pct", severity: "urgent", message: `Severe HbA1c elevation: ${latest.hba1c_pct}%` });
    } else if (latest.hba1c_pct >= 8.5) contributions.metabolic += 40;
    else if (latest.hba1c_pct >= 7.0) contributions.metabolic += 25;
    else if (latest.hba1c_pct >= 5.7) contributions.metabolic += 10;
  }

  if (latest.egfr_ml_min !== undefined) {
    if (latest.egfr_ml_min < 15) {
      contributions.renal += 60;
      anomalies.push({ code: "ANOMALY_RENAL_FAILURE_THRESHOLD", metric: "egfr_ml_min", severity: "urgent", message: `Critical eGFR: ${latest.egfr_ml_min} mL/min/1.73m2` });
    } else if (latest.egfr_ml_min < 30) contributions.renal += 45;
    else if (latest.egfr_ml_min < 60) contributions.renal += 25;
    else if (latest.egfr_ml_min < 90) contributions.renal += 10;
  }

  let trajectoryVelocity = 0;
  if (parsed.length >= 2 && timeframeDays > 0) {
    const firstBp = parsed.find((p) => p.systolic_bp !== undefined)?.systolic_bp;
    const lastBp = latest.systolic_bp;
    if (firstBp !== undefined && lastBp !== undefined) {
      const deltaBp = lastBp - firstBp;
      trajectoryVelocity = Math.round((deltaBp / timeframeDays) * 100) / 100;
      if (deltaBp >= 25 && timeframeDays <= 30) {
        contributions.cardiovascular += 15;
        anomalies.push({ code: "ANOMALY_RAPID_BP_ESCALATION", metric: "systolic_bp", severity: "warning", message: `Rapid BP surge (+${deltaBp} mmHg in ${timeframeDays}d)` });
      }
    }
  }

  let primaryDriver = "none";
  let maxScore = 0;
  for (const [driver, score] of Object.entries(contributions)) {
    if (score > maxScore) { maxScore = score; primaryDriver = driver; }
  }

  const riskScore = Math.min(100, Math.max(0, contributions.cardiovascular + contributions.metabolic + contributions.renal));
  let riskTier: RiskTier = "low";
  let recommendedAction: LongitudinalRiskAssessment["recommended_action"] = "routine_monitoring";

  if (riskScore >= 75 || anomalies.some((a) => a.severity === "urgent")) {
    riskTier = "critical";
    recommendedAction = "clinical_review_prompt";
  } else if (riskScore >= 50) {
    riskTier = "high";
    recommendedAction = "accelerate_followup";
  } else if (riskScore >= 25) {
    riskTier = "moderate";
    recommendedAction = "routine_monitoring";
  }

  return {
    patient_id: patientId,
    observation_count: parsed.length,
    timeframe_days: timeframeDays,
    risk_score: riskScore,
    risk_tier: riskTier,
    primary_driver: primaryDriver,
    trajectory_velocity: trajectoryVelocity,
    early_anomalies: anomalies,
    recommended_action: recommendedAction,
  };
}
