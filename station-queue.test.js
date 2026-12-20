'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {versionsOf,slotAt,nextLineup,appendPrograms,planMaintenance}=require('./station-queue.js');
const p=(id)=>({title:id,kind:'youtube',videoId:id,duration:600});
const a=p('AAAAAAAAAAA'),b=p('BBBBBBBBBBB'),c=p('CCCCCCCCCCC'),d=p('DDDDDDDDDDD');
const start=Date.parse('2026-12-01T00:00:00Z');
const schedule={schema:1,versions:[{startAt:new Date(start).toISOString(),items:[a,b,c]}]};
const iso=t=>new Date(t).toISOString();
test('append after the rotating queue without interrupting the current broadcast',()=>{
  const now=start+120000;
  const out=appendPrograms(schedule,[d],now);
  assert.deepEqual(out.versions[1].items.map(x=>x.videoId),[b,c,a,d].map(x=>x.videoId));
  assert.equal(Date.parse(out.versions[1].startAt),start+600000);
  assert.equal(slotAt(versionsOf(out),now).item.videoId,a.videoId);
  assert.equal(schedule.versions.length,1);
  assert.equal(slotAt(versionsOf(out),start+600001).item.videoId,b.videoId);
});
test('append to pending lineup in order',()=>{
  const first=appendPrograms(schedule,[d],start+120000);
  const e=p('EEEEEEEEEEE'),second=appendPrograms(first,[e],start+150000);
  assert.equal(second.versions.length,2);
  assert.deepEqual(second.versions[1].items.map(x=>x.videoId),[b,c,a,d,e].map(x=>x.videoId));
});
test('three nonconsecutive verified zero-viewer airings retire a title',()=>{
  const now=start+10000000;
  const airings=[0,1,2,3].map((cycle)=>({videoId:a.videoId,startAt:iso(start+cycle*1800000),endAt:iso(start+cycle*1800000+600000),complete:true,watched:cycle===1}));
  const out=planMaintenance(schedule,{schema:1,latestSample:now,airings},null,now);
  assert.equal(out.removed[0].videoId,a.videoId);
  assert(!out.schedule.versions.at(-1).items.some(x=>x.videoId===a.videoId));
});
test('missing, duplicate and stale samples cannot retire a title',()=>{
  const now=start+10000000;
  const row={videoId:a.videoId,startAt:iso(start),endAt:iso(start+600000),complete:true,watched:false};
  assert.equal(planMaintenance(schedule,{schema:1,latestSample:now,airings:[row,row,row]},null,now).schedule,null);
  assert.equal(planMaintenance(schedule,{schema:1,latestSample:now-600000,airings:[row]},null,now).schedule,null);
});
test('re-added titles start a new count',()=>{
  const versions=[...schedule.versions,{startAt:iso(start+1800000),items:[b,c]},{startAt:iso(start+3600000),items:[a,b,c]}];
  const now=start+10000000;
  const rows=[0,1,2].map(cycle=>({videoId:a.videoId,startAt:iso(start+cycle*1800000),endAt:iso(start+cycle*1800000+600000),complete:true,watched:false}));
  assert.equal(planMaintenance({schema:1,versions},{schema:1,latestSample:now,airings:rows},null,now).schedule,null);
});

test('confirmed broken sources retire even without viewer history',()=>{
  const now=start+10000000;
  const result=planMaintenance(schedule,null,null,now,[{videoId:b.videoId,confirmedAt:start+1000}]);
  assert.equal(result.removed[0].videoId,b.videoId);
  assert(!result.schedule.versions.at(-1).items.some(x=>x.videoId===b.videoId));
});
test('a source failure before re-addition cannot retire the new listing',()=>{
  const versions=[...schedule.versions,{startAt:iso(start+1800000),items:[b,c]},{startAt:iso(start+3600000),items:[a,b,c]}];
  assert.equal(planMaintenance({schema:1,versions},null,null,start+10000000,[{videoId:a.videoId,confirmedAt:start+1000}]).schedule,null);
});
test('unconfirmed or future source failures do not retire programs',()=>{
  assert.equal(planMaintenance(schedule,null,null,start+10000000,[{videoId:a.videoId},{videoId:b.videoId,confirmedAt:start+20000000}]).schedule,null);
});
