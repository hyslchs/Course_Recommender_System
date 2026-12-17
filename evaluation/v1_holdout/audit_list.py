"""Read only the public basic course list, sequentially. Never update v1.0."""
import asyncio, datetime, orjson
from pathlib import Path
from fju_outline.course_search import build_partitions, COURSE_SEARCH_BASE_URL, _page_result
from fju_outline.client import FjuOutlineClient

async def main():
    dest=Path("tmp/v1_holdout/official1151")
    dest.mkdir(exist_ok=True,parents=True)
    client=FjuOutlineClient(base_url=COURSE_SEARCH_BASE_URL,transport="scrapling")
    records=[]
    for part in build_partitions(hy=115,ht=1,lcid=1028,sco_typ=100):
        if part.kind!="basic":continue
        rows=[]
        page=1
        while True:
            path=dest/f'{part.division}-{page}.json'
            if not path.exists():
                await asyncio.sleep(4)
                r=_page_result(await client.get_json(part.endpoint,**part.params_for_page(page,500)))
                path.write_bytes(orjson.dumps(r))
            r=orjson.loads(path.read_bytes())
            assert r['pageNumber']==page
            rows.extend(r['result'])
            if page>=r['totalPages']:break
            page+=1
        assert len(rows)==r['totalItemCount']
        print(part.division,len(rows),flush=True)
        records.extend(rows)
    assert len(records)==len(set(r['jonCouSn'] for r in records))
    (dest/'basic.jsonl').write_bytes(b''.join(orjson.dumps(r)+b'\n' for r in records))
    print(datetime.datetime.now().astimezone().isoformat(),len(records))
if __name__=='__main__': asyncio.run(main())
