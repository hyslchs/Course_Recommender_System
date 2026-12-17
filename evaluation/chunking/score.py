"""Compute query-specific scores over the entire course set before filtering."""
from encode import root, bundle, read
import numpy as np
import orjson

data = read(root/"chunks.json")
texts = data["texts"]
ids = data["ids"]
vectors = np.load(root/"vectors.npy",mmap_mode="r")
assert vectors.shape == (len(texts),768)
global_vectors = np.fromfile(bundle/"course-embeddings.f32","<f4").reshape(len(ids),768)
assert ids == [c["course_id"] for c in read(bundle/"catalog.json")["courses"]]
inputs = {}
for r in read("evaluation/ablation/results.json")["rows"]:
    if r["skip"]:
        continue
    q = r["id"]
    v = read(f"tmp/phase1/vector-{q}.json")
    assert v["input"] == r["input"]
    inputs[q] = v["vector"]
for i,r in enumerate(read("tmp/ablation/reference.json"),1):
    inputs[f"R{i}"] = r["vector"]
queries = np.array(list(inputs.values()),dtype="<f4")
assert queries.shape == (105,768)
assert np.allclose(np.linalg.norm(queries,axis=1),1,atol=1e-4)
global_scores = global_vectors.astype("d") @ queries.astype("d").T
local = vectors @ queries.T
scores = {}
audit = dict(sha256=data["sha256"], counts={}, unique={}, unchanged={}, empty={}, shared=len(texts),
             extra=read(root/"state.json")["extra"])
winners = {}
for k,index in data["index"].items():
    best = np.full(global_scores.shape,-1,dtype="i")
    blended = global_scores.copy()
    for i,entries in enumerate(index):
        if not entries:
            continue
        indices = [j for j,_ in entries]
        vals = local[indices]
        best[i] = vals.argmax(axis=0)
        blended[i] = (global_scores[i]+vals.max(axis=0))*0.5
    assert np.isfinite(blended).all()
    winners[k] = best.T
    scores[k] = blended.T
    audit["counts"][k] = sum(map(len,index))
    audit["unique"][k] = len({j for row in index for j,_ in row})
    audit["empty"][k] = sum(not r for r in index)
    audit["unchanged"][k] = sum(x==y for x,y in zip(index,data["index"]["C"]))
np.savez(root/"winners.npz",**winners)
np.save(root/"global.npy",global_scores.T)
np.stack(list(scores.values())).astype("<f4").tofile(root/"scores.f32")
(root/"audit.json").write_bytes(orjson.dumps(audit))
(root/"queries.json").write_bytes(orjson.dumps(list(inputs)))
print(audit)
