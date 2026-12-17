// Check the saved report offline, including the question filters and evidence panel.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(require('node:path').resolve('frontend/package.json'))('jsdom');
const page = new JSDOM(fs.readFileSync(__dirname+'/index.html','utf8'), {runScripts:'dangerously'});
const doc=page.window.document;
const $=id=>doc.getElementById(id);
const data=JSON.parse($('data').textContent);
assert.deepEqual(data,JSON.parse(fs.readFileSync(__dirname+'/results.json','utf8')));
assert.equal($('table').children.length,5);
assert.equal($('list').children.length,73);
assert.equal($('refs').children.length,32);
assert.equal($('perf').children.length,5);
$('search').value='Q054';
$('search').oninput();
assert.equal($('list').children.length,1);
for(const k of 'BCDE'){
  $('right').value=k;
  $('right').onchange();
  assert.equal($('list').querySelectorAll('.match').length,5);
}
$('search').value='';
$('tabs').lastElementChild.click();
assert.equal($('list').children.length,27);
for(const r of data.rows.filter(r=>!r.skip)){
  for(const k of 'ABCDE'){
    assert.deepEqual(r.ranks[k].slice(0,5),r.top[k]);
    assert.equal(r.scores[k].direct,r.top[k].filter(c=>r.cards[c].grade===2).length);
    for(const m of Object.values(r.details[k])){
      if(m.text){
        assert.ok(m.weeks.length);
        assert.ok(Math.abs(m.score-(m.globalScore+m.local)/2)<0.00002);
      }
    }
  }
}
page.window.close();
console.log('Verified 5 groups, 100 cases, 32 reference queries and interactive controls.');
