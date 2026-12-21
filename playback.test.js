const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const s=fs.readFileSync('station.js','utf8');
function setup(){
  const timers=[],opened=[],nodes={},players=[];
  const el=()=>({addEventListener(){},setAttribute(){},replaceChildren(){},removeAttribute(){},pause(){},load(){},classList:{toggle(){}}});
  const ctx={document:{getElementById:id=>nodes[id]??=el(),createElement:el,addEventListener(){}},
    location:{origin:'https://ravynloony.github.io'},navigator:{userAgent:'other'},fetch:()=>new Promise(()=>{}),
    setTimeout:(fn,ms)=>timers.push({fn,ms}),clearTimeout(){},setInterval(){},now:500000,
    open:url=>opened.push(url),YT:{Player:function(host,opts){players.push(opts);return opts}}};
  ctx.window=ctx;
  vm.createContext(ctx);
  const run=code=>vm.runInContext(code,ctx);
  run(s.slice(0,s.lastIndexOf('tick();refresh();refreshDetails();'))+
    "\nstationNow=()=>now; on=true; versions=[{start:0,total:600000,items:[{kind:'youtube',videoId:'4EWEfQegP5w',duration:600}]}];");
  return {run,ctx,nodes,players,opened,timers};
}
test('manual Play failure offers direct link only on click, using current offset',async()=>{
  const {run,ctx,nodes,players,opened,timers}=setup();
  await run('tune()');
  players[0].events.onError({data:5});
  timers.find(t=>t.ms===1000).fn();
  await Promise.resolve();
  assert.equal(players[1].playerVars.autoplay,0);
  players[1].events.onReady({target:{setVolume(){},unMute(){}}});
  assert.equal(nodes.overlay.hidden,true);
  players[1].events.onError({data:5});
  assert.equal(nodes.start.textContent,'Open in YouTube');
  assert.equal(opened.length,0);
  ctx.now=529900;
  nodes.start.onclick();
  assert.deepEqual(opened,['https://www.youtube.com/watch?v=4EWEfQegP5w&t=529s']);
  ctx.now=601000;
  nodes.start.onclick();
  assert.equal(opened.length,1);
});
test('unready embed stops tuning after 12 seconds',async()=>{
  const {run,nodes,timers}=setup();
  await run('tune()');
  timers.find(t=>t.ms===12000).fn();
  assert.equal(nodes.start.textContent,'Open in YouTube');
});
test('autoplay block exposes controls without changing programs',async()=>{
  const {run,nodes,players,opened}=setup();
  await run('tune()');
  players[0].events.onAutoplayBlocked();
  assert.equal(nodes.overlay.hidden,true);
  assert.equal(players.length,1);
  assert.equal(opened.length,0);
});
