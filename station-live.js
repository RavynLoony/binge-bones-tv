'use strict';
// Reconstruct a shared broadcast clock from the published lineup and confirmed skips.
function liveKey(p) {
  return p?.kind==='youtube'?'yt:'+p.videoId:p?.kind==='direct'?'url:'+p.url:'off';
}
function liveSlot(versions,t) {
  let i=versions.length-1;
  while(i>=0&&Date.parse(versions[i].startAt)>t)i--;
  if(i<0)return null;
  const v=versions[i],start=Date.parse(v.startAt),total=v.items.reduce((n,p)=>n+p.duration*1000,0);
  if(!total)return null;
  let at=start+Math.floor((t-start)/total)*total;
  for(let j=0;j<v.items.length;j++){
    const p=v.items[j],end=at+p.duration*1000;
    if(t<end)return {p,index:j,items:v.items,start:at,end:Math.min(end,Date.parse(versions[i+1]?.startAt)||Infinity)};
    at=end;
  }
  return null;
}
function effectiveSchedule(base,failures=[]) {
  if(base?.schema!==1||!Array.isArray(base.versions)||!base.versions.length)throw Error('Invalid schedule');
  const applied=base.appliedFailures||{};
  const events=failures.filter(f=>/^[A-Za-z0-9_-]{11}$/.test(f.videoId||'')&&Number.isFinite(f.confirmedAt)&&f.confirmedAt>(applied[f.videoId]||0))
    .sort((a,b)=>a.confirmedAt-b.confirmedAt);
  if(!events.length)return base;
  const versions=[],removed=new Map();
  const allowed=p=>p.kind!=='off'&&!(p.kind==='youtube'&&removed.has(p.videoId)&&
    (Date.parse(p.addedAt)||0)<=removed.get(p.videoId));
  const off=()=>[{kind:'off',title:'Off air',duration:60}];
  const put=(t,items)=>{
    const v={startAt:new Date(t).toISOString(),items:items.length?items:off()};
    if(versions.length&&Date.parse(versions.at(-1).startAt)===t)versions[versions.length-1]=v;
    else versions.push(v);
  };
  // Keep a playing program until its end when the lineup changes. A failed
  // current program ends at the report time and its successor starts there.
  const rebase=(t,desired,failedId)=>{
    while(versions.length&&Date.parse(versions.at(-1).startAt)>t)versions.pop();
    const slot=liveSlot(versions,t);
    if(!slot){put(t,desired);return}
    if(slot.p.kind==='off'){put(t,desired);return}
    const keys=new Set(desired.map(liveKey)),current=liveKey(slot.p);
    const ordered=[...slot.items.slice(slot.index+1),...slot.items.slice(0,slot.index+1)];
    const seen=new Set(),after=[];
    for(const p of [...ordered,...desired]){
      const k=liveKey(p);
      if(keys.has(k)&&!seen.has(k)&&k!==current){seen.add(k);after.push(desired.find(x=>liveKey(x)===k))}
    }
    const sameFailed=slot.p.kind==='youtube'&&slot.p.videoId===failedId;
    const currentItem=desired.find(p=>liveKey(p)===current);
    if(sameFailed){put(t,after);return}
    if(t===slot.start){
      put(t,currentItem?[currentItem,...after]:after);return;
    }
    const following=currentItem?[...after,currentItem]:after;
    put(slot.end,following);
  };
  let ei=0,changed=false;
  for(let bi=0;bi<base.versions.length;bi++){
    const b=base.versions[bi],start=Date.parse(b.startAt),end=Date.parse(base.versions[bi+1]?.startAt)||Infinity;
    if(!Number.isFinite(start)||end<=start)throw Error('Invalid version');
    let atStartFailure=null;
    while(ei<events.length&&events[ei].confirmedAt<=start){
      const f=events[ei++];removed.set(f.videoId,f.confirmedAt);changed=true;
      if(f.confirmedAt===start)atStartFailure=f.videoId;
    }
    if(!versions.length)put(start,changed?b.items.filter(allowed):b.items);
    else if(!changed)put(start,b.items);
    else rebase(start,b.items.filter(allowed),atStartFailure);
    while(ei<events.length&&events[ei].confirmedAt<end){
      const f=events[ei++];removed.set(f.videoId,f.confirmedAt);changed=true;
      rebase(f.confirmedAt,b.items.filter(allowed),f.videoId);
    }
  }
  return {...base,versions,appliedFailures:{...applied,...Object.fromEntries(events.map(f=>[f.videoId,f.confirmedAt]))}};
}
if(typeof globalThis!=='undefined')globalThis.BingeLive={liveKey,liveSlot,effectiveSchedule};
if(typeof module!=='undefined'&&module.exports)module.exports={liveKey,liveSlot,effectiveSchedule};
