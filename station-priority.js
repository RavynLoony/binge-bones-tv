'use strict';
const {liveKey,liveSlot}=require('./station-live.js');
const {anniversaryList}=require('./station-catalog.js');
const {checkEmbed}=require('./station-embed.js');
const calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'});
function localDate(ms){
  const parts=Object.fromEntries(calendar.formatToParts(ms).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}
function midnightAfter(at){
  const date=localDate(at);
  let lo=at,hi=at+26*3600000;
  while(hi-lo>1){
    const mid=Math.floor((lo+hi)/2);
    if(localDate(mid)===date)lo=mid;else hi=mid;
  }
  return hi;
}
async function available(p){
  if(p.kind==='youtube')return checkEmbed(p.videoId);
  if(p.kind!=='direct'||!p.url.startsWith('https://'))return false;
  const r=await fetch(p.url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(8000)});
  return r.ok?{status:'allowed'}:{status:[404,410].includes(r.status)?'blocked':'unverified'};
}
// The published appointments are also the per-date history. Move past the last
// aired work from the previous occurrence, even if that upload has since gone.
function orderFor(day,works,history){
  const prior=history.findLast(e=>e.day<day&&e.day.slice(5)===day.slice(5));
  const cursor=prior?.id||0;
  const seen=new Set(history.filter(e=>e.day===day).map(e=>e.id));
  return [...works.filter(w=>w.id>cursor),...works.filter(w=>w.id<=cursor)].filter(w=>!seen.has(w.id));
}
// Plan finite, positive-availability appointments only. If the planner does
// not run, the shared clock naturally continues the regular queue indefinitely.
async function planAnniversaries(schedule,catalog,{
  now=Date.now(),lead=180000,horizon=26*3600000,check=available,approved=new Set()
}={}){
  const result=structuredClone(schedule),versions=result.versions;
  const first=now+lead,limit=now+horizon,history=[],cache=new Map();
  const budget=Date.now()+65000;
  let requests=0;
  const original=versions.flatMap(v=>v.specials||[]);
  // A failed verification request does not revoke a published positive check.
  // Keep its old timestamp so the next run retries without claiming a new pass.
  const priorStamp=key=>original.find(e=>e.key===key&&e.at>=first&&e.checkedAt<=now)?.checkedAt??null;
  for(const event of original){
    // Check projected sources again near airtime, once inside the last half hour.
    if(event.at>=first&&event.checkedAt<=now&&
       (event.at-now>1800000||event.at-event.checkedAt<=1800000)){
      cache.set(event.key,event.checkedAt);
    }
  }
  async function verified(p){
    const key=liveKey(p);
    if(approved.has(key))return now;
    if(cache.has(key))return cache.get(key);
    if(requests>=60||Date.now()>=budget)return priorStamp(key);
    requests++;
    let stamp=null;
    try{
      const outcome=await check(p);
      if(outcome===true||outcome?.status==='allowed')stamp=now;
      else if(outcome?.status==='unverified')stamp=priorStamp(key);
    }catch{stamp=priorStamp(key)}
    cache.set(key,stamp);
    if(stamp===null)console.warn('Anniversary source not verified. Regular queue unchanged:',key,p.title);
    return stamp;
  }
  for(let i=0;i<versions.length;i++){
    const v=versions[i],start=Date.parse(v.startAt);
    const until=Date.parse(versions[i+1]?.startAt)||Infinity;
    const fixed=(v.specials||[]).filter(e=>e.at<first&&e.at<until);
    // A confirmed skip truncates its slot. Never record that as a full showing.
    for(const e of fixed){
      const p=v.items.find(p=>liveKey(p)===e.key);
      if(p&&e.at+p.duration*1000<=until)history.push(e);
    }
    if(until<=first||start>=limit)continue;
    if(fixed.length)v.specials=fixed;else delete v.specials;
    const byKey=new Map(v.items.map(p=>[liveKey(p),p]));
    const byUpload=new Map(v.items.map(p=>[p.videoId||p.url,p]));
    let at=start>=first?start:liveSlot(versions,first-1).end;
    while(at<Math.min(limit,until)){
      const date=localDate(at),stop=Math.min(midnightAfter(at),limit,until);
      const works=anniversaryList(catalog,v.items,date.slice(5));
      const todo=orderFor(date,works,history);
      while(todo.length&&at<stop){
        const prev=liveSlot(versions,at-1)?.p;
        let chosen=null,deferred=false;
        for(let k=0;k<todo.length;){
          const work=todo[k],sources=work.uploads.map(x=>byUpload.get(x)).filter(Boolean);
          const keys=sources.map(liveKey);
          // Don't play the just-finished title twice. Give another work a turn.
          if(keys.includes(liveKey(prev))&&byKey.size>1){deferred=true;k++;continue}
          todo.splice(k,1);
          for(const p of sources){
            if(at+p.duration*1000>until)continue;
            const checkedAt=await verified(p);
            if(checkedAt===null)continue;
            chosen={at,day:date,id:work.id,key:liveKey(p),keys,checkedAt};
            break;
          }
          if(chosen)break;
        }
        if(chosen){
          (v.specials??=[]).push(chosen);
          history.push(chosen);
          at+=byKey.get(chosen.key).duration*1000;
        }else if(deferred){
          at=liveSlot(versions,at).end;
        }else break;
      }
      if(stop>=limit||stop>=until)break;
      // Skip the ordinary slots up to midnight, including a film crossing it.
      at=liveSlot(versions,stop-1).end;
    }
  }
  return result;
}
// A repeat check belongs to the work, not a particular replacement upload.
// checkedAt suppresses duplicate research for airings already covered.
function postAirChecks(schedule,catalog,ledger,now=Date.now()){
  const byUpload=new Map(catalog.flatMap(w=>w.videoIds.map(id=>[id,w])));
  const due=new Map();
  for(const row of ledger.airings||[]){
    const work=byUpload.get(row.videoId);
    if(!work||work.date||row.complete!==true)continue;
    const start=Date.parse(row.startAt),end=Date.parse(row.endAt);
    if(!(start<end&&end<=now)||Date.parse(work.checkedAt)>=end)continue;
    const slot=liveSlot(schedule.versions,start);
    if(slot?.p.videoId!==row.videoId||slot.start!==start||slot.end!==end||end-start!==slot.p.duration*1000)continue;
    if(!due.has(work.id)||due.get(work.id).endAt<row.endAt)
      due.set(work.id,{id:work.id,title:work.title,videoId:row.videoId,endAt:row.endAt});
  }
  return [...due.values()].sort((a,b)=>a.endAt.localeCompare(b.endAt));
}
if(require.main===module){
  const read=name=>JSON.parse(require('node:fs').readFileSync(name,'utf8'));
  console.log(JSON.stringify(postAirChecks(read('schedule.json'),read('release-dates.json'),read('airing-records.json')),null,2));
}
module.exports={planAnniversaries,postAirChecks,localDate};
