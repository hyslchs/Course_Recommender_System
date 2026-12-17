"""Offline report generation. Run from the repository root after review."""
from collections import Counter
import statistics as stats
import csv
import random
import math
from review import base, read, save, items, local, methods, pooled, evidence, excerpt, Path, orjson

dst=Path(__file__).parent
labels=read(dst/"labels.json")
enc=read(base/'encode.json')
refs=read(base/'secondary.json')
assert len(refs)==32 and len(items)==100
arms=dict(A="現行混合",B="只用關鍵字",C="只用向量",D="關鍵字＋LLM",E="向量＋LLM")
report=[]
short={}
for x in local:
    q=x['id']
    prev=items[q]
    row=dict(id=q,query=prev['case']['query'],topic=prev['case']['topic'],
             input=prev['input']['embeddingInput'],count=prev['ranking'].get('candidates'),
             tags=prev['tagText'],planMs=prev['model']['ms'],skip=x.get('skip'))
    report.append(row)
    if row['skip']:
        continue
    assert set(pooled(x))==set(labels[q]),f'{q}: review new candidates before comparing'
    row['cards']={}
    for c in pooled(x):
        ev=evidence(q,c)
        ev.update(grade=labels[q][c],excerpt=excerpt(c)[1:])
        row['cards'][c]=ev
    row['arms']={}
    row['shortlists']={k:x[k] for k in 'BC'}
    row['encoderMs'],row['cache']=enc[q]
    for k,ids in methods(x).items():
        assert len(set(ids))==len(ids)<=5
        source={'D':'B','E':'C'}.get(k,k)
        if source!='A':
            assert set(ids)<=set(x[source]) and len(ids)==min(5,len(x[source]))
        scores=[labels[q][cid] for cid in ids]
        assert all(s in (0,1,2) for s in scores)
        localMs=x['ms'][source]
        arm=dict(ids=ids,scores=scores,first=int(scores[:1]==[2]),direct=scores.count(2),
                 usable=sum(s>=1 for s in scores),hit=int(2 in scores),localMs=localMs,
                 ms=localMs+(enc[q][0] if source in 'AC' else 0))
        if k in 'DE':
            r=read(base/f'{q}-{source}.json')
            arm.update(llm=r,ms=arm['ms']+r['ms'])
        row['arms'][k]=arm

tested=[r for r in report if not r['skip']]
assert len(tested)==len(labels)==len(enc)==73
for k in 'BC':
    short[k]=dict(pooledHit=sum(any(labels[r['id']].get(c)==2 for c in r['shortlists'][k]) for r in tested),
                  refHit=sum(bool(set(r['good'])&set(r[k])) for r in refs),
                  refFound=sum(len(set(r['good'])&set(r[k])) for r in refs))
summary={}
for k in arms:
    group=[r['arms'][k] for r in tested]
    s={m:sum(a[m] for a in group) for m in ('first','direct','usable','hit')}
    s['median']=round(stats.median(a['ms'] for a in group))
    s['p95']=round(sorted(a['ms'] for a in group)[math.ceil(.95*len(group))-1])
    s['missing']=sum(5-len(a['ids']) for a in group)
    if k in 'DE':
        inp,out,cached=map(sum,zip(*(a['llm']['tokens'] for a in group)))
        s.update(input=inp,output=out,cached=cached,
                 usd=round(((inp-cached)*.10+cached*.01+out*.50)/1e6,5),
                 noMatch=sum(a['llm']['no_match'] for a in group),
                 rejectedHits=sum(a['llm']['no_match'] and a['hit'] for a in group))
    summary[k]=s
pairs={}
for u,v in ['EA','ED','EC','DB','CA','CB']:
    dif=[r['arms'][u]['direct']-r['arms'][v]['direct'] for r in tested]
    rng=random.Random(1151)
    boot=sorted(sum(rng.choices(dif,k=len(dif)))*20/len(dif) for _ in range(10000))
    pairs[u+v]=dict(win=sum(a>0 for a in dif),loss=sum(a<0 for a in dif),tie=dif.count(0),
                    pp=round(stats.mean(dif)*20,2),interval=[round(boot[i],2) for i in (249,9749)])
info=dict(names=arms,total=len(tested),skipped=Counter(x['skip'] for x in report if x['skip']),
          scores=summary,comparisons=pairs,short=short,available=sum(len(x['good']) for x in refs),
          missing=sum(x['missing'] for x in refs),reviewed=sum(map(len,labels.values())))
data=dict(info=info,rows=report,secondary=refs)
save(dst/'results.json',data)
with (dst/'results.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.writer(f)
    w.writerow('題號 原句 參考主題 實際主題 未評原因 組別 方法 直接符合數 前五至少一門 首名直接符合 其他相關數 耗時毫秒 額外輸入Token 額外輸出Token 模型認為無直接符合 前五名與分數'.split())
    for r in report:
        left=[r[m] for m in ('id','query','topic','input','skip')]
        if r['skip']:
            w.writerow(left+['']*11)
            continue
        for k,a in r['arms'].items():
            llm=a.get('llm',{})
            w.writerow(left+[k,arms[k],a['direct'],a['hit'],a['first'],a['usable']-a['direct'],round(a['ms']),
                            *llm.get('tokens',['',''])[:2],llm.get('no_match'),
                            ' ｜ '.join(f"{r['cards'][c]['name']} ({c}) [{r['cards'][c]['grade']}]" for c in a['ids'])])
template=(dst/'template.html').read_text(encoding='utf8')
(dst/'index.html').write_text(template.replace('DATA_HERE',orjson.dumps(data).decode().replace('<',r'\u003c')),encoding='utf8')
print(info)
