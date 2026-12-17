import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';
registerHooks({resolve(spec,ctx,next){
  if(spec.startsWith('@/'))spec=pathToFileURL('frontend/src/'+spec.slice(2)+'.ts').href;
  else if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts';
  return next(spec,ctx);
}});
const {createFilters,clearFilters,appliedFilterTags}=await import('../../frontend/src/pages/recommend/filterState.ts');
const {applySearchPlan}=await import('../../frontend/src/domain/searchPlan.ts');
const {rankCoursesWithDiagnostics,RECOMMENDATION_ALGORITHM}=await import('../../frontend/src/domain/recommendation.ts');
const {checkedWeeklyScores}=await import('../../frontend/src/domain/weeklyScores.ts');
const root='evaluation/v1_holdout/',base='tmp/v1_holdout/',bundle='new-vector-data/1151-embeddinggemma-768/';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const {courses:catalog,course_ids:courseIds}=read(base+'summary.json');
const {options,whole,weeklyMax,version}=read(root+'v1.0.json');
assert.deepEqual(RECOMMENDATION_ALGORITHM,{version,whole,weeklyMax});
const manifest=read(bundle+'artifact-manifest.json');
const bytes=fs.readFileSync(bundle+'course-embeddings.f32');
const vectors=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
const rows=read(root+'cases.json').map(c=>{
  const log=read(base+c.id+'.json');
  const plan=log.plan;
  if(!plan)return {c,log,top:[]};
  let a;
  try{a=applySearchPlan(clearFilters(createFilters([1,2,3,4,5])),{...plan,options});}
  catch(e){return {c,log,filterError:e.message,top:[]};}
  const queryText=plan.semanticQuery.trim();
  const v=queryText?read(base+'vector-'+c.id+'.json'):null;
  if(v)assert.equal(v.input,queryText);
  const weeklyScores=checkedWeeklyScores(v?.weekly,manifest,courseIds.length);
  const r=rankCoursesWithDiagnostics({catalog,courseIds,vectors,dimension:768,
    query:v?new Float32Array(v.vector):undefined,weeklyScores,queryText,filterOnly:!v,
    completed:[],dismissedIds:[],advancedFilters:a,courseTagFilters:a.courseTagFilters,creditFilters:a.creditFilters,
    categoryFilters:a.categoryFilters,requiredElectiveFilters:a.requiredElectiveFilters,
    preferredWeekdays:a.preferredWeekdays,includeNonPreferredWeekdays:a.showOtherWeekdays,includeUnknownSchedule:a.includeUnknownSchedule});
  const tags=appliedFilterTags(a,options.creditFilters.map(x=>+x.value).filter(x=>x>=4)).map(t=>t.label);
  return {c,log,tags,applied:a,queryText,embeddingMs:v?.ms??0,candidates:r.candidateCount,
    top:r.recommendations.map(({course,score})=>({id:course.course_id,name:course.name_zh,score}))};
});
fs.writeFileSync(base+'ranked.json',JSON.stringify(rows));
console.log('Ranked',rows.length,'non-empty',rows.filter(r=>r.top.length).length);
