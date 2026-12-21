'use strict';
const {requireEmbeds}=require('./station-embed.js');
const {liveSlot,liveKey}=require('./station-live.js');
// Shared clock rules for programming and maintenance. Versions remain immutable once on air.
function versionsOf(schedule) {
  if(schedule?.schema!==1 || !Array.isArray(schedule.versions) || !schedule.versions.length) throw Error('Invalid schedule');
  return schedule.versions.map((v,i)=>{
    const start=Date.parse(v.startAt);
    if(!Number.isFinite(start)||(i&&start<=Date.parse(schedule.versions[i-1].startAt))||
       !Array.isArray(v.items)||!v.items.length||v.items.some(p=>!Number.isInteger(p.duration)||p.duration<1||p.duration>604800)) throw Error('Invalid version');
    return {...v,start,total:v.items.reduce((n,p)=>n+p.duration*1000,0)};
  });
}
function slotAt(versions,t) {
  const slot=liveSlot(versions,t);
  if(!slot)return null;
  const v=versions.findLast(v=>v.start<=t);
  return {v:{...v,items:slot.items},index:slot.index,start:slot.start,end:slot.end,item:slot.p};
}
const copy=x=>JSON.parse(JSON.stringify(x));
// Produce a future lineup beginning at a program boundary. Existing pending
// versions are reused so a second addition cannot move the cutover.
function nextLineup(schedule,now,lead=300000) {
  const result=copy(schedule),versions=versionsOf(result);
  const pending=versions.find(v=>v.start>now);
  if(pending){
    if(pending!==versions.at(-1))throw Error('Multiple pending versions');
    if(pending.start<=now+30000)throw Error('Cutover imminent; retry after it starts');
    return {schedule:result,version:result.versions.at(-1)};
  }
  const slot=slotAt(versions,now+lead);
  if(!slot)throw Error('No active program');
  const cut=slot.end;
  const i=(slot.index+1)%slot.v.items.length;
  const items=[...slot.v.items.slice(i),...slot.v.items.slice(0,i)];
  const version={startAt:new Date(cut).toISOString(),items:copy(items)};
  // Move only unstarted projections when opening a new version. The new
  // version starts with the saved regular queue even during a priority block.
  const previous=result.versions.at(-1);
  if(previous.specials?.some(e=>e.at>=cut)){
    version.specials=previous.specials.filter(e=>e.at>=cut);
    previous.specials=previous.specials.filter(e=>e.at<cut);
    if(!previous.specials.length)delete previous.specials;
  }
  result.versions.push(version);
  return {schedule:result,version};
}
async function appendPrograms(schedule,programs,now) {
  if(!Array.isArray(programs)||!programs.length)throw Error('Supply at least one program');
  const additions=copy(programs);
  versionsOf(schedule);
  const ids=new Set(schedule.versions.at(-1).items.filter(p=>p.kind==='youtube').map(p=>p.videoId));
  for(const p of additions){
    if(!p||typeof p.title!=='string'||!p.title||!Number.isInteger(p.duration)||p.duration<1||p.duration>604800||
       !['youtube','direct','off'].includes(p.kind)||(p.kind==='youtube'&&(typeof p.videoId!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(p.videoId)))||
       (p.kind==='direct'&&new URL(p.url).protocol!=='https:'))throw Error('Invalid program');
    if(p.kind==='youtube'){
      if(ids.has(p.videoId))throw Error('Duplicate video');
      ids.add(p.videoId);
    }
  }
  // Only check requested additions. Plan the cutover after the network calls
  // so a slow check cannot use an expired broadcast boundary.
  await requireEmbeds(additions);
  const {schedule:result,version}=nextLineup(schedule,now??Date.now());
  for(const p of additions){
    version.items=version.items.filter(x=>x.kind!=='off');
    version.items.push({...p,addedAt:version.startAt});
  }
  return result;
}
// Programming entry point. Only return a catalog update if the entire batch
// has passed validation, including YouTube embed permission.
async function prepareProgramming(schedule,catalog,programs,now){
  if(!Array.isArray(programs)||!programs.length)throw Error('Supply at least one program');
  const {catalogAdditions}=require('./station-catalog.js');
  const prepared=catalogAdditions(catalog,programs);
  const next=await appendPrograms(schedule,prepared.items,now);
  const {planAnniversaries}=require('./station-priority.js');
  const approved=new Set(prepared.items.filter(p=>p.kind==='youtube').map(liveKey));
  const planned=await planAnniversaries(next,prepared.catalog,{now:now??Date.now(),approved});
  return {schedule:planned,catalog:prepared.catalog};
}
function planMaintenance(schedule,history,ledger,now=Date.now(),failures=[]) {
  const versions=versionsOf(schedule);
  const last=schedule.versions.at(-1);
  const ids=new Set(last.items.filter(p=>p.kind==='youtube').map(p=>p.videoId));
  // A new appearance after retirement starts a new count.
  const tenure=new Map();
  for(const id of ids){
    let i=schedule.versions.length-1;
    while(i>0&&schedule.versions[i-1].items.some(p=>p.kind==='youtube'&&p.videoId===id))i--;
    const added=Date.parse(last.items.find(p=>p.kind==='youtube'&&p.videoId===id)?.addedAt);
    tenure.set(id,Math.max(versions[i].start,Number.isFinite(added)?added:-Infinity));
  }
  const evidence=new Map();
  function accept(a,fromHistory){
    if(!a||!ids.has(a.videoId))return;
    const start=Date.parse(a.startAt),end=Date.parse(a.endAt);
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<tenure.get(a.videoId)||end>now-180000||end<=start||a.complete!==true||typeof a.watched!=='boolean')return;
    const slot=slotAt(versions,start+1);
    if(!slot||slot.item.kind!=='youtube'||slot.item.videoId!==a.videoId||slot.start!==start||slot.end!==end)return;
    const key=[a.videoId,start,end].join(':');
    const old=evidence.get(key);
    evidence.set(key,{videoId:a.videoId,startAt:new Date(start).toISOString(),endAt:new Date(end).toISOString(),complete:true,watched:!!(old?.watched||a.watched)});
  }
  if(ledger?.schema===1&&Array.isArray(ledger.airings))for(const a of ledger.airings)accept(a,false);
  const fresh=history?.schema===1&&Number.isFinite(history.latestSample)&&history.latestSample<=now+60000&&history.latestSample>=now-900000&&Array.isArray(history.airings);
  if(fresh)for(const a of history.airings)accept(a,true);
  const zeros=new Map();
  for(const a of evidence.values())if(!a.watched){
    if(!zeros.has(a.videoId))zeros.set(a.videoId,[]);
    zeros.get(a.videoId).push(a);
  }
  const retired=new Set(fresh?[...zeros].filter(([,a])=>a.length>=3).map(([id])=>id):[]);
  // A confirmed source failure retires a title independently of viewer counts.
  // Ignore failures from before a title was manually re-added.
  for(const f of Array.isArray(failures)?failures:[]){
    if(ids.has(f.videoId)&&Number.isFinite(f.confirmedAt)&&f.confirmedAt>=tenure.get(f.videoId)&&f.confirmedAt<=now+60000)retired.add(f.videoId);
  }
  const records=[...evidence.values()];
  const nextLedger={schema:1,airings:records};
  if(!retired.size)return {schedule:null,ledger:nextLedger,removed:[],reason:fresh?'No eligible titles':'History unavailable or stale'};
  let next;
  try{next=nextLineup(schedule,now);}catch(e){return {schedule:null,ledger:nextLedger,removed:[],reason:e.message};}
  const removed=next.version.items.filter(p=>p.kind==='youtube'&&retired.has(p.videoId)).map(p=>({videoId:p.videoId,title:p.title}));
  next.version.items=next.version.items.filter(p=>p.kind!=='youtube'||!retired.has(p.videoId));
  if(next.version.specials){
    const active=new Set(next.version.items.map(liveKey));
    // Following appointments depend on the removed slot's duration.
    const lost=next.version.specials.findIndex(e=>!active.has(e.key));
    if(lost>=0)next.version.specials.length=lost;
  }
  if(!next.version.items.length)next.version.items=[{kind:'off',title:'Off air',duration:60}];
  return {schedule:next.schedule,ledger:nextLedger,removed,effectiveAt:next.version.startAt};
}
module.exports={versionsOf,slotAt,nextLineup,appendPrograms,prepareProgramming,planMaintenance};
