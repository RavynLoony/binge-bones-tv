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

const SITE_ORIGIN = 'https://ravynloony.github.io';
const TTL_SECONDS = 120;
const headers = {
  'Access-Control-Allow-Origin': SITE_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '3600',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'Vary': 'Origin',
  'X-Content-Type-Options': 'nosniff'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers});

const MINUTE=60000;
const RETENTION=30*86400000;
// Maintenance persists older complete airings in its GitHub ledger. Keep the
// frequent history query on the minute primary key instead of rescanning every
// retained day on each request. Raw samples still retain the full thirty days.
const HISTORY_WINDOW=86400000;
const SCHEDULE_URL='https://raw.githubusercontent.com/RavynLoony/binge-bones-tv/main/schedule.json';
const SCHEDULE_SNAPSHOT_KEY='https://binge-bones-live.ravyngranholm.workers.dev/internal/published-schedule-v1';
const SCHEDULE_SNAPSHOT_MAX_AGE=90000;
function validPublishedSchedule(schedule){
  return schedule?.schema===1&&Array.isArray(schedule.versions)&&schedule.versions.length>0;
}
let publishedScheduleMemo;
// A transient upstream response must not strand viewers or lose a minute of
// measured history. Try fresh reads first. A validated snapshot can bridge only
// a brief outage, within the planner's three-minute publication window.
async function readPublishedSchedule(purpose,stamp){
  let failure,allowSnapshot=true;
  for(let attempt=0;attempt<3;attempt++){
    let status=0;
    try{
      const fetchedAt=Date.now();
      const memo=publishedScheduleMemo;
      const requestHeaders={'Cache-Control':'no-cache'};
      if(memo?.etag)requestHeaders['If-None-Match']=memo.etag;
      const res=await fetch(SCHEDULE_URL+'?'+purpose+'='+stamp+'&attempt='+attempt,
        {cf:{cacheTtl:0,cacheEverything:false},headers:requestHeaders});
      status=res.status;
      const revalidated=status===304&&!!memo?.etag;
      if(!res.ok&&!revalidated){
        await res.body?.cancel();
        throw Error('Schedule HTTP '+status);
      }
      // Reuse parsing only after source revalidation or an identical fresh body.
      // A changed response is always read and validated before replacing it.
      const raw=revalidated?memo.raw:await res.text();
      const unchanged=revalidated||memo&&raw===memo.raw;
      const schedule=unchanged?memo.schedule:JSON.parse(raw);
      if(!validPublishedSchedule(schedule))throw Error('Invalid schedule');
      if(!revalidated){
        const etag=res.headers.get('ETag');
        publishedScheduleMemo={etag,raw,schedule,snapshotAt:unchanged?memo.snapshotAt:0};
      }
      // The cache is disposable and needs no new binding. Cache failures must
      // never turn an otherwise successful source read into a service error.
      const currentMemo=revalidated?memo:publishedScheduleMemo;
      if(globalThis.caches?.default&&(!unchanged||fetchedAt-(memo.snapshotAt||0)>=10000)){
        try{await caches.default.put(SCHEDULE_SNAPSHOT_KEY,new Response(raw,
          {headers:{'Content-Type':'application/json','Cache-Control':'max-age=90',
            'X-Schedule-Fetched-At':String(fetchedAt)}}));
          if(currentMemo)currentMemo.snapshotAt=fetchedAt;
        }
        catch(error){console.warn('schedule_snapshot_write_failed',{purpose,error:error.name})}
      }
      return schedule;
    }catch(error){
      failure=error;
      console.warn('schedule_fetch_failed',{purpose,attempt:attempt+1,status,error:error.name});
      if(status>=400&&status<500&&![408,425,429].includes(status)){allowSnapshot=false;break;}
    }
  }
  if(allowSnapshot&&globalThis.caches?.default){
    try{
      const cached=await caches.default.match(SCHEDULE_SNAPSHOT_KEY);
      if(cached){
        // Accept the prior wrapped format while older edge snapshots expire.
        const fetchedAt=cached.headers.get('X-Schedule-Fetched-At');
        const body=await cached.json();
        const snapshot=fetchedAt===null?body:{fetchedAt:Number(fetchedAt),schedule:body};
        const age=Date.now()-snapshot.fetchedAt;
        if(Number.isFinite(snapshot.fetchedAt)&&age>=0&&age<SCHEDULE_SNAPSHOT_MAX_AGE&&validPublishedSchedule(snapshot.schedule)){
          console.warn('schedule_fetch_using_recent_snapshot',{purpose,ageMs:age});
          return snapshot.schedule;
        }
      }
    }catch(error){console.warn('schedule_snapshot_read_failed',{purpose,error:error.name})}
  }
  throw failure;
}
let historyReady;
function ensureHistory(db){
  if(!historyReady)historyReady=db.prepare('CREATE TABLE IF NOT EXISTS airing_minutes (minute INTEGER PRIMARY KEY, seen INTEGER NOT NULL DEFAULT 0, video_id TEXT, start_ms INTEGER, end_ms INTEGER)').run().catch(e=>{historyReady=null;throw e});
  return historyReady;
}
function airingAt(data,now){
  const slot=liveSlot(data.versions,now);
  if(slot?.p.kind!=='youtube'||!/^[a-zA-Z0-9_-]{11}$/.test(slot.p.videoId))return null;
  return {id:slot.p.videoId,start:slot.start,end:slot.end};
}
async function monitor(event,env){
  const scheduled=event.scheduledTime,now=Date.now();
  if(now-scheduled>60000||now<scheduled-5000)return false;
  const bucket=Math.floor(scheduled/MINUTE);
  await ensureHistory(env.DB);
  const existing=await env.DB.prepare('SELECT video_id FROM airing_minutes WHERE minute=?').bind(bucket).first();
  if(existing?.video_id)return true;
  const base=await readPublishedSchedule('monitor',bucket);
  // History treats a sample's minute as its timestamp. Cron may arrive
  // partway through that minute, so resolve the slot at the minute boundary.
  const slot=airingAt(effectiveSchedule(base,await confirmedFailures(env.DB)),bucket*MINUTE);
  if(!slot)return false;
  const count=await env.DB.prepare('SELECT COUNT(*) AS watching FROM viewers WHERE expires_at>?').bind(Math.floor(now/1000)).first();
  await env.DB.prepare('INSERT INTO airing_minutes (minute, seen, video_id, start_ms, end_ms) VALUES (?,?,?,?,?) ON CONFLICT(minute) DO UPDATE SET seen=MAX(airing_minutes.seen,excluded.seen),video_id=excluded.video_id,start_ms=excluded.start_ms,end_ms=excluded.end_ms').bind(bucket,Number(count.watching)>0?1:0,slot.id,slot.start,slot.end).run();
  if(bucket%1440===0)await env.DB.prepare('DELETE FROM airing_minutes WHERE minute<?').bind(Math.floor((now-RETENTION)/MINUTE)).run();
  return true;
}
let healthReady;
function ensureHealth(db){
  if(!healthReady)healthReady=db.prepare('CREATE TABLE IF NOT EXISTS monitor_runs (source TEXT PRIMARY KEY, last_at INTEGER NOT NULL, scheduled_at INTEGER NOT NULL)').run().catch(e=>{healthReady=null;throw e});
  return healthReady;
}
async function recordMonitor(db,source,scheduled){
  await ensureHealth(db);
  await db.prepare('INSERT INTO monitor_runs (source,last_at,scheduled_at) VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET last_at=excluded.last_at,scheduled_at=excluded.scheduled_at').bind(source,Date.now(),scheduled).run();
}
async function monitorHealth(db){
  await ensureHealth(db);
  const r=await db.prepare('SELECT source,last_at,scheduled_at FROM monitor_runs').all();
  return {schema:1,runs:r.results};
}

async function history(env){
  await ensureHistory(env.DB);
  const now=Date.now();
  const since=now-HISTORY_WINDOW,firstMinute=Math.floor(since/MINUTE)-2;
  const report=await env.DB.prepare('WITH sampled AS (SELECT minute,video_id,start_ms,end_ms,LAG(minute) OVER(ORDER BY minute) AS prev_minute,LEAD(minute) OVER(ORDER BY minute) AS next_minute FROM airing_minutes WHERE minute>=? AND video_id IS NOT NULL) SELECT a.video_id,a.start_ms,a.end_ms,COUNT(*) AS samples,MIN(a.minute) AS first_minute,MAX(a.minute) AS last_minute,MIN(a.prev_minute) AS before_minute,MAX(a.next_minute) AS after_minute,MAX(CASE WHEN a.prev_minute IS NULL OR a.next_minute IS NULL OR a.minute-a.prev_minute>6 OR a.next_minute-a.minute>6 THEN 1 ELSE 0 END) AS gap,(SELECT COALESCE(MAX(v.seen),0) FROM airing_minutes v WHERE v.minute BETWEEN (a.start_ms/60000)-2 AND ((a.end_ms-1)/60000)) AS watched FROM sampled a WHERE a.start_ms>=? AND a.end_ms<=? GROUP BY a.video_id,a.start_ms,a.end_ms ORDER BY a.start_ms DESC LIMIT 3000').bind(firstMinute,since,now-180000).all();
  const latest=await env.DB.prepare('SELECT minute FROM airing_minutes WHERE minute>=? AND video_id IS NOT NULL ORDER BY minute DESC LIMIT 1').bind(firstMinute).first();
  return {schema:1,windowStart:new Date(since).toISOString(),latestSample:latest?.minute==null?null:Number(latest.minute)*MINUTE,airings:report.results.map(a=>{const first=Math.ceil(a.start_ms/MINUTE),last=Math.floor((a.end_ms-1)/MINUTE),expected=last-first+1;return {videoId:a.video_id,startAt:new Date(a.start_ms).toISOString(),endAt:new Date(a.end_ms).toISOString(),complete:expected>0&&a.samples>0&&a.gap===0&&a.before_minute!==null&&a.after_minute!==null&&a.before_minute*MINUTE<=a.start_ms&&a.after_minute*MINUTE>=a.end_ms&&a.first_minute>=first&&a.last_minute<=last,watched:Number(a.watched)>0}})};
}


let failuresReady;
function ensureFailures(db){
  if(!failuresReady)failuresReady=db.prepare('CREATE TABLE IF NOT EXISTS source_failures (video_id TEXT PRIMARY KEY, code INTEGER NOT NULL, reported_at INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, confirmed_at INTEGER)').run().catch(e=>{failuresReady=null;throw e});
  return failuresReady;
}
function embedSourceFailure(html,id){
  for(const match of html.matchAll(/ytcfg\.set\(\s*(\{.*?\})\s*\);/gs)){
    try{
      const config=JSON.parse(match[1]),vars=config.PLAYER_VARS;
      if(!vars)continue;
      if(vars.video_id!==id||(config.VIDEO_ID&&config.VIDEO_ID!==id))return false;
      const preview=JSON.parse(vars.embedded_player_response)?.previewPlayabilityStatus;
      if(!preview||preview.status==='OK')return false;
      const error=preview.errorScreen?.playerInterstitialRenderer?.content?.interstitialViewModel;
      const reason=[preview.reason,error?.title?.content,error?.description?.content].join(' ');
      return /playback on other websites has been disabled by the video owner|embedding disabled by owner|this video contains content from [\s\S]+?who has blocked it from display on this website or application/i.test(reason);
    }catch{}
  }
  return false;
}
async function verifySource(id){
  const url='https://www.youtube.com/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+id);
  try{
    const r=await fetch(url,{signal:AbortSignal.timeout(10000),cf:{cacheTtl:0}});
    if(r.status===401||r.status===404)return true;
    if(!r.ok)return false;
    const e=await fetch('https://www.youtube.com/embed/'+id+'?enablejsapi=1&origin='+encodeURIComponent(SITE_ORIGIN),{
      signal:AbortSignal.timeout(10000),cf:{cacheTtl:0},headers:{Referer:SITE_ORIGIN+'/','Accept-Language':'en-US,en;q=0.9'}
    });
    if(!e.ok)return false;
    return embedSourceFailure(await e.text(),id);
  }catch{return false}
}
async function checkFailure(db,id){
  const now=Date.now();
  const claim=await db.prepare('UPDATE source_failures SET checked_at=? WHERE video_id=? AND confirmed_at IS NULL AND checked_at<=?').bind(now,id,now-300000).run();
  if(!claim.meta.changes)return;
  if(await verifySource(id))await db.prepare('UPDATE source_failures SET confirmed_at=? WHERE video_id=? AND checked_at=?').bind(Date.now(),id,now).run();
}
const FAILURE_SNAPSHOT_KEY='https://binge-bones-live.ravyngranholm.workers.dev/internal/confirmed-failures-v1';
let failureMemo;
function validFailures(rows){
  return Array.isArray(rows)&&rows.every(f=>/^[A-Za-z0-9_-]{11}$/.test(f.videoId||'')&&Number.isSafeInteger(f.confirmedAt)&&f.confirmedAt>0&&f.confirmedAt<=Date.now());
}
async function confirmedFailures(db){
  await ensureFailures(db);
  const rows=await db.prepare('SELECT video_id,confirmed_at FROM source_failures WHERE confirmed_at IS NOT NULL').all();
  const failures=rows.results.map(r=>({videoId:r.video_id,confirmedAt:r.confirmed_at}));
  const now=Date.now(),prior=failureMemo;
  failureMemo={failures,checkedAt:now};
  if(globalThis.caches?.default&&(!prior||JSON.stringify(prior.failures)!==JSON.stringify(failures)||now-(prior.cachedAt||0)>=MINUTE)){
    try{await caches.default.put(FAILURE_SNAPSHOT_KEY,new Response(JSON.stringify(failureMemo),{headers:{'Content-Type':'application/json','Cache-Control':'max-age=86400'}}));failureMemo.cachedAt=now}catch{}
  }else if(prior)failureMemo.cachedAt=prior.cachedAt;
  return failures;
}
async function knownFailures(){
  const valid=record=>record&&Number.isFinite(record.checkedAt)&&Date.now()-record.checkedAt>=0&&Date.now()-record.checkedAt<86400000&&validFailures(record.failures);
  if(valid(failureMemo))return failureMemo;
  try{const cached=await globalThis.caches?.default?.match(FAILURE_SNAPSHOT_KEY);if(cached){const record=await cached.json();if(valid(record))return record}}catch{}
  return null;
}
async function loadLiveSchedule(env){
  const base=await readPublishedSchedule('live',Date.now());
  try{return effectiveSchedule(base,await confirmedFailures(env.DB))}
  catch(error){
    // A diagnostics outage cannot stop an independently published station
    // clock. Retain known confirmed skips; never infer a new source failure or
    // a complete/zero-viewer measurement from missing storage observations.
    const known=await knownFailures();
    console.warn('source_verification_unavailable_using_published_clock',{error:error.name,message:error.message,knownAt:known?.checkedAt??null});
    return {...effectiveSchedule(base,known?.failures||[]),sourceVerification:{status:'unavailable',knownAt:known?.checkedAt??null,fallback:known?'last-confirmed':'published-schedule'}};
  }
}
function recentSchedule(schedule,now=Date.now()){
  return broadcastSchedule(schedule,now);
}
let playbackReady;
function ensurePlayback(db){
  if(!playbackReady)playbackReady=db.prepare('CREATE TABLE IF NOT EXISTS playback_errors (bucket INTEGER NOT NULL, video_id TEXT NOT NULL, reason TEXT NOT NULL, phase TEXT NOT NULL, device TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(bucket,video_id,reason,phase,device))').run().catch(e=>{playbackReady=null;throw e});
  return playbackReady;
}
async function reportPlayback(request,env){
  if(request.headers.get('Origin')!==SITE_ORIGIN)return json({error:'Forbidden'},403);
  if(Number(request.headers.get('Content-Length')||0)>256)return json({error:'Request too large'},413);
  const body=await request.text();if(body.length>256)return json({error:'Request too large'},413);
  let d;try{d=JSON.parse(body)}catch{return json({error:'Invalid request'},400)}
  const reasons=['autoplay','timeout','connection','ended_early','error_2','error_5','error_100','error_101','error_150','error_other'];
  if(!d||!/^[A-Za-z0-9_-]{11}$/.test(d.videoId||'')||!reasons.includes(d.reason)||!['startup','playing'].includes(d.phase)||!['xbox','other'].includes(d.device))return json({error:'Invalid report'},400);
  await ensurePlayback(env.DB);
  const bucket=Math.floor(Date.now()/300000)*300000;
  await env.DB.prepare('INSERT INTO playback_errors (bucket,video_id,reason,phase,device,hits) VALUES (?,?,?,?,?,1) ON CONFLICT(bucket,video_id,reason,phase,device) DO UPDATE SET hits=MIN(hits+1,999)').bind(bucket,d.videoId,d.reason,d.phase,d.device).run();
  if(Math.floor(bucket/300000)%288===0)await env.DB.prepare('DELETE FROM playback_errors WHERE bucket<?').bind(bucket-7*86400000).run();
  return json({ok:true});
}
async function playbackErrors(db){
  await ensurePlayback(db);
  const rows=await db.prepare('SELECT bucket,video_id,reason,phase,device,hits FROM playback_errors WHERE bucket>=? ORDER BY bucket DESC LIMIT 500').bind(Date.now()-48*3600000).all();
  return {schema:1,errors:rows.results};
}
async function reportFailure(request,env){
  if(request.headers.get('Origin')!==SITE_ORIGIN)return json({error:'Forbidden'},403);
  if(Number(request.headers.get('Content-Length')||0)>256)return json({error:'Request too large'},413);
  const body=await request.text();if(body.length>256)return json({error:'Request too large'},413);
  let data;try{data=JSON.parse(body)}catch{return json({error:'Invalid request'},400)}
  if(!data||!/^[A-Za-z0-9_-]{11}$/.test(data.videoId||'')||![100,101,150].includes(data.code))return json({error:'Invalid report'},400);
  const schedule=await loadLiveSchedule(env),now=Date.now(),slot=liveSlot(schedule.versions,now);
  const reportedAt=Number.isFinite(data.failedAt)&&data.failedAt<=now&&data.failedAt>=now-60000?data.failedAt:now;
  const reportedSlot=liveSlot(schedule.versions,reportedAt);
  if(reportedSlot?.p.kind!=='youtube'||reportedSlot.p.videoId!==data.videoId){
    const known=(await confirmedFailures(env.DB)).some(f=>f.videoId===data.videoId&&now-f.confirmedAt<60000);
    if(known)return json({confirmed:true,schedule:recentSchedule(schedule,now)});
    return json({error:'Program is not on air'},409);
  }
  // A player error can be specific to a device or region. Verify independently
  // before changing the shared lineup.
  await env.DB.prepare('INSERT INTO source_failures (video_id,code,reported_at,checked_at,confirmed_at) VALUES (?,?,?,0,NULL) ON CONFLICT(video_id) DO UPDATE SET code=excluded.code,reported_at=excluded.reported_at,checked_at=CASE WHEN source_failures.confirmed_at IS NOT NULL AND source_failures.confirmed_at<excluded.reported_at THEN 0 ELSE source_failures.checked_at END,confirmed_at=CASE WHEN source_failures.confirmed_at IS NOT NULL AND source_failures.confirmed_at<excluded.reported_at THEN NULL ELSE source_failures.confirmed_at END')
    .bind(data.videoId,data.code,now).run();
  await checkFailure(env.DB,data.videoId);
  const row=await env.DB.prepare('SELECT confirmed_at FROM source_failures WHERE video_id=?').bind(data.videoId).first();
  if(!row?.confirmed_at)return json({confirmed:false});
  const updated=await loadLiveSchedule(env);
  return json({confirmed:true,schedule:recentSchedule(updated)});
}
async function failureList(env){
  await ensureFailures(env.DB);
  const pending=await env.DB.prepare('SELECT video_id FROM source_failures WHERE confirmed_at IS NULL AND checked_at<=? AND reported_at>? LIMIT 3').bind(Date.now()-300000,Date.now()-86400000).all();
  for(const row of pending.results)await checkFailure(env.DB,row.video_id);
  const rows=await env.DB.prepare('SELECT video_id,confirmed_at FROM source_failures WHERE confirmed_at IS NOT NULL').all();
  return rows.results.map(r=>({videoId:r.video_id,confirmedAt:r.confirmed_at}));
}

export default {
  async scheduled(event,env){
    if(await monitor(event,env))await recordMonitor(env.DB,'cron',event.scheduledTime);
    if(Math.floor(event.scheduledTime/MINUTE)%5===0)await failureList(env);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if(url.pathname==='/live-schedule'&&request.method==='GET'){try{return json({...recentSchedule(await loadLiveSchedule(env)),serverNow:Date.now()})}catch(error){console.error('live_schedule_unavailable',{error:error.name,message:error.message});return json({error:'Live schedule unavailable'},503)}}
    if(url.pathname==='/monitor-health'&&request.method==='GET'){try{return json(await monitorHealth(env.DB))}catch{return json({error:'Health unavailable'},503)}}
    if(url.pathname==='/playback-error'&&request.method==='POST'){try{return await reportPlayback(request,env)}catch{return json({error:'Playback report unavailable'},503)}}
    if(url.pathname==='/playback-errors'&&request.method==='GET'){try{return json(await playbackErrors(env.DB))}catch{return json({error:'Playback history unavailable'},503)}}
    if(url.pathname==='/source-failure'&&request.method==='POST'){try{return await reportFailure(request,env)}catch{return json({error:'Source verification unavailable'},503)}}
    if(url.pathname==='/source-failures'&&request.method==='GET'){try{return json({failures:await failureList(env)})}catch{return json({error:'Source history unavailable'},503)}}
    if(url.pathname==='/monitor'&&request.method==='GET'){try{const scheduled=Math.floor(Date.now()/MINUTE)*MINUTE;if(await monitor({scheduledTime:scheduled},env))await recordMonitor(env.DB,'http',scheduled);return json({ok:true})}catch{return json({error:'Monitoring unavailable'},503)}}
    if(url.pathname==='/history'&&request.method==='GET'){try{return json(await history(env))}catch{return json({error:'Airing history unavailable'},503)}}
    if (url.pathname !== '/presence') return json({status:'Binge Bones TV viewer presence'});
    const origin = request.headers.get('Origin');
    if (origin && origin !== SITE_ORIGIN) return json({error:'Forbidden'},403);
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (request.method !== 'GET' && request.method !== 'POST') return json({error:'Method not allowed'},405);
    const now = Math.floor(Date.now()/1000);
    try {
      if (request.method === 'POST') {
        if (origin !== SITE_ORIGIN) return json({error:'Forbidden'},403);
        const length = Number(request.headers.get('Content-Length') || '0');
        if (length > 256) return json({error:'Request too large'},413);
        const body = await request.text();
        if (body.length > 256) return json({error:'Request too large'},413);
        let data;try {data=JSON.parse(body)}catch{return json({error:'Invalid request'},400)}
        if (!data || typeof data.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(data.id) || typeof data.active !== 'boolean') return json({error:'Invalid session'},400);
        const id=data.id.toLowerCase();
        if (data.active) {
          await ensureHistory(env.DB);
          await env.DB.batch([env.DB.prepare('INSERT INTO viewers (session_id, expires_at) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET expires_at=excluded.expires_at').bind(id,now+TTL_SECONDS),env.DB.prepare('INSERT INTO airing_minutes (minute,seen) VALUES (?,1) ON CONFLICT(minute) DO UPDATE SET seen=1').bind(Math.floor(now/60))]);
        } else {
          await env.DB.prepare('DELETE FROM viewers WHERE session_id=?').bind(id).run();
        }
        await env.DB.prepare('DELETE FROM viewers WHERE expires_at<=?').bind(now).run();
      }
      const result=await env.DB.prepare('SELECT COUNT(*) AS watching FROM viewers WHERE expires_at>?').bind(now).first();
      return json({watching:Number(result.watching),ttl:TTL_SECONDS});
    } catch {return json({error:'Viewer count unavailable'},503)}
  }
};
