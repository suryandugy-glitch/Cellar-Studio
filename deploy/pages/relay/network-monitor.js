/**
 * Cellar Relay — Real Network Health Monitor
 *
 * Combines browser online/offline events with controlled, timeout-bounded
 * probes to /api/relay/health, latency tracking, failure-rate analysis,
 * recent history, and adaptive polling intervals to protect battery life.
 */

export const NETWORK_STATES = Object.freeze({
  ONLINE: 'online',
  SLOW: 'slow',
  UNSTABLE: 'unstable',
  RECONNECTING: 'reconnecting',
  OFFLINE: 'offline',
});

export const NETWORK_LABELS = Object.freeze({
  [NETWORK_STATES.ONLINE]: { label: 'Connected', color: 'green' },
  [NETWORK_STATES.SLOW]: { label: 'Slow', color: 'yellow' },
  [NETWORK_STATES.UNSTABLE]: { label: 'Unstable', color: 'yellow' },
  [NETWORK_STATES.RECONNECTING]: { label: 'Reconnecting', color: 'blue' },
  [NETWORK_STATES.OFFLINE]: { label: 'Offline', color: 'red' },
});

export const DEFAULT_MONITOR_OPTIONS = Object.freeze({
  probeUrl: '/api/relay/health',
  probeIntervalMs: 30000,
  badNetworkProbeIntervalMs: 60000,
  probeTimeoutMs: 4500,
  slowLatencyMs: 900,
  maxHistory: 30,
  enableBackgroundProbes: true,
  keepAliveInBackground: false,
});

export class NetworkMonitor {
  constructor(options = {}) {
    this.options = { ...DEFAULT_MONITOR_OPTIONS, ...options };
    this.fetchImpl = options.fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    this.state = typeof globalThis.navigator?.onLine === 'boolean' && !globalThis.navigator.onLine
      ? NETWORK_STATES.OFFLINE
      : NETWORK_STATES.ONLINE;
    this.lastLatencyMs = null;
    this.lastCheckedAt = null;
    this.lastPersistence = 'unknown';
    this.history = [];
    this.listeners = new Set();
    this.timerId = null;
    this.probing = false;
    this._activeProbePromise = null;
    this.started = false;
    this.badNetworkMode = false;
    this.simulatedState = null;

    this._onOnline = () => this._handleBrowserOnline();
    this._onOffline = () => this._handleBrowserOffline();
    this._onVisibility = () => this._handleVisibility();
  }

  onChange(listener) {
    this.listeners.add(listener);
    try { listener(this.getSnapshot()); } catch { /* ignore */ }
    return () => this.listeners.delete(listener);
  }

  _emit(reason = 'update') {
    const snapshot = this.getSnapshot();
    snapshot.reason = reason;
    for (const listener of this.listeners) {
      try { listener(snapshot); } catch { /* ignore */ }
    }
  }

  getSnapshot() {
    const effectiveState = this.simulatedState || this.state;
    const meta = NETWORK_LABELS[effectiveState] || NETWORK_LABELS[NETWORK_STATES.ONLINE];
    const recent = this.history.slice(-20);
    const okProbes = recent.filter(r => r.ok);
    const latencies = okProbes.map(r => r.latencyMs).filter(n => typeof n === 'number' && n > 0);
    const stats = {
      sampleCount: recent.length,
      successRate: recent.length ? Math.round((okProbes.length / recent.length) * 100) : null,
      avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
      minLatencyMs: latencies.length ? Math.min(...latencies) : null,
      maxLatencyMs: latencies.length ? Math.max(...latencies) : null,
    };
    const conn = globalThis.navigator?.connection || globalThis.navigator?.mozConnection || globalThis.navigator?.webkitConnection;
    const connectionInfo = conn ? {
      effectiveType: conn.effectiveType || null,
      downlinkMbps: typeof conn.downlink === 'number' ? conn.downlink : null,
      rttMs: typeof conn.rtt === 'number' ? conn.rtt : null,
      saveData: Boolean(conn.saveData),
    } : null;

    return {
      status: effectiveState,
      realStatus: this.state,
      label: meta.label,
      color: meta.color,
      simulated: Boolean(this.simulatedState),
      latencyMs: this.lastLatencyMs,
      lastCheckedAt: this.lastCheckedAt,
      persistence: this.lastPersistence,
      online: effectiveState !== NETWORK_STATES.OFFLINE,
      browserOnline: typeof globalThis.navigator?.onLine === 'boolean' ? globalThis.navigator.onLine : true,
      connectionInfo,
      stats,
      history: this.history.slice(-16),
    };
  }

  setBadNetworkMode(enabled) {
    this.badNetworkMode = Boolean(enabled);
    if (this.started) this._scheduleNextProbe();
  }

  setSimulatedState(stateOrNull) {
    this.simulatedState = stateOrNull && Object.values(NETWORK_STATES).includes(stateOrNull)
      ? stateOrNull
      : null;
    this._emit(this.simulatedState ? 'simulation-changed' : 'simulation-cleared');
  }

  start({ immediateProbe = true } = {}) {
    if (this.started) return;
    this.started = true;
    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('online', this._onOnline);
      globalThis.window.addEventListener('offline', this._onOffline);
    }
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', this._onVisibility);
    }
    if (immediateProbe) {
      this.probe('startup').catch(() => { });
    }
    this._scheduleNextProbe();
  }

  stop() {
    this.started = false;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('online', this._onOnline);
      globalThis.window.removeEventListener('offline', this._onOffline);
    }
    if (typeof globalThis.document?.removeEventListener === 'function') {
      globalThis.document.removeEventListener('visibilitychange', this._onVisibility);
    }
  }

  _scheduleNextProbe() {
    if (this.timerId) clearTimeout(this.timerId);
    if (!this.started || !this.options.enableBackgroundProbes) return;
    const isHidden = globalThis.document?.visibilityState === 'hidden';
    if (isHidden && !this.options.keepAliveInBackground) return;
    const base = (this.badNetworkMode || isHidden)
      ? this.options.badNetworkProbeIntervalMs
      : this.options.probeIntervalMs;
    const interval = this.state === NETWORK_STATES.OFFLINE || this.state === NETWORK_STATES.RECONNECTING
      ? Math.min(base, 12000)
      : base;
    this.timerId = setTimeout(() => {
      this.probe('scheduled').finally(() => this._scheduleNextProbe());
    }, interval);
  }

  _handleVisibility() {
    if (!this.started) return;
    if (globalThis.document?.visibilityState === 'visible') {
      this.probe('visibility').finally(() => this._scheduleNextProbe());
    } else if (this.options.keepAliveInBackground) {
      this._scheduleNextProbe();
    } else if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  _handleBrowserOffline() {
    this._recordProbe({ ok: false, latencyMs: null, source: 'browser-offline', note: 'Browser reported offline' });
    this._setState(NETWORK_STATES.OFFLINE, 'browser-offline');
    this._scheduleNextProbe();
  }

  async _handleBrowserOnline() {
    this._setState(NETWORK_STATES.RECONNECTING, 'browser-online');
    await this.probe('reconnecting');
    this._scheduleNextProbe();
  }

  _setState(nextState, reason) {
    const changed = this.state !== nextState;
    this.state = nextState;
    if (changed) this._emit(reason);
    else this._emit('probe');
  }

  _recordProbe(entry) {
    this.history.push({
      at: new Date().toISOString(),
      ...entry,
    });
    if (this.history.length > this.options.maxHistory) {
      this.history.splice(0, this.history.length - this.options.maxHistory);
    }
  }

  _computeStateFromHistory(latestOk, latencyMs) {
    if (typeof globalThis.navigator?.onLine === 'boolean' && !globalThis.navigator.onLine) {
      return NETWORK_STATES.OFFLINE;
    }
    const recent = this.history.slice(-4);
    const failures = recent.filter(r => !r.ok).length;
    if (!latestOk) {
      if (recent.length >= 2 && failures === 1) return NETWORK_STATES.UNSTABLE;
      return NETWORK_STATES.OFFLINE;
    }
    if (failures >= 1 && recent.length >= 2) {
      return NETWORK_STATES.UNSTABLE;
    }
    if (latencyMs !== null && latencyMs >= this.options.slowLatencyMs) {
      return NETWORK_STATES.SLOW;
    }
    return NETWORK_STATES.ONLINE;
  }

  async probe(source = 'manual') {
    if (this._activeProbePromise) return this._activeProbePromise;
    if (!this.fetchImpl) return this.getSnapshot();
    if (typeof globalThis.navigator?.onLine === 'boolean' && !globalThis.navigator.onLine) {
      this._recordProbe({ ok: false, latencyMs: null, source, note: 'navigator.onLine is false' });
      this._setState(NETWORK_STATES.OFFLINE, source);
      return this.getSnapshot();
    }

    this.probing = true;
    this._activeProbePromise = this._runProbe(source).finally(() => {
      this.probing = false;
      this._activeProbePromise = null;
    });
    return this._activeProbePromise;
  }

  async _runProbe(source) {
    const prevState = this.state;
    const startedAt = typeof performance?.now === 'function' ? performance.now() : Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.options.probeTimeoutMs);

    try {
      const separator = this.options.probeUrl.includes('?') ? '&' : '?';
      const response = await this.fetchImpl(`${this.options.probeUrl}${separator}t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const finishedAt = typeof performance?.now === 'function' ? performance.now() : Date.now();
      const latencyMs = Math.max(1, Math.round(finishedAt - startedAt));
      this.lastLatencyMs = latencyMs;
      this.lastCheckedAt = new Date().toISOString();

      if (response.ok) {
        try {
          const data = await response.json();
          if (data?.persistence) this.lastPersistence = data.persistence;
        } catch {
          this.lastPersistence = 'unavailable';
        }
        this._recordProbe({ ok: true, status: response.status, latencyMs, source });
        const nextState = this._computeStateFromHistory(true, latencyMs);
        this._setState(nextState, prevState === NETWORK_STATES.OFFLINE && nextState === NETWORK_STATES.ONLINE ? 'recovered' : source);
      } else {
        this._recordProbe({ ok: false, status: response.status, latencyMs, source, note: `HTTP ${response.status}` });
        const nextState = response.status === 404 ? NETWORK_STATES.ONLINE : NETWORK_STATES.UNSTABLE;
        if (response.status === 404) this.lastPersistence = 'unavailable';
        this._setState(nextState, source);
      }
    } catch (error) {
      const finishedAt = typeof performance?.now === 'function' ? performance.now() : Date.now();
      const timedOut = error?.name === 'AbortError';
      this.lastLatencyMs = timedOut ? this.options.probeTimeoutMs : null;
      this.lastCheckedAt = new Date().toISOString();
      this._recordProbe({
        ok: false,
        latencyMs: this.lastLatencyMs,
        source,
        note: timedOut ? 'Probe timed out' : 'Probe failed',
      });
      this._setState(this._computeStateFromHistory(false, this.lastLatencyMs), timedOut ? 'probe-timeout' : 'probe-error');
    } finally {
      clearTimeout(timeoutId);
    }

    return this.getSnapshot();
  }
}
