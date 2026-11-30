import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ComplianceRule {
  id: string;
  title: string;
  decides: string;
  values: {
    immediate_preemption?: boolean;
    visual_display_types?: string[];
    audio_interrupt?: boolean;
    min_display_seconds?: number;
    caption_coverage_percent?: number;
    live_latency_max_seconds?: number;
    live_accuracy_target_percent?: number;
    max_commercial_minutes_per_hour?: number;
    max_commercial_break_seconds?: number;
    [key: string]: unknown;
  };
  source_url: string;
  checked_on: string;
}

export interface CompliancePack {
  country: string;
  name: string;
  rules: ComplianceRule[];
}

export interface ComplianceEvaluation {
  compliant: boolean;
  country: string;
  evaluated_rules: string[];
  violations: string[];
  warnings?: string[];
}

export class ComplianceValidationError extends Error {}

const SUPPORTED_PACKS = ["us", "ca", "ie", "nz", "nl"] as const;

function resolvePackPath(country: string): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateDir = path.resolve(currentDir, "..", "packs", country, "rules.json");
  if (fs.existsSync(candidateDir)) return candidateDir;
  return path.resolve(process.cwd(), "packs", country, "rules.json");
}

export function listCompliancePacks(): string[] {
  return [...SUPPORTED_PACKS];
}

export function loadCompliancePack(country = "us"): CompliancePack {
  const normalized = country.toLowerCase().trim();
  if (!SUPPORTED_PACKS.includes(normalized as (typeof SUPPORTED_PACKS)[number])) {
    throw new ComplianceValidationError(`Unknown country pack: ${country}. Supported: ${SUPPORTED_PACKS.join(", ")}`);
  }
  const filePath = resolvePackPath(normalized);
  if (!fs.existsSync(filePath)) {
    throw new ComplianceValidationError(`Pack file missing for country: ${normalized}`);
  }
  const content = fs.readFileSync(filePath, "utf-8");
  return JSON.parse(content) as CompliancePack;
}

export function checkSourceFreshness(country = "us"): { is_fresh: boolean; warning?: string } {
  const normalized = country.toLowerCase().trim();
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateLatest = path.resolve(currentDir, "..", "watch", "latest.json");
  const latestPath = fs.existsSync(candidateLatest) ? candidateLatest : path.resolve(process.cwd(), "watch", "latest.json");
  if (!fs.existsSync(latestPath)) return { is_fresh: true };
  try {
    const latestData = JSON.parse(fs.readFileSync(latestPath, "utf-8"));
    const entry = latestData[normalized];
    if (!entry || !entry.latest_change) return { is_fresh: true };
    const pack = loadCompliancePack(normalized);
    const newestRuleDate = pack.rules.map((r) => r.checked_on).filter(Boolean).sort().pop() || "1970-01-01";
    if (newestRuleDate < entry.latest_change) {
      return {
        is_fresh: false,
        warning: `Upstream regulatory source for ${normalized.toUpperCase()} changed on ${entry.latest_change}, which is newer than verified pack rules (${newestRuleDate}). Manual review recommended.`,
      };
    }
  } catch {}
  return { is_fresh: true };
}

export function evaluateCompliance(
  item: {
    kind?: string;
    duration_seconds?: number;
    has_captioning?: boolean;
    is_emergency?: boolean;
    priority?: number;
  },
  country = "us"
): ComplianceEvaluation {
  const pack = loadCompliancePack(country);
  const violations: string[] = [];
  const evaluated_rules: string[] = [];
  const warnings: string[] = [];

  const freshness = checkSourceFreshness(country);
  if (!freshness.is_fresh && freshness.warning) {
    warnings.push(freshness.warning);
  }

  for (const rule of pack.rules) {
    evaluated_rules.push(rule.id);
    if (rule.id.includes("ALERT") || rule.id.includes("EAS")) {
      if (item.is_emergency && !rule.values.immediate_preemption) {
        violations.push(`${rule.id}: Emergency alerts must take immediate preemption over scheduled rundown.`);
      }
    }
    if (rule.id.includes("COMMERCIAL")) {
      const maxBreak = rule.values.max_commercial_break_seconds ?? 120;
      if (item.kind === "commercial" && item.duration_seconds && item.duration_seconds > maxBreak) {
        violations.push(`${rule.id}: Commercial item duration (${item.duration_seconds}s) exceeds max allowable break limit (${maxBreak}s).`);
      }
    }
    if (rule.id.includes("CAPTION")) {
      if (item.has_captioning === false && item.kind !== "commercial") {
        violations.push(`${rule.id}: Broadcast video content requires verified closed captioning track.`);
      }
    }
  }

  return {
    compliant: violations.length === 0,
    country: pack.country,
    evaluated_rules,
    violations,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
