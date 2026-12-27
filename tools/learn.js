/* ゲームから届いた「覚えたこと」を確認して data/learned.json に書き足す（GitHub Actionsから実行） */
const fs = require('fs'), path = require('path'), Brain = require('../brain.js');
const at = f => path.join(__dirname, '..', 'data', f), read = f => JSON.parse(fs.readFileSync(at(f), 'utf8'));
const MAX_RUN = 100, MAX_ALL = 3000, WAIT = 60 * 864e5;
(async () => {
  let text = '';
  if (process.env.INBOX_FILE) text = fs.readFileSync(process.env.INBOX_FILE, 'utf8');
  else if (process.env.INBOX) { const r = await fetch(process.env.INBOX + '/json?poll=1&since=12h'); if (!r.ok) throw Error('inbox ' + r.status); text = await r.text(); }
  const buf = fs.readFileSync(at('vectors.bin'));
  Brain.init(fs.readFileSync(at('words.txt'), 'utf8'), buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  const data = read('learned.json'); let pend = read('pending.json').filter(p => Date.now() - p.t < WAIT);
  data.words.forEach(e => Brain.learnWord(e)); data.pairs.forEach(e => Brain.learnPair(e, true));
  const str = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !/[<>{}\\\n]|https?:/.test(s) && Brain.clean(s);
  const got = []; for (const l of text.split('\n')) try { const m = JSON.parse(l); if (m.event === 'message') got.push(JSON.parse(m.message)); } catch {}
  if (process.env.ENTRY) got.push(JSON.parse(process.env.ENTRY));
  let n = 0;
  /* 言葉を先に見る。その言葉を使ったつながりも、同じ回で入れられるように */
  for (const e of got) {
    if (!e || !str(e.w, 20) || !str(e.why, 80) || !/^[a-z0-9]{4,12}$/.test(e.by) || n >= MAX_RUN || data.words.length >= MAX_ALL) continue;
    const key = Brain.hira(e.w), why = Brain.gist(e.why); if (Brain.find(e.w).known || why.split(' ').length < 2) continue;
    const p = pend.find(x => x.key === key);
    if (!p) { if (pend.length < 1000) pend.push({ key, by: e.by, t: Date.now() }); continue; }
    if (p.by === e.by) continue;
    if (Brain.learnWord({ w: e.w, why })) { data.words.push({ w: e.w, why }); n++; pend = pend.filter(x => x !== p); }
  }
  for (const e of got) {
    if (!e || !str(e.a, 20) || !str(e.b, 20) || !str(e.why, 80) || n >= MAX_RUN || data.pairs.length >= MAX_ALL) continue;
    if (!Brain.hasSense(e.a) || !Brain.hasSense(e.b) || !Brain.appeal(e.a, e.b, e.why, 'mid').link) continue;
    const s = Brain.learnPair({ a: e.a, b: e.b, why: e.why }); if (s) { data.pairs.push({ a: e.a, b: e.b, s }); n++; }
  }
  const arr = x => x.length ? '[\n' + x.map(e => '  ' + JSON.stringify(e)).join(',\n') + '\n ]' : '[]';
  fs.writeFileSync(at('learned.json'), `{\n "words": ${arr(data.words)},\n "pairs": ${arr(data.pairs)}\n}\n`);
  fs.writeFileSync(at('pending.json'), JSON.stringify(pend, null, 1) + '\n');
  console.log(`届いた数 ${got.length}、組み込んだ数 ${n}`);
})().catch(e => { console.error(e); process.exit(1); });
