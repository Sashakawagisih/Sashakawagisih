// サービスワーカー：初期設定と、有効サイトへの inject.js の登録を管理する
importScripts('shared.js');
const G = self.PIIGuard;
const SCRIPT_ID = 'piiguard-main';

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(['fields', 'sites', 'maskEnabled']);
  const init = {};
  if (!Array.isArray(cur.fields)) init.fields = G.DEFAULT_FIELDS;
  if (!Array.isArray(cur.sites)) init.sites = [];
  if (typeof cur.maskEnabled !== 'boolean') init.maskEnabled = true;
  if (Object.keys(init).length) await chrome.storage.local.set(init);
  await syncRegistration();
});
chrome.runtime.onStartup.addListener(syncRegistration);

async function syncRegistration() {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  if (!sites.length) return;
  await chrome.scripting.registerContentScripts([{
    id: SCRIPT_ID,
    matches: sites.map((o) => o + '/*'),
    js: ['inject.js'],
    world: 'MAIN',
    runAt: 'document_start',
    allFrames: true,
    persistAcrossSessions: true
  }]);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === 'setSite') {
      const { sites = [] } = await chrome.storage.local.get('sites');
      const next = sites.filter((s) => s !== msg.origin);
      if (msg.enabled) next.push(msg.origin);
      await chrome.storage.local.set({ sites: next });
      await syncRegistration();
      if (msg.tabId != null) await chrome.tabs.reload(msg.tabId);
      sendResponse({ ok: true });
    } else if (msg.type === 'sync') {
      await syncRegistration();
      sendResponse({ ok: true });
    }
  })().catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
