// サービスワーカー
// - 個人情報の金庫（マスターパスワードで AES-GCM 暗号化）
// - ロック解除中の値は chrome.storage.session（メモリのみ・ブラウザを閉じると消える）にだけ置く
// - 送信前の承認ウィンドウ、送信履歴、有効サイトへの inject.js 登録
importScripts('shared.js');
const G = self.PIIGuard;
const SCRIPT_ID = 'piiguard-main';
const PBKDF2_ITER = 600000;
const APPROVAL_TIMEOUT_MS = 3 * 60 * 1000;
const LOG_MAX = 200;

// コンテンツスクリプトから session ストレージを読めないようにする（既定値だが明示）
chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// ---------------- 初期化 ----------------
chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(['fieldsMeta', 'sites', 'maskEnabled', 'confirmEach', 'log']);
  const init = {};
  if (!Array.isArray(cur.fieldsMeta)) init.fieldsMeta = G.DEFAULT_FIELDS.map((f) => ({ ...f, hasValue: false }));
  if (!Array.isArray(cur.sites)) init.sites = [];
  if (typeof cur.maskEnabled !== 'boolean') init.maskEnabled = true;
  if (typeof cur.confirmEach !== 'boolean') init.confirmEach = true;
  if (!Array.isArray(cur.log)) init.log = [];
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

// ---------------- 暗号化 ----------------
const te = new TextEncoder();
const td = new TextDecoder();
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveRaw(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, 256);
}
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function encryptJSON(raw, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(raw), te.encode(JSON.stringify(obj)));
  return { iv: toB64(iv), ct: toB64(ct) };
}
async function decryptJSON(raw, { iv, ct }) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await aesKey(raw), fromB64(ct));
  return JSON.parse(td.decode(pt));
}

async function getUnlocked() {
  const s = await chrome.storage.session.get(['keyB64', 'values']);
  return s.keyB64 ? s : null;
}
// コンテンツスクリプトに「状態が変わった」ことだけ知らせる（値は含めない）
const bumpState = () => chrome.storage.local.set({ stateRev: Date.now() });

async function setupVault(password, values) {
  const { vault } = await chrome.storage.local.get('vault');
  if (vault) throw new Error('すでにパスワードが設定されています');
  if (!password || password.length < 8) throw new Error('パスワードは8文字以上にしてください');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const raw = await deriveRaw(password, salt, PBKDF2_ITER);
  const enc = await encryptJSON(raw, values || {});
  await chrome.storage.local.set({ vault: { v: 1, salt: toB64(salt), iter: PBKDF2_ITER, ...enc } });
  await chrome.storage.session.set({ keyB64: toB64(raw), values: values || {} });
  await bumpState();
}

async function unlock(password) {
  const { vault } = await chrome.storage.local.get('vault');
  if (!vault) throw new Error('まだパスワードが設定されていません');
  const raw = await deriveRaw(password || '', fromB64(vault.salt), vault.iter);
  let values;
  try { values = await decryptJSON(raw, vault); } catch (_) { throw new Error('パスワードが違います'); }
  await chrome.storage.session.set({ keyB64: toB64(raw), values });
  await bumpState();
}

async function lock() {
  await chrome.storage.session.remove(['keyB64', 'values']);
  await bumpState();
}

async function changePassword(oldPw, newPw) {
  if (!newPw || newPw.length < 8) throw new Error('新しいパスワードは8文字以上にしてください');
  const { vault } = await chrome.storage.local.get('vault');
  const oldRaw = await deriveRaw(oldPw || '', fromB64(vault.salt), vault.iter);
  let values;
  try { values = await decryptJSON(oldRaw, vault); } catch (_) { throw new Error('今のパスワードが違います'); }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const raw = await deriveRaw(newPw, salt, PBKDF2_ITER);
  const enc = await encryptJSON(raw, values);
  await chrome.storage.local.set({ vault: { v: 1, salt: toB64(salt), iter: PBKDF2_ITER, ...enc } });
  await chrome.storage.session.set({ keyB64: toB64(raw), values });
  await bumpState();
}

// fields: [{id,key,alias,mask,value}]
async function saveFields(fields) {
  const u = await getUnlocked();
  if (!u) throw new Error('ロックされています');
  const meta = [];
  const values = {};
  for (const f of fields) {
    const id = f.id || ('f_' + crypto.randomUUID().slice(0, 8));
    meta.push({ id, key: f.key, alias: f.alias || '', mask: !!f.mask, hasValue: !!f.value });
    if (f.value) values[id] = f.value;
  }
  const { vault } = await chrome.storage.local.get('vault');
  const enc = await encryptJSON(fromB64(u.keyB64), values);
  await chrome.storage.local.set({ fieldsMeta: meta, vault: { ...vault, ...enc } });
  await chrome.storage.session.set({ values });
  await bumpState();
}

async function getFullFields() {
  const u = await getUnlocked();
  if (!u) return null;
  const { fieldsMeta = [] } = await chrome.storage.local.get('fieldsMeta');
  return fieldsMeta.map((f) => ({ ...f, value: u.values[f.id] || '' }));
}

// 旧バージョン（平文保存）からの移行
async function migrateLegacy(password) {
  const { fields } = await chrome.storage.local.get('fields');
  const legacy = Array.isArray(fields) ? fields : [];
  const values = {};
  const meta = legacy.map((f) => {
    const def = G.DEFAULT_FIELDS.find((d) => d.key === f.key);
    const id = def ? def.id : 'f_' + crypto.randomUUID().slice(0, 8);
    if (f.value) values[id] = f.value;
    return { id, key: f.key, alias: f.alias || '', mask: !!f.mask, hasValue: !!f.value };
  });
  await setupVault(password, values);
  if (meta.length) await chrome.storage.local.set({ fieldsMeta: meta });
  await chrome.storage.local.remove('fields');
  await bumpState();
}

async function resetAll() {
  await chrome.storage.session.clear();
  await chrome.storage.local.remove(['vault', 'fields']);
  await chrome.storage.local.set({ fieldsMeta: G.DEFAULT_FIELDS.map((f) => ({ ...f, hasValue: false })) });
  await bumpState();
}

// ---------------- 送信履歴（値は記録しない） ----------------
async function addLog(entry) {
  const { log = [] } = await chrome.storage.local.get('log');
  log.unshift({ t: Date.now(), ...entry });
  await chrome.storage.local.set({ log: log.slice(0, LOG_MAX) });
}

// ---------------- 承認 ----------------
const pending = new Map(); // id -> { origin, labels, resolve, windowId, timer }

function senderOrigin(sender) {
  return sender.origin && sender.origin !== 'null' ? sender.origin : G.originOf(sender.url || '');
}

async function requestApproval(origin, names) {
  const { sites = [], fieldsMeta = [], confirmEach = true } =
    await chrome.storage.local.get(['sites', 'fieldsMeta', 'confirmEach']);
  if (!origin || !sites.includes(origin)) return { approved: false, reason: 'site' };

  const matched = [];
  for (const n of names) {
    const f = G.resolveName(fieldsMeta, n);
    if (f && !matched.some((x) => x.name === n)) matched.push({ name: n, field: f });
  }
  if (!matched.length) return { approved: true, values: {} };
  const labels = [...new Set(matched.map((m) => m.field.key))];

  let result;
  const unlocked = await getUnlocked();
  if (!confirmEach && unlocked) {
    result = 'auto';
  } else {
    result = await askUser(origin, labels);
  }

  const resultLabel = { approve: '許可', auto: '自動許可', deny: '拒否', timeout: '時間切れ' }[result] || result;
  await addLog({ origin, labels, result: resultLabel });
  if (result !== 'approve' && result !== 'auto') return { approved: false, reason: result };

  const u = await getUnlocked();
  if (!u) return { approved: false, reason: 'locked' };
  const values = {};
  for (const m of matched) {
    const v = u.values[m.field.id];
    if (v) values[m.name] = v;
  }
  return { approved: true, values };
}

function askUser(origin, labels) {
  return new Promise(async (resolve) => {
    const id = crypto.randomUUID();
    const entry = { origin, labels, resolve, windowId: null, timer: null };
    entry.timer = setTimeout(() => finish(id, 'timeout'), APPROVAL_TIMEOUT_MS);
    pending.set(id, entry);
    try {
      const w = await chrome.windows.create({
        url: chrome.runtime.getURL('approve.html#' + id),
        type: 'popup', width: 440, height: 520, focused: true
      });
      entry.windowId = w.id;
    } catch (_) {
      finish(id, 'deny');
    }
  });
}

function finish(id, result) {
  const e = pending.get(id);
  if (!e) return;
  pending.delete(id);
  clearTimeout(e.timer);
  e.resolve(result);
  if (e.windowId != null) chrome.windows.remove(e.windowId).catch(() => {});
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, e] of pending) if (e.windowId === windowId) finish(id, 'deny');
});

// ---------------- メッセージ ----------------
// 拡張機能自身の画面（popup / options / approve）からだけ受け付ける操作
const PRIVILEGED = new Set(['setup', 'migrate', 'unlock', 'lock', 'changePassword', 'getFields',
  'saveFields', 'reset', 'getPending', 'decide', 'setSite', 'ping', 'status']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExtensionPage = !sender.tab || (sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (PRIVILEGED.has(msg.type) && !fromExtensionPage) { sendResponse({ ok: false, error: 'forbidden' }); return; }

  (async () => {
    switch (msg.type) {
      // --- コンテンツスクリプトから ---
      case 'approve':
        return requestApproval(senderOrigin(sender), (msg.names || []).slice(0, 50));
      case 'getMask': {
        const { maskEnabled = true } = await chrome.storage.local.get('maskEnabled');
        if (!maskEnabled) return { mask: null };
        const full = await getFullFields();
        return { mask: full ? G.buildMaskPattern(full) : null, locked: !full };
      }
      // --- 拡張機能の画面から ---
      case 'status': {
        const { vault, fields } = await chrome.storage.local.get(['vault', 'fields']);
        return { hasVault: !!vault, unlocked: !!(await getUnlocked()), legacy: !vault && Array.isArray(fields) };
      }
      case 'setup': await setupVault(msg.password, {}); return { ok: true };
      case 'migrate': await migrateLegacy(msg.password); return { ok: true };
      case 'unlock': await unlock(msg.password); return { ok: true };
      case 'lock': await lock(); return { ok: true };
      case 'changePassword': await changePassword(msg.oldPassword, msg.newPassword); return { ok: true };
      case 'getFields': return { fields: await getFullFields() };
      case 'saveFields': await saveFields(msg.fields || []); return { ok: true };
      case 'reset': await resetAll(); return { ok: true };
      case 'ping': return { ok: true }; // 承認ウィンドウが開いている間、ワーカーを起こしておく
      case 'getPending': {
        const e = pending.get(msg.id);
        if (!e) return { ok: false };
        return { ok: true, origin: e.origin, labels: e.labels, locked: !(await getUnlocked()) };
      }
      case 'decide': {
        if (!pending.has(msg.id)) return { ok: false, error: 'この依頼はもう終了しています' };
        if (msg.approve) {
          if (!(await getUnlocked())) await unlock(msg.password); // 間違っていれば例外
          finish(msg.id, 'approve');
        } else {
          finish(msg.id, 'deny');
        }
        return { ok: true };
      }
      case 'setSite': {
        const { sites = [] } = await chrome.storage.local.get('sites');
        const next = sites.filter((s) => s !== msg.origin);
        if (msg.enabled) next.push(msg.origin);
        await chrome.storage.local.set({ sites: next });
        await syncRegistration();
        if (msg.tabId != null) await chrome.tabs.reload(msg.tabId);
        return { ok: true };
      }
      default:
        return { ok: false, error: 'unknown' };
    }
  })().then(sendResponse, (e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});
