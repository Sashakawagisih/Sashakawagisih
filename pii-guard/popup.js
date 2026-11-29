const G = self.PIIGuard;
const $ = (id) => document.getElementById(id);

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const origin = tab && G.originOf(tab.url || '');
  const data = await chrome.storage.local.get(['fields', 'sites', 'maskEnabled']);
  const fields = data.fields || [];
  const sites = data.sites || [];

  $('site').textContent = origin || '（このページでは使えません）';
  const on = !!origin && sites.includes(origin);
  $('state').textContent = on ? 'このサイトで有効' : 'このサイトでは無効';
  $('state').className = 'status ' + (on ? 'on' : 'off');
  $('toggle').textContent = on ? '無効にする' : '有効にする';
  $('toggle').disabled = !origin;
  $('toggle').onclick = async () => {
    $('toggle').disabled = true;
    await chrome.runtime.sendMessage({ type: 'setSite', origin, enabled: !on, tabId: tab.id });
    window.close();
  };

  $('mask').checked = data.maskEnabled !== false;
  $('mask').onchange = () => chrome.storage.local.set({ maskEnabled: $('mask').checked });

  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(G.buildInstruction(fields));
    $('copy').textContent = 'コピーしました（値は含まれていません）';
    setTimeout(() => { $('copy').textContent = 'AIへの指示文をコピー'; }, 2000);
  };
  $('options').onclick = () => chrome.runtime.openOptionsPage();

  const ul = $('tokens');
  for (const f of fields) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = f.key;
    const b = document.createElement('code'); b.textContent = G.tokenOf(f);
    if (!f.value) { a.className = 'empty'; a.textContent += '（未登録）'; }
    li.append(a, b);
    ul.append(li);
  }
})();
