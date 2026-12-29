const test=require('node:test'),assert=require('node:assert/strict');
const {planAnniversaries}=require('./station-priority.js');
const {liveSlot}=require('./station-live.js');
const start=Date.parse('2026-12-29T07:00:00Z');
const items=['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc'].map((videoId,i)=>({kind:'youtube',videoId,title:'Program '+i,duration:3600}));
const schedule={versions:[{startAt:new Date(start).toISOString(),items}]};
const catalog=items.slice(0,2).map((p,i)=>({id:i+1,title:p.title,videoIds:[p.videoId],date:'1990-12-29',source:'https://example.com/release'}));
const initial=()=>planAnniversaries(schedule,catalog,{now:start+1000,check:async()=>true});
for(const [name,check]of [['bot verification',async()=>({status:'unverified',reason:'bot verification'})],['network error',async()=>{throw Error('network timeout')}]]){
 test('published priority slots survive '+name+' without claiming a fresh check',async()=>{
  const before=await initial();assert.equal(before.versions[0].specials.length,2);
  let calls=0;
  const after=await planAnniversaries(before,catalog,{now:start+2700000,check:async p=>{calls++;return check(p)}});
  assert(calls>0);
  assert.deepEqual(after,before);
  const end=before.versions[0].specials.at(-1).at+3600000;
  assert.deepEqual(liveSlot(after.versions,end),liveSlot(before.versions,end));
 });
}
test('an unverified new source cannot create a priority slot',async()=>{
 const out=await planAnniversaries(schedule,catalog,{now:start+1800000,check:async()=>({status:'unverified'})});
 assert.equal(out.versions[0].specials,undefined);
});
test('a confirmed block still withdraws a published priority source',async()=>{
 const before=await initial(),first=before.versions[0].specials[0].key;
 const out=await planAnniversaries(before,catalog,{now:start+2700000,check:async p=>p.videoId===items[1].videoId?{status:'blocked'}:{status:'allowed'}});
 assert(!(out.versions[0].specials||[]).some(e=>e.key===first));
});
