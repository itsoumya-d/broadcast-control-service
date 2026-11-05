# Broadcast Control Service

Production-oriented rundown and graphics control backend for live broadcast:
channels, graphics, rundown positions, preview/take/clear, payload updates and
audit.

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

## Honest scope

This is a real, tested control-state service, not a broadcast graphics engine.
It does not render overlays, speak SDI/NDI, run Unreal/Vizrt, or control
vision mixers. The README does not claim production broadcast usage.
