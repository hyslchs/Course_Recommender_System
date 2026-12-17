"""Offline reconstruction, separate from the deployed embedding bundle."""
import os
os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_PROGRESS_BARS='1',FJU_EMBEDDING_DEVICE='cuda')
from pathlib import Path
import hashlib
import time
import numpy as np
import orjson
from fju_outline.artifacts import encoder_from_manifest

dest=Path('tmp/vector_weights')
dest.mkdir(exist_ok=True,parents=True)
bundle=Path('new-vector-data/1151-embeddinggemma-768')
read=lambda p:orjson.loads(p.read_bytes())
meta=read(bundle/'artifact-manifest.json')
rows=read(bundle/'catalog.json')['courses']
data=read(Path('tmp/phase1/assets.json'))['catalog']
keys=['objective','weekly_progress','prerequisite','skills']
assert len(rows)==len(data)==4565 and meta['dimension']==768
print('Loading pinned encoder',meta['model_revision'])
enc=encoder_from_manifest(meta)
model=enc._model
tok=model.tokenizer
def split_passage(s):
    ids=tok.encode(s,add_special_tokens=False)
    if len(ids)<=1800:
        return [s]
    # Limit chunks near the last line break, overlapping by 128 tokens.
    parts=[]
    pos=0
    while len(ids)-pos>1800:
        end=pos+1800
        for j in range(end,end-220,-1):
            if '\n' in tok.decode([ids[j-1]]):
                end=j
                break
        parts.append(tok.decode(ids[pos:end]))
        pos=end-128
    return parts+[tok.decode(ids[pos:])]

start=time.perf_counter()
jobs=[]
counts=np.zeros((len(rows),4),dtype=np.int16)
for i,(raw,c) in enumerate(zip(rows,data)):
    assert raw['course_id']==c['course_id'] and raw['title']==c['name_zh']
    s=c['sections']
    # The stored fields already have a bilingual title. Pass the Chinese title
    # separately in the pinned document prompt, without that extra prefix.
    fields=[s['objective'].partition('\n')[2],s['weekly_progress'],s['prerequisite'],s['skills'].partition('；')[2]]
    for j,body in enumerate(fields):
        if not body.strip():
            continue
        for part in split_passage(body.strip()):
            text=meta['document_prompt_template'].format(title=raw['title'],text=part)
            jobs.append((len(tok.encode(text)),i,j,text))
            counts[i,j]+=1
jobs.sort(key=lambda t:t[0])
print('jobs',len(jobs),'counts',counts.sum(axis=0),'long',int((counts>1).sum()),'max',jobs[-1][0])
assert jobs[-1][0]<=2048
out=np.zeros((len(rows),4,768),dtype=np.float32)
pos=0
while pos<len(jobs):
    batch=jobs[pos:pos+16]
    while len(batch)>1 and len(batch)*batch[-1][0]>4800:
        batch=batch[:len(batch)//2]
    vectors=model.encode([j[3] for j in batch],batch_size=len(batch),normalize_embeddings=True,convert_to_numpy=True,show_progress_bar=False)
    for (_,i,j,_),v in zip(batch,vectors,strict=True):
        out[i,j]+=v
    pos+=len(batch)
    if pos%1024==0 or pos==len(jobs):
        print('encoded',pos,round(time.perf_counter()-start,1),'s')
out/=np.maximum(np.linalg.norm(out,axis=2,keepdims=True),1e-12)
assert np.isfinite(out).all()
np.save(dest/'sections.npy',out)
np.save(dest/'counts.npy',counts)
w=np.array([meta['section_weights'][k] for k in keys],dtype='f')
v=(out*w[None,:,None]).sum(1)
v/=np.linalg.norm(v,axis=1,keepdims=True)
a=np.fromfile(bundle/'course-embeddings.f32','f').reshape(v.shape)
print('reconstruction cosines',np.percentile((a*v).sum(1),[0,5,25,50,75,95,100]))
print('input hash',hashlib.sha256(Path('data/canonical/course_outlines_1151.jsonl').read_bytes()).hexdigest())
