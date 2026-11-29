// 共通ロジック（content / popup / options / approve / background から読み込む）
(function (root) {
  const DEFAULT_FIELDS = [
    { id: 'name', key: '氏名', alias: 'name', mask: true },
    { id: 'last_name', key: '姓', alias: 'last_name', mask: false },
    { id: 'first_name', key: '名', alias: 'first_name', mask: false },
    { id: 'name_kana', key: 'フリガナ', alias: 'name_kana', mask: true },
    { id: 'zip', key: '郵便番号', alias: 'zip', mask: true },
    { id: 'prefecture', key: '都道府県', alias: 'prefecture', mask: false },
    { id: 'city', key: '市区町村', alias: 'city', mask: false },
    { id: 'street', key: '番地', alias: 'street', mask: true },
    { id: 'building', key: '建物', alias: 'building', mask: false },
    { id: 'address', key: '住所', alias: 'address', mask: true },
    { id: 'phone', key: '電話', alias: 'phone', mask: true },
    { id: 'email', key: 'メール', alias: 'email', mask: true },
    { id: 'birthday', key: '生年月日', alias: 'birthday', mask: true }
  ];

  // type="email" の欄は {{メール}} だと入力チェックで弾かれるため、メール形式の合言葉も用意する
  const EMAIL_PLACEHOLDER = 'pii.email@example.com';
  const EMAIL_NAME = '@email'; // 内部的な名前

  const TOKEN_RE = /[{｛]{2}\s*([^{}｛｝\s][^{}｛｝]*?)\s*[}｝]{2}/g;
  const ENCODED_TOKEN_RE = /(?:%7B|%EF%BD%9B){2}((?:(?!%7D|%EF%BD%9D).)+?)(?:%7D|%EF%BD%9D){2}/gi;
  const ENC_EMAIL = encodeURIComponent(EMAIL_PLACEHOLDER);

  const tokenOf = (field) => '{{' + field.key + '}}';

  function hasToken(s) {
    if (typeof s !== 'string' || !s) return false;
    TOKEN_RE.lastIndex = 0;
    ENCODED_TOKEN_RE.lastIndex = 0;
    return TOKEN_RE.test(s) || ENCODED_TOKEN_RE.test(s) ||
      s.includes(EMAIL_PLACEHOLDER) || s.includes(ENC_EMAIL);
  }

  // 文字列に含まれる合言葉の「名前」を集める（値は不要）
  function extractNames(s, into) {
    const set = into || new Set();
    if (typeof s !== 'string' || !s) return set;
    for (const m of s.matchAll(TOKEN_RE)) set.add(m[1].trim());
    for (const m of s.matchAll(ENCODED_TOKEN_RE)) {
      try { set.add(decodeURIComponent(m[1].replace(/\+/g, ' ')).trim()); } catch (_) { /* skip */ }
    }
    if (s.includes(EMAIL_PLACEHOLDER) || s.includes(ENC_EMAIL)) set.add(EMAIL_NAME);
    // JSON 内のエスケープ（{ 等）は対象外
    return set;
  }

  // 合言葉の名前 → フィールド定義
  function resolveName(fields, name) {
    if (name === EMAIL_NAME) return (fields || []).find((f) => f.alias === 'email') || null;
    const lower = name.toLowerCase();
    return (fields || []).find((f) => f.key === name || (f.alias && f.alias === lower)) || null;
  }

  // { 名前: 値 } から置き換え用の辞書を作る
  function lookupFromValues(values) {
    const map = new Map();
    let emailValue = '';
    for (const [k, v] of Object.entries(values || {})) {
      if (!v) continue;
      if (k === EMAIL_NAME) emailValue = v;
      else { map.set(k, v); map.set(k.toLowerCase(), v); }
    }
    return { map, emailValue };
  }

  function lookup(lk, name) {
    const n = name.trim();
    return lk.map.has(n) ? lk.map.get(n) : lk.map.get(n.toLowerCase());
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
    if (lk.emailValue && out.includes(ENC_EMAIL)) {
      const parts = out.split(ENC_EMAIL);
      count += parts.length - 1;
      out = parts.join(encodeURIComponent(lk.emailValue));
    }

    const r = replaceRaw(out, lk);
    return { text: r.text, count: count + r.count };
  }

  // 画面上の個人情報を見つける正規表現（区切り文字・全角数字・空白のゆれを許容）
  // fields は値（value）入り。返り値はメッセージで送れるよう文字列のみ。
  function buildMaskPattern(fields) {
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
      source: patterns.map((p) => '(' + p.src + ')').join('|'),
      flags: 'giu',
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
      .map((f) => '- ' + f.key + ': ' + tokenOf(f) + (f.hasValue ? '' : '（未登録）'));
    return [
      'フォームに私の個人情報を入力するときは、本物の値ではなく、下の「合言葉」をそのまま入力してください。',
      '送信の瞬間に、私のブラウザの拡張機能が本物の値へ自動で置き換えます（送信時に私が別ウィンドウで承認します）。',
      '合言葉が入った状態のまま送信して問題ありません。本物の値を推測したり、調べたり、ほかの場所に書き写したりしないでください。',
      '画面上で「●●●（住所）」のように隠れている部分も、読み取ろうとしないでください。',
      'PII Guard の承認ウィンドウや設定画面は操作しないでください。',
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
    EMAIL_NAME,
    tokenOf,
    hasToken,
    extractNames,
    resolveName,
    lookupFromValues,
    replaceString,
    buildMaskPattern,
    originOf,
    buildInstruction
  };
})(typeof self !== 'undefined' ? self : this);
