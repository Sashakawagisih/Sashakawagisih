const G = self.PIIGuard;
const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m);
let fields = [];

function msg(el, text, ok) { el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); }

async function renderState() {
  const st = await send({ type: 'status' });
  $('setup').hidden = st.hasVault;
  $('legacynote').hidden = !st.legacy;
  $('locked').hidden = !st.hasVault || st.unlocked;
  $('editor').hidden = !(st.hasVault && st.unlocked);
  if (st.hasVault && st.unlocked) {
    const r = await send({ type: 'getFields' });
    fields = (r.fields || []).map((f) => ({ ...f }));
    renderRows();
  } else {
    fields = [];
    $('rows').textContent = '';
  }
}

function renderRows() {
  const tb = $('rows');
  tb.textContent = '';
  const reveal = $('reveal').checked;
  fields.forEach((f, i) => {
    const tr = document.createElement('tr');
    const mk = (cls, el) => { const td = document.createElement('td'); if (cls) td.className = cls; td.append(el); tr.append(td); return el; };
    const key = mk('key', Object.assign(document.createElement('input'), { value: f.key, placeholder: '例: 住所' }));
    key.oninput = () => { f.key = key.value.trim(); };
    const alias = mk('alias', Object.assign(document.createElement('input'), { value: f.alias || '', placeholder: 'address' }));
    alias.oninput = () => { f.alias = alias.value.trim().toLowerCase(); };
    const val = mk('', Object.assign(document.createElement('input'), {
      value: f.value || '', type: reveal ? 'text' : 'password', autocomplete: 'off', placeholder: '未登録'
    }));
    val.oninput = () => { f.value = val.value; };
    const m = mk('c', Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!f.mask }));
    m.onchange = () => { f.mask = m.checked; };
    const del = mk('c', Object.assign(document.createElement('button'), { textContent: '削除' }));
    del.onclick = () => { fields.splice(i, 1); renderRows(); };
    tb.append(tr);
  });
}

async function renderSettings() {
  const d = await chrome.storage.local.get(['confirmEach', 'maskEnabled', 'sites', 'log']);
  $('confirmEach').checked = d.confirmEach !== false;
  $('maskEnabled').checked = d.maskEnabled !== false;

  const sites = d.sites || [];
  $('sites').textContent = '';
  $('nosites').hidden = sites.length > 0;
  for (const s of sites) {
    const li = document.createElement('li');
    const span = document.createElement('span'); span.textContent = s;
    const b = document.createElement('button'); b.textContent = '無効にする';
    b.onclick = () => send({ type: 'setSite', origin: s, enabled: false });
    li.append(span, b);
    $('sites').append(li);
  }

  const log = d.log || [];
  $('log').textContent = '';
  $('nolog').hidden = log.length > 0;
  for (const e of log) {
    const tr = document.createElement('tr');
    for (const v of [new Date(e.t).toLocaleString('ja-JP'), e.origin, (e.labels || []).join('、'), e.result]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    $('log').append(tr);
  }
}

$('setupbtn').onclick = async () => {
  if ($('newpw1').value !== $('newpw2').value) return msg($('setupmsg'), 'パスワードが一致しません');
  const st = await send({ type: 'status' });
  const r = await send({ type: st.legacy ? 'migrate' : 'setup', password: $('newpw1').value });
  if (!r.ok) return msg($('setupmsg'), r.error);
  $('newpw1').value = $('newpw2').value = '';
  renderState();
};
const doUnlock = async () => {
  const r = await send({ type: 'unlock', password: $('pw').value });
  $('pw').value = '';
  if (!r.ok) return msg($('unlockmsg'), r.error);
  $('unlockmsg').textContent = '';
  renderState();
};
$('unlockbtn').onclick = doUnlock;
$('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doUnlock(); });
$('lockbtn').onclick = async () => { await send({ type: 'lock' }); renderState(); };

$('add').onclick = () => { fields.push({ key: '', alias: '', value: '', mask: true }); renderRows(); };
$('reveal').onchange = renderRows;
$('save').onclick = async () => {
  const keys = new Set();
  for (const f of fields) {
    if (!f.key) return msg($('saved'), '項目名が空の行があります');
    if (/[{}｛｝]/.test(f.key)) return msg($('saved'), '項目名に { } は使えません: ' + f.key);
    if (keys.has(f.key)) return msg($('saved'), '項目名が重複しています: ' + f.key);
    keys.add(f.key);
  }
  const r = await send({ type: 'saveFields', fields });
  if (!r.ok) return msg($('saved'), r.error);
  msg($('saved'), '暗号化して保存しました', true);
  setTimeout(() => { $('saved').textContent = ''; }, 2500);
  renderState();
};

$('chpwbtn').onclick = async () => {
  if ($('chpw1').value !== $('chpw2').value) return msg($('chpwmsg'), '新しいパスワードが一致しません');
  const r = await send({ type: 'changePassword', oldPassword: $('oldpw').value, newPassword: $('chpw1').value });
  $('oldpw').value = $('chpw1').value = $('chpw2').value = '';
  msg($('chpwmsg'), r.ok ? '変更しました' : r.error, r.ok);
};

$('confirmEach').onchange = () => chrome.storage.local.set({ confirmEach: $('confirmEach').checked });
$('maskEnabled').onchange = () => chrome.storage.local.set({ maskEnabled: $('maskEnabled').checked });
$('clearlog').onclick = () => chrome.storage.local.set({ log: [] });
$('reset').onclick = async () => {
  if (!confirm('パスワードと登録した個人情報をすべて削除します。よろしいですか？')) return;
  await send({ type: 'reset' });
  renderState();
};

chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local') return;
  if (c.log || c.sites || c.confirmEach || c.maskEnabled) renderSettings();
  if (c.stateRev) {
    // ほかの画面でロック・解除されたとき
    send({ type: 'status' }).then((st) => { if ($('editor').hidden === (st.hasVault && st.unlocked)) renderState(); });
  }
});

renderState();
renderSettings();
