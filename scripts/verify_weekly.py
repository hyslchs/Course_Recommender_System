"""Replay 73 + 32 frozen query vectors through the API and production TypeScript."""
from pathlib import Path
import subprocess
import numpy as np
import orjson
from fastapi.testclient import TestClient
from fju_outline.web import ArtifactStore, RateLimiter, create_app

def read(path):
    return orjson.loads(Path(path).read_bytes())

class FrozenEncoder:
    def encode(self, text):
        assert self.input == text
        return np.asarray(self.vector,dtype=np.float32)

if __name__=="__main__":
    store=ArtifactStore(Path("new-vector-data/1151-embeddinggemma-768"))
    assert store.weekly is not None
    encoder=FrozenEncoder()
    app=create_app(store=store,query_encoder=encoder,load_runtime=False)
    app.state.rate_limiter=RateLimiter(requests=105)
    inputs={}
    for r in read("evaluation/aggregation/results.json")["rows"]:
        if not r["skip"]:
            v=read(f"tmp/phase1/vector-{r['id']}.json")
            assert v["input"]==r["input"]
            inputs[r["id"]]=(v["input"],v["vector"])
    for i,r in enumerate(read("tmp/ablation/reference.json"),1):
        inputs[f"R{i}"]=(r["query"],r["vector"])
    replies={}
    with TestClient(app) as client:
        for key,(text,vector) in inputs.items():
            encoder.input,encoder.vector=text,vector
            response=client.post("/api/v1/query-embedding",json={"text":text})
            response.raise_for_status()
            replies[key]=response.json()
    subprocess.run(["node","--experimental-strip-types","scripts/verify_weekly.mjs"],
                   input=orjson.dumps(replies),check=True)
