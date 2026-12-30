/**
 * Cellar Relay — Safe Retry Engine
 *
 * Implements exponential backoff with jitter, Retry-After parsing,
 * transient vs permanent error classification, and timeout semantics
 * (timeouts transition to STATUS_UNKNOWN rather than blind resend).
 */

export const DEFAULT_RETRY_CONFIG = Object.freeze({
  maxRetries: 5,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  timeoutMs: 10000,
  jitter: true,
});

// Only transient HTTP status codes may be retried automatically.
// Auth (401/403), validation (400/422), not found (404), and conflicts (409)
// require explicit user intervention.
export const RETRYABLE_HTTP_STATUSES = Object.freeze(new Set([408, 425, 429, 500, 502, 503, 504]));
export const PERMANENT_HTTP_STATUSES = Object.freeze(new Set([400, 401, 403, 404, 405, 409, 410, 413, 415, 422]));

export function parseRetryAfterMs(headerValue, now = Date.now()) {
  if (!headerValue) return null;
  const raw = String(headerValue).trim();
  if (/^-\d+(\.\d+)?$/.test(raw)) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, 300000) : null;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - now), 300000);
  }
  return null;
}

export function calculateBackoffMs(attempt, config = {}, retryAfterMs = null, rng = Math.random) {
  const { baseDelayMs, maxDelayMs, jitter } = { ...DEFAULT_RETRY_CONFIG, ...config };
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  const exponential = Math.min(maxDelayMs, baseDelayMs * (2 ** safeAttempt));
  let delay = exponential;
  if (jitter) {
    // Equal jitter: guarantees at least 50% of the backoff window to avoid thundering herds.
    const half = exponential / 2;
    delay = Math.round(half + rng() * half);
  }
  if (retryAfterMs !== null && Number.isFinite(retryAfterMs) && retryAfterMs > delay) {
    return Math.round(Math.min(retryAfterMs, 300000));
  }
  return Math.round(delay);
}

export function classifyOutcome({ status = null, error = null, timedOut = false, networkError = false, safeToRetry = true } = {}) {
  if (timedOut || error?.name === 'AbortError' || error?.code === 'RELAY_TIMEOUT') {
    return {
      kind: 'unknown',
      retryable: false,
      autoRetry: false,
      reason: 'Request timed out after leaving the device. Status is unknown until verified with the server.',
    };
  }
  if (networkError || status === null || status === 0) {
    return {
      kind: 'transient',
      retryable: true,
      autoRetry: Boolean(safeToRetry),
      reason: safeToRetry
        ? 'Network error before confirmation. Eligible for safe retry.'
        : 'Network error. Automatic retry disabled for this destination; please review and resubmit.',
    };
  }
  if (status >= 200 && status < 300) {
    return { kind: 'delivered', retryable: false, autoRetry: false, reason: 'Accepted by server.' };
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      retryable: false,
      autoRetry: false,
      reason: `Authentication or permission required (HTTP ${status}). Expired credentials are never replayed automatically.`,
    };
  }
  if (status === 409) {
    return {
      kind: 'conflict',
      retryable: false,
      autoRetry: false,
      reason: 'Idempotency conflict (HTTP 409): the same key was sent with a different payload or is still in progress.',
    };
  }
  if (status === 400 || status === 422) {
    return {
      kind: 'validation',
      retryable: false,
      autoRetry: false,
      reason: `Validation error (HTTP ${status}). Please review the form fields before retrying.`,
    };
  }
  if (RETRYABLE_HTTP_STATUSES.has(status)) {
    return {
      kind: 'transient',
      retryable: true,
      autoRetry: Boolean(safeToRetry),
      reason: status === 429
        ? 'Server rate limit reached (HTTP 429). Respecting backoff / Retry-After.'
        : `Temporary server failure (HTTP ${status}).`,
    };
  }
  if (PERMANENT_HTTP_STATUSES.has(status) || (status >= 400 && status < 500)) {
    return {
      kind: 'permanent',
      retryable: false,
      autoRetry: false,
      reason: `Permanent client error (HTTP ${status}). Automatic retry skipped.`,
    };
  }
  return {
    kind: 'transient',
    retryable: true,
    autoRetry: Boolean(safeToRetry),
    reason: `Unexpected server status (HTTP ${status}).`,
  };
}

export class RetryEngine {
  constructor(config = {}) {
    this.config = { ...DEFAULT_RETRY_CONFIG, ...config };
  }

  updateConfig(partial = {}) {
    this.config = { ...this.config, ...partial };
  }

  nextDecision(attemptCount, outcome, retryAfterHeader = null, rng = Math.random) {
    const classification = classifyOutcome(outcome);
    if (classification.kind === 'delivered') {
      return { action: 'deliver', classification, delayMs: 0 };
    }
    if (classification.kind === 'unknown') {
      return { action: 'mark_unknown', classification, delayMs: 0 };
    }
    if (!classification.retryable || !classification.autoRetry) {
      return { action: 'fail', classification, delayMs: 0 };
    }
    if (attemptCount >= this.config.maxRetries) {
      return {
        action: 'fail',
        classification: {
          ...classification,
          reason: `Maximum retry limit reached (${this.config.maxRetries}). ${classification.reason}`,
        },
        delayMs: 0,
      };
    }
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    const delayMs = calculateBackoffMs(attemptCount, this.config, retryAfterMs, rng);
    return {
      action: 'retry_wait',
      classification,
      delayMs,
      nextRetryAt: new Date(Date.now() + delayMs).toISOString(),
    };
  }
}
