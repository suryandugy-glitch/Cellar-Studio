# Cellar Relay — Setup & Deployment

## Local Development

```sh
# 1. Build static output into build/vercel/
node deploy/build-vercel.mjs

# 2. Run Cellar Relay unit, API & build integration tests
node --test deploy/relay.test.mjs deploy/relay-api.test.mjs deploy/relay-build.test.mjs
```

## Environment Variables

Copy `.env.example` to `.env` for local configuration. Never commit `.env` or secrets.

| Variable | Required | Purpose |
| --- | --- | --- |
| `CELLAR_SUPABASE_URL` | Optional | Enables durable PostgreSQL idempotency store when paired with service role key. |
| `CELLAR_SUPABASE_SERVICE_ROLE_KEY` | Optional | Server-only key for `api/relay/*`. Never expose to the browser. |
| `CELLAR_RELAY_TABLE` | Optional | Table name (defaults to `relay_submissions`). |

If these variables are absent, `/api/relay/*` falls back to an atomic in-memory store and honestly reports `persistence: "ephemeral-memory"`.

## Durable Supabase Setup

Run `docs/relay/supabase-schema.sql` in the Supabase SQL Editor to create the `relay_submissions` table with a `UNIQUE` constraint on `idempotency_key` and row-level security locked to the service role.

## Vercel Deployment

The existing `vercel.json` builds `build/vercel/` and deploys serverless functions under `api/relay/*.mjs` automatically. `Content-Security-Policy` allows `worker-src 'self'` and `manifest-src 'self'` for the PWA offline shell.
