"""Score all courses with the same weekly representations as phase one, group C."""
from pathlib import Path
import hashlib
import orjson
import numpy as np

prev = Path("tmp/chunking")
root = Path("tmp/aggregation")
bundle = Path("new-vector-data/1151-embeddinggemma-768")
# Whole-course percentage and number of distinct highest-scoring passages.
config = dict(A=(100,0), B=(0,1), C=(50,1), D=(70,1),
              E=(80,1), F=(50,2), G=(50,3), H=(70,2))

def read(path):
    return orjson.loads(Path(path).read_bytes())

def main():
    root.mkdir(exist_ok=True,parents=True)
    data = read(prev/"chunks.json")
    ids = data["ids"]
    index = data["index"]["C"]
    assert ids == [c["course_id"] for c in read(bundle/"catalog.json")["courses"]]
    assert len(index)==len(ids)==4565 and sum(map(len,index))==66914
    assert all(len(set(j for j,_ in entries))==len(entries) for entries in index)
    model = read(bundle/"artifact-manifest.json")
    key = hashlib.sha256(orjson.dumps([data["texts"],model["model_revision"]])).hexdigest()
    assert key == read(prev/"state.json")["key"]
    queries = {}
    for r in read("evaluation/ablation/results.json")["rows"]:
        if r["skip"]:
            continue
        v = read("tmp/phase1/vector-"+r["id"]+".json")
        assert v["input"] == r["input"]
        queries[r["id"]] = v["vector"]
    for i,r in enumerate(read("tmp/ablation/reference.json"),1):
        queries[f"R{i}"]=r["vector"]
    assert list(queries)==read(prev/"queries.json")
    q = np.array(list(queries.values()),dtype="<f4")
    assert q.shape==(105,768)
    whole = np.fromfile(bundle/"course-embeddings.f32","<f4").reshape(len(ids),768)
    global_scores = whole.astype("d") @ q.astype("d").T
    assert np.allclose(global_scores.T,np.load(prev/"global.npy"),rtol=0,atol=1e-10)
    # Keep the same matrix layout for exact floating-point replay. Only C rows are selected.
    embeddings = np.load(prev/"vectors.npy",mmap_mode="r")
    values = embeddings @ q.T
    best = np.full((len(ids),len(q),3),-1,dtype=np.int32)
    means = np.repeat(global_scores[:,:,None],3,axis=2)
    for i,entries in enumerate(index):
        n = min(3,len(entries))
        if n:
            sim = values[[j for j,weeks in entries]]
            order = np.argsort(-sim,axis=0,kind="stable")[:n]
            best[i,:,:n] = order.T
            top = np.take_along_axis(sim,order,axis=0).astype("d")
            for k in range(1,4):
                means[i,:,k-1] = top[:k].mean(axis=0)
    scores = []
    for name,(pct,k) in config.items():
        if name=="A":
            continue
        blended = global_scores*(pct/100)+means[:,:,k-1]*((100-pct)/100)
        assert np.isfinite(blended).all()
        scores.append(blended.T.astype("<f4"))
    baseline = np.fromfile(prev/"scores.f32","<f4").reshape(4,len(q),len(ids))[1]
    np.testing.assert_array_equal(scores[1],baseline)
    np.stack(scores).tofile(root/"scores.f32")
    np.save(root/"best.npy",best.transpose(1,0,2))
    np.save(root/"local.npy",values)
    counts = np.array(list(map(len,index)))
    audit = dict(config=config,key=key,sha256=data["sha256"],count=int(counts.sum()),
                 short=[int((counts==i).sum()) for i in range(3)])
    (root/"queries.json").write_bytes(orjson.dumps(list(queries)))
    (root/"audit.json").write_bytes(orjson.dumps(audit))
    print(audit)

if __name__=="__main__":
    main()
