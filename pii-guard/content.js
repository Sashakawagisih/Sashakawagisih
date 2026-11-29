// コンテンツスクリプト（拡張専用の「隔離された世界」で動く）
// - 本物の値はこの変数の中だけに置く。ページの JS からも、AI がページの中身を読んでも見えない。
// - 有効なサイトでは、送信の瞬間に合言葉を本物の値へ置き換える。
// - 画面に出てきた個人情報は「●●●（住所）」に置き換えて隠す。
(() => {
  const G = self.PIIGuard;
  const origin = G.originOf(location.href);

  let fields = [];
  let sites = [];
  let maskEnabled = true;
  let lk = G.buildLookup([]);
  let mask = null;
  let ready = false;

  const isEnabledSite = () => !!origin && sites.includes(origin);

  function apply(data) {
    fields = data.fields || [];
    sites = data.sites || [];
    maskEnabled = data.maskEnabled !== false;
    lk = G.buildLookup(fields);
    mask = maskEnabled ? G.buildMaskRegex(fields) : null;
    ready = true;
    scheduleScan(document.documentElement);
  }

  chrome.storage.local.get(['fields', 'sites', 'maskEnabled'], apply);
  chrome.storage.onChanged.addListener((_c, area) => {
    if (area === 'local') chrome.storage.local.get(['fields', 'sites', 'maskEnabled'], apply);
  });

  // ---------- 1. ふつうのフォーム送信：送信データだけを置き換える（画面の欄は合言葉のまま） ----------
  window.addEventListener('formdata', (e) => {
    if (!ready || !isEnabledSite()) return;
    const fd = e.formData;
    const entries = [];
    let total = 0;
    for (const [k, v] of fd.entries()) {
      if (typeof v === 'string') {
        const r = G.replaceString(v, lk);
        total += r.count;
        entries.push([k, r.text]);
      } else {
        entries.push([k, v]);
      }
    }
    if (!total) return;
    for (const k of new Set(entries.map((x) => x[0]))) fd.delete(k);
    for (const [k, v] of entries) fd.append(k, v);
    toast(total);
  }, true);

  // ---------- 2. JS（fetch / XHR）で送るフォーム：inject.js からの依頼に応える ----------
  document.addEventListener('__piiguard_req', (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (_) { return; }
    let total = 0;
    let items = req.items;
    if (ready && isEnabledSite()) {
      items = req.items.map((s) => {
        const r = G.replaceString(s, lk);
        total += r.count;
        return r.text;
      });
    }
    if (total) toast(total);
    document.dispatchEvent(new CustomEvent('__piiguard_res', {
      detail: JSON.stringify({ id: req.id, items })
    }));
  });

  // ---------- 3. 画面に出た個人情報を隠す ----------
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE']);
  let pending = new Set();
  let timer = null;

  function scheduleScan(node) {
    if (!node) return;
    pending.add(node);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const nodes = pending;
      pending = new Set();
      for (const n of nodes) scan(n);
    }, 30);
  }

  function labelFor(match) {
    // どのパターンに当たったかでラベルを出す
    mask.re.lastIndex = 0;
    const m = mask.re.exec(match);
    if (!m) return '';
    for (let i = 1; i < m.length; i++) if (m[i] != null) return mask.labels[i - 1];
    return '';
  }

  function maskText(textNode) {
    const p = textNode.parentElement;
    if (!p || SKIP.has(p.tagName) || p.isContentEditable || p.closest('[data-piiguard]')) return;
    const s = textNode.nodeValue;
    if (!s || s.length < 3) return;
    mask.re.lastIndex = 0;
    if (!mask.re.test(s)) return;
    mask.re.lastIndex = 0;
    textNode.nodeValue = s.replace(mask.re, (m) => '●●●（' + labelFor(m) + '）');
  }

  function maskInput(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el.type === 'password' || el.type === 'hidden') return;
    const v = el.value;
    if (!v) { el.style.removeProperty('-webkit-text-security'); return; }
    mask.re.lastIndex = 0;
    if (mask.re.test(v)) {
      // 画面表示だけ伏せ字にする（送信される値はそのまま）
      el.style.setProperty('-webkit-text-security', 'disc', 'important');
    } else {
      el.style.removeProperty('-webkit-text-security');
    }
  }

  function scan(root) {
    if (!mask) return;
    if (root.nodeType === Node.TEXT_NODE) { maskText(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) maskInput(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) maskText(n);
    if (root.querySelectorAll) root.querySelectorAll('input, textarea').forEach(maskInput);
  }

  new MutationObserver((muts) => {
    if (!mask) return;
    for (const m of muts) {
      if (m.type === 'characterData') scheduleScan(m.target);
      else for (const n of m.addedNodes) scheduleScan(n);
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });

  document.addEventListener('input', (e) => { if (mask) maskInput(e.target); }, true);
  document.addEventListener('change', (e) => { if (mask) maskInput(e.target); }, true);

  // ---------- 通知（値は絶対に表示しない） ----------
  let toastEl = null;
  function toast(count) {
    if (window.top !== window) return; // iframe 内では出さない
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('data-piiguard', '');
      toastEl.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px;' +
        'background:#1f2937;color:#fff;font:13px/1.5 system-ui,sans-serif;padding:10px 14px;' +
        'border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.25);max-width:320px;';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = '🔒 PII Guard: 合言葉 ' + count + ' 件を本物の値に置き換えて送信しました';
    toastEl.style.display = 'block';
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.display = 'none'; }, 4000);
  }
})();
