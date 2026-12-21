'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {versionsOf,slotAt,nextLineup,appendPrograms,prepareProgramming,planMaintenance}=require('./station-queue.js');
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
  const catalogPath=path.join(cwd,'release-dates.json');
  const entries=JSON.stringify([a,b,c].map((p,i)=>({id:i+1,title:p.title,videoIds:[p.videoId],date:null,source:null})));
  fs.writeFileSync(catalogPath,entries);
  const batch=call(JSON.stringify([d,p('EEEEEEEEEEE')]));
  assert.equal(batch.status,1);
  assert.match(batch.stderr,/EEEEEEEEEEE.*unverified/);
  assert.equal(fs.readFileSync(file,'utf8'),source);
  assert.equal(fs.readFileSync(catalogPath,'utf8'),entries);
  const good=call(JSON.stringify({...d,releaseDate:'1930-12-19',releaseSource:'https://example.org/archive'}));
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).versions.at(-1).items.at(-1).videoId,d.videoId);
  const saved=fs.readFileSync(catalogPath,'utf8');
  const after=fs.readFileSync(file,'utf8');
  assert.deepEqual(JSON.parse(saved).at(-1),{id:4,title:d.title,videoIds:[d.videoId],date:'1930-12-19',source:'https://example.org/archive'});
  const list=call('--anniversaries','12-19');
  assert.equal(list.status,0,list.stderr);
  assert.deepEqual(JSON.parse(list.stdout).works.map(w=>w.id),[4]);
  assert.equal(fs.readFileSync(catalogPath,'utf8'),saved);
  assert.equal(fs.readFileSync(file,'utf8'),after);
  fs.appendFileSync(stub,"\nglobal.fetch=async url=>{require('fs').writeFileSync('release-dates.json','[ ]');return new Response(embedPage(url.split('/').pop()))};");
  const changed=call(JSON.stringify(p('FFFFFFFFFFF')));
  assert.equal(changed.status,1);
  assert.match(changed.stderr,/release-dates.json changed/);
  assert.equal(fs.readFileSync(catalogPath,'utf8'),'[ ]');
  assert.equal(fs.readFileSync(file,'utf8'),after);
});

const {anniversaryList,pacificDay}=require('./station-catalog.js');
const releaseSource='https://example.org/archive';
const oldWork={id:42,title:'Old title',videoIds:['XXXXXXXXXXX'],date:'1940-12-19',source:releaseSource,checkedAt:iso(start)};
const entries=[oldWork,{id:1,title:a.title,videoIds:[a.videoId],date:null,source:null}];
test('verified and undated additions join the same rotating tail and get permanent catalog IDs',async t=>{
  allowEmbeds(t);
  const e=p('EEEEEEEEEEE');
  const additions=[{...d,releaseDate:'1940-12-19',releaseSource},e];
  const out=await prepareProgramming(schedule,entries,additions,start+120000);
  const items=out.schedule.versions.at(-1).items;
  assert.deepEqual(items.map(x=>x.videoId),[b,c,a,d,e].map(x=>x.videoId));
  assert.deepEqual(out.schedule.versions[0],schedule.versions[0]);
  assert.deepEqual(out.catalog.slice(0,2),entries);
  assert.deepEqual(out.catalog.slice(2),[
    {id:43,title:d.title,videoIds:[d.videoId],date:'1940-12-19',source:releaseSource},
    {id:44,title:e.title,videoIds:[e.videoId],date:null,source:null}
  ]);
  assert.equal(items.at(-2).releaseDate,undefined);
  assert.equal(items.at(-2).releaseSource,undefined);
  assert.deepEqual(anniversaryList(out.catalog,items,'12-19').map(w=>w.id),[43]);
  assert.deepEqual(anniversaryList(out.catalog,items,'12-20'),[]);
  assert.equal(entries.length,2);
  assert.equal(schedule.versions.length,1);
  const later=await prepareProgramming(out.schedule,out.catalog,[p('FFFFFFFFFFF')],start+180000);
  assert.equal(later.catalog.at(-1).id,45);
  assert.equal(later.schedule.versions.length,2);
  assert.deepEqual(later.schedule.versions.at(-1).items.slice(0,-1),items);
});
test('known and verified replacement uploads keep one historical work without reviving a retired upload',async t=>{
  allowEmbeds(t);
  const original=structuredClone(entries);
  const out=await prepareProgramming(schedule,entries,[{...d,workId:42}],start);
  const items=out.schedule.versions.at(-1).items;
  assert.equal(out.catalog.length,2);
  assert.deepEqual(out.catalog[0],{...oldWork,videoIds:['XXXXXXXXXXX',d.videoId]});
  assert.equal(items.at(-1).workId,undefined);
  assert.deepEqual(anniversaryList(out.catalog,items,'12-19').map(w=>w.uploads),[[d.videoId]]);
  const readded=await prepareProgramming(schedule,out.catalog,[d],start);
  assert.deepEqual(readded.catalog,out.catalog);
  assert.deepEqual(entries,original);
  const sameTitle=await prepareProgramming(schedule,entries,[{...d,title:oldWork.title}],start);
  assert.equal(sameTitle.catalog.at(-1).id,43);
});
test('bad evidence or conflicting identities cannot overwrite a catalog date or publish the queue',async t=>{
  const requests=allowEmbeds(t);
  const before=structuredClone(entries);
  for(const fields of [
    {releaseDate:'1900-02-29',releaseSource},{releaseDate:'1990-12-21'},{releaseSource},
    {releaseDate:'1990-12-21',releaseSource:'javascript:void(0)'},
    {workId:77},{workId:42,releaseDate:'1940-12-20',releaseSource},
    {videoId:'XXXXXXXXXXX',workId:1}
  ])await assert.rejects(prepareProgramming(schedule,entries,[{...d,...fields}],start));
  assert.deepEqual(entries,before);
  assert.equal(requests.mock.callCount(),0);
});
test('direct programs also get one catalog entry and use verified leap dates',async t=>{
  const requests=allowEmbeds(t);
  const film={kind:'direct',title:'Test',url:'https://example.org/film.mp4',duration:60,releaseDate:'2000-02-29',releaseSource};
  const {schedule:next,catalog}=await prepareProgramming(schedule,entries,[film],start);
  assert.equal(requests.mock.callCount(),0);
  assert.deepEqual(catalog.at(-1).directUrls,[film.url]);
  assert.deepEqual(anniversaryList(catalog,next.versions.at(-1).items,'02-29').map(w=>w.id),[43]);
  assert.throws(()=>anniversaryList(catalog,[],'02-30'));
});
test('the anniversary view uses Pacific dates, ignores missing evidence and groups uploads by permanent ID',()=>{
  assert.equal(pacificDay(Date.parse('2026-12-21T07:59:59Z')),'12-20');
  assert.equal(pacificDay(Date.parse('2026-12-21T08:00:00Z')),'12-21');
  assert.equal(pacificDay(Date.parse('2026-07-01T07:00:00Z')),'07-01');
  const catalog=[
    {...oldWork,videoIds:[a.videoId,c.videoId]},
    {...oldWork,id:2,videoIds:[b.videoId]},
    {...oldWork,id:3,videoIds:[d.videoId],source:null}
  ];
  const day=anniversaryList(catalog,[a,b,c,d],'12-19');
  assert.deepEqual(day.map(w=>w.id),[2,42]);
  assert.deepEqual(day[1].uploads,[a.videoId,c.videoId]);
});
test('a failed schedule write rolls back the catalog and clears staged files',t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {spawnSync}=require('node:child_process');
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'station-write-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const original={'schedule.json':JSON.stringify(schedule),'release-dates.json':JSON.stringify(entries)};
  for(const [name,raw] of Object.entries(original))fs.writeFileSync(path.join(cwd,name),raw);
  const stub=path.join(cwd,'failure.cjs');
  fs.writeFileSync(stub,"const fs=require('node:fs'),rename=fs.renameSync;fs.renameSync=(from,to)=>{if(to==='schedule.json')throw Error('simulated write failure');rename(from,to)}");
  const direct={kind:'direct',title:'Test',url:'https://example.org/test.mp4',duration:60};
  const result=spawnSync(process.execPath,['--require',stub,path.join(__dirname,'station-add.js'),JSON.stringify(direct)],{cwd,encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/simulated write failure/);
  for(const [name,raw] of Object.entries(original))assert.equal(fs.readFileSync(path.join(cwd,name),'utf8'),raw);
  assert.deepEqual(fs.readdirSync(cwd).filter(name=>name.endsWith('.tmp')),[]);
});
