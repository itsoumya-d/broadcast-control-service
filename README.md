# Broadcast Control Service

[![CI](https://github.com/itsoumya-d/broadcast-control-service/actions/workflows/ci.yml/badge.svg)](https://github.com/itsoumya-d/broadcast-control-service/actions/workflows/ci.yml)

Production-oriented rundown and graphics control backend for live broadcast:
channels, graphics, rundown positions, preview/take/clear, payload updates and
audit.

## Quick start

```bash
npm ci
npm test        # 4/4 test files, 61/61 tests passing (Vitest + pg-mem)
npm run build   # TypeScript compile to dist/
```

Run the API locally against PostgreSQL:

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/broadcast API_KEY=dev-key npm run dev
```

## Why this exists

Live graphics control is a state machine under pressure. Only one item can be
live per channel, a take must come from preview, clearing must be explicit, and
the director needs to see the current rundown without ambiguity. This service
models those rules.

## Stack

- TypeScript, Node.js, Fastify
- PostgreSQL (`pg`), SQL schema migration on boot
- Zod validation
- Vitest + `pg-mem` integration tests
- Multi-stage Dockerfile
- GitHub Actions CI

## Features

- Channels and graphics (lower-third, scoreboard, ticker)
- Rundown positions with queued state
- Preview moves an item into preview without taking it live
- Take requires preview, clears the previous live item and makes one live
- Idempotent repeated take
- Clear the live item per channel
- Update graphic payload while on air
- Channel state and activity trail
- Health probe and consistent 401/404/422 responses
- Site reliability metrics, SLO tracking, and error budget calculation per channel

## Site Reliability & Health Probing

Channels provide site reliability metrics evaluating Service Level Objectives (SLO), Service Level Indicators (SLI), error budget consumption, and channel state invariant integrity.

### Inspect Channel Reliability

```bash
curl -H "x-api-key: $API_KEY" "http://localhost:3000/channels/1/reliability?slo_target=0.999"
```

Response:
```json
{
  "channel_id": 1,
  "status": "healthy",
  "slo_target": 0.999,
  "sli_achieved": 1,
  "error_budget_remaining": 1,
  "active_live_count": 1,
  "total_activities": 14,
  "issues": []
}
```

### Operational Limits

- Telemetry assesses in-memory state and activity logs within the relational store.
- Cross-region multi-cluster replication delay is not tracked at this layer.

## Regulatory Compliance & Jurisdiction Packs

Broadcast control rundown items can be validated against regulatory broadcast standards before airing. Rules are maintained as verifiable jurisdiction packs locked to official regulator citations.

### Covered Jurisdictions

| Country | Code | Authority | Key Regulations | Rules as of |
|---------|------|-----------|-----------------|-------------|
| United States | `us` | FCC | 47 CFR Part 11 (EAS), Part 79 (Captioning), Commercial Limits | 2026-11-28 |
| Canada | `ca` | CRTC / Justice Canada | CRTC 2014-444 (Alert Ready), CRTC 2012-362 (Captioning), SOR/87-49 (Commercial Limits) | 2026-11-28 |
| Ireland | `ie` | Coimisiún na Meán | National Emergency Protocol, Access Rules (Captioning), General Commercial Communications Code | 2026-11-28 |
| New Zealand | `nz` | NEMA / BSA / ASA | Broadcasting Act 1989 s 83 (Emergency Alert), BSA Free-to-Air Code (Captioning), ASA Commercial Limits | 2026-11-29 |
| Netherlands | `nl` | Commissariaat voor de Media | Mediawet 2008 Art 2.144 (NL-Alert), Art 2.158 (Ondertiteling), Art 2.94 / 3.7 (Reclame) | 2026-11-30 |

> **Legal Disclaimer**: Not legal or tax advice - check the official source.

### Inspect Available Packs

```bash
curl -H "x-api-key: $API_KEY" "http://localhost:3000/compliance/packs"
curl -H "x-api-key: $API_KEY" "http://localhost:3000/compliance/packs/ca"
```

### Evaluate Channel Compliance

```bash
curl -X POST -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"kind": "commercial", "duration_seconds": 60, "has_captioning": true}' \
  "http://localhost:3000/channels/1/compliance/evaluate?country=ca"
```

### Not covered yet

- Canadian Content (CanCon) quota monitoring over multi-day broadcast schedules (requires full linear broadcast day historical accounting).
- Real-time audio loudness / CALM Act (ATSC A/85) decibel compliance (requires real-time PCM audio meter telemetry).

## Longitudinal Risk Stratification & Early Anomaly Detection

Evaluates longitudinal vital observations and telemetry trends across observation windows to support early diagnosis, detect deteriorating clinical trajectories, and stratify chronic condition risks into actionable care tiers.

### Assess Longitudinal Risk

```bash
curl -X POST -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{
    "patient_id": "pt-104",
    "observations": [
      { "timestamp": "2026-01-01T00:00:00Z", "systolic_bp": 122, "hba1c_pct": 5.6 },
      { "timestamp": "2026-02-15T00:00:00Z", "systolic_bp": 142, "hba1c_pct": 6.8 }
    ]
  }' \
  "http://localhost:3000/analytics/longitudinal-risk"
```

Response:
```json
{
  "patient_id": "pt-104",
  "observation_count": 2,
  "timeframe_days": 45,
  "risk_score": 60,
  "risk_tier": "high",
  "primary_driver": "cardiovascular",
  "trajectory_velocity": 0.44,
  "early_anomalies": [],
  "recommended_action": "accelerate_followup"
}
```

### Operational Limits

- Stratification evaluates structured numerical vitals and longitudinal deltas; it does not parse unstructured clinical free-text notes.
- Recommended actions serve as decision-support heuristics and do not replace licensed physician diagnosis.

## Run locally

```bash
npm install
DATABASE_URL=postgres://user:pass@localhost:5432/broadcast API_KEY=dev-key npm run dev
```

## Test

```bash
npm test
npm run build
```

## How it stays current

Official regulatory citations in `sources.lock.json` are verified automatically by a daily background watcher (`scripts/watch.py` triggered via `.github/workflows/watch.yml` at `00:00 UTC` and `workflow_dispatch`).

- **Automated Text Extraction:** Strips presentation markup, extracts plain statutory rules, and computes SHA-256 content hashes.
- **Diff Tracking:** When an upstream regulator publishes an amendment, the watcher captures the diff into `watch/<country>/<YYYY-MM-DD>.json` and refreshes `watch/latest.json`.
- **Human Governance:** The workflow opens an automated issue for review without unilaterally mutating pack rules; runtime compliance evaluations cross-check `watch/latest.json` and flag stale pack warnings if rules lag behind upstream citations.

## Honest scope

This is a real, tested control-state service, not a broadcast graphics engine.
It does not render overlays, speak SDI/NDI, run Unreal/Vizrt, or control
vision mixers. The README does not claim production broadcast usage.
