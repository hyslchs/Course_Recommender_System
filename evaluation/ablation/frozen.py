"""Read the frozen phase-one data. No API access here."""
from pathlib import Path
import hashlib
import re
import orjson

base = Path("tmp/ablation")
def read(p):
    return orjson.loads(Path(p).read_bytes())

def save(path, data):
    path.write_bytes(orjson.dumps(data))

rows = read("evaluation/search_phase1_20261214.json")["rows"]
items = {x["case"]["id"]: x for x in rows}
catalog = {x["course_id"]: x for x in read("tmp/phase1/assets.json")["catalog"]}
local = read(base / "local.json")
assert list(items) == [x["id"] for x in local] and len(catalog) == 4565

def clean(text):
    text = re.sub(r'https?://\S+|[^\s@]+@[^\s@]+|09\d{2}[- ]?\d{3}[- ]?\d{3}', ' ', text)
    return ' '.join(text.split())

def course(cid):
    c = catalog[cid]
    name = c["name_zh"]
    sec = c["sections"]
    obj = clean(sec['objective']).removeprefix(name).strip().removeprefix(c.get('name_en') or '').strip()
    weeks = [clean(s) for s in sec["weekly_progress"].splitlines()]
    weeks = [s for s in dict.fromkeys(weeks) if s and not re.fullmatch(r'課程介紹|期[中末]考試?|放假',s)]
    return name, obj, weeks

def excerpt(cid):
    title, obj, weeks = course(cid)
    # Retain short extracts throughout the term, not just introductory weeks.
    steps = [s[:22] for s in weeks]
    if len(steps)>9:
        steps = [steps[round(i*(len(steps)-1)/8)] for i in range(9)]
    return [title,obj[:92],' / '.join(steps)]

def order(q, cid):
    return hashlib.sha256((q+'|'+cid).encode()).hexdigest()
