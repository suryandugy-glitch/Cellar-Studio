# Cellar Relay

**Type once. Submit safely.**  
*Your work survives the connection.*

Cellar Relay is a free, local-first offline productivity and network resilience product by **Cellar Studio**. It protects eligible form drafts inside IndexedDB, monitors network health with controlled probes, queues supported submissions offline, and prevents duplicate writes when paired with an idempotent server endpoint.

## Quick Links

- Separate product repository: `https://github.com/suryandugy-glitch/Cellar-Relay`
- Main studio repository: `https://github.com/suryandugy-glitch/Cellar-Studio`
- Product landing page: `/relay.html`
- Web application: `/relay-app.html`
- Offline fallback page: `/relay-offline.html`
- Developer SDK: `deploy/pages/relay/relay-client.js` & `relay-client.d.ts`
- Serverless API: `api/relay/health.mjs`, `api/relay/submit.mjs`, `api/relay/status.mjs`
- Phase 2 Extension prototype: `extensions/cellar-relay/`
- Documentation:
  - [Architecture & State Machine](./ARCHITECTURE.md)
  - [Developer SDK Guide](./SDK.md)
  - [Privacy & Limitations](./PRIVACY_AND_LIMITATIONS.md)
  - [Android IME Roadmap](./ANDROID_ROADMAP.md)
  - [Setup & Deployment](./DEPLOYMENT.md)
  - [Supabase SQL Schema](./supabase-schema.sql)

## Core Principle

> "Bad internet should not mean lost work."

Cellar Relay is honest about browser boundaries: a normal website cannot monitor every installed app, read arbitrary keyboard input, or guarantee exactly-once delivery for uncooperative third-party endpoints.
