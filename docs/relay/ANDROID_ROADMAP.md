# Cellar Relay — Android IME Keyboard Feasibility & Roadmap (Future Phase)

Status: **Planned / Research only — not implemented in this MVP.**

## Goal

Explore an optional companion Android application offering a custom `InputMethodService` (IME) keyboard built strictly with supported Android OS APIs for users in unstable connectivity environments.

## Potential Features

- Opt-in draft capture toggle visible directly on the keyboard toolbar.
- Local offline recovery history stored in app-private storage (Room / SQLite).
- Manual copy / paste / restore workflow initiated only by the user.
- Explicit per-app exclusion list and privacy dashboard.
- Multilingual typing support without cloud keystroke logging.

## Hard Privacy & Security Guardrails

- **Never** capture fields flagged with `TYPE_TEXT_VARIATION_PASSWORD`, `TYPE_TEXT_VARIATION_VISIBLE_PASSWORD`, `TYPE_TEXT_VARIATION_WEB_PASSWORD`, `TYPE_NUMBER_VARIATION_PASSWORD`, or `IME_FLAG_NO_PERSONALIZED_LEARNING`.
- Disable capture automatically in banking, password manager, and authenticator apps where detectable.
- Zero network permissions for keyboard keystroke data; local-only by default.
- Require explicit user consent during onboarding before storing any recovery text.

## Operating System Restrictions

- Android forbids keyboards from reading arbitrary application submission state or triggering retries inside third-party apps.
- Individual apps may disable custom IMEs or enforce `FLAG_SECURE` / `IME_FLAG_NO_PERSONALIZED_LEARNING`.
- Therefore, an Android keyboard **cannot** guarantee universal cross-app submission recovery or exactly-once delivery.
