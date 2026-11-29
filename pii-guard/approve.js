const $ = (id) => document.getElementById(id);
const id = location.hash.slice(1);
const send = (m) => chrome.runtime.sendMessage(m);

(async () => {
  const r = await send({ type: 'getPending', id });
  if (!r || !r.ok) { $('gone').hidden = false; return; }
  $('main').hidden = false;
  $('origin').textContent = r.origin;
  for (const l of r.labels) { const li = document.createElement('li'); li.textContent = l; $('labels').append(li); }
  if (r.locked) { $('lockbox').hidden = false; $('pw').focus(); } else { $('ok').focus(); }

  // ワーカーを起こしておく
  setInterval(() => send({ type: 'ping' }).catch(() => {}), 10000);
  let left = 180;
  const tick = () => { $('timer').textContent = left + ' 秒後に自動で「送信しない」になります'; if (left-- <= 0) window.close(); };
  tick(); setInterval(tick, 1000);

  const decide = async (approve) => {
    $('ok').disabled = $('deny').disabled = true;
    const res = await send({ type: 'decide', id, approve, password: $('pw').value });
    if (res && res.ok) { window.close(); return; }
    $('err').textContent = (res && res.error) || 'エラーが発生しました';
    $('ok').disabled = $('deny').disabled = false;
    $('pw').value = '';
  };
  $('ok').onclick = () => decide(true);
  $('deny').onclick = () => decide(false);
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') decide(true); });
})();
