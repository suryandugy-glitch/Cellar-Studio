# Cellar Relay — Privacy & Technical Limitations

## Privacy Commitments

- **Local-first by default:** Drafts and queued payloads live inside your browser's IndexedDB.
- **No hidden text collection:** No analytics, telemetry, or AI models ever receive your draft contents.
- **Sensitive field exclusions:** By default, `password`, `hidden`, `file`, `cc-*`, `one-time-code`, OTP/CVV/PIN/token/secret-named inputs, and any element with `data-relay-ignore` are ignored.
- **User control:** Export drafts as JSON or TXT at any time, or delete individual records / all local data with explicit confirmation.
- **Service Worker boundary:** `relay-sw.js` caches only static app shell assets, never `/api/*` requests or user submissions.

## Honest Limitations

1. **No false encryption claim:** Local IndexedDB data is **not** encrypted at rest by default. Do not store passwords, banking details, or confidential secrets in drafts.
2. **Browser storage volatility:** Browser privacy modes, clearing site data, or OS storage pressure can evict IndexedDB data. Permanent recovery cannot be guaranteed.
3. **Scope of protection:** A web page cannot intercept other installed apps, native keyboards, or third-party websites.
4. **Exactly-once delivery boundary:** Relay guarantees safe retry semantics *only* when paired with a cooperating server endpoint enforcing unique `Idempotency-Key` constraints and payload hashing.
5. **Ephemeral memory fallback:** When Supabase env vars are not configured on Vercel, the demo backend uses in-memory storage and explicitly reports `persistence: "ephemeral-memory"`.
