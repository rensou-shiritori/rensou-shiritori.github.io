"""ミニくーちゃんの言葉データを作る。
使うもの: spaCy ja_core_news_lg 3.8.0 の vocab(chiVe 1.1 のベクトル)、SudachiDict(よみ・品詞)、wordfreq(表記の選択)
実行: python3 tools/build_words.py <ja_core_news_lg の vocab フォルダ> data
"""
import sys, re, json, collections
import numpy as np, msgpack
from spacy.strings import hash_string
from sudachipy import dictionary
from wordfreq import get_frequency_dict
src, out = sys.argv[1], sys.argv[2]
N, DIM = 50000, 128
V = np.load(src + '/vectors', mmap_mode='r')
row = msgpack.unpackb(open(src + '/key2row', 'rb').read(), strict_map_key=False)
strs = json.load(open(src + '/strings.json'))
sd = dictionary.Dictionary(dict='core'); tok = sd.tokenizer(); fd = get_frequency_dict('ja', wordlist='best')
ok = re.compile(r'^[ぁ-んァ-ヶー一-龥々]{1,14}$')
hira = lambda s: re.sub('[ァ-ヶ]', lambda c: chr(ord(c[0]) - 96), s)
def readings(w):
    r = []
    for m in sd.lookup(w):
        p = m.part_of_speech()
        if p[0] not in ('名詞', '代名詞', '動詞', '形容詞', '形状詞', '副詞', '感動詞') or p[1] == '数詞' or p[2] == '人名' and p[3] in ('姓', '名'): continue
        if p[0] in ('動詞', '形容詞') and not p[5].startswith('終止形-一般'): continue
        y = hira(m.reading_form())
        if re.match('^[ぁ-ゖ][ぁ-ゖー]*$', y) and y not in r: r.append(y)
    # 「ダネ」「ガネ」のような連濁だけのよみは外す
    un = str.maketrans('がぎぐげござじずぜぞだぢづでどばびぶべぼ', 'かきくけこさしすせそたちつてとはひふへほ')
    return [y for y in r if not (y[0] != y[0].translate(un) and y[0].translate(un) + y[1:] in r)]
ent = {}
for s in strs:
    r = row.get(hash_string(s))
    if r is None or not ok.match(s): continue
    y = readings(s)
    if not y or len(s) == 1 and re.match('[ぁ-んァ-ヶー]', s): continue
    ent[s] = (r, y)
top = sorted(ent, key=lambda s: ent[s][0])[:N]; idx = {s: i for i, s in enumerate(top)}
# 表記ゆれ(りんご/リンゴ → 林檎)
alias = collections.defaultdict(list)
for w, f in fd.items():
    if w in idx or not ok.match(w) or len(w) < 2: continue
    m = tok.tokenize(w)
    if len(m) == 1 and m[0].normalized_form() in idx and m[0].dictionary_form() == w: alias[m[0].normalized_form()].append((f, w))
X = np.array(V[[ent[s][0] for s in top]], dtype='f4')
X /= np.linalg.norm(X, axis=1, keepdims=True) + 1e-9; X -= X.mean(0); X /= np.linalg.norm(X, axis=1, keepdims=True) + 1e-9
P = X @ np.linalg.eigh(X.T @ X)[1][:, -DIM:]; P /= np.linalg.norm(P, axis=1, keepdims=True)
Q = np.clip(np.round(P / np.abs(P).max(1, keepdims=True) * 127), -127, 127).astype('i1'); Q.tofile(out + '/vectors.bin')
with open(out + '/words.txt', 'w') as f:
    for s in top:
        al = [w for _, w in sorted(alias[s], reverse=True)][:6]
        show = al[0] if al and fd.get(al[0], 0) > 1.5 * fd.get(s, 0) else s
        f.write('\t'.join([s, '/'.join(ent[s][1]), show if show != s else '', '/'.join(al)]).rstrip('\t') + '\n')
print(len(ent), len(top))
