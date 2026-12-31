/**
 * Cellar Relay — Background Sync & App Install Manager
 *
 * Zero-dependency helper for:
 * - Capturing the native `beforeinstallprompt` event on Android & PC (Chrome/Edge/Brave)
 * - Registering Service Worker Background Sync (`cellar-relay-flush`)
 * - Registering Periodic Background Sync (`cellar-relay-bg-sync`) when supported
 * - Requesting opt-in background notifications (off by default)
 * - Reporting honest platform capabilities with zero hidden telemetry
 */

export const SYNC_TAG = 'cellar-relay-flush';
export const PERIODIC_SYNC_TAG = 'cellar-relay-bg-sync';

export class BackgroundManager {
  constructor() {
    this._deferredInstallPrompt = null;
    this._listeners = new Set();
    this._installed = this._detectStandalone();
    this._boundBeforeInstall = event => {
      event.preventDefault();
      this._deferredInstallPrompt = event;
      this._emit('install-available');
    };
    this._boundAppInstalled = () => {
      this._deferredInstallPrompt = null;
      this._installed = true;
      this._emit('app-installed');
    };

    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('beforeinstallprompt', this._boundBeforeInstall);
      globalThis.window.addEventListener('appinstalled', this._boundAppInstalled);
    }
  }

  _detectStandalone() {
    try {
      return Boolean(
        globalThis.window?.matchMedia?.('(display-mode: standalone)').matches ||
        globalThis.navigator?.standalone === true
      );
    } catch {
      return false;
    }
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(reason) {
    const status = this.getCapabilities();
    status.reason = reason;
    for (const fn of this._listeners) {
      try { fn(status); } catch { /* ignore */ }
    }
  }

  getCapabilities() {
    const hasSW = typeof globalThis.navigator?.serviceWorker !== 'undefined';
    const hasSync = typeof globalThis.ServiceWorkerRegistration !== 'undefined' &&
      'sync' in globalThis.ServiceWorkerRegistration.prototype;
    const hasPeriodicSync = typeof globalThis.ServiceWorkerRegistration !== 'undefined' &&
      'periodicSync' in globalThis.ServiceWorkerRegistration.prototype;
    const notificationPermission = typeof globalThis.Notification !== 'undefined'
      ? globalThis.Notification.permission
      : 'unsupported';

    return {
      serviceWorker: hasSW,
      backgroundSync: hasSync,
      periodicSync: hasPeriodicSync,
      notificationPermission,
      canInstall: Boolean(this._deferredInstallPrompt),
      isInstalled: this._installed || this._detectStandalone(),
    };
  }

  async promptInstall() {
    if (!this._deferredInstallPrompt) {
      return { outcome: 'unavailable', isInstalled: this._detectStandalone() };
    }
    const promptEvent = this._deferredInstallPrompt;
    this._deferredInstallPrompt = null;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice.catch(() => ({ outcome: 'dismissed' }));
    if (choice.outcome === 'accepted') this._installed = true;
    this._emit('install-prompt-finished');
    return { outcome: choice.outcome, isInstalled: this._installed };
  }

  async _getRegistration() {
    if (typeof globalThis.navigator?.serviceWorker?.ready === 'undefined') return null;
    try {
      return await Promise.race([
        globalThis.navigator.serviceWorker.ready,
        new Promise(resolve => setTimeout(() => resolve(null), 2000)),
      ]);
    } catch {
      return null;
    }
  }

  async registerOneOffSync() {
    const reg = await this._getRegistration();
    if (!reg || !('sync' in reg)) return false;
    try {
      await reg.sync.register(SYNC_TAG);
      return true;
    } catch {
      return false;
    }
  }

  async registerPeriodicSync(minIntervalMs = 15 * 60 * 1000) {
    const reg = await this._getRegistration();
    if (!reg || !('periodicSync' in reg)) return { registered: false, reason: 'unsupported' };
    try {
      await reg.periodicSync.register(PERIODIC_SYNC_TAG, { minInterval: minIntervalMs });
      return { registered: true };
    } catch (error) {
      return { registered: false, reason: error?.message || 'permission-denied' };
    }
  }

  async unregisterPeriodicSync() {
    const reg = await this._getRegistration();
    if (!reg || !('periodicSync' in reg)) return false;
    try {
      await reg.periodicSync.unregister(PERIODIC_SYNC_TAG);
      return true;
    } catch {
      return false;
    }
  }

  async requestNotificationPermission() {
    if (typeof globalThis.Notification?.requestPermission !== 'function') return 'unsupported';
    try {
      const perm = await globalThis.Notification.requestPermission();
      this._emit('notification-permission');
      return perm;
    } catch {
      return 'denied';
    }
  }

  async triggerBackgroundFlush() {
    const controller = globalThis.navigator?.serviceWorker?.controller;
    if (!controller || typeof MessageChannel === 'undefined') {
      return { handledBySw: false, attempted: 0, delivered: 0 };
    }
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve({ handledBySw: false, attempted: 0, delivered: 0 }), 8000);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        resolve({ handledBySw: true, ...(event.data || {}) });
      };
      controller.postMessage({ type: 'RELAY_BG_FLUSH' }, [channel.port2]);
    });
  }

  destroy() {
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('beforeinstallprompt', this._boundBeforeInstall);
      globalThis.window.removeEventListener('appinstalled', this._boundAppInstalled);
    }
    this._listeners.clear();
  }
}

export default BackgroundManager;
