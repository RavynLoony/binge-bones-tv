'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {versionsOf,slotAt,nextLineup,appendPrograms,planMaintenance}=require('./station-queue.js');
const p=(id)=>({title:id,kind:'youtube',videoId:id,duration:600});
const a=p('AAAAAAAAAAA'),b=p('BBBBBBBBBBB'),c=p('CCCCCCCCCCC'),d=p('DDDDDDDDDDD');
function embedPage(videoId,status={status:'OK',playableInEmbed:true},flags={}){
  const config={VIDEO_ID:videoId,PLAYER_VARS:{video_id:videoId,
    embedded_player_response:JSON.stringify({previewPlayabilityStatus:status,videoFlags:flags})}};
  return '<script>ytcfg.set('+JSON.stringify(config)+');</script>';
}
function allowEmbeds(t){
  return t.mock.method(globalThis,'fetch',async url=>new Response(embedPage(url.split('/').pop())));
}
const start=Date.parse('2026-12-01T00:00:00Z');
const schedule={schema:1,versions:[{startAt:new Date(start).toISOString(),items:[a,b,c]}]};
const iso=t=>new Date(t).toISOString();
test('append after the rotating queue without interrupting the current broadcast',async t=>{
  const requests=allowEmbeds(t);
  const now=start+120000;
  const out=await appendPrograms(schedule,[d],now);
  assert.deepEqual(out.versions[1].items.map(x=>x.videoId),[b,c,a,d].map(x=>x.videoId));
  assert.equal(Date.parse(out.versions[1].startAt),start+600000);
  assert.equal(slotAt(versionsOf(out),now).item.videoId,a.videoId);
  assert.equal(schedule.versions.length,1);
  assert.equal(requests.mock.callCount(),1);
  const [url,options]=requests.mock.calls[0].arguments;
  assert.equal(url,'https://www.youtube.com/embed/'+d.videoId);
  assert.equal(options.headers.Referer,'https://ravynloony.github.io/');
  assert.equal(slotAt(versionsOf(out),start+600001).item.videoId,b.videoId);
});
test('append to pending lineup in order',async t=>{
  allowEmbeds(t);
  const first=await appendPrograms(schedule,[d],start+120000);
  const e=p('EEEEEEEEEEE'),second=await appendPrograms(first,[e],start+150000);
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

test('owner denial in HTTP 200 blocks the batch and identifies the upload',async t=>{
  const original=JSON.stringify(schedule);
  const film={...p('zpbOEeHM3sQ'),title:'Mannequin in Red (1958)'};
  const denied={status:'UNPLAYABLE',reason:'Video unavailable',errorScreen:{
    playerInterstitialRenderer:{content:{interstitialViewModel:{
      description:{content:'Playback on other websites has been disabled by the video owner'}
    }}}}};
  const calls=t.mock.method(globalThis,'fetch',async url=>new Response(
    url.endsWith(film.videoId)?embedPage(film.videoId,denied):embedPage(d.videoId)));
  await assert.rejects(appendPrograms(schedule,[d,film],start+120000),
    /Mannequin in Red \(1958\) \[zpbOEeHM3sQ\] blocked - Owner disabled embedding/);
  assert.equal(calls.mock.callCount(),2);
  assert.equal(JSON.stringify(schedule),original);
});
test('missing, contradictory and unrelated player results cannot approve an upload',async t=>{
  const pages=[
    '<html>Consent required</html>',
    'ytcfg.set({"PLAYER_VARS":{"embedded_player_response":"broken","video_id":"DDDDDDDDDDD"}});',
    embedPage(c.videoId),embedPage(d.videoId,{status:'OK'}),
    embedPage(d.videoId,undefined,{playableInEmbed:false}),
    embedPage(d.videoId,{status:'OK',playableInEmbed:false}),
    embedPage(d.videoId,{status:'LOGIN_REQUIRED',playableInEmbed:true}),
    embedPage(d.videoId,{status:'ERROR',reason:'Please try again later'})
  ];
  let page;
  t.mock.method(globalThis,'fetch',async()=>new Response(page));
  for(page of pages)await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
});
test('private or removed uploads fail without changing a historical schedule',async t=>{
  let reason;
  t.mock.method(globalThis,'fetch',async()=>new Response(embedPage(d.videoId,{status:'ERROR',reason})));
  for(reason of ['This video is private','This video has been removed by the uploader']){
    await assert.rejects(appendPrograms(schedule,[d],start),/blocked - Private or removed/);
  }
  assert.equal(schedule.versions.length,1);
});
test('an HTTP error by itself is inconclusive, including a rate limit',async t=>{
  let status;
  t.mock.method(globalThis,'fetch',async()=>new Response('no confirmation',{status}));
  for(status of [401,403,404,429])await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
});
test('unreachable YouTube retries only once and leaves the schedule alone',async t=>{
  const requests=t.mock.method(globalThis,'fetch',async()=>{throw Error('timeout')});
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
  assert.equal(requests.mock.callCount(),2);
  assert.equal(schedule.versions.length,1);
});
test('a transient outage can recover and the cutover uses the clock after checking',async t=>{
  let now=start+120000;
  t.mock.method(Date,'now',()=>now);
  let tries=0;
  t.mock.method(globalThis,'fetch',async()=>{
    if(!tries++)return new Response('',{status:503});
    now=start+610000;
    return new Response(embedPage(d.videoId));
  });
  const result=await appendPrograms(schedule,[d]);
  assert.equal(tries,2);
  assert.equal(result.versions.at(-1).startAt,iso(start+1200000));
  assert.equal(slotAt(versionsOf(result),now).item.videoId,b.videoId);
});
test('reject duplicate and invalid IDs before fetching and leave direct videos alone',async t=>{
  const requests=allowEmbeds(t);
  for(const batch of [[a],[d,d],[p('not/an/id')],[p([d.videoId])],[]])
    await assert.rejects(appendPrograms(schedule,batch,start));
  const direct={kind:'direct',duration:60,title:'Film (1998)',url:'https://example.org/film.mp4'};
  const out=await appendPrograms(schedule,[direct],start);
  assert.equal(out.versions.at(-1).items.at(-1).url,direct.url);
  assert.equal(requests.mock.callCount(),0);
});
test('valid mixed batches preserve order and do not change pending or historical items',async t=>{
  allowEmbeds(t);
  const first=await appendPrograms(schedule,[d],start+120000);
  const history=JSON.stringify(first);
  const both=[p('EEEEEEEEEEE'),{kind:'direct',duration:10,title:'Film (1998)',url:'https://example.org/film.mp4'},p('FFFFFFFFFFF')];
  const out=await appendPrograms(first,both,start+140000);
  assert.equal(JSON.stringify(first),history);
  assert.deepEqual(out.versions.at(-1).items.slice(-3).map(x=>x.title),both.map(x=>x.title));
  assert.equal(out.versions.length,2);
});
test('CLI check is read-only and a failed batch leaves the file byte-for-byte intact',t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {spawnSync}=require('node:child_process');
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'station-test-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const file=path.join(cwd,'schedule.json');
  const source=JSON.stringify(schedule);
  fs.writeFileSync(file,source);
  const stub=path.join(cwd,'preview.cjs');
  fs.writeFileSync(stub, 'const embedPage='+embedPage.toString()+';\n'+
    "global.fetch=async url=>new Response(url.endsWith('EEEEEEEEEEE')?'unknown':embedPage(url.split('/').pop()));");
  const call=(...args)=>spawnSync(process.execPath,['--require',stub,path.join(__dirname,'station-add.js'),...args],{cwd,encoding:'utf8'});
  const check=call('--check',d.videoId);
  assert.equal(check.status,0,check.stderr);
  assert.equal(JSON.parse(check.stdout).status,'allowed');
  assert.equal(fs.readFileSync(file,'utf8'),source);
  const batch=call(JSON.stringify([d,p('EEEEEEEEEEE')]));
  assert.equal(batch.status,1);
  assert.match(batch.stderr,/EEEEEEEEEEE.*unverified/);
  assert.equal(fs.readFileSync(file,'utf8'),source);
  const good=call(JSON.stringify(d));
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).versions.at(-1).items.at(-1).videoId,d.videoId);
});
