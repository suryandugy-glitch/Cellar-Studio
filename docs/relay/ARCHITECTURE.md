# Cellar Relay — Architecture & State Machine

## Modules

```text
deploy/pages/
  relay.html                     # Product landing page
  relay-app.html                 # 7-tab functional web app
  relay-offline.html             # PWA offline fallback page
  relay.css                      # Cellar Studio neo-brutalist theme styles
  relay-icon.svg                 # Original Relay SVG mark
  relay-manifest.webmanifest     # PWA manifest
  relay-sw.js                    # Static shell Service Worker
  relay-landing.js               # Landing interactive demo controller
  relay-app.js                   # Main workspace controller
  relay/
    relay-state-machine.js       # Explicit states & validated transitions
    sensitive-fields.js          # Password/OTP/payment field exclusion policy
    idempotency-manager.js       # Keys, canonical JSON, SHA-256 hash, click guard
    retry-engine.js              # Backoff + jitter, Retry-After, status classifier
    indexeddb-adapter.js         # Persistent IndexedDB + memory test adapter
    draft-manager.js             # Debounced save, restore, CRUD, retention, export
    network-monitor.js           # online/offline events + latency-bounded probes
    queue-manager.js             # Persist-before-send queue + Web Locks sync
    recovery-manager.js          # Unified search/filter/export view model
    network-simulator.js         # 8 clearly labeled network failure presets
    relay-client.js              # Public CellarRelay SDK class
    relay-client.d.ts            # TypeScript type definitions

server/
  relay-store.mjs                # Supabase PostgreSQL + atomic memory fallback

api/relay/
  health.mjs                     # GET/HEAD connectivity probe
  submit.mjs                     # POST idempotent submission endpoint
  status.mjs                     # GET submission status lookup by key

extensions/cellar-relay/         # Phase 2 Manifest V3 opt-in prototype
```

## Submission State Machine

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> QUEUED: enqueue()
  DRAFT --> CANCELLED: discard
  QUEUED --> SENDING: lock acquired
  QUEUED --> RETRY_WAIT: deferred
  QUEUED --> FAILED: permanent error
  QUEUED --> CANCELLED: cancel()
  SENDING --> DELIVERED: 2xx receipt
  SENDING --> RETRY_WAIT: transient 408/425/429/5xx
  SENDING --> STATUS_UNKNOWN: timeout / tab crash
  SENDING --> FAILED: 4xx / max retries / unsafe retry
  SENDING --> CANCELLED: cancel()
  RETRY_WAIT --> SENDING: backoff elapsed
  RETRY_WAIT --> QUEUED: manual retry
  RETRY_WAIT --> FAILED: max retries
  RETRY_WAIT --> CANCELLED: cancel()
  STATUS_UNKNOWN --> DELIVERED: verified via /api/relay/status
  STATUS_UNKNOWN --> QUEUED: explicit user retry
  STATUS_UNKNOWN --> FAILED: confirmed failed
  STATUS_UNKNOWN --> CANCELLED: cancel()
  FAILED --> QUEUED: manual retry / edit
  FAILED --> CANCELLED: cancel()
  DELIVERED --> [*]
  CANCELLED --> [*]
```

## Key Invariants

1. **Persist before send:** Every submission record is written to IndexedDB with its unique `operationId` and `idempotencyKey` *before* calling `fetch`.
2. **Cross-tab safety:** `QueueManager` acquires a per-operation Web Lock (`navigator.locks.request(..., { ifAvailable: true })`) with a `localStorage` lease fallback and `BroadcastChannel` UI sync.
3. **Crash recovery:** On startup, any record stuck in `SENDING` transitions to `STATUS_UNKNOWN` rather than replaying blindly.
4. **Timeout honesty:** Client timeouts (`AbortError`) transition to `STATUS_UNKNOWN` because the server may already have committed the request.
5. **Retry discipline:** Only `408`, `425`, `429`, `500`, `502`, `503`, `504`, and pre-confirmation network failures are retried automatically — and only when `safeToRetry: true`. Auth (`401`/`403`), validation (`400`/`422`), and conflict (`409`) errors always require user intervention.
6. **Atomic server idempotency:** `api/relay/submit.mjs` hashes `{ formId, applicationId, payload }` canonically with SHA-256. Same key + same hash returns `200 OK` (`idempotentReplay: true`). Same key + different hash returns `409 Conflict` (`IDEMPOTENCY_CONFLICT`).
