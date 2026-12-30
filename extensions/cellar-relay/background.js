// Minimal MV3 background service worker. Does NOT monitor tabs automatically.
chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(['enabledOrigins', 'drafts']);
  if (!existing.enabledOrigins) {
    await chrome.storage.local.set({ enabledOrigins: {} });
  }
  if (!existing.drafts) {
    await chrome.storage.local.set({ drafts: {} });
  }
});
