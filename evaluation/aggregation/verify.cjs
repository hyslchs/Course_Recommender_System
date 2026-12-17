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
assert.equal($('table').children.length,8);
assert.equal($('list').children.length,73);
assert.equal($('refs').children.length,32);

$('search').value='Q054';
$('search').oninput();
assert.equal($('list').children.length,1);
for(const k of 'BCDEFGH'){
  $('right').value=k;
  $('right').onchange();
  assert.equal($('list').querySelectorAll('.match').length,Object.values(data.rows[53].details[k]).reduce((n,d)=>n+d.parts.length,0));
}
$('search').value='';
$('tabs').lastElementChild.click();
assert.equal($('list').children.length,27);
for(const r of data.rows.filter(r=>!r.skip)){
  for(const k of 'ABCDEFGH'){
    assert.deepEqual(r.ranks[k].slice(0,5),r.top[k]);
    assert.equal(r.scores[k].direct,r.top[k].filter(c=>r.cards[c].grade===2).length);
    for(const m of Object.values(r.details[k])){
      const [pct,n]=data.info.audit.config[k];
      assert.ok(m.parts.length<=n);
      const local=m.parts.length?m.parts.reduce((s,p)=>s+p.similarity,0)/m.parts.length:m.globalScore;
      assert.ok(Math.abs(m.score-(m.globalScore*pct+local*(100-pct))/100)<1e-6);
    }
  }
}
page.window.close();
console.log('Verified 8 groups, 100 cases, 32 reference queries and interactive controls.');
