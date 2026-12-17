"""Create frozen per-course chunks, share identical inputs across all groups."""
import os, hashlib, time
from pathlib import Path
import numpy as np
import orjson

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", FJU_EMBEDDING_DEVICE="cuda")
root = Path("tmp/chunking")
bundle = Path("new-vector-data/1151-embeddinggemma-768")
source = Path("tmp/course_refresh_20260826/data/canonical/course_outlines_1151.jsonl")

def read(path):
    return orjson.loads(Path(path).read_bytes())

def chunks(rows):
    weeks, units = [], {}
    for i,w in enumerate(rows):
        unit,topic = (" ".join((w.get(k) or "").split()) for k in ("unit","topic"))
        body = " ".join(dict.fromkeys(filter(None,(topic,unit))))
        if body:
            pair = (w["week"],body)
            weeks.append(pair)
            units.setdefault(unit or i,[]).append(pair)
    def merge(parts):
        seen = {}
        for part in parts:
            text = "\n".join(dict.fromkeys(t for w,t in part))
            if text:
                seen.setdefault(text,[]).extend(w for w,t in part)
        return [(t,list(dict.fromkeys(ids))) for t,ids in seen.items()]
    one = merge([pair] for pair in weeks)
    windows = merge(weeks[i:i+3] for i in range(max(1,len(weeks)-2)))
    return dict(B=one,C=one,D=windows,E=merge(units.values()))

def prepare():
    from fju_outline.artifacts import _document_sections
    root.mkdir(parents=True,exist_ok=True)
    meta = read(bundle/"artifact-manifest.json")
    assets = read("tmp/phase1/assets.json")["catalog"]
    ids = [c["course_id"] for c in assets]
    assert ids == [r["course_id"] for r in read(bundle/"catalog.json")["courses"]]
    raw = {}
    with source.open("rb") as stream:
        for line in stream:
            d = orjson.loads(line)
            raw[d["course"]["course_id"]] = (d["course"]["name_zh"],_document_sections(d)["weekly_progress"],
                                              d["outline"]["weekly_progress"])
    assert len(raw) == len(ids) == 4565
    lookup = {}
    index = {k:[] for k in "BCDE"}
    for c in assets:
        title,body,rows = raw[c["course_id"]]
        assert body==c["sections"]["weekly_progress"] and title==c["name_zh"]
        for arm,parts in chunks(rows).items():
            entries = []
            for t,weeks in parts:
                text = meta["document_prompt_template"].format(title="" if arm=="B" else title,text=t)
                entries.append([lookup.setdefault(text,len(lookup)),weeks])
            index[arm].append(entries)
    data = dict(ids=ids,index=index,texts=list(lookup),sha256=hashlib.sha256(source.read_bytes()).hexdigest())
    (root/"chunks.json").write_bytes(orjson.dumps(data))
    print("Counts",{k:sum(map(len,v)) for k,v in index.items()},"unique",len(lookup))
    return meta,list(lookup)

def encode(meta,texts):
    from fju_outline.artifacts import encoder_from_manifest
    model = encoder_from_manifest(meta)._model
    tok = model.tokenizer
    jobs = []
    start = time.monotonic()
    for i in range(0,len(texts),1024):
        tokenized = tok(texts[i:i+1024],truncation=False,padding=False)["input_ids"]
        for j,ids in enumerate(tokenized):
            if len(ids)<=2048:
                jobs.append((len(ids),i+j,texts[i+j]))
            else:
                head,_,body = texts[i+j].partition(" | text: ")
                tokens = tok.encode(body,add_special_tokens=False)
                for p in range(0,len(tokens),1800):
                    sub = head+" | text: "+tok.decode(tokens[p:p+1800])
                    jobs.append((len(tok.encode(sub)),i+j,sub))
    jobs.sort(key=lambda j:j[0])
    print("tokens",jobs[-1][0],"extra fragments",len(jobs)-len(texts),"model",model.device)
    assert jobs[-1][0]<=2048
    out = np.zeros((len(texts),768),dtype=np.float32)
    pos = 0
    key = hashlib.sha256(orjson.dumps([texts,meta["model_revision"]])).hexdigest()
    state = root/"state.json"
    if state.exists() and read(state)["key"]==key:
        pos = read(state)["pos"]
        out = np.load(root/"partial.npy")
    last = pos
    while pos<len(jobs):
        batch = jobs[pos:pos+96]
        while len(batch)>1 and len(batch)*batch[-1][0]>4096:
            batch = batch[:len(batch)//2]
        vecs = model.encode([j[2] for j in batch],batch_size=len(batch),normalize_embeddings=True,
                            convert_to_numpy=True,show_progress_bar=False)
        for (_,i,_),v in zip(batch,vecs,strict=True):
            out[i]+=v
        pos+=len(batch)
        if pos-last>=10000 or pos==len(jobs):
            print(pos,"/",len(jobs),round(time.monotonic()-start,1),"seconds")
            np.save(root/"saving.npy",out)
            state.unlink(missing_ok=True)
            (root/"saving.npy").replace(root/"partial.npy")
            state.write_bytes(orjson.dumps(dict(key=key,pos=pos,extra=len(jobs)-len(texts))))
            last=pos
    out /= np.linalg.norm(out,axis=1,keepdims=True)
    assert np.isfinite(out).all()
    np.save(root/"vectors.npy",out)

if __name__=="__main__":
    encode(*prepare())
