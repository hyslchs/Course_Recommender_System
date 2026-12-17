"""Supplement only with outlines listed by the public student search."""
import asyncio,orjson
from pathlib import Path
from fju_outline.client import FjuOutlineClient
from fju_outline.crawler import _fetch_list_page,DETAIL_ENDPOINTS

async def main():
    target=Path('tmp/v1_holdout/official1151')
    client=FjuOutlineClient(transport='scrapling')
    page=1
    records={}
    while True:
        path=target/f'outlines-{page}.json'
        if not path.exists():
            await asyncio.sleep(4)
            response=await _fetch_list_page(client,hy=115,ht=1,page_number=page,page_size=500,sco_typ=100,lcid=1028)
            path.write_bytes(orjson.dumps(response.data['result']))
        data=orjson.loads(path.read_bytes())
        for row in data['result']:records[str(row['jonCouSn'])]=row
        if page>=data['totalPages']:break
        page+=1
    assert len(records)==data['totalItemCount']
    indexed=set(orjson.loads((target.parent/'summary.json').read_bytes())['course_ids'])
    new=set(records)-indexed
    print(len(records),len(new),flush=True)
    (target/'listed.json').write_bytes(orjson.dumps({k:c['couCNa'] for k,c in records.items()}))
    # Limit follow-up requests to publicly listed missing courses with a relevant title.
    import re
    for key in sorted(new):
        row=records[key]
        if not re.search("打擊樂|棒壘球|飾品製作|擊樂作品|手語|網頁設計|Linux|陶藝|舞蹈|拼布|剪紙|簡報|新聞寫作|珠寶|調酒|河川|數位典藏|演算法|UX Writing|程式競賽|資料結構|網路雲端|網路資源|網路廣告|中國工藝|織品設計|小編制爵士|公關寫作|中國藝術|網路傳播|爵士編曲",row['couCNa'],re.I):continue
        path=target/f'additional-{key}.json'
        if path.exists():continue
        p=dict(jonCouSn=int(key),tchNo=row['tchNo'],lcid=1028)
        await asyncio.sleep(4)
        info=(await client.get_json(DETAIL_ENDPOINTS['info_and_book'],**p)).data.get('result') or {}
        await asyncio.sleep(4)
        weeks=(await client.get_json(DETAIL_ENDPOINTS['course_progress'],**p)).data.get('result') or {}
        path.write_bytes(orjson.dumps(dict(name=row['couCNa'],obj=info.get('obj'),weeks=[(w['unit'],w['theme']) for w in weeks.get('weeklyCP',[])])))
if __name__=='__main__':asyncio.run(main())
