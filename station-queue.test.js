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
function watchPage(videoId,formats=[{mimeType:'video/mp4'}],playabilityStatus={status:'OK'}){
  return '<script>var ytInitialPlayerResponse = '+JSON.stringify({videoDetails:{videoId},playabilityStatus,streamingData:{adaptiveFormats:formats}})+';</script>';
}
function positivePage(url){
  return url.includes('/watch?v=')?watchPage(url.split('=').pop()):embedPage(url.split('/').pop());
}
function allowEmbeds(t){
  return t.mock.method(globalThis,'fetch',async url=>new Response(positivePage(url)));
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
  assert.equal(requests.mock.callCount(),2);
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
    url.endsWith(film.videoId)?embedPage(film.videoId,denied):positivePage(url)));
  await assert.rejects(appendPrograms(schedule,[d,film],start+120000),
    /Mannequin in Red \(1958\) \[zpbOEeHM3sQ\] blocked - Owner disabled embedding/);
  assert.equal(calls.mock.callCount(),3);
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
test('content-owner embedding restrictions block only the matching upload and leave programming unchanged',async t=>{
  const original=JSON.stringify(schedule);
  const restricted={status:'UNPLAYABLE',reason:'Video unavailable',errorScreen:{
    playerInterstitialRenderer:{content:{interstitialViewModel:{description:{
      content:'This video contains content from Starmedia, who has blocked it from display on this website or application'
    }}}}}};
  let page=embedPage(d.videoId,restricted);
  t.mock.method(globalThis,'fetch',async()=>new Response(page));
  await assert.rejects(appendPrograms(schedule,[d],start),/blocked - Content owner blocked embedded playback/);
  page=embedPage(c.videoId,restricted);
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified - Video ID mismatch/);
  page=embedPage(d.videoId,{status:'UNPLAYABLE',reason:'This video is not available in your country'});
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
  page=embedPage(d.videoId,{status:'ERROR',reason:'Video player configuration error'});
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
  assert.equal(JSON.stringify(schedule),original);
});
test('an exact-upload account termination blocks programming while unrelated and temporary errors remain inconclusive',async t=>{
  const original=JSON.stringify(schedule);
  const terminated={status:'ERROR',reason:'Video unavailable',errorScreen:{
    playerInterstitialRenderer:{content:{interstitialViewModel:{description:{
      content:'This video is no longer available because the YouTube account associated with this video has been terminated.'
    }}}}}};
  let page=embedPage(d.videoId,terminated);
  t.mock.method(globalThis,'fetch',async()=>new Response(page));
  await assert.rejects(appendPrograms(schedule,[d],start),/blocked - Upload unavailable because its YouTube account was terminated/);
  page=embedPage(c.videoId,terminated);
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified - Video ID mismatch/);
  page=embedPage(d.videoId,{status:'ERROR',reason:'Account temporarily unavailable; please try again later'});
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified/);
  assert.equal(JSON.stringify(schedule),original);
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
  t.mock.method(globalThis,'fetch',async url=>{
    if(!tries++)return new Response('',{status:503});
    now=start+610000;
    return new Response(positivePage(url));
  });
  const result=await appendPrograms(schedule,[d]);
  assert.equal(tries,3);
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
  fs.writeFileSync(stub, 'const embedPage='+embedPage.toString()+';\nconst watchPage='+watchPage.toString()+';\nconst positivePage='+positivePage.toString()+';\n'+
    "global.fetch=async url=>new Response(url.endsWith('EEEEEEEEEEE')?'unknown':positivePage(url));");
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
  fs.appendFileSync(stub,"\nglobal.fetch=async url=>{require('fs').writeFileSync('release-dates.json','[ ]');return new Response(positivePage(url))};");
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

const {planAnniversaries,postAirChecks,localDate}=require('./station-priority.js');
const {liveSlot,broadcastSchedule,effectiveSchedule}=require('./station-live.js');
const hour=3600000,day=24*hour;
const baseTime=Date.parse('2026-12-21T18:00:00Z');
const regular=(at=baseTime,seconds=3600)=>({schema:1,versions:[{
  startAt:iso(at),items:[a,b,c,d].map(p=>({...p,duration:seconds}))
}]});
const work=(p,id,date='1952-12-21')=>({id,title:p.title,videoIds:[p.videoId],date,source:releaseSource});
const opts={now:baseTime+1000,check:async()=>true};
const titles=(schedule,at,n)=>Array.from({length:n},(_,i)=>liveSlot(schedule.versions,at+i*hour).p.title);
test('specials keep regular turns, stop after a single pass and project identical slots for the viewer',async()=>{
  const base=regular(),catalog=[work(d,5),work(c,3)];
  const planned=await planAnniversaries(base,catalog,opts);
  assert.equal(base.versions[0].specials,undefined);
  assert.deepEqual(planned.versions[0].items,base.versions[0].items);
  assert.deepEqual(titles(planned,baseTime,8),[a,c,d,b,c,d,a,b].map(p=>p.title));
  assert.deepEqual(planned.versions[0].specials.map(e=>e.id),[3,5]);
  assert.deepEqual(await planAnniversaries(planned,catalog,opts),planned);
  const within=await planAnniversaries(planned,catalog,{...opts,now:baseTime+hour+100});
  assert.deepEqual(within.versions[0].specials.map(e=>e.id),[3,5]);
  const after=await planAnniversaries(planned,catalog,{...opts,now:baseTime+4*hour});
  assert.deepEqual(after,planned);
  for(let i=0;i<7;i++){
    const t=baseTime+i*hour+123;
    const view=broadcastSchedule(planned,t);
    for(let j=0;j<8;j++){
      const when=t+j*hour,slot=liveSlot(planned.versions,when);
      const publicSlot=liveSlot(view.versions,when);
      const admin=slotAt(versionsOf(planned),when);
      assert.deepEqual([publicSlot.p,publicSlot.start,publicSlot.end],[slot.p,slot.start,slot.end]);
      assert.deepEqual([admin.item,admin.start,admin.end],[slot.p,slot.start,slot.end]);
    }
  }
});
test('a match at the regular head counts once. The program already playing never restarts',async()=>{
  const planned=await planAnniversaries(regular(),[work(b,2)],opts);
  assert.deepEqual(titles(planned,baseTime,6),[a,b,c,d,a,b].map(p=>p.title));
  assert.equal(liveSlot(planned.versions,baseTime+hour).p.anniversaryId,2);
  const prev=await planAnniversaries(regular(),[work(a,1)],opts);
  assert.deepEqual(titles(prev,baseTime,4),[a,b,a,c].map(p=>p.title));
});
test('a pending same-day addition joins both lists immediately and still goes to the tail',async t=>{
  const spy=allowEmbeds(t);
  const x={...p('EEEEEEEEEEE'),releaseDate:'1999-12-21',releaseSource};
  const out=await prepareProgramming(regular(),[],[x],opts.now);
  const last=out.schedule.versions.at(-1);
  assert.equal(last.items.at(-1).videoId,x.videoId);
  assert.equal(last.specials[0].id,out.catalog[0].id);
  assert.equal(last.specials[0].at,baseTime+hour);
  assert.equal(spy.mock.callCount(),2);
  assert.equal(liveSlot(out.schedule.versions,baseTime+hour+600000).p.videoId,b.videoId);
});
test('adding during a special carries remaining appointments across the new version without taking a regular turn',async t=>{
  allowEmbeds(t);
  const catalog=[work(c,3),work(d,4)];
  const before=await planAnniversaries(regular(),catalog,opts);
  const next=await prepareProgramming(before,catalog,[p('FFFFFFFFFFF')],baseTime+hour+100);
  assert.deepEqual(titles(next.schedule,baseTime,6),[a,c,d,b,c,d].map(p=>p.title));
  assert.deepEqual(next.schedule.versions.flatMap(v=>v.specials.map(e=>e.id)),[3,4]);
  assert.equal(next.schedule.versions.at(-1).items.at(-1).videoId,'FFFFFFFFFFF');
});
test('a film can cross Pacific midnight. Next year resumes with the first unplayed work for that date',async()=>{
  const night=Date.parse('2026-12-22T06:30:00Z');
  const catalog=[work(c,3),work(d,4),work(b,9,'1970-12-22')];
  const base=regular(night);
  // Keep the next year's carryover distinct from the regular program already playing.
  base.versions[0].items.push({...p('EEEEEEEEEEE'),duration:3600});
  const planned=await planAnniversaries(base,catalog,{...opts,now:night+1000});
  assert.deepEqual(planned.versions[0].specials.map(e=>[e.id,e.day]),[[3,'2026-12-21'],[9,'2026-12-22']]);
  assert.equal(liveSlot(planned.versions,night+1.75*hour).p.videoId,c.videoId);
  assert.notEqual(liveSlot(planned.versions,night+365*day+1000).p.videoId,d.videoId);
  const yearLater=await planAnniversaries(planned,catalog,{...opts,now:night+365*day+1000});
  assert.deepEqual(yearLater.versions[0].specials.slice(2).map(e=>e.id),[4,9]);
  assert.equal(localDate(Date.parse('2027-03-15T06:59:59Z')),'2027-03-14');
  assert.equal(localDate(Date.parse('2027-03-15T07:00:00Z')),'2027-03-15');
});
test('unavailable, unknown, unsourced and retired works cannot displace the queue. A verified replacement can',async()=>{
  const base=regular();
  const catalog=[work(d,1),work(c,3),work(p('XXXXXXXXXXX'),50),{...work(b,2),source:null}];
  const failed=await planAnniversaries(base,catalog,{...opts,check:async p=>{if(p.title===d.title)throw Error('timeout');return false}});
  assert.deepEqual(failed,base);
  const repl={...work(c,9),videoIds:['XXXXXXXXXXX',c.videoId,d.videoId]};
  const onlyD=await planAnniversaries(base,[repl],{...opts,check:async p=>p.videoId===d.videoId});
  assert.deepEqual(onlyD.versions[0].specials.map(e=>e.key),['yt:'+d.videoId]);
  const unavailable=await planAnniversaries(onlyD,[repl],{...opts,now:baseTime+hour-900000,check:async()=>false});
  assert.deepEqual(unavailable,base);
});
test('confirmed failure during a special resumes the saved regular program at the failure time',async()=>{
  const planned=await planAnniversaries(regular(),[work(d,4)],opts);
  const failedAt=baseTime+hour+30000;
  const after=effectiveSchedule(planned,[{videoId:d.videoId,confirmedAt:failedAt}]);
  assert.equal(liveSlot(after.versions,failedAt-1).p.videoId,d.videoId);
  const resumed=liveSlot(after.versions,failedAt);
  assert.deepEqual([resumed.p.videoId,resumed.start],[b.videoId,failedAt]);
  assert.ok(!after.versions.at(-1).items.some(p=>p.videoId===d.videoId));
  assert.equal(postAirChecks(after,[work(d,4,null)],{airings:[{videoId:d.videoId,startAt:iso(baseTime+hour),endAt:iso(failedAt),complete:true}]},failedAt+1).length,0);
});
test('post-air rechecks require a matching full slot, suppress duplicate attempts and reopen after a later airing',()=>{
  const rows=[0,4].map(i=>({videoId:a.videoId,startAt:iso(baseTime+hour*i),endAt:iso(baseTime+hour*(i+1)),complete:true}));
  const catalog=[{...work(a,1),date:null,source:null}];
  const checks=(airings,n=6)=>postAirChecks(regular(),catalog,{airings},baseTime+n*hour);
  assert.deepEqual(checks([{...rows[0],complete:false},{...rows[0],videoId:b.videoId},{...rows[0],endAt:iso(baseTime+10)}]),[]);
  assert.equal(checks([...rows,...rows],2).length,1);
  catalog[0].checkedAt=iso(baseTime+2*hour);
  assert.equal(checks(rows,3).length,0);
  assert.equal(checks(rows)[0].endAt,rows[1].endAt);
  catalog[0].date='1930-12-19';
  assert.equal(checks(rows).length,0);
});

test('a checked but unresolved addition can rotate and has no invented anniversary',async t=>{
  allowEmbeds(t);
  const e={...p('EEEEEEEEEEE'),releaseCheckedAt:iso(start)};
  const out=await prepareProgramming(regular(),[],[e],opts.now);
  assert.equal(out.catalog[0].checkedAt,iso(start));
  assert.equal(out.catalog[0].date,null);
  const next=out.schedule.versions.at(-1);
  assert.equal(next.items.at(-1).videoId,e.videoId);
  assert.equal(next.items.at(-1).releaseCheckedAt,undefined);
  assert.equal(next.specials,undefined);
});
test('Worker uses the same program and boundaries for the guide and D1, including a midnight crossing',async()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const raw=fs.readFileSync(__dirname+'/cloudflare-worker.js','utf8');
  const helper=fs.readFileSync(__dirname+'/station-live.js','utf8').split('if(typeof globalThis')[0];
  assert.ok(raw.startsWith(helper));
  const api=vm.runInNewContext(raw.split('export default')[0]+';({recentSchedule,airingAt})');
  const t=Date.parse('2026-12-22T06:30:00Z');
  const plan=await planAnniversaries(regular(t),[work(d,4)],{...opts,now:t+1});
  for(const when of [t,t+hour-1,t+hour,t+hour*1.75,t+hour*2,t+5*hour]){
    const view=api.recentSchedule(plan,when);
    const player=liveSlot(view.versions,when),sample=api.airingAt(plan,when);
    assert.deepEqual([sample.id,sample.start,sample.end],[player.p.videoId,player.start,player.end]);
    assert.equal(sample.id,liveSlot(plan.versions,when).p.videoId);
    assert.ok(view.versions.every(v=>!v.specials&&!v.resume));
  }
});

test('D1 labels a delayed cron sample with the program airing at the minute boundary',async()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const source=fs.readFileSync(__dirname+'/cloudflare-worker.js','utf8');
  const minute=baseTime+60000;
  const cut=minute+13172;
  const [first,second]=regular(baseTime).versions[0].items;
  const lineup={schema:1,versions:[
    {startAt:iso(baseTime),items:[first]},
    {startAt:iso(cut),items:[second]}
  ]};
  let clock=minute+28000;
  const samples=[];
  const database={
    prepare(sql){
      const query={
        bind(...params){return {...query,params}},
        async first(){return sql.includes('COUNT(*)')?{watching:0}:null},
        async all(){return {results:[]}},
        async run(){if(sql.startsWith('INSERT INTO airing_minutes'))samples.push(this.params)}
      };
      return query;
    }
  };
  const monitor=vm.runInNewContext(source.split('export default')[0]+';monitor',{
    Response,
    Date:class extends Date{static now(){return clock}},
    fetch:async()=>new Response(JSON.stringify(lineup))
  });
  assert.equal(await monitor({scheduledTime:clock},{DB:database}),true);
  clock+=60000;
  assert.equal(await monitor({scheduledTime:clock},{DB:database}),true);
  assert.deepEqual(samples,[
    [minute/60000,0,first.videoId,baseTime,cut],
    [minute/60000+1,0,second.videoId,cut,cut+second.duration*1000]
  ]);
});


test('positive embed preview still rejects DRM-protected picture, age gate and missing picture metadata',async t=>{
  let page;
  t.mock.method(globalThis,'fetch',async url=>new Response(url.includes('/watch?v=')?page:embedPage(d.videoId)));
  page=watchPage(d.videoId,[{mimeType:'video/mp4',drmFamilies:['WIDEVINE']},{mimeType:'video/webm',drmFamilies:['WIDEVINE']}]);
  await assert.rejects(appendPrograms(schedule,[d],start),/blocked - DRM-protected video/);
  page=watchPage(d.videoId,[],{status:'LOGIN_REQUIRED',reason:'Sign in to confirm your age'});
  await assert.rejects(appendPrograms(schedule,[d],start),/blocked - Age verification required/);
  page=watchPage(d.videoId,[]);
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified - No video renditions/);
  page=watchPage(c.videoId);
  await assert.rejects(appendPrograms(schedule,[d],start),/unverified - No matching/);
  assert.equal(schedule.versions.length,1);
  page=watchPage(d.videoId);
  assert.equal((await appendPrograms(schedule,[d],start)).versions.at(-1).items.at(-1).videoId,d.videoId);
});
