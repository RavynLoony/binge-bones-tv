'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(__dirname+'/cloudflare-worker.js','utf8');
const start=Date.parse('2026-12-26T08:42:24.176Z');
const program=(videoId)=>({kind:'youtube',videoId,title:videoId,duration:600});
const lineup=()=>({schema:1,versions:[{startAt:new Date(start).toISOString(),items:[program('AAAAAAAAAAA'),program('BBBBBBBBBBB')]}]});
function setup(responses,{failures=[],clock=start+120000,cache,onParse,dbError}={}){
  const requests=[],warnings=[],errors=[],samples=[],queries=[];
  const db={prepare(sql){
    queries.push(sql);
    const query={
      bind(...params){return {...query,params}},
      async first(){const error=dbError?.(sql,'first');if(error)throw error;return sql.includes('COUNT(*)')?{watching:0}:null},
      async all(){const error=dbError?.(sql,'all');if(error)throw error;return {results:failures}},
      async run(){const error=dbError?.(sql,'run');if(error)throw error;if(sql.startsWith('INSERT INTO airing_minutes'))samples.push(this.params)}
    };
    return query;
  }};
  const state={clock};
  const context={Response,URL,AbortSignal,caches:cache?{default:cache}:undefined,
    JSON:{parse:(...args)=>{onParse?.();return JSON.parse(...args)},stringify:JSON.stringify},
    Date:class extends Date{static now(){return state.clock}},
    console:{warn:(...args)=>warnings.push(args),error:(...args)=>errors.push(args)},
    fetch:async(url,options)=>{
      requests.push({url,options});
      const next=responses.shift();
      if(next instanceof Error)throw next;
      if(typeof next==='function')return next(state);
      if(!next)throw Error('Unexpected fetch');
      return next;
    }
  };
  const api=vm.runInNewContext(source.replace('export default','const worker =')+';({worker,loadLiveSchedule,monitor,liveSlot,verifySource,history})',context);
  const env={DB:db};
  const live=()=>api.worker.fetch({url:'https://station.invalid/live-schedule',method:'GET'},env);
  return {api,env,live,state,requests,warnings,errors,samples,queries};
}
const ok=(data=lineup())=>new Response(JSON.stringify(data));
const unavailable=()=>new Response('Temporarily unavailable',{status:503});
function snapshotCache(){
  const entries=new Map();
  return {entries,
    async put(key,response){entries.set(key,{body:await response.text(),headers:[...response.headers]})},
    async match(key){
      const saved=entries.get(key);
      return saved===undefined?undefined:typeof saved==='string'?new Response(saved):new Response(saved.body,{headers:saved.headers});
    }
  };
}

test('live schedule recovers from two upstream 503s with fresh requests and the same full slot',async()=>{
  const h=setup([unavailable(),unavailable(),ok()]);
  const response=await h.live();
  assert.equal(response.status,200);
  const result=await response.json();
  assert.deepEqual(result.versions,lineup().versions);
  assert.equal(result.serverNow,h.state.clock);
  assert.equal(h.requests.length,3);
  assert.equal(new Set(h.requests.map(r=>r.url)).size,3);
  for(const {options} of h.requests){
    assert.equal(options.cf.cacheTtl,0);
    assert.equal(options.cf.cacheEverything,false);
    assert.equal(options.headers['Cache-Control'],'no-cache');
  }
  assert.equal(h.warnings.length,2);
  assert.equal(h.errors.length,0);
});

test('a later request loads updated programming instead of reusing a cached lineup',async()=>{
  const next=lineup();
  next.versions[0].items[0]=program('CCCCCCCCCCC');
  const h=setup([ok(),ok(next)]);
  await h.live();
  h.state.clock++;
  const result=await (await h.live()).json();
  assert.equal(result.versions[0].items[0].videoId,'CCCCCCCCCCC');
  assert.equal(h.requests.length,2);
});

test('unchanged ETag revalidation reuses validated history with the current full-slot clock',async()=>{
  const data=lineup(),cut=start+130000;
  data.versions.push({startAt:new Date(cut).toISOString(),items:[program('CCCCCCCCCCC')]});
  const h=setup([new Response(JSON.stringify(data),{headers:{ETag:'"first"'}}),new Response(null,{status:304})]);
  assert.equal((await h.live()).status,200);h.state.clock=start+150000;
  const result=await (await h.live()).json();
  assert.equal(h.requests[1].options.headers['If-None-Match'],'"first"');
  assert.deepEqual(result.versions,[data.versions[1]]);
  assert.equal(result.serverNow,h.state.clock);
});

test('a changed validator replaces the memo before another 304 can reuse it',async()=>{
  const changed=lineup();changed.versions[0].items[0]=program('CCCCCCCCCCC');
  const h=setup([new Response(JSON.stringify(lineup()),{headers:{ETag:'"first"'}}),
    new Response(JSON.stringify(changed),{headers:{ETag:'"second"'}}),new Response(null,{status:304})]);
  await h.live();await h.live();const result=await (await h.live()).json();
  assert.equal(h.requests[2].options.headers['If-None-Match'],'"second"');
  assert.equal(result.versions[0].items[0].videoId,'CCCCCCCCCCC');
});

test('an unexplained 304 cannot invent a schedule without a validated local copy',async()=>{
  const h=setup([new Response(null,{status:304}),ok()]);
  assert.equal((await h.live()).status,200);assert.equal(h.requests.length,2);
});

test('a memo without a validator cannot accept an unsolicited 304',async()=>{
  const changed=lineup();changed.versions[0].items[0]=program('CCCCCCCCCCC');
  const h=setup([ok(),new Response(null,{status:304}),ok(changed)]);
  await h.live();const result=await (await h.live()).json();
  assert.equal(h.requests.length,3);
  assert.equal(h.requests[1].options.headers['If-None-Match'],undefined);
  assert.equal(result.versions[0].items[0].videoId,'CCCCCCCCCCC');
});

test('identical fresh responses reuse parsing even when the source omits validators',async()=>{
  let parses=0;const h=setup([ok(),ok()],{onParse:()=>parses++});
  await h.live();h.state.clock++;
  const result=await (await h.live()).json();
  assert.equal(parses,1);assert.equal(h.requests.length,2);
  assert.equal(result.serverNow,h.state.clock);
});

test('reusing parsed history still reads fresh D1 failures without changing the source memo',async()=>{
  const failures=[],h=setup([ok(),ok()],{failures});await h.live();
  failures.push({video_id:'AAAAAAAAAAA',confirmed_at:start+60000});
  const result=await (await h.live()).json();
  assert.equal(h.api.liveSlot(result.versions,h.state.clock).p.videoId,'BBBBBBBBBBB');
});

test('network and malformed JSON responses retry without inventing programming',async()=>{
  const h=setup([new TypeError('Network failure'),new Response('<html>temporary upstream error</html>'),ok()]);
  assert.equal((await h.live()).status,200);
  assert.equal(h.requests.length,3);
  assert.equal(h.warnings.length,2);
});

test('invalid schedules exhaust their retries and return a service error',async()=>{
  const h=setup([ok({schema:1,versions:[]}),ok({schema:1,versions:[]}),ok({schema:1,versions:[]})]);
  const response=await h.live();
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:'Live schedule unavailable'});
  assert.equal(h.requests.length,3);
  assert.equal(h.queries.length,0);
});

test('an exhausted outage remains a 503, and a later call can recover',async()=>{
  const h=setup([unavailable(),unavailable(),unavailable(),ok()]);
  assert.equal((await h.live()).status,503);
  assert.equal(h.requests.length,3);
  assert.equal(h.errors.length,1);
  h.state.clock++;
  assert.equal((await h.live()).status,200);
  assert.equal(h.requests.length,4);
});

test('permanent HTTP errors do not trigger repeated upstream requests',async()=>{
  const h=setup([new Response('Missing',{status:404})]);
  assert.equal((await h.live()).status,503);
  assert.equal(h.requests.length,1);
});

test('fresh confirmed source failures still filter the recovered lineup',async()=>{
  const h=setup([unavailable(),ok()],{failures:[{video_id:'AAAAAAAAAAA',confirmed_at:start+60000}]});
  const schedule=await h.api.loadLiveSchedule(h.env);
  const slot=h.api.liveSlot(schedule.versions,h.state.clock);
  assert.equal(slot.p.videoId,'BBBBBBBBBBB');
  assert.equal(h.requests.length,2);
  assert.ok(h.queries.some(q=>q.includes('confirmed_at IS NOT NULL')));
});

test('monitor retries preserve the scheduled minute and complete slot boundaries',async()=>{
  const boundary=start+60000;
  const cut=boundary+13172;
  const data={schema:1,versions:[
    {startAt:new Date(start).toISOString(),items:[program('AAAAAAAAAAA')]},
    {startAt:new Date(cut).toISOString(),items:[program('BBBBBBBBBBB')]}
  ]};
  const h=setup([unavailable(),state=>{state.clock+=1000;return ok(data)}],{clock:boundary+28000});
  assert.equal(await h.api.monitor({scheduledTime:boundary},{DB:h.env.DB}),true);
  assert.equal(h.requests.length,2);
  assert.deepEqual(h.samples,[[Math.floor(boundary/60000),0,'AAAAAAAAAAA',start,cut]]);
});

test('a fresh validated snapshot bridges a failed upstream burst across Worker instances',async()=>{
  const cache=snapshotCache(),first=setup([ok()],{cache});
  assert.equal((await first.live()).status,200);
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:first.state.clock+30000});
  const response=await next.live();
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).versions,lineup().versions);
  assert.equal(next.requests.length,3);
  assert.ok(next.warnings.some(w=>w[0]==='schedule_fetch_using_recent_snapshot'));
});

test('snapshot storage preserves upstream bytes without reserializing historical programming',async()=>{
  const cache=snapshotCache(),data=lineup();
  for(let i=1;i<=30;i++)data.versions.push({startAt:new Date(start+i*600000).toISOString(),items:[program('CCCCCCCCCCC')]});
  const raw=JSON.stringify(data,null,2);
  const h=setup([new Response(raw)],{cache});
  assert.equal((await h.live()).status,200);
  const [saved]=cache.entries.values();
  assert.equal(saved.body,raw);
  const headers=new Headers(saved.headers);
  assert.equal(Number(headers.get('X-Schedule-Fetched-At')),h.state.clock);
  assert.equal(headers.get('Cache-Control'),'max-age=90');
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:start+700000});
  // A stale raw snapshot must fail closed even though its future queue exists.
  assert.equal((await next.live()).status,503);
});

test('legacy validated snapshots remain usable during a rolling deployment',async()=>{
  const cache=snapshotCache();
  cache.entries.set('https://binge-bones-live.ravyngranholm.workers.dev/internal/published-schedule-v1',
    JSON.stringify({fetchedAt:start+120000,schedule:lineup()}));
  const h=setup([unavailable(),unavailable(),unavailable()],{cache,clock:start+150000});
  assert.equal((await h.live()).status,200);
  assert.equal(h.api.liveSlot((await h.api.loadLiveSchedule(h.env)).versions,h.state.clock)?.p.videoId,'AAAAAAAAAAA');
});

test('snapshot recovery uses the current clock and preserves an already published future boundary',async()=>{
  const cache=snapshotCache(),data=lineup(),cut=start+130000;
  data.versions.push({startAt:new Date(cut).toISOString(),items:[program('CCCCCCCCCCC')]});
  const first=setup([ok(data)],{cache});await first.live();
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:start+150000});
  const result=await (await next.live()).json();
  assert.equal(result.serverNow,next.state.clock);
  assert.deepEqual(result.versions,[data.versions[1]]);
  const slot=next.api.liveSlot(result.versions,next.state.clock);
  assert.equal(slot.p.videoId,'CCCCCCCCCCC');assert.equal(slot.start,cut);assert.equal(slot.end,cut+600000);
});

test('snapshot recovery still applies fresh confirmed D1 source failures',async()=>{
  const cache=snapshotCache(),first=setup([ok()],{cache});await first.live();
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:first.state.clock+30000,
    failures:[{video_id:'AAAAAAAAAAA',confirmed_at:start+60000}]});
  const result=await (await next.live()).json();
  assert.equal(next.api.liveSlot(result.versions,next.state.clock).p.videoId,'BBBBBBBBBBB');
});

test('expired snapshots fail closed and an outage cannot refresh their age',async()=>{
  const cache=snapshotCache(),first=setup([ok()],{cache});await first.live();
  const saved=[...cache.entries.values()][0];
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:first.state.clock+90000});
  assert.equal((await next.live()).status,503);
  assert.equal([...cache.entries.values()][0],saved);
});

test('a permanent source error cannot fall back even to a recent snapshot',async()=>{
  const cache=snapshotCache(),first=setup([ok()],{cache});await first.live();
  const next=setup([new Response('Missing',{status:404})],{cache,clock:first.state.clock+1000});
  assert.equal((await next.live()).status,503);assert.equal(next.requests.length,1);
});

test('invalid or future-dated cache records cannot supply programming',async()=>{
  for(const record of [{fetchedAt:start+121000,schedule:lineup()},{fetchedAt:start+120000,schedule:{schema:1,versions:[]}}]){
    const cache=snapshotCache();cache.entries.set('https://binge-bones-live.ravyngranholm.workers.dev/internal/published-schedule-v1',JSON.stringify(record));
    const h=setup([unavailable(),unavailable(),unavailable()],{cache});
    assert.equal((await h.live()).status,503);
  }
});

test('fresh programming always replaces the recovery snapshot',async()=>{
  const cache=snapshotCache(),changed=lineup();changed.versions[0].items[0]=program('CCCCCCCCCCC');
  const first=setup([ok(),ok(changed)],{cache});await first.live();first.state.clock++;await first.live();
  const next=setup([unavailable(),unavailable(),unavailable()],{cache,clock:first.state.clock+1000});
  const result=await (await next.live()).json();assert.equal(result.versions[0].items[0].videoId,'CCCCCCCCCCC');
});

test('a cache write failure cannot break a successful source read',async()=>{
  const cache={async put(){throw Error('Cache unavailable')},async match(){throw Error('Cache unavailable')}};
  const h=setup([ok()],{cache});assert.equal((await h.live()).status,200);
  assert.ok(h.warnings.some(w=>w[0]==='schedule_snapshot_write_failed'));
});

test('an empty or unavailable snapshot cache preserves the bounded service error',async()=>{
  for(const cache of [snapshotCache(),{async match(){throw Error('Cache unavailable')}}]){
    const h=setup([unavailable(),unavailable(),unavailable()],{cache});
    assert.equal((await h.live()).status,503);assert.equal(h.requests.length,3);
  }
});

test('monitoring from a snapshot still records the scheduled minute and original complete slot',async()=>{
  const cache=snapshotCache(),first=setup([ok()],{cache});await first.live();
  const clock=first.state.clock+30000;
  const h=setup([unavailable(),unavailable(),unavailable()],{cache,clock});
  assert.equal(await h.api.monitor({scheduledTime:clock},h.env),true);
  assert.deepEqual(h.samples,[[Math.floor(clock/60000),0,'AAAAAAAAAAA',start,start+600000]]);
});

function sourcePreview(id,status,description){
  return 'ytcfg.set('+JSON.stringify({VIDEO_ID:id,PLAYER_VARS:{video_id:id,
    embedded_player_response:JSON.stringify({previewPlayabilityStatus:{status,reason:'Video unavailable',errorScreen:{
      playerInterstitialRenderer:{content:{interstitialViewModel:{description:{content:description}}}}
    }}})}})+');';
}
test('source verification recognizes both owner-denial variants despite positive oEmbed metadata',async()=>{
  for(const description of ['Playback on other websites has been disabled by the video owner',
    'This video contains content from Starmedia, who has blocked it from display on this website or application']){
    const h=setup([new Response('{}'),new Response(sourcePreview('AAAAAAAAAAA','UNPLAYABLE',description))]);
    assert.equal(await h.api.verifySource('AAAAAAAAAAA'),true);
    assert.equal(h.requests.length,2);
    const request=h.requests[1];assert.equal(new URL(request.url).searchParams.get('origin'),'https://ravynloony.github.io');
    assert.equal(request.options.headers.Referer,'https://ravynloony.github.io/');
  }
});
test('unrelated uploads, generic page text and device or region errors cannot confirm a shared source failure',async()=>{
  const denied='This video contains content from Starmedia, who has blocked it from display on this website or application';
  const pages=[sourcePreview('BBBBBBBBBBB','UNPLAYABLE',denied),'AAAAAAAAAAA '+denied,
    sourcePreview('AAAAAAAAAAA','OK',denied),sourcePreview('AAAAAAAAAAA','ERROR','Video player configuration error'),
    sourcePreview('AAAAAAAAAAA','UNPLAYABLE','This video is not available in your country'),
    sourcePreview('AAAAAAAAAAA','LOGIN_REQUIRED','Sign in to confirm you are not a bot')];
  for(const page of pages){
    const h=setup([new Response('{}'),new Response(page)]);
    assert.equal(await h.api.verifySource('AAAAAAAAAAA'),false);
  }
});
test('temporary source metadata errors remain inconclusive while existing 401 and 404 handling is preserved',async()=>{
  for(const status of [401,403,404,429,503]){
    const h=setup([new Response('Unavailable',{status})]);
    assert.equal(await h.api.verifySource('AAAAAAAAAAA'),status===401||status===404);
    assert.equal(h.requests.length,1);
  }
});

test('D1 exhaustion preserves the published current slot and signals unavailable verification',async()=>{
  const data=lineup(),cut=start+600000;
  data.versions.push({startAt:new Date(cut).toISOString(),items:[program('CCCCCCCCCCC')]});
  const h=setup([ok(data)],{dbError:()=>Error('D1_ERROR: daily row read limit')});
  const response=await h.live(),result=await response.json();
  assert.equal(response.status,200);
  assert.deepEqual(result.versions,data.versions);
  assert.deepEqual(result.sourceVerification,{status:'unavailable',knownAt:null,fallback:'published-schedule'});
  const slot=h.api.liveSlot(result.versions,h.state.clock);
  assert.equal(slot.p.videoId,'AAAAAAAAAAA');assert.equal(slot.start,start);assert.equal(slot.end,cut);
  assert.equal(h.samples.length,0);
});

test('a cold Worker retains previously confirmed skips during D1 exhaustion, then accepts fresh programming',async()=>{
  const cache=snapshotCache(),failure={video_id:'AAAAAAAAAAA',confirmed_at:start+60000};
  const first=setup([ok()],{cache,failures:[failure]});await first.live();
  let unavailable=true;
  const next=setup([ok(),ok()],{cache,clock:start+150000,dbError:()=>unavailable?Error('D1 quota'):null});
  const degraded=await (await next.live()).json();
  assert.equal(degraded.sourceVerification.fallback,'last-confirmed');
  assert.equal(next.api.liveSlot(degraded.versions,next.state.clock).p.videoId,'BBBBBBBBBBB');
  unavailable=false;
  const healthy=await (await next.live()).json();
  assert.equal(healthy.sourceVerification,undefined);
  assert.equal(next.api.liveSlot(healthy.versions,next.state.clock).p.videoId,'AAAAAAAAAAA');
});

test('invalid or stale failure snapshots cannot invent a source skip',async()=>{
  for(const record of [{checkedAt:start+121000,failures:[{videoId:'AAAAAAAAAAA',confirmedAt:start+60000}]},
    {checkedAt:start-86400000,failures:[{videoId:'AAAAAAAAAAA',confirmedAt:start-1000}]},
    {checkedAt:start+120000,failures:[{videoId:'AAAAAAAAAAA',confirmedAt:start+999999}]}]){
    const cache=snapshotCache();cache.entries.set('https://binge-bones-live.ravyngranholm.workers.dev/internal/confirmed-failures-v1',JSON.stringify(record));
    const h=setup([ok()],{cache,dbError:()=>Error('D1 quota')});
    const result=await (await h.live()).json();
    assert.equal(result.sourceVerification.fallback,'published-schedule');
    assert.equal(h.api.liveSlot(result.versions,h.state.clock).p.videoId,'AAAAAAAAAAA');
  }
});

test('D1 failure cannot be converted into a complete zero-viewer measurement',async()=>{
  const h=setup([],{dbError:()=>Error('D1 quota')});
  await assert.rejects(h.api.monitor({scheduledTime:h.state.clock},h.env),/D1 quota/);
  assert.equal(h.samples.length,0);
  const history=await h.api.worker.fetch({url:'https://station.invalid/history',method:'GET'},h.env);
  assert.equal(history.status,503);
});

test('history scans only the recent primary-key range and retains full-slot completeness rules',async()=>{
  const h=setup([],{clock:start+3600000}),queries=[];
  const first=Math.ceil(start/60000),last=Math.floor((start+600000-1)/60000);
  const row={video_id:'AAAAAAAAAAA',start_ms:start,end_ms:start+600000,samples:last-first+1,
    first_minute:first,last_minute:last,before_minute:first-1,after_minute:last+1,gap:0,watched:0};
  const rows=[row,{...row,video_id:'BBBBBBBBBBB',before_minute:null},{...row,video_id:'CCCCCCCCCCC',gap:1,watched:1}];
  const db={prepare(sql){const q={bind(...params){queries.push({sql,params});return q},async run(){},async all(){return{results:rows}},async first(){return{minute:last+1}}};return q}};
  const result=await h.api.history({DB:db});
  assert.equal(result.windowStart,new Date(h.state.clock-86400000).toISOString());
  assert.equal(result.airings[0].complete,true);assert.equal(result.airings[0].watched,false);
  assert.equal(result.airings[1].complete,false);assert.equal(result.airings[2].complete,false);assert.equal(result.airings[2].watched,true);
  const report=queries.find(q=>q.sql.startsWith('WITH sampled'));
  assert.match(report.sql,/FROM airing_minutes WHERE minute>=\? AND video_id IS NOT NULL/);
  assert.deepEqual(report.params,[Math.floor((h.state.clock-86400000)/60000)-2,h.state.clock-86400000,h.state.clock-180000]);
});
