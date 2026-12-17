// Replay the actual vector-only ranker, including eligibility and family grouping.
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';
registerHooks({resolve(spec,ctx,next){
 if(spec.startsWith('@/'))spec=pathToFileURL('frontend/src/'+spec.slice(2)+'.ts').href;
 else if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts';
 return next(spec,ctx);
}});
const {rankCoursesWithDiagnostics}=await import('../../frontend/src/domain/recommendation.ts');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const root='tmp/aggregation/';
const {courses:catalog,course_ids:courseIds}=read('tmp/phase1/summary.json');
const rows=read('evaluation/search_phase1_20261214.json').rows;
const history=read('evaluation/ablation/results.json');
const ref=read('tmp/ablation/reference.json');
const bundle='new-vector-data/1151-embeddinggemma-768/';
const queries=read(root+'queries.json');
const ids=read(bundle+'catalog.json').courses.map(x=>x.course_id);
assert.deepEqual(ids,courseIds);
assert.deepEqual(rows.map(x=>x.case),read('evaluation/student_queries_v1.json').cases);
assert.deepEqual(ref.map(({vector,...x})=>x),read('evaluation/relevance_v1.json'));
const groups=Object.keys(read(root+'audit.json').config);
assert.deepEqual(groups,[...'ABCDEFGH']);
const previous=read('tmp/chunking/ranks.json');
const inputs=rows.map((r,i)=>{
 const old=history.rows[i],id=r.case.id;
 assert.equal(old.id,id);
 const v=r.input.embeddingInput?read('tmp/phase1/vector-'+id+'.json'):{input:''};
 assert.equal(v.input,r.input.embeddingInput);
 return {id,skip:old.skip,filters:r.input.filters,expected:r.ranking.candidates,vector:v.vector,query:v.input,baseline:old.shortlists?.C};
});
for(const [i,t] of ref.entries())inputs.push({id:'R'+(i+1),query:t.query,vector:t.vector});
const results=Object.fromEntries(inputs.map(x=>[x.id,{}]));
assert.deepEqual(inputs.filter(r=>!r.skip).map(r=>r.id),queries);
for(const k of groups){
 const bytes=fs.readFileSync(k==='A'?bundle+'course-embeddings.f32':root+'scores.f32');
 const vectors=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
 assert.equal(vectors.length,courseIds.length*(k==='A'?768:queries.length*(groups.length-1)));
 for(const {id,skip,filters:a,expected,vector,query,baseline} of inputs){
   if(skip)continue;
   assert.equal(vector.length,768);
   const extra=a?{advancedFilters:a,courseTagFilters:a.courseTagFilters,creditFilters:a.creditFilters,
     categoryFilters:a.categoryFilters,requiredElectiveFilters:a.requiredElectiveFilters,
     preferredWeekdays:a.preferredWeekdays,includeNonPreferredWeekdays:a.showOtherWeekdays,
     includeUnknownSchedule:a.includeUnknownSchedule}:{includeUnknownSchedule:true};
   // The production scorer is an inner product. Feed a precomputed score × 1
   // to preserve its eligibility, tie-breaking and section grouping verbatim.
   const start=((groups.indexOf(k)-1)*queries.length+queries.indexOf(id))*courseIds.length;
   const args=k==='A'?{vectors,dimension:768,query:new Float32Array(vector)}:
     {vectors:vectors.subarray(start,start+courseIds.length),dimension:1,query:new Float32Array([1])};
   const r=rankCoursesWithDiagnostics({catalog,courseIds,...args,
      queryText:query,completed:[],dismissedIds:[],selectionLimit:30,...extra});
   assert.equal(r.candidateCount,expected??4565,id);
   const top=r.recommendations.map(item=>item.course.course_id);
   if(k==='A'&&baseline)assert.deepEqual(top,baseline,id);
   if(k==='A'&&!baseline)assert.deepEqual(top,history.secondary[Number(id.slice(1))-1].C,id);
   if(k==='A'||k==='C')assert.deepEqual(top,previous[id][k],id);
   results[id][k]=top;
 }
 console.log(k,'finished');
}
fs.writeFileSync(root+'ranks.json',JSON.stringify(results));
