"""Score locked snippets, using the query as the paired resampling unit."""
import csv
from difflib import SequenceMatcher
from collections import Counter
from prepare import HERE, TEMP, read, digest, norm, np, orjson

ARMS = 'ABCDE'


def attach(cards):
    lookup = {}
    for group, spec in read(HERE/'labels.json').items():
        path = TEMP/f'{group}.json'
        assert digest(path.read_bytes())==spec['sha']
        for q,items in read(path).items():
            labels = spec['labels'].get(str(int(q[1:])), '')
            for key,g in zip(items,labels,strict=True):
                assert g in '012' and key not in lookup
                lookup[key] = int(g)
    seen = set()
    for card in cards:
        for p in card['parts'].values():
            k = p['key']
            assert digest(orjson.dumps([card['q'],card['name'],p['text']]))[:16]==k
            p['score'] = lookup[k]
            seen.add(k)
    assert seen==lookup.keys()


def calculate(card):
    def texts(arm):
        return [card['parts'][str(i)] for i in card['arms'][arm]]
    results = {}
    for a in ARMS:
        pp = texts(a)
        assert len(pp)<=2
        grades = [p['score'] for p in pp]
        high = max(grades,default=0)
        repeat = len(pp)==2 and SequenceMatcher(None,*[norm(p['text']) for p in pp],autojunk=False).ratio()>=.8
        results[a] = dict(direct=int(high==2), useful=int(high>0), supported=int(high==card['grade']==2),
                          weak=grades.count(0), n=len(pp), repeat=int(repeat),
                          risk=int(high==2 and card['grade']==0), points=sum(grades),
                          week=int(any(p['weeks'] and p['score']==2 for p in pp)),
                          goal=int(any(not p['weeks'] for p in pp)))
    return results


def summary(cards):
    stats = {}
    for a in ARMS:
        stats[a] = dict(sum((Counter(c['metrics'][a]) for c in cards),Counter()))
        for m in cards[0]['metrics'][a]:
            stats[a].setdefault(m,0)
    pairs = {}
    for a,b in ('BA','CA','DA','DC','EA','ED','EC'):
        pairs[a+b] = {}
        for field in ('supported','direct','useful','week','points'):
            delta = np.array([c['metrics'][a][field]-c['metrics'][b][field] for c in cards])
            grouped = delta.reshape(73,5).sum(axis=1)
            boot = np.random.default_rng(1151).choice(grouped,(10000,73)).mean(1)*20
            pairs[a+b][field] = dict(win=int((delta>0).sum()),loss=int((delta<0).sum()),
                gain=int(sum(delta)),qWin=int((grouped>0).sum()),qLoss=int((grouped<0).sum()),
                pp=round(float(delta.mean()*100),2),ci=np.percentile(boot,[2.5,97.5]).round(2).tolist())
    return dict(stats=stats,pairs=pairs,eligible=sum(c['grade']==2 for c in cards),
                pool=sum(c['grade']==2 and any(p['score']==2 for p in c['parts'].values()) for c in cards),
                claims=sum(c['kind']=='課程主軸相關' for c in cards),
                over=sum(c['kind']=='課程主軸相關' and c['grade']!=2 for c in cards))


def export(data):
    cards = data['cards']
    payload = orjson.dumps(data)
    (HERE/'results.json').write_bytes(payload)
    with (HERE/'results.csv').open('w',newline='',encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow('題號 原句 參考主題 排名 課號 課名 舊課程評分 組別 標籤 來源一 摘錄一 評分一 來源二 摘錄二 評分二 課程和證據皆直接符合'.split())
        for c in cards:
            for a in ARMS:
                cells = []
                for i in c['arms'][a]:
                    p = c['parts'][str(i)]
                    label = '第'+'、'.join(map(str,p['weeks']))+'週' if p['weeks'] else '課程目標'
                    cells.extend([label,p['text'],p['score']])
                values = [c[k] for k in ('q','query','topic','rank','cid','name','grade')]
                values += [a,c['kind'] if a=='D' else '']+cells+['']*(6-len(cells))+[c['metrics'][a]['supported']]
                w.writerow(["'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v for v in values])
    template = HERE/'template.html'
    if template.exists():
        html = template.read_text(encoding='utf8').replace('DATA_HERE',payload.decode().replace('<',r'\u003c'))
        (HERE/'index.html').write_text(html,encoding='utf8')


if __name__=='__main__':
    data = read(TEMP/'cards.json')
    attach(data['cards'])
    for c in data['cards']:
        c['metrics'] = calculate(c)
    data.update(summary(data['cards']))
    export(data)
    print(data['stats'])
    for k,m in data['pairs'].items():
        print(k,m['supported'],m['direct'],m['useful'])
    print('eligible, pool, claims, over',data['eligible'],data['pool'],data['claims'],data['over'])
    for c in data['cards']:
        if c['metrics']['E']['direct']!=c['metrics']['D']['direct']:
            print(c['q'],c['cid'],c['name'],c['grade'],c['metrics']['E']['direct'])
