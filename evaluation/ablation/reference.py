"""Optional cross-check on pre-existing ID lists. No model calls or query rewriting."""
import os
from pathlib import Path
import orjson
os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_PROGRESS_BARS='1')
from fju_outline.web import QueryEncoder, _encode_query_with_metrics
from frozen import base, read, save
e=QueryEncoder(manifest=read(Path(os.environ['FJU_RECOMMENDER_ARTIFACTS_DIR']) / 'artifact-manifest.json'))
cases=read('evaluation/relevance_v1.json')
for c in cases:
    v,_=_encode_query_with_metrics(e,c['query'])
    c['vector']=v.tolist()
save(base/'reference.json',cases)
