"""Measure local query encoding separately. Use a warm model and verify cached inputs."""
import os
import numpy as np
from frozen import base, read, save, local, items, Path
os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_PROGRESS_BARS='1')
from fju_outline.web import QueryEncoder, _encode_query_with_metrics
manifest = read(Path(os.environ['FJU_RECOMMENDER_ARTIFACTS_DIR']) / 'artifact-manifest.json')
e = QueryEncoder(manifest=manifest)
_encode_query_with_metrics(e, '熱身')
out = {}
for x in local:
    if 'skip' in x:
        continue
    q = x['id']
    v, m = _encode_query_with_metrics(e, items[q]['input']['embeddingInput'])
    assert np.allclose(v,read('tmp/phase1/vector-'+q+'.json')['vector'], atol=1e-5)
    out[q] = [m['total_ms'],m['cache_state']]
save(base/'encode.json',out)
print('verified',len(out))
