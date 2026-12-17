"""Weights in order: objective, weekly progress, prerequisite, skills."""
from pathlib import Path
import hashlib
import numpy as np
import orjson
p=Path('tmp/vector_weights')
bundle=Path('new-vector-data/1151-embeddinggemma-768')
meta=orjson.loads((bundle/'artifact-manifest.json').read_bytes())
deployed=bundle/'course-embeddings.f32'
assert hashlib.sha256(deployed.read_bytes()).hexdigest()==next(x['sha256'] for x in meta['files'] if x['filename']==deployed.name)
live=np.fromfile(deployed,'<f4').reshape(-1,768)
sections=np.load(p/'sections.npy')
counts=np.load(p/'counts.npy')
assert sections.shape==(4565,4,768)
assert np.allclose(np.linalg.norm(sections,axis=-1),counts>0,atol=1e-5)
variants={'A':[45,30,15,10], 'B':[50,40,0,10],'C':[50,50,0,0],
          'D':[30,70,0,0],'E':[0,100,0,0],'F':[45,30,0,10],'G':[45,30,15,0]}
assert [int(100*meta['section_weights'][k]) for k in ('objective','weekly_progress','prerequisite','skills')]==variants['A']
audit=dict(weights=variants,missing=(counts==0).sum(0).tolist(),chunks=counts.sum(0).tolist(),
           deployedHash=hashlib.sha256(deployed.read_bytes()).hexdigest(),
           canonicalHash=hashlib.sha256(Path('data/canonical/course_outlines_1151.jsonl').read_bytes()).hexdigest(),
           originalHash=meta['input_snapshot']['canonical_jsonl']['sha256'],model=meta['model_id'],revision=meta['model_revision'])
for k,w in variants.items():
    # Normalize the sum so absent fields never contribute a synthetic embedding.
    v=(sections*(np.array(w,dtype='f')/100)[None,:,None]).sum(1)
    norms=np.linalg.norm(v,axis=1)
    expected_empty=(counts @ np.array(w))==0
    assert np.array_equal(norms==0,expected_empty)
    assert np.flatnonzero(expected_empty).tolist()==([3381] if k in 'CDEG' else [])
    v/=np.maximum(norms,1e-12)[:,None]
    if k=='A':
        cos=(v*live).sum(1)
        audit.update(cosine=np.percentile(cos,[0,5,50,95,100]).tolist(),mean=float(cos.mean()))
    v.astype('<f4').tofile(p/(k+'.f32'))
(p/'audit.json').write_bytes(orjson.dumps(audit))
print(audit)
