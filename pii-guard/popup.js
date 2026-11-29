const G = self.PIIGuard;
const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m);

async function renderLock() {
  const st = await send({ type: 'status' });
  $('lockbtn').hidden = true; $('unlockbox').hidden = true; $('locknote').textContent = '';
  if (!st.hasVault) {
    $('lockstate').textContent = '未設定'; $('lockstate').className = 'status off';
    $('locknote').textContent = '「個人情報の登録・設定」からマスターパスワードを設定してください。';
  } else if (st.unlocked) {
    $('lockstate').textContent = '🔓 ロック解除中'; $('lockstate').className = 'status on';
    $('lockbtn').hidden = false;
    $('locknote').textContent = 'ブラウザを閉じると自動でロックされます。';
  } else {
    $('lockstate').textContent = '🔒 ロック中'; $('lockstate').className = 'status off';
    $('unlockbox').hidden = false;
    $('locknote').textContent = 'ロック中は画面の伏せ字も止まります。AIに作業させる前に解除してください。';
  }
}

(async () => {
  await renderLock();
  $('lockbtn').onclick = async () => { await send({ type: 'lock' }); renderLock(); };
  const doUnlock = async () => {
    const r = await send({ type: 'unlock', password: $('pw').value });
    $('pw').value = '';
    if (r.ok) { $('lockerr').textContent = ''; renderLock(); } else $('lockerr').textContent = r.error;
  };
  $('unlock').onclick = doUnlock;
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doUnlock(); });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const origin = tab && G.originOf(tab.url || '');
  const { fieldsMeta = [], sites = [] } = await chrome.storage.local.get(['fieldsMeta', 'sites']);

  $('site').textContent = origin || '（このページでは使えません）';
  const on = !!origin && sites.includes(origin);
  $('state').textContent = on ? 'このサイトで有効' : 'このサイトでは無効';
  $('state').className = 'status ' + (on ? 'on' : 'off');
  $('toggle').textContent = on ? '無効にする' : '有効にする';
  $('toggle').disabled = !origin;
  $('toggle').onclick = async () => {
    $('toggle').disabled = true;
    await send({ type: 'setSite', origin, enabled: !on, tabId: tab.id });
    window.close();
  };

  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(G.buildInstruction(fieldsMeta));
    $('copy').textContent = 'コピーしました（値は含まれていません）';
    setTimeout(() => { $('copy').textContent = 'AIへの指示文をコピー'; }, 2000);
  };
  $('options').onclick = () => chrome.runtime.openOptionsPage();

  for (const f of fieldsMeta) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = f.key;
    const b = document.createElement('code'); b.textContent = G.tokenOf(f);
    if (!f.hasValue) { a.className = 'empty'; a.textContent += '（未登録）'; }
    li.append(a, b);
    $('tokens').append(li);
  }
})();
