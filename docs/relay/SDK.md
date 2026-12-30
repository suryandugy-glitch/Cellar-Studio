# Cellar Relay — Developer SDK Guide

> **Note:** No npm package has been published. Vendor the ES module files from `deploy/pages/relay/` directly into your web app.

## Quick Start

```js
import { CellarRelay } from './relay/relay-client.js';

const relay = new CellarRelay({
  applicationId: 'example-app',
  endpoint: '/api/relay/submit',
  statusEndpoint: '/api/relay/status',
  healthEndpoint: '/api/relay/health',
});

await relay.init();
relay.enableDraftRecovery('contact-form', {
  onSaved: (draft) => console.log('Saved locally:', draft?.updatedAt),
  onRestored: (draft) => console.log('Restored draft:', draft.id),
});

relay.onNetworkChange((snapshot) => {
  console.log(snapshot.status, snapshot.latencyMs);
});

const result = await relay.submit({
  formId: 'contact-form',
  payload: { name: 'Ada Lovelace', message: 'Hello from a flaky connection.' },
  safeToRetry: true,
});
```

## Example HTML Form

```html
<form id="contact-form">
  <input name="name" type="text" placeholder="Your name">
  <input name="email" type="email" placeholder="you@example.com">
  <textarea name="message" placeholder="Message"></textarea>
  <!-- Automatically excluded by Relay -->
  <input name="password" type="password" autocomplete="current-password">
  <input name="internal_note" type="text" data-relay-ignore>
  <button type="submit">Send safely</button>
</form>
```

## TypeScript Support

Import types directly from `deploy/pages/relay/relay-client.d.ts`.

## Error Handling & Limitations

- Always check `result.record.status` (`DELIVERED`, `QUEUED`, `RETRY_WAIT`, `STATUS_UNKNOWN`, `FAILED`).
- If `safeToRetry` is `false`, Relay preserves the submission locally on failure and waits for manual user resubmission.
- Client-side IndexedDB throws `RelayStorageError` with `code: 'QUOTA_EXCEEDED'` if browser storage is full.
- Guaranteed duplicate prevention requires your backend to enforce `Idempotency-Key` uniqueness atomically and reject conflicting payload hashes with HTTP `409`.
