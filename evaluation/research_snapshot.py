"""Preserve the research record and separately cache the local inputs for phase 2."""
from pathlib import Path
import subprocess, platform, hashlib, json, zipfile, sys, csv


base = Path("evaluation")
def command(*args):
    return subprocess.check_output(args,encoding="utf8").strip()
def sha(path):
    with path.open("rb") as stream:
        h=hashlib.sha256()
        for buf in iter(lambda:stream.read(1024*1024),b''):
            h.update(buf)
    return h.hexdigest()
def load(path):
    return json.loads(path.read_bytes())

def snapshot():
    import numpy, orjson
    Path("backups").mkdir(exist_ok=True)
    for name in ("records","inputs"):
        if (Path("backups")/f"research-1151-20261215-{name}.zip").exists():
            raise FileExistsError("Preserve the previous snapshot. Use a new run ID for new work.")
    folders=["ablation","vector_weights","chunking","aggregation"]
    docs=[base/p for p in ["student_queries_v1.json","relevance_v1.json","research_log.md",
         "search_baseline_20261214.json","search_phase1_20261214.json","research_snapshot.py"]]
    for folder in folders:
        docs.extend(p for p in sorted((base/folder).iterdir()) if p.suffix in
                    {".py",".md",".mjs",".cjs",".html",".csv",".json"} and p.is_file())
    table=base/"research_summary.csv"
    with table.open("w",encoding="utf-8-sig",newline="") as f:
        w=csv.writer(f)
        w.writerow("experiment arm n_queries n_positions first_direct hit5 direct5 related5 ref_found5 ref_found30".split())
        for folder in folders:
            data=load(base/folder/"results.json")
            info=data["info"]
            if folder=="ablation":
                for k,s in info["scores"].items():
                    found=[sum(len(set(r['good'])&set(r[k][:n])) for r in data['secondary'])
                           for n in (5,30)] if k in "BC" else ["",""]
                    w.writerow([folder,k,73,365,s["first"],s["hit"],s["direct"],s["usable"],*found])
            else:
                for k,s in info["stats"].items():
                    w.writerow([folder,k,73,365,*[s[key] for key in
                        ("first","hit","direct","related","found5","found30")]])
    docs.append(table)
    bundle=Path("new-vector-data/1151-embeddinggemma-768")
    cache=[bundle/p for p in ["course-embeddings.f32","catalog.json","artifact-manifest.json"]]
    cache += [Path("tmp/chunking")/p for p in
              ["chunks.json","vectors.npy","state.json","queries.json","global.npy","scores.f32","ranks.json"]]
    cache += [Path("tmp")/p for p in
              ["phase1/assets.json","phase1/summary.json","ablation/local.json","ablation/reference.json"]]
    cache += sorted(Path("tmp/phase1").glob("vector-Q*.json"))
    assert len(cache)==114
    frontend=Path("frontend/src/domain")
    code=[p for p in sorted(frontend.glob("*.ts")) if not p.name.endswith(".test.ts")]
    code += [Path("src/fju_outline")/p for p in ["artifacts.py","search_plan.py"]]
    model=load(bundle/"artifact-manifest.json")
    manifest=dict(date="2026-12-15",timezone="Asia/Taipei",branch=command("git","branch","--show-current"),
        base_commit=command("git","rev-parse","HEAD"),uncommitted_files=True,python=platform.python_version(),
        numpy=numpy.__version__,orjson=orjson.__version__,node=command("node","--version"),
        model=model["model_id"],revision=model["model_revision"],dimension=model["dimension"],
        stage1_source_sha256=load(base/"aggregation/results.json")["info"]["audit"]["sha256"],
        records={p.as_posix():sha(p) for p in docs},
        local_inputs={p.as_posix():sha(p) for p in cache+code})
    out=base/"research_manifest.json"
    out.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    for name,paths in [("records",docs+[out]),("inputs",cache+code)]:
        dest=Path("backups")/f"research-1151-20261215-{name}.zip"
        with zipfile.ZipFile(dest,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=1) as z:
            for p in paths:
                z.write(p,p.as_posix())
        with zipfile.ZipFile(dest) as z:
            assert z.testzip() is None
            assert set(z.namelist())=={p.as_posix() for p in paths}
        print(dest,len(paths),dest.stat().st_size,sha(dest),flush=True)

if __name__=="__main__":
    if "--create" in sys.argv:
        snapshot()
    else:
        data=load(base/"research_manifest.json")
        for key in (["records","local_inputs"] if "--inputs" in sys.argv else ["records"]):
            for path,digest in data[key].items():
                if sha(Path(path))!=digest:
                    raise ValueError(path)
            print("Verified",len(data[key]),key)

