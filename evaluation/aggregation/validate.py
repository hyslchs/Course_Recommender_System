"""Recompute the eight-arm summary from saved rankings and grades. Standard library only."""
import csv
import json
from pathlib import Path

here = Path(__file__).resolve().parent
def read(path):
    return json.loads((here/path).read_text(encoding="utf-8"))

def check():
    data = read("results.json")
    prior = read("../chunking/results.json")
    marks = read("../ablation/labels.json")
    for folder in ["../vector_weights","../chunking","."]:
        for q,grades in read(folder+"/extra_labels.json").items():
            assert not (marks[q].keys() & grades.keys())
            marks[q].update(grades)
    with (here/"observations.csv").open(encoding="utf-8-sig",newline="") as f:
        obs = list(csv.DictReader(f))
    assert len(obs)==840
    obs = {(x["query_id"],x["arm"]):x for x in obs}
    assert len(obs)==840
    assert len(data["rows"])==100 and len(data["refs"])==32
    assert sum(len(r["good"]) for r in data["refs"])==156
    for k in "ABCDEFGH":
        counts = dict(direct=0,first=0,hit=0,related=0,found1=0,found5=0,found10=0,found30=0,refHit=0)
        for row,prev in zip(data["rows"],prior["rows"],strict=True):
            q=row["id"]
            assert row["skip"]==prev["skip"] and q==prev["id"]
            if row["skip"]:
                assert (q,k) not in obs
                continue
            ranked=row["ranks"][k]
            if k in "AC":
                assert ranked==prev["ranks"][k]
            assert ranked[:5]==row["top"][k] and len(set(ranked[:5]))==5
            grades=[marks[q][cid] for cid in ranked[:5]]
            assert grades==[row["cards"][cid]["grade"] for cid in ranked[:5]]
            entry=obs[q,k]
            assert [int(entry[f]) for f in ("global_percent","top_k")]==data["info"]["audit"]["config"][k]
            for field,column,n in [
                ("direct","direct5",grades.count(2)),("first","first_direct",int(grades[0]==2)),
                ("hit","hit5",int(2 in grades)),("related","related5",sum(g>0 for g in grades))]:
                assert int(entry[column])==n
                counts[field]+=n
        for i,(r,prev) in enumerate(zip(data["refs"],prior["refs"],strict=True),1):
            ranking = r["top"][k]
            if k in "AC":
                assert ranking==prev["top"][k]
            assert r["good"]==prev["good"] and len(set(ranking))==30
            for n in (1,5,10,30):
                found=len(set(r["good"]) & set(ranking[:n]))
                counts[f"found{n}"]+=found
                if n in (5,30):
                    assert int(obs[f"R{i}",k][f"found{n}"])==found
            counts["refHit"]+=int(found>0)
        assert counts==data["info"]["stats"][k], k
        print(k,counts["direct"],counts["found30"])
    print("OK: 840 observations, pooled labels, A/C replay and eight aggregate results.")

if __name__=="__main__":
    check()
