/**
 * Cellar Relay — Interactive Network Simulator
 *
 * Clearly labeled simulation layer for demonstrating offline queuing,
 * slow networks, intermittent drops, server failures, request timeouts,
 * and duplicate idempotency key handling without faking server receipts.
 */

export const SIMULATION_PRESETS = Object.freeze({
  normal: {
    id: 'normal',
    label: 'Normal connection',
    networkState: 'online',
    description: 'Requests reach the live API endpoint normally.',
  },
  slow: {
    id: 'slow',
    label: 'Slow connection (1.6s)',
    networkState: 'slow',
    description: 'Adds 1,600ms delay before sending to the real API.',
    delayMs: 1600,
  },
  intermittent: {
    id: 'intermittent',
    label: 'Intermittent connection',
    networkState: 'unstable',
    description: 'Drops every other attempt (HTTP 503) to demonstrate safe backoff retries.',
  },
  offline: {
    id: 'offline',
    label: 'Complete offline mode',
    networkState: 'offline',
    description: 'Blocks outgoing traffic and preserves submissions in the IndexedDB queue.',
  },
  highLatency: {
    id: 'highLatency',
    label: 'High latency (3.5s)',
    networkState: 'slow',
    description: 'Adds 3,500ms latency to simulate congested mobile networks.',
    delayMs: 3500,
  },
  serverFailure: {
    id: 'serverFailure',
    label: 'Temporary server failure (503)',
    networkState: 'unstable',
    description: 'Simulates a transient 503 response with Retry-After: 3.',
  },
  timeout: {
    id: 'timeout',
    label: 'Request timeout',
    networkState: 'unstable',
    description: 'Simulates a timeout after leaving the browser so status becomes STATUS_UNKNOWN.',
  },
  duplicate: {
    id: 'duplicate',
    label: 'Duplicate submission attempt',
    networkState: 'online',
    description: 'Sends the exact same idempotency key twice to prove replay safety.',
  },
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class NetworkSimulator {
  constructor({ onLog = null, networkMonitor = null } = {}) {
    this.preset = 'normal';
    this.attemptCounter = 0;
    this.onLog = onLog;
    this.networkMonitor = networkMonitor;
    this.logs = [];
    this.localReceipts = new Map();
  }

  log(level, message, details = null) {
    const entry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      preset: this.preset,
      simulated: this.preset !== 'normal',
      level,
      message,
      details,
    };
    this.logs.unshift(entry);
    if (this.logs.length > 80) this.logs.length = 80;
    if (this.onLog) this.onLog(entry);
    return entry;
  }

  setPreset(presetId) {
    if (!Object.prototype.hasOwnProperty.call(SIMULATION_PRESETS, presetId)) {
      throw new Error(`Unknown simulation preset: ${presetId}`);
    }
    this.preset = presetId;
    this.attemptCounter = 0;
    const def = SIMULATION_PRESETS[presetId];
    if (this.networkMonitor) {
      this.networkMonitor.setSimulatedState(presetId === 'normal' ? null : def.networkState);
    }
    this.log('info', `Simulation preset changed to: ${def.label}`);
    return def;
  }

  getPreset() {
    return SIMULATION_PRESETS[this.preset];
  }

  createInterceptor() {
    return async ({ headers, body, defaultFetch }) => {
      const preset = this.preset;
      const opId = headers['X-Relay-Operation-Id'];
      const key = headers['Idempotency-Key'];
      this.attemptCounter++;

      if (preset === 'offline') {
        this.log('warn', `[SIMULATED] Blocked outbound request for ${opId} (offline mode). Saved locally in queue.`);
        return {
          ok: false,
          status: 0,
          simulated: true,
          simulatedOffline: true,
          reason: 'Simulated offline mode: submission preserved safely in local queue.',
        };
      }

      if (preset === 'slow' || preset === 'highLatency') {
        const delayMs = SIMULATION_PRESETS[preset].delayMs;
        this.log('info', `[SIMULATED] Delaying ${opId} by ${delayMs}ms (${SIMULATION_PRESETS[preset].label}).`);
        await sleep(delayMs);
        const res = await defaultFetch();
        this.log(res.ok ? 'success' : 'warn', `[SIMULATED ${delayMs}ms] Request finished with HTTP ${res.status || 'network-error'}.`);
        return { ...res, simulated: true };
      }

      if (preset === 'intermittent') {
        if (this.attemptCounter % 2 === 1) {
          this.log('warn', `[SIMULATED] Dropped attempt #${this.attemptCounter} for ${opId} with transient HTTP 503.`);
          return {
            ok: false,
            status: 503,
            simulated: true,
            retryAfter: '2',
            data: { error: 'Simulated intermittent network failure (HTTP 503).' },
          };
        }
        this.log('info', `[SIMULATED] Attempt #${this.attemptCounter} succeeded in passing through to API.`);
        const res = await defaultFetch();
        return { ...res, simulated: true };
      }

      if (preset === 'serverFailure') {
        this.log('error', `[SIMULATED] Returning HTTP 503 with Retry-After: 3 for ${opId}.`);
        return {
          ok: false,
          status: 503,
          simulated: true,
          retryAfter: '3',
          data: { error: 'Simulated temporary server outage (HTTP 503).' },
        };
      }

      if (preset === 'timeout') {
        this.log('warn', `[SIMULATED] Request ${opId} timed out after dispatch. Marking STATUS_UNKNOWN.`);
        await sleep(500);
        return {
          ok: false,
          status: 0,
          simulated: true,
          timedOut: true,
          error: Object.assign(new Error('Simulated timeout'), { name: 'AbortError' }),
        };
      }

      if (preset === 'duplicate') {
        this.log('info', `[SIMULATED] Sending ${opId} with Idempotency-Key ${key} (duplicate-safe test).`);
        const first = await defaultFetch();
        if (first.ok) {
          this.log('info', `First call returned HTTP ${first.status}. Replaying identical key immediately...`);
          const replay = await defaultFetch();
          this.log(
            replay.data?.idempotentReplay ? 'success' : 'warn',
            replay.data?.idempotentReplay
              ? `Replay returned HTTP ${replay.status} with idempotentReplay: true (zero duplicate records).`
              : `Replay returned HTTP ${replay.status} (check persistence mode).`
          );
          return { ...replay, simulated: false };
        }
        return first;
      }

      // Normal mode: send straight to the real endpoint
      this.log('info', `Sending ${opId} (key: ${key}) to live endpoint...`);
      const res = await defaultFetch();
      if (res.ok) {
        const persistence = res.data?.persistence || 'unknown';
        this.log('success', `Accepted (HTTP ${res.status}, persistence: ${persistence}${res.data?.idempotentReplay ? ', idempotent replay' : ''}).`);
      } else {
        this.log('warn', `Endpoint returned HTTP ${res.status || 'network-error'}. ${res.data?.error || ''}`);
      }
      return res;
    };
  }
}
