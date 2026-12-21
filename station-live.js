'use strict';
// Reconstruct a shared broadcast clock from the published lineup and confirmed skips.
function liveKey(p) {
  return p?.kind==='youtube'?'yt:'+p.videoId:p?.kind==='direct'?'url:'+p.url:'off';
}
// Stored versions keep the regular queue intact. Each special has one absolute
// start, so cycling through the regular playlist can never repeat a special.
function rotateAt(items,elapsed){
  const total=items.reduce((n,p)=>n+p.duration*1000,0);
  let offset=elapsed%total;
  for(let i=0;i<items.length;i++){
    if(offset===0)return [...items.slice(i),...items.slice(0,i)];
    offset-=items[i].duration*1000;
    if(offset<0)break;
  }
  return null;
}
function segments(v,until=Infinity){
  if(!v.specials?.length)return [v];
  const parts=[];
  let start=Date.parse(v.startAt),items=v.items;
  for(const event of v.specials){
    const at=event.at;
    if(at>=until)break;
    if(!Number.isSafeInteger(at)||at<start)continue;
    const queue=rotateAt(items,at-start);
    const p=queue?.find(item=>liveKey(item)===event.key);
    if(!p||p.kind==='off')continue;
    if(at>start)parts.push({startAt:new Date(start).toISOString(),items});
    // Only consume the normal turn if the same work was already next.
    const consume=event.keys?.includes(liveKey(queue[0]))||liveKey(queue[0])===event.key;
    items=consume?[...queue.slice(1),queue[0]]:queue;
    parts.push({startAt:new Date(at).toISOString(),items:[{...p,anniversaryId:event.id}],event,resume:items});
    start=at+p.duration*1000;
  }
  if(start<until)parts.push({startAt:new Date(start).toISOString(),items});
  return parts;
}
// Return ordinary, bounded clock versions so even an already-open viewer
// understands the priority slots. Never expose internal queue snapshots.
function broadcastSchedule(schedule,now){
  let i=schedule.versions.length-1;
  while(i>0&&Date.parse(schedule.versions[i].startAt)>now)i--;
  const projected=[];
  for(;i<schedule.versions.length;i++){
    const until=Date.parse(schedule.versions[i+1]?.startAt)||Infinity;
    for(const {startAt,items} of segments(schedule.versions[i],until)){
      if(Date.parse(startAt)<=now)projected.length=0;
      projected.push({startAt,items});
    }
  }
  return {...schedule,versions:projected};
}
function liveSlot(versions,t) {
  let i=versions.length-1;
  while(i>=0&&Date.parse(versions[i].startAt)>t)i--;
  if(i<0)return null;
  const until=Date.parse(versions[i+1]?.startAt)||Infinity;
  const parts=segments(versions[i],until);
  const k=parts.findLastIndex(part=>Date.parse(part.startAt)<=t);
  const v=parts[k],start=Date.parse(v.startAt),total=v.items.reduce((n,p)=>n+p.duration*1000,0);
  if(!total)return null;
  let at=start+Math.floor((t-start)/total)*total;
  const cutoff=Date.parse(parts[k+1]?.startAt)||until;
  for(let j=0;j<v.items.length;j++){
    const p=v.items[j],end=at+p.duration*1000;
    if(t<end)return {p,index:v.event?-1:j,items:v.resume||v.items,start:at,end:Math.min(end,cutoff),event:v.event};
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
  const put=(t,items,specials)=>{
    const v={startAt:new Date(t).toISOString(),items:items.length?items:off()};
    if(specials?.length)v.specials=specials;
    // Retain the program already in progress. Discard projections superseded by a skip.
    const prev=versions.at(-1);
    if(prev?.specials)prev.specials=prev.specials.filter(e=>e.at<t);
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
    if(slot.event){
      const map=new Map(desired.map(p=>[liveKey(p),p])),queue=[];
      for(const p of [...slot.items,...desired]){
        const key=liveKey(p);
        if(map.has(key)){queue.push(map.get(key));map.delete(key)}
      }
      const failed=slot.p.kind==='youtube'&&slot.p.videoId===failedId;
      put(failed?t:slot.end,queue);
      return;
    }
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
    if(!versions.length)put(start,changed?b.items.filter(allowed):b.items,changed?null:b.specials);
    else if(!changed)put(start,b.items,b.specials);
    else rebase(start,b.items.filter(allowed),atStartFailure);
    while(ei<events.length&&events[ei].confirmedAt<end){
      const f=events[ei++];removed.set(f.videoId,f.confirmedAt);changed=true;
      rebase(f.confirmedAt,b.items.filter(allowed),f.videoId);
    }
  }
  return {...base,versions,appliedFailures:{...applied,...Object.fromEntries(events.map(f=>[f.videoId,f.confirmedAt]))}};
}
if(typeof globalThis!=='undefined')globalThis.BingeLive={liveKey,liveSlot,effectiveSchedule,broadcastSchedule,segments};
if(typeof module!=='undefined'&&module.exports)module.exports={liveKey,liveSlot,effectiveSchedule,broadcastSchedule,segments};
