// Reuse the live filter and ranking code on frozen queries. Run through verify_weekly.py.
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';
registerHooks({resolve(spec,ctx,next){
  if(spec.startsWith('@/'))spec=pathToFileURL('frontend/src/'+spec.slice(2)+'.ts').href;
  else if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts';
  return next(spec,ctx);
}});
const {rankCoursesWithDiagnostics}=await import('../frontend/src/domain/recommendation.ts');
const {checkedWeeklyScores}=await import('../frontend/src/domain/weeklyScores.ts');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const {courses:catalog,course_ids:courseIds}=read('tmp/phase1/summary.json');
const rows=read('evaluation/search_phase1_20261214.json').rows;
const {rows:tests,refs}=read('evaluation/aggregation/results.json');
const bundle='new-vector-data/1151-embeddinggemma-768/';
const manifest=read(bundle+'artifact-manifest.json');
const bytes=fs.readFileSync(bundle+'course-embeddings.f32');
const vectors=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
assert.deepEqual(read(bundle+'catalog.json').courses.map(x=>x.course_id),courseIds);
const replies=read(0);
let exact=0, same5=0;
for(const [id,reply] of Object.entries(replies)){
  const i=Number(id.slice(1))-1;
  const isTest=id[0]==='Q';
  const a=isTest?rows[i].input.filters:undefined;
  const extra=a?{advancedFilters:a,courseTagFilters:a.courseTagFilters,creditFilters:a.creditFilters,
    categoryFilters:a.categoryFilters,requiredElectiveFilters:a.requiredElectiveFilters,
    preferredWeekdays:a.preferredWeekdays,includeNonPreferredWeekdays:a.showOtherWeekdays,
    includeUnknownSchedule:a.includeUnknownSchedule}:{includeUnknownSchedule:true};
  const weeklyScores=checkedWeeklyScores(reply.weekly,manifest,courseIds.length);
  assert.ok(weeklyScores);
  const r=rankCoursesWithDiagnostics({catalog,courseIds,vectors,dimension:768,query:new Float32Array(reply.vector),
    weeklyScores,queryText:isTest?tests[i].input:refs[i].query,
    completed:[],dismissedIds:[],selectionLimit:30,...extra});
  assert.equal(r.candidateCount,isTest?rows[i].ranking.candidates:4565,id);
  const actual=r.recommendations.map(x=>x.course.course_id);
  const expected=isTest?tests[i].ranks.D:refs[i].top.D;
  if(actual.join()==expected.join())exact++;
  else console.log(id,'different rank positions',actual.flatMap((c,j)=>c===expected[j]?[]:[j+1]));
  if(actual.slice(0,5).join()==expected.slice(0,5).join())same5++;
}
console.log({top30:exact,top5:same5,total:Object.keys(replies).length});
assert.equal(exact,105);
