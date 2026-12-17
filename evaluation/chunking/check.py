"""Independent spot checks, synthetic chunk boundaries and an offline CPU microbenchmark."""
import os
os.environ["OPENBLAS_NUM_THREADS"] = os.environ["MKL_NUM_THREADS"] = "1"
from encode import root, bundle, read, chunks, np, orjson
from time import perf_counter
import gc

example = [dict(week=i+1,unit=u,topic=t) for i,(u,t) in enumerate(
    [("甲","一"),("甲","一"),("",""),("甲","二"),("","三"),("","四")])]
s = chunks(example)
assert s["B"]==s["C"]==[("一 甲",[1,2]),("二 甲",[4]),("三",[5]),("四",[6])]
assert s["D"]==[("一 甲\n二 甲",[1,2,4]),("一 甲\n二 甲\n三",[2,4,5]),("二 甲\n三\n四",[4,5,6])]
assert s["E"]==[("一 甲\n二 甲",[1,2,4]),("三",[5]),("四",[6])]
assert all(not v for v in chunks([]).values())
assert chunks(example[:1])["D"]==[("一 甲",[1])]
data=read(root/"chunks.json")
qs=read(root/"queries.json")
vecs=np.load(root/"vectors.npy",mmap_mode="r")
glob=np.fromfile(bundle/"course-embeddings.f32","<f4").reshape(-1,768)
assert np.allclose(np.linalg.norm(glob,axis=1),1,atol=1e-4)
audit=read(root/"audit.json")
win=np.load(root/"winners.npz")
scores=np.fromfile(root/"scores.f32","<f4").reshape(4,len(qs),len(glob))
queries=np.array([read(f"tmp/phase1/vector-{q}.json")["vector"] for q in qs if q.startswith("Q")],dtype="f")
timing={}
for k in "ABCDE":
    keys = [] if k=="A" else data["index"][k]
    unique = list(dict.fromkeys(j for entries in keys for j,_ in entries))
    lookup = {j:i+len(glob) for i,j in enumerate(unique)}
    if keys:
        for i in [0,qs.index("Q054"),len(queries)-1]:
            q=queries[i].astype("d")
            for j in list(range(0,len(glob),47))+[data["ids"].index("745374")]:
                whole=glob[j]@q
                value=whole
                if keys[j]:
                    local=[vecs[t]@q for t,w in keys[j]]
                    value=0.5*(whole+max(local))
                    assert abs(local[win[k][i,j]]-max(local))<1e-5
                assert abs(scores[ord(k)-66,i,j]-value)<1e-5
    # One dense CPU scan per query. Store shared text vectors once inside each arm.
    flat = np.stack([glob[i] for i in range(len(glob))]+[vecs[j] for j in unique])
    starts=np.cumsum([0]+[len(x) for x in keys if x])[:-1]
    valid=np.array([bool(x) for x in keys])
    seq=np.array([lookup[j] for entries in keys for j,w in entries])
    durations=[]
    for q in list(queries[:3])+list(queries):
        now=perf_counter()
        raw=flat@q
        merged=raw[:len(glob)].copy()
        if keys:
            merged[valid]=(merged[valid]+np.maximum.reduceat(raw[seq],starts))*0.5
        durations.append(1000*(perf_counter()-now))
    timing[k]=dict(mb=round(flat.nbytes/1e6,1),median=round(float(np.median(durations[3:])),2),
                   p95=round(float(np.percentile(durations[3:],95)),2))
    print(k,timing[k])
    del flat
    gc.collect()
(root/"timing.json").write_bytes(orjson.dumps(timing))
