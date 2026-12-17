"""Locate review evidence only. Terms never enter search or set grades."""
from pathlib import Path
import hashlib,re,orjson
here=Path('evaluation/v1_holdout')
tmp=Path('tmp/v1_holdout')
read=lambda p:orjson.loads(p.read_bytes())
terms=read(here/'evidence_terms.json')
def clean(s):
    return " ".join(re.sub(r'https?://\S+|\S+@\S+|09\d{2}[- ]?\d{3}[- ]?\d{3}',' ',s).split())
def pool():
    courses={c['course_id']:c['sections'] for c in read(tmp/'catalog.json')}
    data={}
    for row in read(tmp/'ranked.json'):
        q=row['c']['id']
        if not row['c']['topic'] or not row['top']: continue
        patt=re.compile(terms[str(int(q[1:]))],re.I)
        examples=[]
        for item in sorted(row['top'][:5],key=lambda c:hashlib.sha256((q+c['id']).encode()).hexdigest()):
            s=courses[item['id']]
            obj=clean(s['objective'].partition('\n')[2])
            weeks=clean(s['weekly_progress'])
            text=weeks+' '+obj
            hits=list(patt.finditer(text))
            snippet=' … '.join(dict.fromkeys(text[max(0,m.start()-8):m.end()+14] for m in hits[:3]))
            examples.append(dict(id=item['id'],name=item['name'],evidence=snippet or (obj or weeks)[:68],
                                 objective=obj[:130],progress=weeks[:240]))
        data[q]=examples
    (tmp/'blind.json').write_bytes(orjson.dumps(data))
    print(len(data),sum(map(len,data.values())))
if __name__=='__main__':pool()
