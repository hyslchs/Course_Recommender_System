// Offline checks only. No planner calls.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {createRequire}=require('node:module')
const {JSDOM}=createRequire(require('node:path').resolve('frontend/package.json'))('jsdom')
const read=f=>fs.readFileSync(__dirname+'/'+f,'utf8')
const page=new JSDOM(read('index.html'),{runScripts:'dangerously'})
const doc=page.window.document
const $=id=>doc.getElementById(id)
const {rows,stats}=JSON.parse(read('results.json'))
assert.deepEqual(JSON.parse($('data').textContent),JSON.parse(read('results.json')))
assert.deepEqual(rows.map(r=>r.c),JSON.parse(read('cases.json')))
const n=()=>$('list').children.length
assert.equal(n(),100)
assert.equal(doc.querySelectorAll('#groups tr').length,7)
assert.equal(doc.querySelectorAll('.card').length,4)
assert.equal(rows.filter(r=>r.outcome==='命中').length,72)
assert.equal(rows.filter(r=>r.judgement==='符合').length,91)
assert.equal(rows.filter(r=>r.top[0]?.grade===2).length,57)
assert.equal(rows.filter(r=>r.top.slice(0,5).some(t=>t.grade===2)).length,63)
assert.equal(rows.flatMap(r=>r.top).filter(t=>t.grade===2).length,175)
assert.equal(stats.audited,852)
assert.equal(stats.failed,0)
assert.equal(stats.original93,4)
for(const [i,expect] of [100,9,26,22,9,2].entries()){
  $('tabs').children[i].click()
  assert.equal(n(),expect)
}
$('reset').click()
$('group').selectedIndex=3
$('group').onchange()
assert.equal(n(),25)
$('reset').click()
for(const r of rows){
 $('q').value=r.c.id
 $('q').oninput()
 assert.equal(n(),1)
 const d=$('list').firstChild
 d.dispatchEvent(new page.window.Event('toggle'))
 assert.equal(d.querySelectorAll('.course').length,r.top.length)
 assert.ok(d.textContent.includes(r.queryText||r.log.error||'未執行'))
 for(const t of r.top)assert.ok(d.textContent.includes(t.name))
}
console.log('OK: 100 reports, filters, course details and aggregates')
page.window.close()
