export interface ReliabilityReport {
  channel_id: number;
  status: "healthy" | "degraded" | "unhealthy";
  slo_target: number;
  sli_achieved: number;
  error_budget_remaining: number;
  active_live_count: number;
  total_activities: number;
  issues: string[];
}

export function assessChannelReliability(
  channelId: number,
  liveCount: number,
  activities: Array<{ action: string; detail?: string }>,
  sloTarget = 0.999
): ReliabilityReport {
  const issues: string[] = [];
  if (liveCount > 1) {
    issues.push(`invariant violation: ${liveCount} items are live simultaneously`);
  }

  const total = activities.length;
  let failures = 0;
  for (const act of activities) {
    const action = act.action.toLowerCase();
    const detail = (act.detail || "").toLowerCase();
    if (action.includes("fail") || action.includes("error") || detail.includes("error")) {
      failures++;
    }
  }

  let sli = total === 0 ? 1.0 : (total - failures) / total;
  if (issues.length > 0) {
    sli = Math.min(sli, 0.5);
  }

  // Google SRE error budget remaining formula: 1 - ((1 - SLI) / (1 - SLO))
  const allowableErrorRate = 1 - sloTarget;
  const actualErrorRate = 1 - sli;
  let errorBudget = allowableErrorRate <= 0 ? 0 : 1 - actualErrorRate / allowableErrorRate;
  errorBudget = Math.max(-1.0, Math.min(1.0, Math.round(errorBudget * 10000) / 10000));

  let status: "healthy" | "degraded" | "unhealthy" = "healthy";
  if (issues.length > 0 || errorBudget <= 0) {
    status = "unhealthy";
  } else if (errorBudget < 0.2 || sli < sloTarget) {
    status = "degraded";
  }

  return {
    channel_id: channelId,
    status,
    slo_target: sloTarget,
    sli_achieved: Math.round(sli * 10000) / 10000,
    error_budget_remaining: errorBudget,
    active_live_count: liveCount,
    total_activities: total,
    issues,
  };
}
