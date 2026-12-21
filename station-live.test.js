'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {effectiveSchedule,liveSlot}=require('./station-live.js');
const t=Date.parse('2020-01-01T00:00:00Z');
const iso=n=>new Date(t+n).toISOString();
const p=(id,duration=10,addedAt)=>({kind:'youtube',videoId:id.repeat(11),title:id,duration,...(addedAt?{addedAt:iso(addedAt)}:{})});
const v=(n,items)=>({startAt:iso(n),items});
const base=(...versions)=>({schema:1,versions});
const f=(id,n)=>({videoId:id.repeat(11),confirmedAt:t+n});
const at=(s,n)=>liveSlot(s.versions,t+n)?.p.title;
test('a failed on-air video immediately starts its successor and never returns',()=>{
  const s=effectiveSchedule(base(v(0,[p('a'),p('b'),p('c')])),[f('a',3000)]);
  assert.equal(at(s,2999),'a');assert.equal(at(s,3000),'b');
  assert.equal(at(s,13000),'c');assert.equal(at(s,23000),'b');
  assert.deepEqual(effectiveSchedule(s,[f('a',3000)]),s);
});
test('multiple failures and pending lineup changes preserve the current program',()=>{
  const s=effectiveSchedule(base(v(0,[p('a'),p('b'),p('c')]),v(10000,[p('b'),p('c'),p('d',10,10000)])),[f('a',3000),f('b',12000)]);
  assert.equal(at(s,3000),'b');assert.equal(at(s,10000),'b');
  assert.equal(at(s,12000),'c');assert.equal(at(s,22000),'d');
  assert.equal(at(s,32000),'c');
});
test('a manually re-added video starts a new tenure',()=>{
  const s=effectiveSchedule(base(v(0,[p('a'),p('b')]),v(20000,[p('b'),p('a',10,20000)])),[f('a',3000)]);
  assert.equal(at(s,22000),'b');assert.equal(at(s,23000),'a');
});
test('the station goes off air when all sources fail and can resume',()=>{
  const s=effectiveSchedule(base(v(0,[p('a')]),v(20000,[p('a'),p('b',10,20000)])),[f('a',3000)]);
  assert.equal(at(s,3000),'Off air');assert.equal(at(s,20000),'b');
});
test('a future version cannot restore a removed source',()=>{
  const s=effectiveSchedule(base(v(0,[p('a'),p('b')]),v(10000,[p('a'),p('b'),p('c',10,10000)])),[f('a',3000)]);
  assert.equal(at(s,10000),'b');
  assert.ok(s.versions.at(-1).items.every(x=>x.title!=='a'));
});
test('no failures leaves the original schedule unchanged',()=>{
  const s=base(v(0,[p('a'),p('b')]));assert.deepEqual(effectiveSchedule(s,[]),s);
});
