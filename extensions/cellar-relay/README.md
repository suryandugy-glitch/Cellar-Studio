# Cellar Relay Browser Extension (Phase 2 Prototype — Manifest V3)

An **explicit opt-in** Chrome/Edge Manifest V3 prototype for recovering drafts on supported websites you personally enable.

## Design Rules

- Minimal permissions: `storage`, `activeTab`, `scripting` (no `<all_urls>` background host permission).
- Zero hidden monitoring — content script injects **only** when you click **Enable for this site**.
- Local-only storage (`chrome.storage.local`).
- Excludes password, OTP, payment card, hidden, and `data-relay-ignore` inputs.
- Manual restore button — **never** submits forms automatically on third-party sites.

## Supported vs Unsupported

- **Supported:** Standard HTML `<input type="text|email|search|tel|url">` and `<textarea>` elements on `http://` and `https://` origins.
- **Unsupported:** Browser internal pages (`chrome://`, `edge://`), extension stores, cross-origin sandboxed iframes, closed Shadow DOM editors, canvas-based editors, and sensitive/password inputs.

## Load Unpacked (Local Testing Only)

1. Open `chrome://extensions` or `edge://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extensions/cellar-relay/`.
4. Do not publish to browser stores without explicit Cellar Studio approval.
