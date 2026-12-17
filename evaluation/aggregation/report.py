"""Compute paired differences and generate the self-contained report offline."""
from pool import here, read, temp, old, ranks, novel, items, evidence, excerpt, save
import orjson
import csv
from collections import Counter
import numpy as np

labels=read(here/'extra_labels.json')
todo=novel()
assert {q:set(v) for q,v in todo.items()}=={q:set(v) for q,v in labels.items()}
audit=read(temp/'audit.json')
from frozen import clean
from score import prev
notes=read(here/'review_notes.json')
assert {q:set(v) for q,v in notes.items()}=={q:set(v) for q,v in labels.items()}
arms=list(audit['config'])
chunks=read(prev/'chunks.json')
courses={c:i for i,c in enumerate(chunks['ids'])}
best=np.load(temp/'best.npy')
local=np.load(temp/'local.npy',mmap_mode='r')
qs=read(temp/'queries.json')
glob=np.load(prev/'global.npy')
blend=np.fromfile(temp/'scores.f32','<f4').reshape(len(arms)-1,len(qs),len(courses))
def detail(q,k,c):
    i,j=qs.index(q),courses[c]
    whole=float(glob[i,j])
    pct,n=audit["config"][k]
    parts=[]
    for winner in best[i,j,:n]:
        if winner<0:
            break
        idx,weeks=chunks["index"]["C"][j][winner]
        text=chunks['texts'][idx].partition(' | text: ')[2]
        parts.append(dict(weeks=weeks,text=clean(text)[:400],similarity=float(local[idx,i])))
    mean=sum(x["similarity"] for x in parts)/len(parts) if parts else whole
    final=whole if k=='A' else float(blend[arms.index(k)-1,i,j])
    assert abs(final-(pct*whole+(100-pct)*mean)/100)<1e-6
    return dict(score=final,globalScore=whole,local=mean if parts else None,parts=parts)

assert set(old)==set(q for q,v in ranks.items() if q.startswith('Q') and v)
groups=read('evaluation/ablation/results.json')
rows=[]
for ref in groups['rows']:
    q=ref['id']
    row={k:ref[k] for k in ['id','query','topic','input','count','tags','skip']}
    rows.append(row)
    if ref['skip']:
        continue
    assert set(ranks[q])==set(arms)
    grades={**old[q],**labels.get(q,{})}
    cards={}
    for c in sorted({cid for seq in ranks[q].values() for cid in seq[:5]}):
        assert grades[c] in (0,1,2)
        cards[c]=dict(**evidence(q,c),grade=grades[c],excerpt=excerpt(c)[1:],prior=c in old[q],note=notes.get(q,{}).get(c))
    row.update(cards=cards,top={},scores={},details={},ranks=ranks[q])
    for k in arms:
        top=ranks[q][k][:5]
        assert len(set(top))==5
        row['top'][k]=top
        row['details'][k]={cid:detail(q,k,cid) for cid in top}
        scores=[grades[c] for c in top]
        row['scores'][k]=dict(direct=scores.count(2),first=int(scores[0]==2),hit=int(2 in scores),
                               related=sum(g>=1 for g in scores))
tested=[x for x in rows if not x['skip']]
assert len(tested)==73
refs=[]
for i,ref in enumerate(groups['secondary'],1):
    ids=ranks['R'+str(i)]
    assert ids['A']==ref['C']
    refs.append(dict(query=ref['query'],good=ref['good'],missing=ref['missing'],top=ids))
assert len(refs)==32
stats={}
for k in arms:
    s={m:sum(r['scores'][k][m] for r in tested) for m in ['direct','first','hit','related']}
    for n in (1,5,10,30):
        s['found'+str(n)]=sum(len(set(r['good'])&set(r['top'][k][:n])) for r in refs)
    s['refHit']=sum(bool(set(r['good'])&set(r['top'][k])) for r in refs)
    stats[k]=s
assert all(r['top']['A']==prior['top']['live'] for r,prior in zip(rows,read(here.parent/'vector_weights/results.json')['rows'],strict=True) if not r['skip'])
phase1=read(here.parent/'chunking/results.json')
for k in 'AC':
    assert stats[k]==phase1['info']['stats'][k]
    for now,prior in zip(rows,phase1['rows'],strict=True):
        if not now['skip']:
            assert now['ranks'][k]==prior['ranks'][k] and now['scores'][k]==prior['scores'][k]
    assert all(x['top'][k]==y['top'][k] for x,y in zip(refs,phase1['refs'],strict=True))
def compare(k,base):
    differences=np.array([r['scores'][k]['direct']-r['scores'][base]['direct'] for r in tested])
    rng=np.random.default_rng(1151)
    boot=rng.choice(differences,(10000,len(tested))).mean(1)*20
    refs_delta=np.array([len(set(r['good'])&set(r['top'][k]))-len(set(r['good'])&set(r['top'][base])) for r in refs])
    ref_sample=rng.choice(refs_delta,(10000,len(refs))).sum(1)
    return dict(refInterval=np.percentile(ref_sample,[2.5,97.5]).round(2).tolist(),
                refWin=int((refs_delta>0).sum()),refLoss=int((refs_delta<0).sum()),win=int((differences>0).sum()),tie=int((differences==0).sum()),loss=int((differences<0).sum()),
                pp=round(float(differences.mean()*20),2),interval=np.percentile(boot,[2.5,97.5]).round(2).tolist(),
                sameFirst=sum(r['top'][k][0]==r['top'][base][0] for r in tested),
                overlap=sum(len(set(r['top'][k])&set(r['top'][base])) for r in tested))
pairs={k:{b:compare(k,b) for b in arms} for k in arms}
info=dict(audit=audit,stats=stats,pairs=pairs,
          skipped=Counter(r['skip'] for r in rows if r['skip']),available=sum(len(r['good']) for r in refs),
          reviewed=sum(len(r['cards']) for r in tested),extra=sum(map(len,labels.values())))
print('reviewed',info['reviewed'],'new',info['extra'])
for k in arms:
    print(k,stats[k],pairs[k]['A'])
payload=orjson.dumps(dict(info=info,rows=rows,refs=refs))
(here/'results.json').write_bytes(payload)
with (here/'results.csv').open('w',encoding='utf-8-sig',newline='') as stream:
    w=csv.writer(stream)
    w.writerow('題號 原句 參考主題 查詢向量文字 略過原因 組別 直接符合門數 首名符合 前五至少一門 含部分相關門數 第1名 第2名 第3名 第4名 第5名'.split())
    for r in rows:
        left=[r[m] for m in ('id','query','topic','input','skip')]
        if r['skip']:
            w.writerow(left+['']*10)
            continue
        for k in arms:
            s=r['scores'][k]
            w.writerow(left+[k,s['direct'],s['first'],s['hit'],s['related']]+[
                f"{r['cards'][c]['name']} ({c}) [{r['cards'][c]['grade']}]" for c in r['top'][k]])
template=here/'template.html'
if template.exists():
    (here/'index.html').write_text(template.read_text(encoding='utf8').replace('DATA_HERE',payload.decode().replace('<',r'\u003c')),encoding='utf8')


with (here/'observations.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.writer(f)
    w.writerow('dataset query_id arm global_percent top_k first_direct hit5 direct5 related5 reference_count found5 found30'.split())
    for r in tested:
        for k in arms:
            s=r['scores'][k]
            w.writerow(['simulated',r['id'],k,*audit['config'][k],s['first'],s['hit'],s['direct'],s['related'],'','',''])
    for i,r in enumerate(refs,1):
        for k in arms:
            w.writerow(['reference',f'R{i}',k,*audit['config'][k],'','','','',len(r['good']),
                        *[len(set(r['good']) & set(r['top'][k][:n])) for n in (5,30)]])
