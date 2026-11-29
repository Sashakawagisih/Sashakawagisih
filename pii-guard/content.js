// コンテンツスクリプト（拡張専用の「隔離された世界」で動く）
// - 有効なサイトで合言葉入りのフォームが送信されそうになったら、一度止めて承認を求める。
// - 承認されたら、そのときだけ必要な値を受け取り（20秒で破棄）、送信データだけを置き換える。
// - 画面に出てきた個人情報は「●●●（住所）」に置き換えて隠す。
(() => {
  const G = self.PIIGuard;
  const origin = G.originOf(location.href);
  const PASS_TTL_MS = 20000;

  let sites = [];
  let mask = null; // { re, labels }

  const isEnabledSite = () => !!origin && sites.includes(origin);

  function loadSettings() {
    chrome.storage.local.get(['sites'], (d) => { sites = d.sites || []; });
    chrome.runtime.sendMessage({ type: 'getMask' }).then((r) => {
      const m = r && r.mask;
      mask = m ? { re: new RegExp(m.source, m.flags), labels: m.labels } : null;
      if (mask) scheduleScan(document.documentElement);
    }).catch(() => {});
  }
  loadSettings();
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && (c.sites || c.stateRev || c.maskEnabled || c.fieldsMeta)) loadSettings();
  });

  // ---------- 承認済みパス（短時間だけ有効） ----------
  let pass = null; // { lk, names:Set, expires }
  let inflight = null;

  const passValid = () => pass && pass.expires > Date.now();
  const covers = (names) => passValid() && [...names].every((n) => pass.names.has(n));

  async function ensurePass(names) {
    if (covers(names)) return true;
    while (inflight) { await inflight; if (covers(names)) return true; }
    inflight = (async () => {
      let r;
      try { r = await chrome.runtime.sendMessage({ type: 'approve', names: [...names] }); } catch (_) { r = null; }
      if (r && r.approved) {
        pass = { lk: G.lookupFromValues(r.values), names: new Set(names), expires: Date.now() + PASS_TTL_MS };
        setTimeout(() => { if (pass && pass.expires <= Date.now()) pass = null; }, PASS_TTL_MS + 50);
        return true;
      }
      toast(r && r.reason === 'timeout' ? '承認されなかったため送信を止めました' : '送信を止めました（個人情報は送っていません）');
      return false;
    })();
    try { return await inflight; } finally { inflight = null; }
  }

  function namesInForm(form) {
    const names = new Set();
    for (const el of form.elements) {
      if (typeof el.value === 'string' && el.value) G.extractNames(el.value, names);
    }
    return names;
  }

  // ---------- 1. ふつうのフォーム送信：いったん止めて承認 → 送信し直す ----------
  window.addEventListener('submit', (e) => {
    if (!isEnabledSite()) return;
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const names = namesInForm(form);
    if (!names.size || covers(names)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const submitter = e.submitter;
    ensurePass(names).then((ok) => {
      if (!ok) return;
      if (submitter && submitter.form === form) form.requestSubmit(submitter);
      else form.requestSubmit();
    });
  }, true);

  // 送信データだけ置き換える（画面の欄は合言葉のまま）
  window.addEventListener('formdata', (e) => {
    if (!isEnabledSite() || !passValid()) return;
    const fd = e.formData;
    const entries = [];
    let total = 0;
    for (const [k, v] of fd.entries()) {
      if (typeof v === 'string') {
        const r = G.replaceString(v, pass.lk);
        total += r.count;
        entries.push([k, r.text]);
      } else {
        entries.push([k, v]);
      }
    }
    if (!total) return;
    for (const k of new Set(entries.map((x) => x[0]))) fd.delete(k);
    for (const [k, v] of entries) fd.append(k, v);
    toast('🔒 合言葉 ' + total + ' 件を本物の値に置き換えて送信しました');
  }, true);

  // ---------- 2. JS（fetch / XHR / form.submit）からの依頼に応える ----------
  document.addEventListener('__piiguard_req', async (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (_) { return; }
    const respond = (body) => document.dispatchEvent(new CustomEvent('__piiguard_res', {
      detail: JSON.stringify(Object.assign({ id: req.id }, body))
    }));
    const items = Array.isArray(req.items) ? req.items.map(String) : [];
    if (!isEnabledSite()) return respond({ items });
    const names = new Set();
    for (const s of items) G.extractNames(s, names);
    if (!names.size) return respond({ items });
    if (!(await ensurePass(names))) return respond({ items, denied: true });
    let total = 0;
    const out = items.map((s) => {
      const r = G.replaceString(s, pass.lk);
      total += r.count;
      return r.text;
    });
    if (total) toast('🔒 合言葉 ' + total + ' 件を本物の値に置き換えて送信しました');
    respond({ items: out });
  });

  // ---------- 3. 画面に出た個人情報を隠す ----------
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE']);
  let queue = new Set();
  let timer = null;

  function scheduleScan(node) {
    if (!node || !mask) return;
    queue.add(node);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const nodes = queue;
      queue = new Set();
      for (const n of nodes) scan(n);
    }, 30);
  }

  function labelFor(match) {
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
    if (!mask) return;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el.type === 'password' || el.type === 'hidden') return;
    const v = el.value;
    mask.re.lastIndex = 0;
    if (v && mask.re.test(v)) {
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

  document.addEventListener('input', (e) => maskInput(e.target), true);
  document.addEventListener('change', (e) => maskInput(e.target), true);

  // ---------- 通知（値は絶対に表示しない） ----------
  let toastEl = null;
  function toast(text) {
    if (window.top !== window || !document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('data-piiguard', '');
      toastEl.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px;' +
        'background:#1f2937;color:#fff;font:13px/1.5 system-ui,sans-serif;padding:10px 14px;' +
        'border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.25);max-width:320px;';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = 'PII Guard: ' + text;
    toastEl.style.display = 'block';
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.display = 'none'; }, 4000);
  }
})();
