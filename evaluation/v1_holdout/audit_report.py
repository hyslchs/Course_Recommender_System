"""Join reviewed evidence to v1.0 ranks. No changes to the baseline or the application."""
import csv, hashlib, orjson
from collections import Counter
from pathlib import Path
h=Path("evaluation/v1_holdout")
b=Path("tmp/v1_holdout")
a=b/"official1151"
def read(p):return orjson.loads(p.read_bytes())
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
original={r['c']['id']:r for r in read(h/'results.json')['rows'] if r['judgement']=='符合' and r['outcome']=='未命中'}
review=read(h/'audit_cases.json')
ranks=read(b/'audit_rank.json')
courses={c['course_id']:c for c in read(b/'catalog.json')}
index={k:i for i,k in enumerate(read(b/'summary.json')['course_ids'])}
official={str(c['jonCouSn']):c for c in map(orjson.loads,(a/'basic.jsonl').read_bytes().splitlines())}
listed=read(a/'listed.json')
extra={p.stem[-6:]:read(p) for p in a.glob('additional-*.json')}
assert len(review)==len(original)==22 and set(original)==set(ranks)=={v['id'] for v in review}
assert (len(courses),len(official),len(listed),len(extra))==(4565,5577,4909,16)
assert (len(official.keys()-courses.keys()),len(courses.keys()-official.keys()),len(listed.keys()-courses.keys()))==(1111,99,448)
assert set(extra)<=set(listed)-set(courses)
counts=Counter(row['group'] for row in review)
report=['# v1.0 判讀完整、前五未命中的 22 題複核','',
'2026-12-15 ｜ 115 學年度第 1 學期 ｜ [原評估](README.md) · [原始搜尋明細](index.html) · [課程證據表](audit_22.csv)','',
'確定有 3 題能在原候選中指出直接對應的課或明確教學單元，但排在前五以外。另 2 題很值得往前排，卻缺乏完全滿足細節的證據。現有資料不足以斷言任何一題全校都沒開。','',
'| 主要原因 | 題數 | 編號 |','|---|---:|---|']
for group,count in counts.items():
    report.append(f"| {group} | {count} | "+'、'.join(row['id'] for row in review if row['group']==group)+' |')
report+=['','## 怎麼查','',
'1. 只取原紀錄中「判讀符合、推薦未命中」的 22 題。沿用當時的語意、向量、必要條件及前端排序，只放寬顯示數量。前 20 名共 440 個位置的課號與分數逐筆相同。以下名次保留原本的班別合併規則，第 21 名起為離線延伸查看。','2. 從 4,565 筆舊課程的中英文名稱、教學目標、週次和教材等欄位以中英文近義詞搜尋，再檢視候選內容。查核條件包括星期、節次、授課語言、學分和評量。主題評判沿用有明確單元即可的原則，不保證學生符合系所、年級或先修資格。','3. 另查[輔大公開開課資料](https://travellerlink.fju.edu.tw/FjuCourse/)與[課程大綱](https://outline.fju.edu.tw/)。開課清單有 5,577 個課號，公開課綱清單有 4,909 個。開課清單與舊目錄有 4,466 個課號重疊，另有 1,111 個未在舊目錄，舊目錄也有 99 個未見於目前清單。兩個時間點不一致，不能將差額全部認定為爬蟲漏抓。','4. 目前有公開課綱、舊目錄沒有的 448 筆中，按相關課名再查 16 筆的目標與週次。沒有讀完所有新增或改版課綱。「未找到」僅代表查核範圍內沒有直接證據。每題只列一個主因，兼具兩種原因時在說明補充。','',
'## 如何決定下一步','',
'- 先同步新課綱和開課清單。重建資料後，先確認 U005、U081 的課號能進入候選，再評估名次。U064 可當成新聞採寫與公關稿的邊界案例。','- 針對 U048、U058、U078，先測課名及週次關鍵詞能否補足語意排序。單靠重排原前 20 名看不到第 27、100 名。第 9 名和聲課的週次分數也輸給當時第 5 名，光調高週次權重無法逆轉這一對。','- 先保留學生的硬性限制。若只有近似課或條件衝突，顯示差異並讓學生自選是否放寬。不宜用這 22 題直接訂全站門檻。','- U016 是評分複核，不改寫原始 72/98。若只修正這題，則為 73/98。其餘題目的判定仍須讓學生或教師獨立複核。','']
evidence=[]
for group in counts:
    report.extend(['## '+group,''])
    for item in review:
        if item['group']!=group:continue
        q=item['id']
        r=original[q]
        report.extend(['### '+q+'　'+item['title'],'','> '+r['c']['query'],'',item['note'],''])
        weekly=read(b/('vector-'+q+'.json'))['weekly']['scores']
        for cid,term in item['ev']:
            c=official[cid]
            name=c['couCNa']
            if cid in courses:
                sec=courses[cid]['sections']
                texts=[('課名',name),('週次',sec['weekly_progress']),('目標',sec['objective']),('教材',sec['materials'])]
            else:
                d=extra[cid]
                texts=[('補查週次',' '.join(word for pair in d['weeks'] for word in pair if word)),('補查目標',d['obj'])]
            field,doc=next((label,x) for label,x in texts if term.lower() in ' '.join(x.split()).lower())
            doc=' '.join(doc.split())
            pos=doc.lower().index(term.lower())
            sample=doc[max(0,pos-10):pos+len(term)+16]
            rank=ranks[q].get(cid)
            status=f'第 {rank[0]} 名' if rank else '未收錄' if cid not in courses else '篩選未通過'
            time='、'.join('週'+' 一二三四五六日'[int(m['couWek'])]+' '+m['section'] for m in c['seqList'] if m['couWek'].strip().isdigit())
            url=f'https://outline.fju.edu.tw/#/outlineSearch/outlineView/{cid}/1028'
            report.append(f'- {status}　[{name}（{cid}）]({url})　{time}。{field}可查「{term}」。')
            if rank and cid in ('744137','754696','741513'):
                other=r['top'][4]
                report.append(f"  此課的週次分數 {weekly[index[cid]]:.4f}、總分 {rank[2]:.4f}。當時第 5 名《{other['name']}》的週次分數 {weekly[index[other['id']]]:.4f}、總分 {other['score']:.4f}。")
            evidence.append([q,item['group'],r['c']['query'],r['queryText'],r['top'][0]['name'],cid,name,status,rank[1] if rank else '',time,c['credit'],c['teaLangCNa'],field,sample,item['note'],url])
        report.append('')
report.extend(['## 重現及限制','',
'本次只做診斷，沒有再呼叫語言模型、換權重或修改原始評分。歸因和個案證據由 AI 助手複核，沒有盲評或真人驗證。這是刻意選出的失敗樣本，比例不能推論所有查詢。','',
'原始實驗的本機暫存資料仍在時，於專案根目錄執行下列指令。公開清單和補查資料若已快取就直接讀取，否則會連線至校方。日後資料可能變動，檔案指紋及筆數用於核對資料版本。','',
'~~~powershell','node --experimental-strip-types evaluation/v1_holdout/audit_rank.mjs',*[f'.venv/Scripts/python.exe -X utf8 evaluation/v1_holdout/{name}.py' for name in ('audit_list','audit_outlines','audit_report')],'~~~','',
'輸入資料 SHA-256 指紋',''])
for path in [h/'results.json',b/'catalog.json',a/'basic.jsonl',a/'listed.json',b/'audit_rank.json',h/'audit_cases.json']:
    report.append(f'- {path.name}　`{sha(path)}`')
report+=['','另查課綱的課號為 '+'、'.join(sorted(extra))+'。']
(h/'audit_22.md').write_text('\n'.join(report)+'\n',encoding='utf-8')
with (h/'audit_22.csv').open('w',encoding='utf-8-sig',newline='') as f:
    writer=csv.writer(f)
    writer.writerow(['題號','主因','原句','實際向量文字','原第一名','證據課號','證據課名','舊版名次或狀態','原顯示班課號','現行時段','現行學分','現行授課語言','證據欄位','課綱片段','複核說明','校方課綱'])
    writer.writerows(evidence)
print(counts,len(evidence))
