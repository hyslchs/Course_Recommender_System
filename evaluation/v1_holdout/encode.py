"""Offline replay after the live planner calls, using the production query encoder."""
import os, time, hashlib, subprocess, orjson
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',FJU_ENV='production',FJU_EMBEDDING_DEVICE='cpu')
from fju_outline.web import QueryEncoder,QueryEmbeddingRequest,ArtifactStore,_encode_query_with_metrics
from fju_outline.artifacts import build_catalog_summary
from fju_outline.weekly import FILENAME

root=Path('evaluation/v1_holdout')
base=Path('tmp/v1_holdout')
read=lambda p:orjson.loads(p.read_bytes())
def save(p,data):
    p.write_bytes(orjson.dumps(data))
config=read(root/'v1.0.json')
for f,h in config['hashes'].items():
    with open(f,'rb') as stream:
        assert hashlib.file_digest(stream,'sha256').hexdigest()==h,f
store=ArtifactStore(Path(os.environ['FJU_RECOMMENDER_ARTIFACTS_DIR']))
assert store.weekly is not None
summary=build_catalog_summary(store.catalog)
assert summary['course_ids']==store.index['course_ids']
save(base/'catalog.json',store.catalog)
save(base/'summary.json',dict(courses=summary['courses'],course_ids=summary['course_ids']))
del summary
encoder=QueryEncoder(manifest=store.manifest)
deadline=time.time()+360
for i,c in enumerate(read(root/'cases.json'),1):
    p=base/(c['id']+'.json')
    while not p.exists() and time.time()<deadline:
        time.sleep(1)
    cur=read(p)
    assert cur['query']==c['query']
    text=cur.get('plan',{}).get('semanticQuery','').strip()
    dest=base/('vector-'+c['id']+'.json')
    if text and not dest.exists():
        t=time.perf_counter()
        v,_=_encode_query_with_metrics(encoder,QueryEmbeddingRequest(text=text).text)
        weekly=store.weekly.scores(v)
        save(dest,dict(input=text,vector=v.tolist(),weekly=weekly,ms=round(1000*(time.perf_counter()-t))))
    if i%20==0:print('processed',i,flush=True)
subprocess.run(['node','--experimental-strip-types',str(root/'rank.mjs')],check=True)
