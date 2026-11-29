// ページ側（MAIN world）で動くスクリプト。有効にしたサイトにだけ読み込まれる。
// fetch / XMLHttpRequest / sendBeacon で送られるデータに合言葉が含まれていたら、
// 送信の直前にコンテンツスクリプトへ置き換えを依頼する。
// このスクリプト自身は本物の値を持たない（受け取った置き換え結果をそのまま送るだけ）。
// 置き換えの前に、ユーザーが拡張機能の別ウィンドウで承認する。拒否されたら送信しない。
(() => {
  if (window.__piiGuardInjected) return;
  window.__piiGuardInjected = true;

  const QUICK = /[{｛]{2}|%7B%7B|%EF%BD%9B%EF%BD%9B|pii\.email(@|%40)example\.com/i;
  const has = (s) => typeof s === 'string' && QUICK.test(s);

  let seq = 0;
  const waiters = new Map();
  document.addEventListener('__piiguard_res', (e) => {
    let res;
    try { res = JSON.parse(e.detail); } catch (_) { return; }
    const w = waiters.get(res.id);
    if (w) { waiters.delete(res.id); w(res); }
  });

  class Denied extends Error {}

  // 置き換えを依頼する。拒否・時間切れなら Denied を投げる（合言葉のまま送ることもしない）
  function substitute(items) {
    return new Promise((resolve, reject) => {
      const id = 'r' + (++seq) + '_' + Math.random().toString(36).slice(2);
      const timeout = setTimeout(() => { waiters.delete(id); reject(new Denied('timeout')); }, 4 * 60 * 1000);
      waiters.set(id, (res) => {
        clearTimeout(timeout);
        if (res.denied) reject(new Denied('denied'));
        else resolve(res.items);
      });
      document.dispatchEvent(new CustomEvent('__piiguard_req', {
        detail: JSON.stringify({ id, items })
      }));
    });
  }

  // 送信ボディを置き換える。置き換え不要なら null を返す。
  async function transformBody(body) {
    if (body == null) return null;
    if (typeof body === 'string') {
      if (!has(body)) return null;
      return (await substitute([body]))[0];
    }
    if (body instanceof URLSearchParams) {
      const entries = [...body.entries()];
      if (!entries.some(([, v]) => has(v))) return null;
      const out = await substitute(entries.map(([, v]) => v));
      return new URLSearchParams(entries.map(([k], i) => [k, out[i]]));
    }
    if (body instanceof FormData) {
      const entries = [...body.entries()];
      if (!entries.some(([, v]) => has(v))) return null;
      const idx = [];
      const strs = [];
      entries.forEach(([, v], i) => { if (typeof v === 'string') { idx.push(i); strs.push(v); } });
      const out = await substitute(strs);
      const fd = new FormData();
      const map = new Map(idx.map((i, j) => [i, out[j]]));
      entries.forEach(([k, v], i) => {
        if (map.has(i)) fd.append(k, map.get(i));
        else fd.append(k, v, v && v.name);
      });
      return fd;
    }
    return null; // Blob / ArrayBuffer / Stream は対象外
  }

  // fetch
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    try {
      if (init && init.body != null) {
        const nb = await transformBody(init.body);
        if (nb != null) init = Object.assign({}, init, { body: nb });
      } else if (input instanceof Request && input.method !== 'GET' && input.method !== 'HEAD') {
        const text = await input.clone().text();
        if (has(text)) {
          const nb = (await substitute([text]))[0];
          input = new Request(input, { body: nb });
        }
      }
    } catch (e) {
      if (e instanceof Denied) throw new TypeError('PII Guard: 送信が承認されませんでした');
      /* それ以外の失敗は元のまま送る */
    }
    return origFetch.call(this, input, init);
  };

  // XMLHttpRequest
  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  XHR.open = function (method, url, async) {
    this.__piiAsync = async !== false;
    return origOpen.apply(this, arguments);
  };
  XHR.send = function (body) {
    const quickHit =
      (typeof body === 'string' && has(body)) ||
      ((body instanceof URLSearchParams || body instanceof FormData) &&
        [...body.entries()].some(([, v]) => has(v)));
    if (!quickHit || this.__piiAsync === false) return origSend.call(this, body);
    transformBody(body).then(
      (nb) => origSend.call(this, nb != null ? nb : body),
      (e) => {
        if (e instanceof Denied) {
          // 送らずにエラー扱いにする
          for (const t of ['error', 'loadend']) this.dispatchEvent(new ProgressEvent(t));
        } else {
          origSend.call(this, body);
        }
      }
    );
  };

  // sendBeacon（同期で true を返し、置き換え後に送る）
  if (navigator.sendBeacon) {
    const origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      if (!(typeof data === 'string' && has(data)) &&
          !((data instanceof URLSearchParams || data instanceof FormData) &&
            [...data.entries()].some(([, v]) => has(v)))) {
        return origBeacon(url, data);
      }
      transformBody(data).then((nb) => origBeacon(url, nb != null ? nb : data), () => {});
      return true;
    };
  }

  // form.submit()（submit イベントが起きない送信）
  const origSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    const vals = [...this.elements].map((el) => (typeof el.value === 'string' ? el.value : '')).filter(has);
    if (!vals.length) return origSubmit.call(this);
    // 承認されるとコンテンツスクリプト側に短時間の許可が入り、formdata の時点で置き換わる
    substitute(vals).then(() => origSubmit.call(this), () => {});
  };
})();
