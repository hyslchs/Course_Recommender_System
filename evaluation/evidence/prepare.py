"""Rebuild the index and collect masked excerpts. Run from the repository root."""
from collections import defaultdict
from pathlib import Path
from time import perf_counter_ns
import hashlib
import re
import unicodedata
import numpy as np
import orjson

HERE = Path(__file__).resolve().parent
TEMP = Path('tmp/evidence')
BUNDLE = Path('new-vector-data/1151-embeddinggemma-768')
SOURCE = Path('tmp/course_refresh_20260826/data/canonical/course_outlines_1151.jsonl')


def read(p):
    return orjson.loads(Path(p).read_bytes())


def digest(b):
    return hashlib.sha256(b).hexdigest()


def clean(text):
    return ' '.join(re.sub(r'https?://\S+|[^\s@]+@[^\s@]+|09\d{2}[- ]?\d{3}[- ]?\d{3}', ' ', text or '').split())


def norm(s):
    return unicodedata.normalize('NFKC', s).lower()


def features(t):
    words = set()
    for w in re.findall(r'[a-z][a-z0-9]*[+#]*|[\u3400-\u9fff]+', norm(t)):
        if w.isascii():
            words.add(w)
        else:
            words.update(w[i:i+2] for i in range(len(w)-1))
    return words - set('使用 學習 如何 自己 進行 以及 應用 能夠 了解 相關 練習 製作'.split())


def generic(t):
    return not re.sub(r'期[中末](?:考試?|評量|報告|測驗)|課程(?:介紹|說明|導論)|(?:國定)?假日|放假|停課|'
                      r'彈性自主學習週?|midterm|final|exams?|course introduction|holiday|[\W_0-9]', '', norm(t))


def clip(text, keys):
    if len(text) <= 64:
        return text
    t = norm(text)
    hit = min((t.find(k) for k in keys if k in t), default=0)
    i = max(0, min(hit-14, len(text)-64))
    return ('…' if i else '') + text[i:i+64] + ('…' if i+64<len(text) else '')


def choose(query, parts, sims, objective):
    keys = features(query)

    def overlap(t):
        return len(keys & features(t)) / max(1,len(keys))

    order = sorted(range(len(parts)), key=lambda i: -sims[i])
    a = order[:2]
    lo, hi = min(sims, default=0), max(sims, default=0)
    sem = [(s-lo)/max(hi-lo,1e-9) for s in sims]
    txt = [p['text'] for p in parts]
    lex = [overlap(t) for t in txt]
    b = sorted(order, key=lambda i: -(2*sem[i]+lex[i]))[:2]
    info = [min(1, len(set(re.findall(r'\w', norm(t))))/16) for t in txt]
    c = []
    for i in sorted(order, key=lambda j: -(6*sem[j]+3*lex[j]+info[j])):
        x = features(txt[i])
        if generic(txt[i]) or any(len(x&y)/max(1,len(x|y))>=.68 for y in (features(txt[j]) for j in c)):
            continue
        c.append(i)
        if len(c)==2:
            break
    sentences = [s.strip() for s in re.split(r'[。；;！？\n]|(?<=\.)\s+',objective) if s.strip()]
    obj = max(sentences,key=overlap,default='')
    use = overlap(obj)>0 and not generic(obj)
    n = len(parts)
    d = c[:1]+[n] if use else c
    # Exploratory E: keep the first weekly excerpt. Fill slot two only on a
    # strict increase in visible query terms over D's second excerpt.
    e = d[:]
    if c:
        missing = keys - features(clip(txt[c[0]],keys))
        def gain(t):
            return len(missing & features(clip(t,keys)))
        baseline = gain(obj if use else txt[d[1]]) if len(d)>1 else 0
        eligible = [i for i in order if i!=c[0] and not generic(txt[i]) and gain(txt[i])>baseline]
        if eligible:
            e = [c[0],max(eligible,key=lambda i: gain(txt[i]))]
    shown = {}
    for i in sorted(set(a+b+c+d+e)):
        text = clip(obj if i==n else txt[i],keys)
        shown[i] = dict(text=text, weeks=[] if i==n else parts[i]['weeks'], sim=None if i==n else sims[i])
    strong = (use and overlap(shown[n]['text'])>=.6
              and sum(overlap(clip(t,keys))>=.5 and not generic(t) for t in txt)>=2)
    kind = '課程主軸相關' if strong else '目標提及相關詞' if use else (
        '部分單元提及相關詞' if any(overlap(shown[i]['text']) for i in c) else '僅供延伸參考' if c else '資料不足')
    return shown, dict(A=a,B=b,C=c,D=d,E=e), kind


def catalog():
    frozen = read('tmp/chunking/chunks.json')
    assert frozen['ids']==[r['course_id'] for r in read(BUNDLE/'embedding-index.json')['rows']]
    with np.load(BUNDLE/'weekly-embeddings-v1.npz',allow_pickle=False) as w:
        vectors, refs, offsets = (w[k] for k in ('vectors','refs','offsets'))
    prev = np.load('tmp/chunking/vectors.npy',mmap_mode='r')
    raw, sha = {}, hashlib.sha256()
    with SOURCE.open('rb') as stream:
        for line in stream:
            sha.update(line)
            doc = orjson.loads(line)
            course, outline = doc['course'], doc['outline']
            weeks = defaultdict(list)
            for row in outline['weekly_progress']:
                fields = (' '.join((row.get(k) or '').split()) for k in ('topic','unit'))
                t = ' '.join(dict.fromkeys(filter(None,fields)))
                if t and row['week'] not in weeks[t]:
                    weeks[t].append(row['week'])
            raw[str(course['course_id'])] = (course['name_zh'],weeks,outline['learning_objectives'].get('objective') or '')
    assert sha.hexdigest()==frozen['sha256']
    data, mapping = {}, {}
    for j,cid in enumerate(frozen['ids']):
        name, weeks, obj = raw[cid]
        parts = []
        for (t,nums),(idx,saved),ref in zip(weeks.items(),frozen['index']['C'][j],refs[offsets[j]:offsets[j+1]],strict=True):
            assert nums==saved and frozen['texts'][idx]==f'title: {name} | text: {t}'
            assert np.array_equal(prev[idx],vectors[ref])
            parts.append(dict(text=clean(t),weeks=nums,ref=int(ref)))
        data[cid] = name,parts,'\n'.join(clean(s) for s in obj.splitlines())
        mapping[cid] = [[p['ref'],p['weeks']] for p in parts]
    assert len(data)==4565 and sum(map(len,mapping.values()))==66914
    (TEMP/'week_map.json').write_bytes(orjson.dumps(mapping))
    return data,vectors,sha.hexdigest()


def main():
    TEMP.mkdir(parents=True,exist_ok=True)
    data,vectors,sha = catalog()
    cards,blind,times = [],{},[]
    extra = {}
    for row in read(HERE.parent/'aggregation/results.json')['rows']:
        if row['skip']:
            continue
        q = row['id']
        v = read(f'tmp/phase1/vector-{q}.json')
        assert v['input']==row['input']
        query = np.array(v['vector'],dtype=np.float32)
        pool, candidates = {}, {}
        for rep in range(4):
            start = perf_counter_ns()
            for rank,cid in enumerate(row['top']['D'],1):
                name,parts,obj = data[cid]
                sims = (vectors[[p['ref'] for p in parts]] @ query).tolist()
                shown,arms,kind = choose(v['input'],parts,sims,obj)
                if rep:
                    continue
                assert abs(max(sims)-row['details']['D'][cid]['local'])<1e-5
                for i,p in shown.items():
                    assert p['text'].strip('…') in (parts[i]['text'] if p['weeks'] else obj)
                    key = digest(orjson.dumps([q,name,p['text']]))[:16]
                    candidates[key] = (name,p['text'])
                    if any(i in arms[a] for a in 'ABCD'):
                        pool[key] = candidates[key]
                    p['key'] = key
                cards.append(dict(q=q,query=row['query'],topic=row['topic'],input=row['input'],rank=rank,
                                  cid=cid,name=name,grade=row['cards'][cid]['grade'],
                                  parts={str(i):p for i,p in shown.items()},arms=arms,kind=kind))
            if rep:
                times.append((perf_counter_ns()-start)/1e6)
        extra[q] = {k:candidates[k] for k in sorted(candidates.keys()-pool.keys())}
        blind[q] = {k:pool[k] for k in sorted(pool)}
    assert len(cards)==365 and len(blind)==73
    assert digest(orjson.dumps(blind))=='00d3a6da72452fb9f4aec65192b14a7d67f6f568a167fc392e6392148f2c4018'
    (TEMP/'extra.json').write_bytes(orjson.dumps(extra))
    (TEMP/'blind.json').write_bytes(orjson.dumps(blind))
    timing = np.percentile(times,[50,95]).round(3).tolist()
    (TEMP/'cards.json').write_bytes(orjson.dumps(dict(cards=cards,sha=sha,timing=timing)))
    print(len(cards),sum(map(len,blind.values())),timing)


if __name__=='__main__':
    main()
