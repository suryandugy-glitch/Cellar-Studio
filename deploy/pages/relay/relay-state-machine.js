/**
 * Cellar Relay — Explicit Submission State Machine
 *
 * All queue transitions must pass through this module so persisted state
 * stays consistent across refreshes, retries, crashes, and multiple tabs.
 */

export const SUBMISSION_STATES = Object.freeze({
  DRAFT: 'DRAFT',
  QUEUED: 'QUEUED',
  SENDING: 'SENDING',
  DELIVERED: 'DELIVERED',
  RETRY_WAIT: 'RETRY_WAIT',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  STATUS_UNKNOWN: 'STATUS_UNKNOWN',
});

export const TERMINAL_STATES = Object.freeze(new Set([
  SUBMISSION_STATES.DELIVERED,
  SUBMISSION_STATES.CANCELLED,
]));

export const ACTIVE_STATES = Object.freeze(new Set([
  SUBMISSION_STATES.QUEUED,
  SUBMISSION_STATES.SENDING,
  SUBMISSION_STATES.RETRY_WAIT,
  SUBMISSION_STATES.STATUS_UNKNOWN,
]));

export const STATE_TRANSITIONS = Object.freeze({
  [SUBMISSION_STATES.DRAFT]: Object.freeze([
    SUBMISSION_STATES.QUEUED,
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.QUEUED]: Object.freeze([
    SUBMISSION_STATES.SENDING,
    SUBMISSION_STATES.RETRY_WAIT,
    SUBMISSION_STATES.FAILED,
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.SENDING]: Object.freeze([
    SUBMISSION_STATES.DELIVERED,
    SUBMISSION_STATES.RETRY_WAIT,
    SUBMISSION_STATES.FAILED,
    SUBMISSION_STATES.STATUS_UNKNOWN,
    SUBMISSION_STATES.QUEUED, // Only during crash/refresh recovery before confirmation
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.RETRY_WAIT]: Object.freeze([
    SUBMISSION_STATES.QUEUED,
    SUBMISSION_STATES.SENDING,
    SUBMISSION_STATES.FAILED,
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.STATUS_UNKNOWN]: Object.freeze([
    SUBMISSION_STATES.DELIVERED,
    SUBMISSION_STATES.QUEUED, // Only after explicit status verification or user action
    SUBMISSION_STATES.SENDING,
    SUBMISSION_STATES.FAILED,
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.FAILED]: Object.freeze([
    SUBMISSION_STATES.QUEUED, // Manual retry or edited resubmission
    SUBMISSION_STATES.CANCELLED,
  ]),
  [SUBMISSION_STATES.DELIVERED]: Object.freeze([]),
  [SUBMISSION_STATES.CANCELLED]: Object.freeze([]),
});

export const STATE_META = Object.freeze({
  [SUBMISSION_STATES.DRAFT]: { label: 'Draft', tone: 'neutral', description: 'Saved locally, not yet submitted.' },
  [SUBMISSION_STATES.QUEUED]: { label: 'Queued', tone: 'info', description: 'Waiting to be sent safely.' },
  [SUBMISSION_STATES.SENDING]: { label: 'Sending', tone: 'info', description: 'Transmission in progress.' },
  [SUBMISSION_STATES.DELIVERED]: { label: 'Delivered', tone: 'success', description: 'Confirmed by server receipt.' },
  [SUBMISSION_STATES.RETRY_WAIT]: { label: 'Retry wait', tone: 'warning', description: 'Waiting for backoff window or reconnection.' },
  [SUBMISSION_STATES.FAILED]: { label: 'Failed', tone: 'danger', description: 'Requires user review or manual retry.' },
  [SUBMISSION_STATES.CANCELLED]: { label: 'Cancelled', tone: 'muted', description: 'Cancelled by user before delivery.' },
  [SUBMISSION_STATES.STATUS_UNKNOWN]: { label: 'Status unknown', tone: 'warning', description: 'Request timed out after leaving device; verify before resending.' },
});

export function isValidState(state) {
  return Object.prototype.hasOwnProperty.call(STATE_TRANSITIONS, state);
}

export function canTransition(fromState, toState) {
  if (!isValidState(fromState) || !isValidState(toState)) return false;
  return STATE_TRANSITIONS[fromState].includes(toState);
}

export function assertTransition(fromState, toState, context = '') {
  if (!canTransition(fromState, toState)) {
    const suffix = context ? ` (${context})` : '';
    throw new Error(`Invalid submission state transition: ${fromState} -> ${toState}${suffix}`);
  }
  return toState;
}

export function transitionSubmission(record, toState, patch = {}) {
  const fromState = record.status;
  assertTransition(fromState, toState, record.operationId || record.id);
  const now = new Date().toISOString();
  const transitions = Array.isArray(record.transitions) ? record.transitions : [];
  return {
    ...record,
    ...patch,
    status: toState,
    updatedAt: now,
    transitions: [
      ...transitions.slice(-24),
      { from: fromState, to: toState, at: now, reason: patch.lastError || patch.reason || '' },
    ],
  };
}
