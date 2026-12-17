// Replay v1.0. Only extend the display limit to observe ranks beyond the first 20.
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
registerHooks({resolve(spec,ctx,next){
  if(spec.startsWith('@/'))spec=pathToFileURL('frontend/src/'+spec.slice(2)+'.ts').href
  else if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts'
  return next(spec,ctx)
}})
const root='evaluation/v1_holdout/',base='tmp/v1_holdout/',bundle='new-vector-data/1151-embeddinggemma-768/'
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'))
for(const [file,hash] of Object.entries(read(root+'v1.0.json').hashes))
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash,file)
const {rankCoursesWithDiagnostics}=await import('../../frontend/src/domain/recommendation.ts')
const {checkedWeeklyScores}=await import('../../frontend/src/domain/weeklyScores.ts')
const {courses:catalog,course_ids:courseIds}=read(base+'summary.json')
const manifest=read(bundle+'artifact-manifest.json')
const bytes=fs.readFileSync(bundle+'course-embeddings.f32')
const vectors=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
const out={}
for(const row of read(root+'results.json').rows){
  if(row.judgement!=='符合'||row.outcome!=='未命中')continue
  const q=row.c.id, a=row.applied, v=read(base+'vector-'+q+'.json')
  assert.equal(v.input,row.queryText)
  const input={catalog,courseIds,vectors,dimension:768,query:new Float32Array(v.vector),
    weeklyScores:checkedWeeklyScores(v.weekly,manifest,courseIds.length),queryText:row.queryText,
    completed:[],dismissedIds:[],selectionLimit:catalog.length}
  const res=rankCoursesWithDiagnostics({...input,advancedFilters:a,courseTagFilters:a.courseTagFilters,
    creditFilters:a.creditFilters,categoryFilters:a.categoryFilters,requiredElectiveFilters:a.requiredElectiveFilters,
    preferredWeekdays:a.preferredWeekdays,includeNonPreferredWeekdays:a.showOtherWeekdays,includeUnknownSchedule:a.includeUnknownSchedule})
  assert.equal(res.candidateCount,row.candidates)
  assert.deepEqual(res.recommendations.slice(0,20).map(x=>[x.course.course_id,x.score]),row.top.map(x=>[x.id,x.score]))
  const ranks={}
  res.recommendations.forEach(({course,alternatives,score},i)=>{
    for(const c of [course,...alternatives])ranks[c.course_id]=[i+1,course.course_id,score]
  })
  assert.equal(Object.keys(ranks).length,row.candidates)
  out[q]=ranks
}
assert.equal(Object.keys(out).length,22)
fs.writeFileSync(base+'audit_rank.json',JSON.stringify(out))
console.log('Verified 22 queries, original 440 positions and scores')
