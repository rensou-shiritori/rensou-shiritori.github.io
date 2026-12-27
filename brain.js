/* ミニくーちゃん：連想度を自分で計算する小さな審判。外部のAIは使わない。
   1. 言葉の意味を128個の数で表したデータ（data/）で、意味の近さと思いつきやすさを出す
   2. 外部の資料を検索して、2つの言葉が本当に一緒に使われているかを調べる
   それぞれ25点、合計100点。同じ言葉の組なら、資料の中身が変わらない限り同じ点になる。 */
const Brain = (() => {
  const DIM = 128, SOURCE = 'https://ja.wikipedia.org/w/api.php', PAGES = 1.45e6;
  let W = [], V = null, norm = null; const byRead = new Map(), bySurf = new Map(), cache = new Map();
  const hira = s => String(s ?? '').normalize('NFKC').replace(/[\s・、。!?「」]/g, '').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
  const isKana = s => /^[ぁ-ゖ][ぁ-ゖー]*$/.test(s);
  const push = (m, k, v) => m.has(k) ? m.get(k).includes(v) || m.get(k).push(v) : m.set(k, [v]);
  const clamp = (x, a = 0, b = 25) => Math.round(Math.min(b, Math.max(a, x)));

  function init(text, buf) {
    V = new Int8Array(buf);
    W = text.trimEnd().split('\n').map((l, i) => {
      const [s, r, show, al] = l.split('\t');
      const w = { s, r: r.split('/'), show: show || s };
      push(bySurf, s, i); w.r.forEach(y => push(byRead, y, i));
      if (al) al.split('/').forEach(a => { push(bySurf, a, i); const k = hira(a); if (isKana(k)) push(byRead, k, i); });
      return w;
    });
    norm = new Float32Array(W.length);
    for (let i = 0; i < W.length; i++) { let n = 0; for (let j = i * DIM, e = j + DIM; j < e; j++) n += V[j] * V[j]; norm[i] = Math.sqrt(n) || 1; }
  }
  const vec = i => { const o = new Float32Array(DIM); for (let j = 0; j < DIM; j++) o[j] = V[i * DIM + j] / norm[i]; return o; };
  const dot = (a, b) => { let s = 0; for (let j = 0; j < DIM; j++) s += a[j] * b[j]; return s; };
  const simAll = v => { const o = new Float32Array(W.length); for (let i = 0, k = 0; i < o.length; i++) { let s = 0; for (let j = 0; j < DIM; j++) s += v[j] * V[k++]; o[i] = s / norm[i]; } return o; };

  /* 入力した言葉を辞書から探す。かなの時は同じ読みの言葉をすべて候補にする */
  function find(word) {
    const w = String(word).normalize('NFKC').replace(/\s/g, ''), k = hira(w), kanaOnly = isKana(k);
    const look = x => kanaOnly && !(/[ァ-ヶ]/.test(x) && bySurf.has(x)) ? byRead.get(hira(x)) : bySurf.get(x);
    if (taught.has(k)) return { word: w, ids: [], reads: [k], known: true };
    let ids = look(w), pre = '';
    if (!ids && /^[おご御]./.test(w)) { ids = look(w.slice(1)); pre = hira(w[0] === '御' ? 'お' : w[0]); }
    const reads = kanaOnly ? [k] : ids ? [...new Set(ids.flatMap(i => W[i].r))].map(r => pre + r) : [];
    return { word: w, ids: ids || [], reads, known: !!ids };
  }
  /* 辞書にない長い言葉は、知っている部分に分けて意味を足し合わせる */
  function pieces(word) {
    const w = String(word).normalize('NFKC'), m = isKana(hira(w)) ? byRead : bySurf, s = m === byRead ? hira(w) : w, out = [];
    for (let i = 0; i < s.length;) {
      let n = Math.min(10, s.length - i);
      for (; n > 0; n--) { const h = m.get(s.slice(i, i + n)); if (h && (n > 1 || /[一-龥]/.test(s[i]))) { out.push(Math.min(...h)); break; } }
      i += Math.max(1, n);
    }
    return out;
  }
  /* 「月」のつもりの「つき」が選ばれてしまう、単独では使わない言葉 */
  const PART = new Set(['付き', '附き', '付', '着き', '吐き']);
  function meanings(word) {
    const f = find(word), tw = taught.get(hira(word));
    if (tw) return [{ id: -1, v: tw.v, term: tw.show, taught: true }];
    if (f.known) {
      /* 同じ読みの言葉は、珍しいものほど選ばれにくくする */
      const own = f.ids.filter(i => !PART.has(W[i].s)), ids = (own.length ? own : f.ids).slice().sort((x, y) => x - y).slice(0, 6), base = Math.max(ids[0], 300);
      return ids.map(i => ({ id: i, v: vec(i), term: W[i].show, rare: Math.max(0, Math.log10(i / base)) * .12 }));
    }
    const p = pieces(word); if (!p.length) return [{ id: -1, v: null, term: f.word }];
    const v = new Float32Array(DIM); for (const i of p) { const x = vec(i); for (let j = 0; j < DIM; j++) v[j] += x[j]; }
    const n = Math.sqrt(dot(v, v)) || 1; return [{ id: -1, v: v.map(x => x / n), term: f.word }];
  }

  async function lookup(params, signal) {
    const url = SOURCE + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', ...params });
    if (cache.has(url)) return cache.get(url);
    const c = new AbortController(), t = setTimeout(() => c.abort(), 6000), stop = () => c.abort();
    signal?.addEventListener('abort', stop);
    try {
      const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw Error('lookup ' + r.status);
      const j = await r.json(); if (j.error) throw Error(j.error.code);
      cache.set(url, j.query); return j.query;
    } finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
  }
  const hits = async (terms, signal) => (await lookup({ list: 'search', srlimit: '1', srprop: '', srinfo: 'totalhits', srsearch: terms.map(t => '"' + t.replace(/"/g, '') + '"').join(' ') }, signal)).searchinfo.totalhits;
  /* 2語が両方出てくる文章を調べ、件数と、同じ文の中に並んで出てくる数を返す */
  async function together(a, b, signal) {
    const q = t => '"' + t.replace(/"/g, '') + '"';
    const r = await lookup({ list: 'search', srlimit: '20', srprop: 'snippet', srinfo: 'totalhits', srsearch: q(a) + ' ' + q(b) }, signal);
    const same = (r.search || []).filter(x => String(x.snippet || '').replace(/<[^>]*>/g, '').split(/[。\n]|\.\.\./).some(t => apart(t, a, b))).length;
    return { total: r.searchinfo.totalhits, same };
  }
  /* 文の中にaとbが別々に出てくるか（「水着」の中の「水」のような重なりは数えない） */
  const apart = (t, a, b) => { const [x, y] = a.length >= b.length ? [a, b] : [b, a]; return t.includes(x) && t.split(x).some(u => u.includes(y)); };
  /* 本当に一緒に使われているかを点にする。
     どの文章にもよく出る言葉どうしは、たまたま同じ所に出るだけなので、偶然の何倍出ているか(lift)で割り引く */
  function usage(na, nb, ab, same) {
    if (!(ab >= 3 && na > 0 && nb > 0)) return { to: 0, dep: 0, use: 0, share: 0 };
    const lift = ab * PAGES / (na * nb), share = ab / Math.min(na, nb), pmi = Math.log(lift);
    if (lift < 2) return { to: 0, dep: 0, use: 0, share };
    const proof = Math.min(1, .3 + same * .14), sure = Math.min(1, pmi / Math.log(8));
    const npmi = pmi / Math.max(.1, -Math.log(ab / PAGES));
    return { to: clamp((npmi - .1) / .4 * 25 * proof), dep: clamp((Math.log10(share) + 2.3) / 1.8 * 25 * proof * sure), use: lift >= 3 && same >= 3 ? (lift >= 8 && same >= 6 ? 3 : 2) : 0, share };
  }
  /* 辞書にない言葉が資料の見出しにあるか */
  async function exists(word, signal) {
    const k = hira(word), kata = k.replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 96));
    const q = await lookup({ titles: [...new Set([word, k, kata])].join('|').replace(/[#<>[\]{}]/g, ''), redirects: '1' }, signal);
    return (q.pages || []).some(p => !p.missing && !p.invalid);
  }

  const nearPt = c => clamp((c - .05) / .55 * 25), quickPt = r => clamp(25 * (1 - Math.log10(r + 1) / Math.log10(50000)));
  const LINE = { soft: 16, mid: 22, hard: 40 };

  /* 2語の両方に近い、よく使う言葉を1つ探す（コメント用） */
  const NGWORD = /[性死殺姦淫裸]|エロ|セックス|アダルト/;
  function bridge(A, B, a, b, words) {
    let best = -1, bs = .38;
    for (let i = 300; i < 9000; i++) {
      const m = Math.min(A[i], B[i]); if (m <= bs) continue;
      const s = W[i].show; if (!/^[一-龥々][一-龥々ぁ-ん]+$|^[ァ-ヶー]{3,}$/.test(s) || NGWORD.test(s) || i === a.id || i === b.id || words.some(w => w.includes(s) || s.includes(w) || W[i].r.includes(hira(w)))) continue;
      best = i; bs = m;
    }
    return best < 0 ? '' : W[best].show;
  }

  async function judge(prev, word, level, signal) {
    let top = null;
    for (const a of meanings(prev)) {
      if (!a.v) continue; const A = simAll(a.v);
      for (const b of meanings(word)) {
        if (!b.v || a.id >= 0 && a.id === b.id) continue;
        const c = dot(a.v, b.v), e = c - (a.rare || 0) - (b.rare || 0); if (top && e <= top.e) continue;
        top = { a, b, c, e, A };
      }
    }
    let near = 0, quick = 0, br = '';
    if (top) {
      const B = simAll(top.b.v); let ra = 0, rb = 0;
      for (let i = 0; i < W.length; i++) { if (top.A[i] > top.c + 1e-6 && i !== top.a.id) ra++; if (B[i] > top.c + 1e-6 && i !== top.b.id) rb++; }
      near = nearPt(top.e); quick = quickPt(Math.min(ra, rb));
      /* 教わった言葉は、説明の書き方で点をかせげないように合計60点までにする */
      if (top.a.taught || top.b.taught) { near = Math.min(15, near); quick = Math.min(15, quick); }
      br = bridge(top.A, B, top.a, top.b, [prev, word, top.a.term, top.b.term]);
    }
    const ta = top ? top.a.term : prev, tb = top ? top.b.term : word;
    let parts, looked = true, use = 0, share = 0;
    try {
      const [na, nb, r] = await Promise.all([hits([ta], signal), hits([tb], signal), together(ta, tb, signal)]);
      const g = usage(na, nb, r.total, r.same); use = g.use; share = g.share;
      const cap = top?.a.taught || top?.b.taught ? 15 : 25;
      parts = [['意味', near], ['思いつき', quick], ['使われ方', Math.min(cap, g.to)], ['濃さ', Math.min(cap, g.dep)]];
    } catch (e) { if (signal?.aborted) throw e; looked = false; parts = [['意味', near * 2], ['思いつき', quick * 2]]; }
    const base = parts.reduce((x, y) => x + y[1], 0), mem = recall(prev, word, top?.a.v, top?.b.v);
    const plus = Math.min(100 - base, Math.max(mem.exact - base, base < 60 ? mem.add : 0, 0)); if (plus) parts.push(['教わった', plus]);
    const score = base + plus, link = score >= LINE[level];
    const pair = `「${ta}」と「${tb}」`;
    const note = plus && base < LINE[level] && link ? (mem.exact ? 'この連想は前に教わったよ！' : '前に教わった連想と似てるね！') : !link ? `${pair}は、調べてもあまり結びつきが見つからなかったよ。`
      : score >= 75 ? `${pair}はばっちりの連想！` + (br ? `「${br}」つながりだね。` : '')
      : use > 2 || use >= 2 && !br ? (share >= .15 ? `${pair}は、同じ文の中でよく一緒に使われてるね。` : `${pair}は、同じ文の中で一緒に使われることがあるね。`)
      : br ? `どちらも「${br}」に近い言葉だね。`
      : near + quick >= 24 ? '意味が近い言葉だね。'
      : 'はっきりした決め手はないけど、少しつながりを感じるからOK！';
    return { link, score, parts, note, looked, cos: top?.c ?? 0 };
  }

  /* ---- 説明から学ぶ ---- */
  const STOP = new Set('から まで ので のに です ます する した して ため とき よう こと もの ある いる なる いう って とか など だから けど それ これ あれ この その なんか なんとなく みたい やつ ところ ほう ように という している される できる ほら ただ から'.split(' '));
  /* 説明文から、意味の分かる言葉を取り出す */
  function words(why, skip = new Set()) {
    const ids = [], s = String(why).normalize('NFKC');
    for (let i = 0; i < s.length;) {
      let step = 1;
      for (let n = Math.min(9, s.length - i); n > 0; n--) {
        const t = s.slice(i, i + n); if (STOP.has(t)) { step = n; break; }
        const h = bySurf.get(t) || (n > 1 && /^([ぁ-ゖー]+|[ァ-ヶー]+)$/.test(t) ? byRead.get(hira(t)) : null);
        if (h && (n > 1 || /[一-龥]/.test(t))) { const g = h.filter(x => x > 200 && !skip.has(x)).sort((a, b) => a - b).slice(0, 3); if (g.length) ids.push(g); step = n; break; }
      }
      i += step;
    }
    return ids;
  }
  /* 2つの言葉のつながりを説明されたとき。説明の中の言葉が、
     (1) 前後の両方に近い、または (2) 片方ずつに近い2語で、その2語どうしも近い、なら理解できたとみなす */
  function appeal(prev, word, why, level = 'mid') {
    const pa = meanings(prev).filter(x => x.v), pb = meanings(word).filter(x => x.v), skip = new Set([...find(prev).ids, ...find(word).ids]);
    const near = (P, v) => Math.max(0, ...P.map(p => dot(p.v, v) - (p.rare || 0)));
    const xs = words(why, skip).flat().map(i => { const v = vec(i); return { i, v, a: near(pa, v), b: near(pb, v) }; });
    let best = 0, via = '';
    for (const x of xs) {
      const m = Math.min(x.a, x.b); if (m > best) { best = m; via = W[x.i].show; }
      if (x.a > .3) for (const y of xs) if (y !== x && y.b > .3) { const t = Math.min(x.a, y.b, dot(x.v, y.v) + .1) * .8; if (t > best) { best = t; via = W[x.i].show + '」と「' + W[y.i].show; } }
    }
    const link = best >= { soft: .11, mid: .14, hard: .22 }[level], score = clamp(15 + best * 50, 0, 45);
    return { link, score, parts: [['説明', score]], note: link ? `「${via}」でつながるんだね、納得！ 覚えたよ。` : 'その説明だと、まだつながりが見えなかったよ。' };
  }
  let pairs = [], taught = new Map();
  const canon = w => { const f = find(w); return f.reads[0] || hira(w); };
  const okText = (s, n) => typeof s === 'string' && s.trim().length > 0 && s.length <= n;
  /* つながりを1つ覚える。説明を自分で理解できたものだけ受け入れる。
     trusted は本体に組み込み済みのもの（確認が済んでいるので、そのまま使う） */
  function learnPair(e, trusted) {
    if (!e || !okText(e.a, 20) || !okText(e.b, 20) || !trusted && !okText(e.why, 80)) return false;
    const ka = canon(e.a), kb = canon(e.b); if (ka === kb || pairs.some(p => p.ka === ka && p.kb === kb || p.ka === kb && p.kb === ka)) return false;
    const r = trusted ? { score: clamp(+e.s || 35, 15, 60) } : appeal(e.a, e.b, e.why, 'soft'); if (!r.link && !trusted) return false;
    const vs = w => meanings(w).filter(x => x.v).slice(0, 2);
    pairs.push({ ka, kb, va: vs(e.a), vb: vs(e.b), score: r.score }); return r.score;
  }
  /* 知らない言葉を1つ覚える。説明に出てくる言葉の意味を平均して、その言葉の意味にする */
  function learnWord(e) {
    if (!e || !okText(e.w, 20) || !okText(e.why, 80)) return false;
    const k = hira(e.w); if (!isKana(k) || k.length < 2 || find(e.w).known) return false;
    const xs = words(e.why); if (xs.length < 2) return false;
    const v = new Float32Array(DIM); for (const g of xs) { const x = vec(g[0]); for (let j = 0; j < DIM; j++) v[j] += x[j]; }
    const n = Math.sqrt(dot(v, v)) || 1; taught.set(k, { v: v.map(x => x / n), show: e.w }); return true;
  }
  /* 教わったつながりを使う。同じ組なら教わった点、よく似た組なら近さに応じた点を足す */
  function recall(prev, word, a, b) {
    const ka = canon(prev), kb = canon(word); let best = { exact: 0, add: 0 };
    const near = (x, P) => x ? Math.max(0, ...P.map(p => dot(p.v, x))) : 0;
    for (const p of pairs) {
      if (p.ka === ka && p.kb === kb || p.ka === kb && p.kb === ka) best.exact = Math.max(best.exact, p.score);
      for (const [A, B] of [[p.va, p.vb], [p.vb, p.va]]) { const x = near(a, A), y = near(b, B); if (x > .55 && y > .55) best.add = Math.max(best.add, clamp(p.score * x * y)); }
    }
    return best;
  }
  /* 説明文から、意味を決めている言葉だけを取り出す（本体には説明文そのものを残さない） */
  const gist = why => words(why).map(g => W[g[0]].s).slice(0, 8).join(' ');
  const clean = s => !NGWORD.test(s);
  const forget = () => { pairs = []; taught = new Map(); };
  const hasSense = w => find(w).known || pieces(w).length > 0;

  /* ヒント：次の音で始まる、近い意味のよく使う言葉 */
  function hint(prev, starts, used) {
    let best = null;
    for (const a of meanings(prev)) {
      if (!a.v) continue; const A = simAll(a.v);
      for (let i = 100; i < 20000; i++) {
        if (A[i] < .15 || best && A[i] <= best.s || i === a.id || NGWORD.test(W[i].s)) continue;
        const r = W[i].r.find(y => y.length > 1 && starts(y) && !/[んー]$/.test(y) && !used.includes(y)); if (!r) continue;
        best = { s: A[i], r };
      }
    }
    if (!best) return null;
    const r = best.r; return r.length + '文字で「' + r[0] + (r.length > 3 ? r[1] : '') + '○'.repeat(r.length - (r.length > 3 ? 2 : 1)) + '」';
  }
  return { init, find, exists, judge, appeal, hint, usage, apart, learnPair, learnWord, gist, clean, forget, hasSense, hira, isKana, ready: () => !!V };
})();
if (typeof module !== 'undefined') module.exports = Brain;
