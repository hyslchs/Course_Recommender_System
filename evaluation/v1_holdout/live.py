"""Freeze inputs before live calls. Resumes only unrecorded simulated requests."""
from pathlib import Path
import hashlib, os, logging, platform, time, re, unicodedata, subprocess
import orjson
os.environ.update(FJU_ENV="production",HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1")
from fju_outline.web import ArtifactStore,_build_search_plan_service
from fju_outline.search_plan import SYSTEM_PROMPT
from fju_outline.rag import RagError
logging.disable(logging.CRITICAL)
here=Path("evaluation/v1_holdout")
base=Path("tmp/v1_holdout")
base.mkdir(exist_ok=True,parents=True)
read=lambda p:orjson.loads(Path(p).read_bytes())
cases=read(here/'cases.json')
norm=lambda t:re.sub(r"[\W_]+","",unicodedata.normalize("NFKC",t).casefold())
old=read('evaluation/student_queries_v1.json')['cases']+read('evaluation/relevance_v1.json')
assert len({norm(c['query']) for c in cases})==100
assert not {norm(c['query']) for c in cases}.intersection(norm(c['query']) for c in old)
store=ArtifactStore(Path(os.environ['FJU_RECOMMENDER_ARTIFACTS_DIR']))
s=_build_search_plan_service(store.facets())
assert s and not s.inspect_sources and str(s.client.base_url).rstrip('/')=='https://api.openai.com/v1'
assert store.weekly and len(store.catalog)==4565
def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()
paths=[Path(p) for p in ['frontend/src/domain/recommendation.ts','frontend/src/domain/courseFilters.ts',
 'frontend/src/domain/eligibility.ts','frontend/src/domain/weeklyScores.ts','frontend/src/domain/searchPlan.ts',
 'frontend/src/data/queries.ts','frontend/src/pages/recommend/filterState.ts','src/fju_outline/web.py',
 'src/fju_outline/search_plan.py','src/fju_outline/weekly.py','src/fju_outline/artifacts.py']]
paths += [store.artifacts_dir/p for p in ['course-embeddings.f32','embedding-index.json','weekly-embeddings-v1.npz','artifact-manifest.json']]
paths += [here/'cases.json',here/'protocol.md']
config=dict(version="v1.0",whole=0.7,weeklyMax=0.3,model=s.model,reasoning=s.reasoning_effort,inspection=s.inspect_sources,
            prompt=SYSTEM_PROMPT,options=s.options,python=platform.python_version(),node=subprocess.check_output(['node','--version'],text=True).strip(),
            modelRevision=store.manifest['model_revision'],hashes={p.as_posix():digest(p) for p in paths})
frozen=here/'v1.0.json'
if frozen.exists():
    assert read(frozen)==config
else:
    frozen.write_bytes(orjson.dumps(config,option=orjson.OPT_INDENT_2))
print('frozen',s.model,len(cases), flush=True)
original=s.client.responses.parse
def probe(**kw):
    response=original(**kw)
    u=response.usage
    row.update(model=response.model,tokens=[u.input_tokens,u.output_tokens,getattr(u.input_tokens_details,'cached_tokens',0)])
    if response.output_parsed is not None:
        row['raw']=response.output_parsed.model_dump()
    return response
s.client.responses.parse=probe
for i,c in enumerate(cases,1):
    dest=base/(c['id']+'.json')
    if dest.exists():
        assert read(dest)['query']==c['query']
        continue
    row=dict(id=c['id'],query=c['query'])
    start=time.perf_counter()
    try:
        plan=s.parse(c['query'])
        plan.pop('options')
        row.update(status=200,plan=plan)
    except RagError as e:
        if not row.get('raw') and e.status_code!=422:
            print('provider unavailable',i,type(e.__cause__).__name__,getattr(e.__cause__,'status_code',None),e.status_code)
            raise SystemExit(1)
        row.update(status=e.status_code,error=e.message)
    row['ms']=round((time.perf_counter()-start)*1000)
    dest.write_bytes(orjson.dumps(row))
    if i%10==0 or row['status']!=200:print(i,row['status'],flush=True)
print("complete",len(list(base.glob('U???.json'))))
