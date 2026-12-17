"""Hide the weight group and rank. Grade only new pairs and reuse the prior labels."""
from pathlib import Path
import sys
import hashlib
import orjson
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here.parent/'ablation'))
from review import evidence,course,items,read,excerpt,save
temp=Path('tmp/aggregation')
old=read(here.parent/'ablation/labels.json')
for q,v in read(here.parent/'vector_weights/extra_labels.json').items():
    old[q].update(v)
for q,v in read(here.parent/'chunking/extra_labels.json').items():
    assert not set(old[q]).intersection(v)
    old[q].update(v)
ranks=read(temp/'ranks.json')
def novel():
    out={}
    for q,v in ranks.items():
        if q not in old:
            continue
        ids=set(c for seq in v.values() for c in seq[:5])-set(old[q])
        if ids:
            out[q]=sorted(ids,key=lambda c:hashlib.sha256((q+'aggregate'+c).encode()).hexdigest())
    return out
if __name__=='__main__':
    new=novel()
    data={q:dict(query=items[q]['case']['query'],topic=items[q]['case']['topic'],
                 courses=[dict(**evidence(q,c),excerpt=excerpt(c)[1:]) for c in ids]) for q,ids in new.items()}
    save(temp/'blind.json',data)
    print('Review',len(new),'queries',sum(map(len,new.values())),'new pairs')
