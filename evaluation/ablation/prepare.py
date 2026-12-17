"""Recreate missing local inputs without API calls or changing the original report."""
from pathlib import Path
import os
import orjson

os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_PROGRESS_BARS='1')
from fju_outline.web import ArtifactStore, QueryEncoder, _encode_query_with_metrics
from fju_outline.artifacts import build_catalog_summary

def write_if_missing(path,data):
    if not path.exists():
        with path.open('xb') as f:
            f.write(orjson.dumps(data))

folder=Path('tmp/phase1')
folder.mkdir(parents=True,exist_ok=True)
dest=Path('tmp/ablation')
dest.mkdir(exist_ok=True)
src=Path('evaluation/search_phase1_20261214.json')
rows=orjson.loads(src.read_bytes())['rows']
report=orjson.loads(Path(__file__).with_name('results.json').read_bytes())
artifacts=Path('new-vector-data/1151-embeddinggemma-768')
assert Path(os.environ['FJU_RECOMMENDER_ARTIFACTS_DIR']).resolve()==artifacts.resolve()
store=ArtifactStore(artifacts)
assert len(store.catalog)==4565
write_if_missing(folder/'assets.json',dict(catalog=store.catalog,ids=store.index['course_ids']))
if not (folder/'summary.json').exists():
    summary=build_catalog_summary(store.catalog)
    assert summary['course_ids']==store.index['course_ids']
    write_if_missing(folder/'summary.json',summary)
encoder=None
for row, saved in zip(rows,report['rows'],strict=True):
    q=saved['id']
    assert q==row['case']['id'] and saved['query']==row['case']['query']
    if not saved['input']:
        continue
    path=folder/('vector-'+q+'.json')
    text=row['input']['embeddingInput']
    assert text==saved['input']
    if not path.exists():
        if encoder is None:
            encoder=QueryEncoder(manifest=store.manifest)
        v,_=_encode_query_with_metrics(encoder,text)
        write_if_missing(path,dict(input=text,vector=v.tolist()))
    if saved['skip']:
        continue
    for k,name in [('D','B'),('E','C')]:
        write_if_missing(dest/(q+'-'+name+'.json'),saved['arms'][k]['llm'])
write_if_missing(dest/'secondary.json',report['secondary'])
print('Local inputs ready. No API calls.')
