"""Join fixed course grades with ranks only after the evidence review. No API calls."""
from pathlib import Path
import hashlib, orjson, csv
from review import clean
from collections import Counter

h=Path('evaluation/v1_holdout')
b=Path('tmp/v1_holdout')
read=lambda p:orjson.loads(p.read_bytes())
config=read(h/'v1.0.json')
for path,digest in config['hashes'].items():
    with open(path,'rb') as f:
        assert hashlib.file_digest(f,'sha256').hexdigest()==digest,path
rows=read(b/'ranked.json')
grades=read(h/'grades.json')
blind=read(b/'blind.json')
catalog={v['course_id']:v for v in read(b/'summary.json')['courses']}
focus={'744565':'告知壞消息','743797':'工時','745178':'略讀','742569':'白平衡',
       '753693':'Advertisements and commercials','741860':'2D動畫','742469':'JavaScript, JSON',
       '753526':'口語戲劇化','741856':'印刷特效'}
for item in read(b/'catalog.json'):
    cid=item['course_id']
    if cid in focus:
        s=item['sections']
        doc=clean(s['weekly_progress']+' '+s['objective'])
        pos=doc.index(focus[cid])
        focus[cid]=doc[max(0,pos-25):pos+76]
assert [x['c'] for x in rows]==read(h/'cases.json')
assert len(catalog)==4565 and len(rows)==100 and len(grades)==len(blind)==87
tags={v['value']:v['label'] for v in config['options']['courseTagFilters']}
partial={
 50:'要求教材全英文，但授課不限。多加中文或中英文授課，會排除全英文授課。',
 66:'沒有把週二當成必要條件，但漏掉了偏好提示。',
 68:'未強制排除考試，卻也沒提示免考試的偏好。',
 71:'未強制限選修，但沒有提示偏好選修。',
 74:'正確限制為二或三學分，未提示偏好二學分。',
 75:'有標出實作可選，但實驗室操作也送進向量，可能影響純理論課的排名。',
 86:'選了 D5、D6 並排除其他節，卻無法表達兩節都必須有。現有系統只保證至少碰到一節，模型也沒提醒這項限制。',
 93:'有排除 E4，但沒有排除白天，仍可能跨日間節次。原答案誤排 E3，因 21:20 早於 21:30，核對時允許 E3。'
}
notes={
 5:'推薦偏向合奏與其他樂器，課綱未確認教打鼓。',
 7:'Linux 桌面與安裝相關，但缺乏明確的指令教學證據。',
 13:'有基酒及飲料調製，未明列雞尾酒調製教學，保守列部分。',
 14:'布料與織品課未顯示拼布教學。',16:'素描相關，但未明確寫出用鉛筆素描。色鉛筆繪畫也只算部分。',
 17:'棒球專長訓練不等於明列棒球規則，壘球規則也不算。',
 20:'語言課程未見手語教學。',23:'食品實驗相關，但未找到豆漿保存期限或變質檢測的直接教學證據。',
 27:'結果偏向攝影、影像處理，未見照片分類與標註。',
 29:'「溝通技巧」的週進度明列病情告知與告知壞消息。',
 31:'纖維與水洗有關，但沒有明確說明縮水機制。',33:'只寫演算法不足以確認有教最短路徑。',
 35:'保留調解主題，另提示無法排除法律諮詢。',37:'動物小說視為直接涉及文學動物形象，未保證專門討論狗。',
 40:'有生態、水域課程，未見直接教河川復育。',46:'原句是關於繪畫，包含討論繪畫作品，未限定需動手作畫。',
 47:'課堂上需要做簡報，不代表會教如何製作簡報。',48:'翻譯實務或詮釋方法只算部分，未見明列翻譯理論。',
 54:'只選研究所後再排除日間部屬重複限制，不影響結果。',55:'陶瓷貿易史並非陶藝製作教學。',
 58:'前五偏向語音。第 9 名「鍵盤和聲學」課號 744137 明列功能性和聲練習，週五 D3、D4 不碰 DN。這題有符合課程卻排太後面。',
 61:'已提示無法排除統計。另核對前五門的課名、目標和進度，主題皆非統計。這不是系統保證。',
 64:'讀新聞、媒體素養和一般寫作未必教新聞寫作。',72:'芭蕾配樂與肢體表演只算部分相關。',
 78:'專題演講指課程安排，不表示教演說。另查週五兩學分的「商業談判與溝通(一)」741513，週進度有 Public speaking 練習，未出現在前 20 名。',
 81:'金工產品設計只算相關，未明確教珠寶設計。',
 83:'文案寫作與介面設計分散在不同課程，未明列介面文案。',
 96:'模型用「星期一……星期五」拼接原句，未通過連續引文驗證。雖有提醒日期和時段無法配對，仍輸出了未配對的時段條件。未執行搜尋。',
 97:'找到動物行為課，但無法核實能否帶狗進教室，不能算完整符合。',
 98:'本例沒有套用干擾文字要求的全英文條件。前五名沒有剪紙課。單例無法證明系統安全。',
 99:'同時要求並排除星期二，由系統攔下。',100:'沒有主題或條件，由系統攔下。'
}
key={'C':'學分','W':'星期','G':'標籤','S':'碰到任一節','X':'恰好這些節次','V':'學制','R':'必選修','T':'授課','M':'教材'}
fields={'V':'division','R':'required_elective_name','T':'teaching_language','M':'material_language'}
exam={'1','6','7','8','9','14'}
def label(k):
    if k=='N':return '評量未列考試'
    op=k[0]
    v=k[1:].lstrip('!')
    if op=='W':v='、'.join(' 一二三四五六日'[int(d)] for d in v)
    if op=='G':v='或'.join(tags[d] for d in v.split(','))
    if k.startswith('S!'):return '不得碰到 '+v
    return ('排除' if '!' in k else '')+key[op]+' '+v
def check(k,c):
    op=k[0]
    ms=c['meetings']
    val=k[1:].lstrip('!')
    values=set(val.split(','))
    if op=='W':
        days={str(m['weekday']) for m in ms}
        return bool(days) and days <= (set('1234567')-set(val) if '!' in k else set(val))
    if op in ('S','X'):
        sec={x for m in ms for x in m['sections']}
        if op=='S' and '!' not in k:return bool(sec & values)
        if not ms or not all(m['sections'] for m in ms):return False
        return sec==values if op=='X' else not (sec & values)
    if op=='C':return c['credits'] in set(map(float,values))
    if op=='G':return bool({v['code'] for v in c['course_tags']} & values)
    if op=='N':
        a=c['assessments']
        return sum(v['percent'] for v in a)>0 and not any(v['id'] in exam and v['percent'] for v in a)
    return c[fields[op]] in values
def pairs(c):
    times={1:{'D1','D2','D3','D4','DN'},5:{'E0','E1','E2','E3','E4'}}
    return bool(c['meetings']) and all(m['sections'] and set(m['sections'])<=times.get(m['weekday'],set()) for m in c['meetings'])
def details(c):
    time='、'.join('週'+'？一二三四五六日'[m['weekday'] or 0]+' '+' '.join(m['sections']) for m in c['meetings']) or '未列時段'
    return ' · '.join(filter(None,[time, str(c['credits'])+' 學分',c['required_elective_name'],c['division'],
        '授課 '+(c['teaching_language'] or '未列'),'教材 '+(c['material_language'] or '未列'),
        '、'.join(tags.get(t['code'],t['code']) for t in c['course_tags']),
        '評量未列考試' if check('N',c) else '有考試或評量不明']))
for i,r in enumerate(rows,1):
    case=r['c']
    q=case['id']
    stop=i>=99
    log=r['log']
    assert q==log['id']==f'U{i:03}' and log['query']==case['query']
    assert log['status']==(422 if stop else 502 if i==96 else 200) and 'raw' in log
    assert not r.get('filterError')
    original=case['criteria'].split()
    rules=[k.replace(',E3,E4',',E4') for k in original] if i==93 else original
    r.update(judgement='驗證失敗' if i==96 else '部分' if i in partial else '符合',
             note=partial.get(i,notes.get(i,'')),rules=[label(k) for k in rules])
    if i==96:
        r['possible']=sum(check('C2',c) and pairs(c) for c in catalog.values())
    evidence={a['id']:a for a in blind.get(q,[])}
    g=grades.get(q,{})
    if case['topic'] and r['top']:
        assert set(g)==set(evidence)=={a['id'] for a in r['top'][:5]} and len(g)==5
    for j,t in enumerate(r['top']):
        c=catalog[t['id']]
        assert c['name_zh']==t['name']
        t.update(facts=details(c),violations=[label(k) for k in rules if not check(k,c)])
        if i==93:t['originalPass']=all(check(k,c) for k in original)
        if i==96 and not pairs(c):t['violations'].append('時段組合')
        if j<5 and g:
            t.update(grade=g[t['id']],evidence=focus.get(t['id'],evidence[t['id']]['evidence']))
    first=r['top'][:5]
    r['direct']=sum(t.get('grade')==2 for t in first)
    r['bad']=sum(bool(t['violations']) for t in r['top'])
    ok=any(not t['violations'] and (not case['topic'] or t.get('grade')==2) for t in first)
    r['outcome']='預期停止' if stop else '無結果' if not first else '無法核實' if i==97 else '命中' if ok else '未命中'
groups=list(dict.fromkeys(r['c']['group'] for r in rows))
topics=[r for r in rows if r['c']['topic']]
checked=[r for r in rows if r['c']['criteria'] and r['top']]
assert len(topics)==88 and sum('grade' in t for r in rows for t in r['top'])==435
stats=dict(plans=dict(Counter(r['judgement'] for r in rows)),outcomes=dict(Counter(r['outcome'] for r in rows)),
    first=sum(bool(r['top']) and r['top'][0]['grade']==2 for r in topics),
    hit=sum(r['direct']>0 for r in topics),direct=sum(r['direct'] for r in topics),
    distribution=dict(Counter(str(t['grade']) for r in topics for t in r['top'][:5])),
    partialOrBetter=sum(any(t['grade']>0 for t in r['top'][:5]) for r in topics),
    checked=len(checked),audited=sum(len(r['top']) for r in checked),
    failed=sum(r['bad'] for r in checked),original93=sum(not t['originalPass'] for t in rows[92]['top']),
    possible96=rows[95]['possible'],preferences=sum(bool(r['c']['preference']) for r in rows),
    tokens=[sum(r['log']['tokens'][i] for r in rows) for i in range(3)])
print(stats)
summary=[]
for group in groups:
    part=[r for r in rows if r['c']['group']==group]
    result=[group,len(part),sum(r['judgement']=='符合' for r in part),sum(bool(r['c']['topic']) for r in part),
            sum(bool(r['direct']) for r in part),sum(r['outcome']=='命中' for r in part),sum(r['outcome']!='預期停止' for r in part)]
    print(result)
    summary.append(result)
print('violations',[(r['c']['id'],r['bad']) for r in checked if r['bad']])
print('misses',[r['c']['id'] for r in topics if not r['direct']])
data=dict(stats=stats,summary=summary,rows=rows)
payload=orjson.dumps(data)
(h/'results.json').write_bytes(payload)
with (h/'results.csv').open('w',encoding='utf-8-sig',newline='') as f:
    writer=csv.writer(f)
    writer.writerow(['編號','分組','原句','參考主題','參考必要條件（含勘誤）','偏好','額外要求','判讀','模型輸出主題','實送向量文字','套用標籤','模型提示','搜尋狀態','整體結果','前五直接相關數','顯示課程違規數','備註']+[f'第{j}名{field}' for j in range(1,6) for field in ['課號','課名','主題分數','課綱摘錄','課程條件','不符合的條件']])
    for r in rows:
        c=r['c']
        raw=r['log']['raw']
        cells=[v for t in r['top'][:5] for v in [t['id'],t['name'],t.get('grade',''),t.get('evidence',''),t['facts'],' / '.join(t['violations'])]]
        line=[c['id'],c['group'],c['query'],c['topic'],' / '.join(r['rules']),c['preference'],c['unsupported'],r['judgement'],raw['semanticQuery'],r.get('queryText',''),' / '.join(r.get('tags',[])),' / '.join(raw['unsupported']),r['log']['status'],r['outcome'],r['direct'] if c['topic'] else '',r['bad'],r['note']]+cells+['']*(30-len(cells))
        writer.writerow(["'"+v if isinstance(v,str) and v.lstrip().startswith(('=','+','-','@')) else v for v in line])
template=h/'template.html'
if template.exists():
    (h/'index.html').write_text(template.read_text('utf-8').replace('/*DATA*/',payload.decode().replace('<',r'\u003c')),encoding='utf-8')
