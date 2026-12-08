# Local Development Setup — Smart Vyapar RDMS

## Prerequisites
- Node.js `22` LTS (`.nvmrc`) and `npm >= 10`
- PostgreSQL 15+ (Option A: independent **Neon** dev branch, or Option B: disposable local Docker PostgreSQL via `docker compose -f infrastructure/docker-compose.db.yml up -d`)

## Ports
- **API**: `http://127.0.0.1:3100` (`/v1/health`, `/v1/health/ready`, `/v1/docs`)
- **Client Portal**: `http://127.0.0.1:5173`
- **Platform Admin**: `http://127.0.0.1:5174`

## Startup
1. Copy `.env.example` files into `apps/api/.env`, `apps/client-web/.env`, and `apps/platform-admin/.env`.
2. Run `npm install` and `npm run db:bootstrap`.
3. Optionally seed demo data: `ALLOW_DEV_SEED=true npm run seed:dev`.
4. Start all three applications: `npm run dev:all`.
