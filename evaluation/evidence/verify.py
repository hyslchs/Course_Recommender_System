"""Validate exported rankings, counts and optional browser interaction offline."""
from pathlib import Path
import csv
import json
import sys

HERE = Path(__file__).resolve().parent
report = (HERE/'index.html').read_text(encoding='utf8')
payload = json.loads((HERE/'results.json').read_bytes())
assert payload == json.loads(report.split('<script id="data" type="application/json">')[1].split('</script>')[0])
old = json.loads((HERE.parent/'aggregation/results.json').read_bytes())
expected = [(r['id'],cid,r['cards'][cid]['grade']) for r in old['rows'] if not r['skip'] for cid in r['top']['D']]
cards = payload['cards']
assert expected==[(c['q'],c['cid'],c['grade']) for c in cards] and len(cards)==365
assert sum(g==2 for _,_,g in expected)==payload['eligible']==177
with (HERE/'results.csv').open(encoding='utf-8-sig',newline='') as stream:
    entries = list(csv.DictReader(stream))
assert len(entries)==1825
for a in 'ABCDE':
    scores = []
    for c,line in zip(cards,[r for r in entries if r['組別']==a],strict=True):
        assert (line['題號'],line['課號'])==(c['q'],c['cid'])
        pp = [c['parts'][str(k)] for k in c['arms'][a]]
        assert len(pp)<=2 and len({p['key'] for p in pp})==len(pp)
        assert [int(line['評分'+k]) for k in '一二' if line['評分'+k]]==[p['score'] for p in pp]
        g = max((p['score'] for p in pp),default=0)
        ok = int(g==2 and c['grade']==2)
        assert ok==int(line['課程和證據皆直接符合'])==c['metrics'][a]['supported']
        scores.append((ok,int(g>0),int(g==2),int(any(p['score']==2 and p['weeks'] for p in pp))))
    assert [sum(col) for col in zip(*scores)]==[payload['stats'][a][k] for k in ('supported','useful','direct','week')]
assert {k:v['supported'] for k,v in payload['stats'].items()}==dict(A=131,B=131,C=134,D=145,E=147)
assert all(payload['stats'][a]['supported']-payload['stats'][b]['supported']==p['supported']['gain']
           for (a,b),p in payload['pairs'].items())
print('Verified 365 positions, 1825 arms, HTML/CSV/JSON and paired totals.')

if '--browser' in sys.argv:
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        import os
        local = Path(os.environ.get('LOCALAPPDATA','.'))/'ms-playwright'
        shells = sorted(local.glob('chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe'))
        browser = pw.chromium.launch(headless=True,executable_path=str(shells[-1]) if shells else None)
        for width in (1280,390,320):
            page = browser.new_page(viewport=dict(width=width,height=900),offline=True)
            errors = []
            page.on('pageerror',lambda e: errors.append(str(e)))
            page.goto((HERE/'index.html').as_uri())
            page.set_default_timeout(3000)
            assert page.locator('article').count()==5 and page.locator('#select option').count()==73
            assert page.locator('#stats tr').count()==5
            page.click('#next')
            assert 'Q002' in page.inner_text('#query')
            page.click('#prev')
            page.get_by_text('樞紐分析',exact=True).first.click()
            page.select_option('#mode','win')
            assert page.locator('article').count()==1 and '第 13 週' in page.inner_text('article')
            page.click('#reset')
            page.select_option('#mode','win')
            assert page.locator('#select option').count()==2
            page.select_option('#mode','flag')
            assert '行為經濟學' in page.inner_text('#query')
            page.fill('#search','ZZZZZZZZZZZZ')
            assert not page.is_visible('#nav')
            page.click('#reset')
            page.select_option('#left','A')
            page.select_option('#right','D')
            page.select_option('#mode','miss')
            assert '32 張卡' in page.inner_text('#count')
            page.select_option('#mode','all')
            page.select_option('#select','72')
            assert 'Q100' in page.inner_text('#query')
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            assert not errors,errors
            print('Offline browser passed',width)
            page.close()
        browser.close()
