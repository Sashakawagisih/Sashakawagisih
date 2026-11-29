const G = self.PIIGuard;
const $ = (id) => document.getElementById(id);
let fields = [];

function render() {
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
    del.onclick = () => { fields.splice(i, 1); render(); };
    tb.append(tr);
  });
}

async function renderSites() {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const ul = $('sites');
  ul.textContent = '';
  $('nosites').style.display = sites.length ? 'none' : '';
  for (const s of sites) {
    const li = document.createElement('li');
    const span = document.createElement('span'); span.textContent = s;
    const b = document.createElement('button'); b.textContent = '無効にする';
    b.onclick = async () => { await chrome.runtime.sendMessage({ type: 'setSite', origin: s, enabled: false }); renderSites(); };
    li.append(span, b);
    ul.append(li);
  }
}

$('add').onclick = () => { fields.push({ key: '', alias: '', value: '', mask: true }); render(); };
$('reveal').onchange = render;
$('save').onclick = async () => {
  const keys = new Set();
  for (const f of fields) {
    if (!f.key) { alert('項目名が空の行があります'); return; }
    if (/[{}｛｝]/.test(f.key)) { alert('項目名に { } は使えません: ' + f.key); return; }
    if (keys.has(f.key)) { alert('項目名が重複しています: ' + f.key); return; }
    keys.add(f.key);
  }
  await chrome.storage.local.set({ fields });
  $('saved').textContent = '保存しました';
  setTimeout(() => { $('saved').textContent = ''; }, 2000);
};

chrome.storage.local.get('fields').then((d) => { fields = d.fields || G.DEFAULT_FIELDS.map((x) => ({ ...x })); render(); });
renderSites();
