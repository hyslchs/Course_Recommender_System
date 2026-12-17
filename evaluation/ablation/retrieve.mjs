import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
registerHooks({resolve(spec,ctx,next){
 if(spec.startsWith('@/')) spec=pathToFileURL('frontend/src/'+spec.slice(2)+'.ts').href;
 else if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts';
 return next(spec,ctx);
}});
const {hydrateSearchIndex,scoreLexically}=await import('../../frontend/src/domain/search.ts');
const read=name=>JSON.parse(fs.readFileSync('tmp/phase1/'+name+'.json','utf8'));
const {courses:catalog,course_ids:courseIds,search_index}=read('summary');
const searchIndex=hydrateSearchIndex(search_index);
const raw=fs.readFileSync('new-vector-data/1151-embeddinggemma-768/course-embeddings.f32');
const vectors=new Float32Array(raw.buffer,raw.byteOffset,raw.length/4);
const table=new Map(courseIds.map((id,i)=>[id,i*768]));

import assert from 'node:assert/strict';
const {sameCourseFamily,rankCoursesWithDiagnostics,matchesTimeOfDayFilter}=await import('../../frontend/src/domain/recommendation.ts');
const {matchesAdvancedCourseFilters}=await import('../../frontend/src/domain/courseFilters.ts');
const rows=JSON.parse(fs.readFileSync('evaluation/search_phase1_20261214.json')).rows;
const bank=JSON.parse(fs.readFileSync('evaluation/student_queries_v1.json')).cases;
assert.deepEqual(rows.map(x=>x.case),bank);
assert.equal(rows.length,100);
assert.equal(table.size,4565);
const dir='tmp/ablation';
fs.mkdirSync(dir,{recursive:true});
function first30(list){
 const selected=[];
 for (const x of list) {
   if(!selected.some(y=>sameCourseFamily(x.c,y.c))) selected.push(x);
   if(selected.length===30)break;
 }
 return selected.map(x=>x.c.course_id);
}
if(process.argv.includes('--reference')){
 const refs=JSON.parse(fs.readFileSync(dir+'/reference.json')).map(({query,vector,relevant_course_ids})=>{
   const good=relevant_course_ids.filter(id=>table.has(id));
   const rec={query,good,missing:relevant_course_ids.length-good.length,ms:{}};
   rankPool(rec,catalog,query,new Float32Array(vector),0);
   delete rec.ms;
   return rec;
 });
 fs.writeFileSync(dir+'/secondary.json',JSON.stringify(refs));
 for(const k of 'BC')console.log(k,refs.filter(x=>x.good.some(c=>x[k].includes(c))).length,
    refs.reduce((n,x)=>n+x.good.filter(c=>x[k].includes(c)).length,0));
 process.exit(0);
}
// Production now implements C. A and its timings stay frozen in the original report.
const historical=new Map(JSON.parse(fs.readFileSync('evaluation/ablation/results.json')).rows.map(x=>[x.id,x]));
const verifyOnly=process.argv.includes('--verify');
const out=[];
const checks={vector:0,filters:0,noCandidates:0,noReference:0,notRun:0};
for(const row of rows){
 const {id,topic}=row.case;
 const {embeddingInput:queryText,filters:a}=row.input;
 const rec={id,A:row.ranking.top?.slice(0,5).map(x=>x.id)??[]};
 out.push(rec);
 if(!a){rec.skip='未啟動搜尋';checks.notRun++;continue}
 const v=queryText ? read('vector-'+id) : {input:''};
 assert.equal(v.input,queryText);
 if(queryText)assert.equal(v.vector.length,768);
 const query=queryText?new Float32Array(v.vector):undefined;
 const args={catalog,courseIds,vectors,dimension:768,query,queryText,filterOnly:!queryText,
   categoryFilters:a.categoryFilters,courseTagFilters:a.courseTagFilters,creditFilters:a.creditFilters,
   requiredElectiveFilters:a.requiredElectiveFilters,completed:[],dismissedIds:[],preferredWeekdays:a.preferredWeekdays,
   includeNonPreferredWeekdays:a.showOtherWeekdays,advancedFilters:a,includeUnknownSchedule:a.includeUnknownSchedule,
   scheduledCourses:[],scheduledMeetings:[]};
 const r=rankCoursesWithDiagnostics(args);
 const actual=r.recommendations.map(x=>x.course.course_id);
 assert.equal(r.candidateCount,row.ranking.candidates,id);
 const previous=historical.get(id);
 if(!queryText){
   rec.skip='僅篩選';
   assert.deepEqual(actual,row.ranking.top.map(x=>x.id),id);
   checks.filters++;
   continue;
 }
 if(!row.ranking.candidates){
   rec.skip='候選為零';assert.deepEqual(actual,[]);checks.noCandidates++;continue;
 }
 if(!topic){
   rec.skip='參考無主題';checks.noReference++;
   assert(r.recommendations.every((v,i,all)=>!i||v.score<=all[i-1].score));
   continue;
 }
 assert.deepEqual(actual,previous.shortlists.C.slice(0,20),id);
 assert.deepEqual(rec.A,previous.arms.A.ids,id);
 checks.vector++;
 if(verifyOnly)continue;
 rec.ms={A:previous.arms.A.localMs};
 const t=performance.now();
 assert(!a.categoryFilters.length && a.classTime.mode!=='broad');
 const pool=catalog.filter(c=>{
   if(!matchesTimeOfDayFilter(c,'all',a.includeUnknownSchedule))return false;
   if(!matchesAdvancedCourseFilters(c,a))return false;
   if(!a.showOtherWeekdays && a.preferredWeekdays.length){
     const known=c.meetings.filter(m=>m.weekday!==null);
     if((!known.length&&!a.includeUnknownSchedule)||known.some(m=>!a.preferredWeekdays.includes(m.weekday)))return false;
   }
   return (!a.creditFilters.length||a.creditFilters.includes(c.credits))&&
     (!a.requiredElectiveFilters.length||a.requiredElectiveFilters.includes(c.required_elective_name))&&
     (!a.courseTagFilters.length||c.course_tags.some(x=>a.courseTagFilters.includes(x.code)));
 });
 const filterMs=performance.now()-t;
 assert.equal(pool.length,r.candidateCount,id);
 assert(r.recommendations.every(x=>pool.includes(x.course)));
 rankPool(rec,pool,queryText,query,filterMs);
 assert.deepEqual(rec.C,previous.shortlists.C,id);
 assert.deepEqual(rec.B,previous.shortlists.B,id);
}
function rankPool(rec,pool,queryText,query,filterMs){
 let t=performance.now();
 rec.B=first30(pool.map(c=>({c,...scoreLexically(searchIndex,c,queryText)})).filter(x=>x.score>0)
   .sort((a,b)=>Number(b.exactTitle)-Number(a.exactTitle)||b.score-a.score||b.titleMatch-a.titleMatch));
 rec.ms.B=filterMs+performance.now()-t;
 t=performance.now();
 rec.C=first30(pool.map(c=>{
   const k=table.get(c.course_id);
   let d=0;
   for(let j=0;j<768;j++)d+=query[j]*vectors[k+j];
   return {c,d};
 }).sort((a,b)=>b.d-a.d));
 rec.ms.C=filterMs+performance.now()-t;
}
assert.equal(out.filter(x=>!x.skip).length,73);
console.log('Production C comparison',checks);
if(verifyOnly)process.exit(0);
fs.writeFileSync(dir+'/local.json',JSON.stringify(out));
console.log('Replayed',out.length,'queries. Short pools:',out.filter(x=>x.B?.length<30||x.C?.length<30).map(x=>[x.id,x.B.length,x.C.length]));
