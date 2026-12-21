const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const s=fs.readFileSync('station.js','utf8');
function setup(search=""){
  const timers=[],opened=[],nodes={},players=[];
  const el=()=>({addEventListener(){},setAttribute(k,v){this[k]=v},replaceChildren(){},removeAttribute(k){delete this[k]},pause(){},load(){},classList:{toggle(){}}});
  const frames=[],reports=[];
  const ctx={URLSearchParams,document:{getElementById:id=>nodes[id]??=el(),createElement:tag=>{const e=el();if(tag==="iframe")frames.push(e);return e},addEventListener(){}},
    location:{search,origin:'https://ravynloony.github.io'},navigator:{userAgent:'other'},fetch:(url,opts)=>{reports.push([url,JSON.parse(opts.body)]);return new Promise(()=>{})},
    setTimeout:(fn,ms)=>timers.push({fn,ms}),clearTimeout(){},setInterval(){},now:500000,
    open:url=>opened.push(url),YT:{Player:function(host,opts){players.push(opts);return opts}}};
  ctx.window=ctx;
  vm.createContext(ctx);
  const run=code=>vm.runInContext(code,ctx);
  run(s.slice(0,s.lastIndexOf('tick();refresh();refreshDetails();'))+
    "\nstationNow=()=>now; on=true; versions=[{start:0,total:600000,items:[{kind:'youtube',videoId:'4EWEfQegP5w',duration:600}]}];");
  return {frames,reports,run,ctx,nodes,players,opened,timers};
}
test('error 5 switches embeds once at the same live offset without leaving the channel',async()=>{
  const {run,ctx,nodes,players,opened,frames,reports}=setup();
  await run('tune()');
  ctx.now=529900;
  players[0].events.onError({data:5});
  await Promise.resolve();
  const src=new URL(frames[0].src);
  assert.equal(src.origin,'https://www.youtube-nocookie.com');
  assert.equal(src.pathname,'/embed/4EWEfQegP5w');
  assert.equal(src.searchParams.get('start'),'529');
  assert.equal(src.searchParams.get('origin'),ctx.location.origin);
  assert.equal(src.searchParams.get('enablejsapi'),'1');
  assert.equal(players[1].playerVars.autoplay,0);
  ctx.now=531000;
  let load;
  players[1].events.onReady({target:{setVolume(){},loadVideoById(p){load=p}}});
  assert.equal(load.videoId,'4EWEfQegP5w');
  assert.equal(load.startSeconds,531);
  players[0].events.onError({data:150});
  players[1].events.onError({data:5});
  await Promise.resolve();
  assert.equal(players.length,2);
  assert.equal(nodes.start.textContent,'Retry signal');
  assert.equal(reports.length,2);
  assert.ok(reports.every(([url])=>url.endsWith('/playback-error')));
  nodes.start.onclick();
  await Promise.resolve();
  assert.equal(players[2].videoId,'4EWEfQegP5w');
  assert.equal(opened.length,0);
});
test('console link starts in privacy mode and rejoins live if playback starts at zero',async()=>{
  const {run,ctx,frames,players,reports}=setup('?xbox=1');
  await run('tune()');
  assert.equal(frames.length,1);
  let at;
  ctx.now=523000;
  players[0].events.onStateChange({data:1,target:{getCurrentTime:()=>0,seekTo:t=>at=t}});
  assert.equal(at,523);
  players[0].events.onError({data:5});
  await Promise.resolve();
  assert.equal(reports[0][1].device,'xbox');
  assert.equal(players[1].host,undefined);
  assert.equal(players[1].playerVars.start,523);
});
test('late error honors the next slot at its exact boundary',async()=>{
  const {run,ctx,players}=setup();
  await run('versions[0].total=1200000;versions[0].items.push({kind:"youtube",videoId:"By6ImJQjo3Q",duration:600});tune()');
  ctx.now=600000;
  players[0].events.onError({data:5});
  await Promise.resolve();
  assert.equal(players[1].videoId,'By6ImJQjo3Q');
  assert.equal(players[1].playerVars.start,0);
});
test('unready embed has one bounded retry',async()=>{
  const {run,nodes,timers}=setup();
  await run('tune()');
  timers.find(t=>t.ms===12000).fn();
  await Promise.resolve();
  timers.at(-1).fn();
  assert.equal(nodes.start.textContent,'Retry signal');
});
test('autoplay block exposes controls without changing programs',async()=>{
  const {run,nodes,players,opened}=setup();
  await run('tune()');
  players[0].events.onAutoplayBlocked();
  assert.equal(nodes.overlay.hidden,true);
  assert.equal(players.length,1);
  assert.equal(opened.length,0);
});
test('a ready but buffering iframe is not a viewer and switches once after 12s',async()=>{
  const {run,nodes,players,reports,ctx}=setup('?xbox=1');
  await run('tune()');
  const p=players[0];
  p.getPlayerState=()=>3;
  p.events.onReady({target:{setVolume(){}}});
  ctx.now+=11999;
  run('checkPlayer()');
  assert.equal(players.length,1);
  ctx.now+=1;
  run('checkPlayer()');
  await Promise.resolve();
  assert.equal(players.length,2);
  assert.equal(players[1].playerVars.start,512);
  assert.equal(reports[0][1].reason,'timeout');
  assert.equal(nodes.power['data-played-at'],undefined);
  assert.ok(reports.every(([url])=>url.endsWith('/playback-error')));
});
test('a genuine user pause waits and resumption counts only time advancing',async()=>{
  const {run,nodes,players,ctx}=setup();
  await run('tune()');
  const p=players[0];
  p.events.onReady({target:{setVolume(){}}});
  p.getPlayerState=()=>2;
  p.events.onStateChange({data:2,target:p});
  ctx.now+=30000;
  run('checkPlayer()');
  assert.equal(players.length,1);
  assert.equal(nodes.power['data-played-at'],undefined);
  p.getPlayerState=()=>1;
  p.getCurrentTime=()=>ctx.now/1000;
  p.events.onStateChange({data:1,target:p});
  run('checkPlayer()');
  ctx.now+=1000;
  run('checkPlayer()');
  assert.ok(Number(nodes.power['data-played-at'])>0);
  run('stopMedia()');
  assert.equal(nodes.power['data-played-at'],undefined);
});
test('preview keeps simulated failures out of production logs',async()=>{
  const {run,players,reports}=setup('?xbox=1&preview=1');
  await run('tune()');
  players[0].events.onError({data:5});
  await Promise.resolve();
  players[1].events.onError({data:150});
  assert.equal(reports.length,0);
});
