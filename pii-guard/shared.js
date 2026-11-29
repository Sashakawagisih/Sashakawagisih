// 共通ロジック（content / popup / options / background から読み込む）
// 本物の値はこの拡張の中（chrome.storage.local とコンテンツスクリプトのメモリ）にだけ存在する。
(function (root) {
  const DEFAULT_FIELDS = [
    { key: '氏名', alias: 'name', value: '', mask: true },
    { key: '姓', alias: 'last_name', value: '', mask: false },
    { key: '名', alias: 'first_name', value: '', mask: false },
    { key: 'フリガナ', alias: 'name_kana', value: '', mask: true },
    { key: '郵便番号', alias: 'zip', value: '', mask: true },
    { key: '都道府県', alias: 'prefecture', value: '', mask: false },
    { key: '市区町村', alias: 'city', value: '', mask: false },
    { key: '番地', alias: 'street', value: '', mask: true },
    { key: '建物', alias: 'building', value: '', mask: false },
    { key: '住所', alias: 'address', value: '', mask: true },
    { key: '電話', alias: 'phone', value: '', mask: true },
    { key: 'メール', alias: 'email', value: '', mask: true },
    { key: '生年月日', alias: 'birthday', value: '', mask: true }
  ];

  // type="email" の欄は {{メール}} だと入力チェックで弾かれるため、メール形式の合言葉も用意する
  const EMAIL_PLACEHOLDER = 'pii.email@example.com';

  const TOKEN_RE = /[{｛]{2}\s*([^{}｛｝\s][^{}｛｝]*?)\s*[}｝]{2}/g;
  const ENCODED_TOKEN_RE = /(?:%7B|%EF%BD%9B){2}((?:(?!%7D|%EF%BD%9D).)+?)(?:%7D|%EF%BD%9D){2}/gi;

  function tokenOf(field) {
    return '{{' + field.key + '}}';
  }

  // 合言葉（日本語キー / 英字エイリアス）→ 本物の値
  function buildLookup(fields) {
    const map = new Map();
    let emailValue = '';
    for (const f of fields || []) {
      if (!f || !f.value) continue;
      if (f.key) map.set(f.key.trim(), f.value);
      if (f.alias) map.set(f.alias.trim().toLowerCase(), f.value);
      if (f.alias === 'email') emailValue = f.value;
    }
    return { map, emailValue };
  }

  function lookup(lk, name) {
    const n = name.trim();
    return lk.map.has(n) ? lk.map.get(n) : lk.map.get(n.toLowerCase());
  }

  function hasToken(s) {
    if (typeof s !== 'string' || !s) return false;
    TOKEN_RE.lastIndex = 0;
    ENCODED_TOKEN_RE.lastIndex = 0;
    return TOKEN_RE.test(s) || ENCODED_TOKEN_RE.test(s) ||
      s.includes(EMAIL_PLACEHOLDER) || s.includes(encodeURIComponent(EMAIL_PLACEHOLDER));
  }

  // 文字列の中の合言葉を本物の値に置き換える。{ text, count } を返す。
  function replaceString(s, lk) {
    if (!hasToken(s)) return { text: s, count: 0 };
    let count = 0;

    // JSON ならパースして文字列の葉だけ置き換える（値に " や改行があっても壊れないように）
    const t = s.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length > 1) {
      try {
        const obj = JSON.parse(t);
        const walk = (v) => {
          if (typeof v === 'string') {
            const r = replaceRaw(v, lk);
            count += r.count;
            return r.text;
          }
          if (Array.isArray(v)) return v.map(walk);
          if (v && typeof v === 'object') {
            const o = {};
            for (const k of Object.keys(v)) o[k] = walk(v[k]);
            return o;
          }
          return v;
        };
        const res = walk(obj);
        if (count > 0) return { text: JSON.stringify(res), count };
      } catch (_) { /* JSON ではない */ }
    }

    // URL エンコードされた合言葉（application/x-www-form-urlencoded 等）
    let out = s.replace(ENCODED_TOKEN_RE, (m, inner) => {
      let name;
      try { name = decodeURIComponent(inner.replace(/\+/g, ' ')); } catch (_) { return m; }
      const v = lookup(lk, name);
      if (v == null) return m;
      count++;
      return encodeURIComponent(v);
    });
    const encEmail = encodeURIComponent(EMAIL_PLACEHOLDER);
    if (lk.emailValue && out.includes(encEmail)) {
      const parts = out.split(encEmail);
      count += parts.length - 1;
      out = parts.join(encodeURIComponent(lk.emailValue));
    }

    const r = replaceRaw(out, lk);
    return { text: r.text, count: count + r.count };
  }

  function replaceRaw(s, lk) {
    let count = 0;
    let out = s.replace(TOKEN_RE, (m, name) => {
      const v = lookup(lk, name);
      if (v == null) return m;
      count++;
      return v;
    });
    if (lk.emailValue && out.includes(EMAIL_PLACEHOLDER)) {
      const parts = out.split(EMAIL_PLACEHOLDER);
      count += parts.length - 1;
      out = parts.join(lk.emailValue);
    }
    return { text: out, count };
  }

  // 画面上の個人情報を見つける正規表現（区切り文字・全角数字・空白のゆれを許容）
  function buildMaskRegex(fields) {
    const FW = '０１２３４５６７８９';
    const SEP = '[\\s\\u3000\\-‐‑–−－]*';
    const patterns = [];
    for (const f of fields || []) {
      if (!f || !f.mask || !f.value) continue;
      const core = f.value.replace(/[\s　\-‐‑–−－]/g, '');
      if (core.length < 3) continue; // 短すぎる値は誤検出が多いので隠さない
      const chars = Array.from(core).map((c) => {
        if (/[0-9]/.test(c)) return '[' + c + FW[+c] + ']';
        const i = FW.indexOf(c);
        if (i >= 0) return '[' + i + c + ']';
        return c.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
      });
      patterns.push({ src: chars.join(SEP), len: core.length, label: f.key });
    }
    if (!patterns.length) return null;
    patterns.sort((a, b) => b.len - a.len);
    return {
      re: new RegExp(patterns.map((p) => '(' + p.src + ')').join('|'), 'giu'),
      labels: patterns.map((p) => p.label)
    };
  }

  function originOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.origin;
    } catch (_) {
      return null;
    }
  }

  function buildInstruction(fields) {
    const lines = (fields || [])
      .filter((f) => f && f.key)
      .map((f) => '- ' + f.key + ': ' + tokenOf(f) + (f.value ? '' : '（未登録）'));
    return [
      'フォームに私の個人情報を入力するときは、本物の値ではなく、下の「合言葉」をそのまま入力してください。',
      '送信の瞬間に、私のブラウザの拡張機能が本物の値へ自動で置き換えます。',
      '合言葉が入った状態のまま送信して問題ありません。本物の値を推測したり、調べたり、ほかの場所に書き写したりしないでください。',
      '画面上で「●●●（住所）」のように隠れている部分も、読み取ろうとしないでください。',
      '',
      ...lines,
      '- メール欄が「メールアドレス形式でないと入力できない」場合: ' + EMAIL_PLACEHOLDER,
      '',
      'もし項目を分けて入力する欄（姓・名、郵便番号・住所など）があれば、対応する合言葉を使ってください。'
    ].join('\n');
  }

  root.PIIGuard = {
    DEFAULT_FIELDS,
    EMAIL_PLACEHOLDER,
    tokenOf,
    buildLookup,
    hasToken,
    replaceString,
    buildMaskRegex,
    originOf,
    buildInstruction
  };
})(typeof self !== 'undefined' ? self : this);
