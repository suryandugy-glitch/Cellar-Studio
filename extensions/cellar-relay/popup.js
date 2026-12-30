const originEl = document.getElementById('origin');
const toggleBtn = document.getElementById('toggle-site');
const draftInfo = document.getElementById('draft-info');
const restoreBtn = document.getElementById('restore-btn');
const deleteBtn = document.getElementById('delete-btn');
const statusEl = document.getElementById('status');

let activeTab = null;
let currentOrigin = null;

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  if (!tab?.url || !/^https?:/.test(tab.url)) {
    originEl.textContent = 'Unsupported page';
    toggleBtn.disabled = true;
    statusEl.textContent = 'Cellar Relay only operates on regular http/https pages when opted in.';
    return;
  }
  currentOrigin = new URL(tab.url).origin;
  originEl.textContent = currentOrigin;

  const { enabledOrigins = {}, drafts = {} } = await chrome.storage.local.get(['enabledOrigins', 'drafts']);
  const enabled = Boolean(enabledOrigins[currentOrigin]);
  toggleBtn.textContent = enabled ? 'Disable for this site' : 'Enable for this site';

  const draft = drafts[currentOrigin];
  if (draft) {
    const count = Object.keys(draft.fields || {}).length;
    draftInfo.textContent = `${count} field(s) saved at ${new Date(draft.updatedAt).toLocaleTimeString()}`;
    restoreBtn.disabled = false;
    deleteBtn.disabled = false;
  } else {
    draftInfo.textContent = 'No saved draft for this site';
    restoreBtn.disabled = true;
    deleteBtn.disabled = true;
  }
}

toggleBtn.addEventListener('click', async () => {
  if (!currentOrigin || !activeTab) return;
  const { enabledOrigins = {} } = await chrome.storage.local.get(['enabledOrigins']);
  const next = !enabledOrigins[currentOrigin];
  enabledOrigins[currentOrigin] = next;
  await chrome.storage.local.set({ enabledOrigins });
  if (next) {
    await chrome.scripting.executeScript({ target: { tabId: activeTab.id }, files: ['content.js'] });
    statusEl.textContent = 'Enabled on this tab. Eligible text fields auto-save locally.';
  } else {
    statusEl.textContent = 'Disabled for this site. Reload the tab to detach listeners.';
  }
  refresh();
});

restoreBtn.addEventListener('click', async () => {
  if (!activeTab) return;
  await chrome.scripting.executeScript({ target: { tabId: activeTab.id }, files: ['content.js'] });
  chrome.tabs.sendMessage(activeTab.id, { type: 'RELAY_RESTORE_ORIGIN' }, response => {
    statusEl.textContent = response?.restored
      ? `Restored ${response.restored} field(s).`
      : 'No matching fields found on this page.';
  });
});

deleteBtn.addEventListener('click', async () => {
  if (!currentOrigin) return;
  const { drafts = {} } = await chrome.storage.local.get(['drafts']);
  delete drafts[currentOrigin];
  await chrome.storage.local.set({ drafts });
  statusEl.textContent = 'Site draft deleted.';
  refresh();
});

refresh();
