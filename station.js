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

'use strict';
const $ = id => document.getElementById(id);
const video = $('video');
const tuning = $('tuning') || $('notice');
const stamp = t => new Date(t).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});
const dateStamp = t => new Date(t).toLocaleString([], {weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const duration = n => [Math.floor(n/3600),Math.floor(n%3600/60),n%60].map((v,i)=>i?String(v).padStart(2,'0'):String(v)).join(':');
function validate(data) {
  if (data.schema !== 1 || !Array.isArray(data.versions)) throw Error('Invalid schedule');
  let previous=-Infinity;
  return data.versions.map(v=>{
    const start=Date.parse(v.startAt);
    if(!Number.isFinite(start)||start<=previous||!Array.isArray(v.items)||!v.items.length) throw Error('Invalid schedule');
    previous=start;
    const items=v.items.map(p=>{
      if(typeof p.title!=='string'||!p.title||!Number.isInteger(p.duration)||p.duration<1||p.duration>604800)throw Error('Invalid program');
      if(p.kind==='youtube'&&!/^[A-Za-z0-9_-]{11}$/.test(p.videoId||''))throw Error('Invalid video ID');
      if(p.kind==='direct'&&new URL(p.url).protocol!=='https:')throw Error('Invalid media URL');
      if(!['youtube','direct','off'].includes(p.kind))throw Error('Invalid media type');
      return p;
    });
    const total=items.reduce((a,p)=>a+p.duration*1000,0);
    return {start,items,total};
  });
}
function position(versions,t) {
  let i=-1;
  for(let j=0;j<versions.length;j++){if(versions[j].start<=t)i=j;else break}
  if(i<0)return {p:null,key:'off',next:versions[0]?.start};
  const v=versions[i],cycle=Math.floor((t-v.start)/v.total),cycleStart=v.start+cycle*v.total;
  let start=cycleStart;
  for(let k=0;k<v.items.length;k++){
    const p=v.items[k],end=start+p.duration*1000;
    if(t<end)return {p,start,end:Math.min(end,versions[i+1]?.start??Infinity),offset:(t-start)/1000,key:v.start+':'+cycle+':'+k+':'+(p.videoId||p.url||p.kind)};
    start=end;
  }
  throw Error('Invalid broadcast position');
}
let details={},detailsVersion=0,clockAnchor=null,fallback=null,fallbackSlot='';
const fallbackTried=new Set(),reports=new Map();
// Xbox Edge can present a desktop user agent. The console link opts in explicitly.
const xboxMode=/Xbox/i.test(navigator.userAgent)||/(?:^|[?&])xbox=1(?:&|$)/.test(location.search||'');
let preferPrivacy=xboxMode;
const previewOnly=/(?:^|[?&])preview=1(?:&|$)/.test(location.search||'');
let checkPlayer=null, lastSync=-Infinity;
function recordProgress(){$('power').setAttribute('data-played-at',String(Date.now()))}
function stationNow(){
  return clockAnchor?clockAnchor.server+(performance.now()-clockAnchor.mono):Date.now();
}
function playbackPosition(live,now){
  if(!fallback||fallback.slot!==live.key)return live;
  return {...fallback.pos,offset:Math.max(0,(now-fallback.pos.start)/1000)};
}
let consecutivePlaybackFailures=0,nativePlayOnly=false,lastPlaybackFailureKey='';
let versions=[],signature='',ready=false,on=false,active='',lastGuide='',player=null,mediaType='',volume=.65,muted=false,failed='',generation=0,ytPromise=null,needsGesture=false,captionsOn=false;
function captionLabels(){
  for(const id of ['cc','ccFull']){
    const button=$(id);if(!button)continue;
    button.textContent=captionsOn?'CC on':'CC off';
    button.setAttribute('aria-pressed',String(captionsOn));
    button.title=captionsOn?'Turn captions off':'Turn captions on for this program';
  }
}
function applyYTCaption(p,force=false){
  if(!p)return;
  let modules=[];try{modules=p.getOptions?.()||[]}catch{}
  if(!captionsOn){
    if(force||modules.includes('captions')||modules.includes('cc')){
      try{p.setOption?.('captions','track',{})}catch{}
      try{p.unloadModule?.('captions')}catch{}
      try{p.unloadModule?.('cc')}catch{}
    }
    return;
  }
  if(force){try{p.loadModule?.('captions')}catch{}}
  try{
    const current=p.getOption?.('captions','track');
    if(!current?.languageCode){
      const tracks=p.getOption?.('captions','tracklist')||[];
      const track=tracks.find(t=>t.languageCode==='en')||tracks.find(t=>t.languageCode?.startsWith('en-'))||tracks[0];
      if(track)p.setOption?.('captions','track',track);
    }
  }catch{}
}
function directCaptions(){for(const t of (video.textTracks||[])){if(t.kind==='captions'||t.kind==='subtitles')t.mode=captionsOn?'showing':'disabled'}}
function toggleCaptions(){captionsOn=!captionsOn;captionLabels();if(mediaType==='youtube'){if(on&&ready)tune();}else if(mediaType==='direct'){directCaptions();$('notice').textContent=captionsOn&&!video.textTracks.length?'No caption tracks available for this program.':''}}
function show(message,button=null){tuning.textContent='';$('message').textContent=message;$('start').hidden=!button;$('start').textContent=button||'';$('overlay').hidden=false}
function renderSynopsis(prefix,p){
  const summary=$(prefix+'Summary'),link=$(prefix+'Source'),d=p?.videoId?details[p.videoId]:null;
  summary.textContent=d?.summary?(d.excerpt?'“'+d.summary+'”':d.summary):'';
  summary.hidden=!d?.summary;
  const url=d?.sourceUrl||d?.imdbUrl||(d?.imdbId?'https://www.imdb.com/title/'+d.imdbId+'/':null);
  link.hidden=!url;
  if(url){link.href=url;link.textContent=d.sourceUrl&&!url.includes('imdb.com')?'Synopsis source':'IMDb';}
  else link.removeAttribute('href');
}
function renderGuide(pos){
  $('now').textContent=pos.p?.title||'Off air';
  $('nowtime').textContent=pos.p?stamp(pos.start)+' – '+stamp(pos.end):pos.next?'Starts '+dateStamp(pos.next):'No program scheduled';
  renderSynopsis('now',pos.p);
  const next=position(versions,pos.end??pos.next??Date.now());
  $('next').textContent=next.p&&next.key!==pos.key?next.p.title:'Nothing scheduled';
  $('nexttime').textContent=next.p&&next.key!==pos.key?dateStamp(next.start):'';
  renderSynopsis('next',next.key!==pos.key?next.p:null);
  let t=pos.p?pos.start:pos.next,limit=stationNow()+86400000;
  const nodes=[];
  while(t!==undefined&&t<limit&&nodes.length<2000){
    const item=position(versions,t);if(!item.p||item.end<=t)break;
    const row=document.createElement('div');row.className='slot'+(item.key===pos.key?' live':'');
    const time=document.createElement('time');time.textContent=stamp(item.start);
    const desc=document.createElement('div');desc.textContent=item.p.title;
    const extra=document.createElement('small');extra.textContent=new Date(item.start).toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'})+' · '+duration(item.p.duration);
    desc.append(extra);row.append(time,desc);nodes.push(row);t=item.end;
  }
  if(!nodes.length){const p=document.createElement('p');p.textContent='No programs scheduled in the next 24 hours.';nodes.push(p)}
  $('guide').replaceChildren(...nodes);
}
function stopMedia(){
  tuning.textContent='';
  $('notice').textContent='';
  checkPlayer=null;lastSync=-Infinity;$('power').removeAttribute('data-played-at');
  generation++;mediaType='';needsGesture=false;video.pause();video.removeAttribute('src');video.load();video.hidden=true;
  if(player){try{player.destroy()}catch{}player=null}
  $('ytMount').hidden=true;$('ytMount').replaceChildren();
}
function installSchedule(data){
  // Only the server may change the shared broadcast clock.
  const next=validate(data),hash=JSON.stringify(data.versions);
  if(signature!==hash||!ready){versions=next;signature=hash;ready=true;tick()}
}
function skipLocally(pos){
  const now=stationNow(),live=position(versions,now);
  if(fallbackSlot!==live.key){fallbackSlot=live.key;fallbackTried.clear()}
  fallbackTried.add(pos.p?.videoId||pos.key);
  let cursor=fallback?.slot===live.key&&fallback.pos.key===pos.key?fallback.cursor:live;
  for(let i=0;i<1000;i++){
    if(!Number.isFinite(cursor.end))break;
    const candidate=position(versions,cursor.end);
    if(!candidate.p||candidate.key===cursor.key)break;
    cursor=candidate;
    const id=candidate.p.videoId||candidate.key;
    if(candidate.p.kind==='off'||fallbackTried.has(id))continue;
    const end=Math.min(live.end,now+candidate.p.duration*1000);
    if(end<=now)break;
    const local={p:candidate.p,start:now,end,offset:0,key:'fallback:'+live.key+':'+candidate.key};
    fallback={slot:live.key,cursor:candidate,pos:local};
    tune(local);return now;
  }
  signalError(pos.key,'No playable fallback is available for this slot.');
  return now;
}
function sendFailure(id,code,when,pos){
  if(previewOnly){signalError(pos.key,"Source error during preview.");return}
  if(reports.get(id)==='sending'||reports.get(id)==='done')return;
  reports.set(id,'sending');
  fetch('https://binge-bones-live.ravyngranholm.workers.dev/source-failure',{
    method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
    body:JSON.stringify({videoId:id,code,failedAt:when}),cache:'no-store',keepalive:true
  }).then(r=>{if(!r.ok)throw Error('Report unavailable');return r.json()}).then(result=>{
    reports.set(id,'done');
    if(result.confirmed&&result.schedule){installSchedule(result.schedule);refresh()}
    else {reports.delete(id);if(on&&active===pos.key)signalError(pos.key,'This source could not be verified. Retry this program.')}
  }).catch(()=>{
    reports.delete(id);
    // A failed report never blocks local playback. Retry while it can be verified.
    if(stationNow()-when<55000)setTimeout(()=>sendFailure(id,code,when,pos),5000);
    else if(on&&active===pos.key)signalError(pos.key,'Source verification unavailable. Retry this program.');
  });
}
function reportSourceFailure(pos,code){
  if(active!==pos.key||!on)return;
  const live=position(versions,stationNow());
  if(live.key===pos.key){show('Checking this source…');sendFailure(pos.p.videoId,code,stationNow(),pos)}
  else signalError(pos.key,'This source is unavailable on this device. Retry this program.');
}
function promptNativeYTPlay(){
  needsGesture=true;$('overlay').hidden=true;
  tuning.textContent='Press Play inside the YouTube player to continue.';
}
function reportPlaybackError(pos,reason,started=false){
  if(previewOnly||!pos.p?.videoId)return;
  const known=['autoplay','timeout','connection','ended_early'];
  const code=typeof reason==='number'?('error_'+([2,5,100,101,150].includes(reason)?reason:'other')):(known.includes(reason)?reason:'error_other');
  fetch('https://binge-bones-live.ravyngranholm.workers.dev/playback-error',{
    method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
    body:JSON.stringify({videoId:pos.p.videoId,reason:code,phase:started?'playing':'startup',device:xboxMode?'xbox':'other'}),
    cache:'no-store',keepalive:true
  }).catch(()=>{});
}
function advancePlaybackFailure(pos,reason,started=false){
  if(!on||active!==pos.key||failed===pos.key)return;
  reportPlaybackError(pos,reason,started);
  if(reason==='autoplay'){promptNativeYTPlay();return}
  if(xboxMode&&!previewOnly){skipLocally(pos);return}
  signalError(pos.key,'Playback interrupted. Rejoin this program live.');
}
function signalError(key,msg){if(active!==key||!on)return;failed=key;needsGesture=false;show(msg,'Retry signal');$('notice').textContent='The next scheduled program will still start on time.'}
function ensureYT(){
  if(window.YT?.Player)return Promise.resolve();if(ytPromise)return ytPromise;
  ytPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';
    let poll,timer;const cleanup=()=>{clearInterval(poll);clearTimeout(timer)};
    poll=setInterval(()=>{if(window.YT?.Player){cleanup();resolve()}},100);
    timer=setTimeout(()=>{cleanup();script.remove();reject(Error('YouTube unavailable'))},15000);
    script.onerror=()=>{cleanup();script.remove();reject(Error('YouTube unavailable'))};document.head.append(script);
  }).catch(e=>{ytPromise=null;throw e});
  return ytPromise;
}

async function tune(pos=position(versions,stationNow()),privacy=preferPrivacy,retry=false){
  captionLabels();
  if(active!==pos.key)nativePlayOnly=false;
  stopMedia();active=pos.key;failed='';$('notice').textContent='';
  if(!pos.p||pos.p.kind==='off'){show(pos.p?.title||'Off air');return}
  let started=false,playerReady=false,stableTimer,reconnecting=false;
  const myGeneration=generation,valid=()=>on&&generation===myGeneration&&active===pos.key;
  show('Tuning in…');mediaType=pos.p.kind;
  if(pos.p.kind==='direct'){
    video.hidden=false;video.src=pos.p.url;video.load();video.play().catch(()=>{if(valid()&&failed!==pos.key){needsGesture=true;show('Tap to start live playback','Watch live')}});return;
  }
  // Mount the native YouTube frame synchronously on consoles and retries.
  // The frame can start even before the control API finishes downloading.
  const nativeFrame=xboxMode||retry||nativePlayOnly||privacy;
  let waiting=false,frame=null,playRequested=false;
  const loadingText=retry?'Reconnecting live…':'Joining live…';
  function waitForMedia(reason){
    if(waiting||!valid()||failed||reconnecting)return;
    waiting=true;
    if(xboxMode&&!previewOnly){
      setTimeout(()=>{if(valid()&&waiting&&!failed){advancePlaybackFailure(pos,reason,started)}},15000);
    }
    reportPlaybackError(pos,reason,started);
    // A timeout isn't a terminal player error. Keep the controls visible,
    // listen for late playback, and offer a manual reconnect outside the frame.
    $('overlay').hidden=true;
    const button=document.createElement('button');
    button.textContent='Reconnect live';
    button.onclick=()=>{
      if(valid()&&waiting)tune(position(versions,stationNow()),!privacy);
    };
    tuning.replaceChildren('Still loading. ',button);
  }
  function clearWait(){
    waiting=false;tuning.textContent='';
  }
  // Only one automatic failover per tune. Always derive the ID and
  // offset from the live clock, including when an error crosses a boundary.
  const recover=reason=>{
    if(!valid()||failed||reconnecting)return;
    const live=position(versions,stationNow());
    if(live.key!==pos.key){tune(live);return}
    if(reason==='timeout'&&waiting)return;
    if(frame&&((reason==='timeout'&&(retry||!playerReady))||reason==='connection')){
      waitForMedia(reason);return;
    }
    if(retry){advancePlaybackFailure(pos,reason,started);return}
    reconnecting=true;
    reportPlaybackError(pos,reason,started);
    tune(live,!privacy,true);
  };
  // A ready iframe may still be stalled at 0:00. Only a real pause
  // or autoplay block needs the viewer to press Play.
  let lastAt=null, lastMove=stationNow(), lastSample=lastMove;
  function playing(target){
    if(!started||waiting){
      lastMove=stationNow();
      const live=position(versions,stationNow());
      if(live.key!==pos.key){tune(live);return}
      try{
        const at=target.getCurrentTime();
        if(!Number.isFinite(at)||Math.abs(at-live.offset)>2){lastSync=stationNow();target.seekTo(live.offset,true)}
      }catch{}
    }
    clearWait();started=true;preferPrivacy=privacy;if(captionsOn)applyYTCaption(target);
    stableTimer=setTimeout(()=>{if(valid()&&target.getPlayerState()===1){consecutivePlaybackFailures=0;nativePlayOnly=false}},30000);
    needsGesture=false;$('overlay').hidden=true;$('notice').textContent=pos.key.startsWith('fallback:')?'Device fallback: '+pos.p.title+' · Returns to live at the next transition.':'';
  }
  checkPlayer=()=>{
    if(!valid()||reconnecting||failed||!playerReady)return;
    const now=stationNow();let state;
    try{state=player?.getPlayerState?.()}catch{recover('connection');return}
    if(state===0||state===2||needsGesture&&state!==3&&state!==1){
      lastMove=now;lastAt=null;return;
    }
    // Some embedded players stay unstarted (-1) or cued (5) without
    // ever dispatching an autoplay block. Ask once, preserving the live URL.
    if(!started&&!needsGesture&&!playRequested&&(state===-1||state===5)&&now-lastMove>=3000&&now-lastMove<12000){
      playRequested=true;
      try{player.playVideo?.()}catch{recover('connection')}
      return;
    }
    if(state===3 && needsGesture){
      needsGesture=false;lastMove=now;
      tuning.textContent='Buffering…';
    }
    if(state===1){
      if(!started||needsGesture){playing(player);if(!valid())return}
      let at;try{at=player.getCurrentTime()}catch{recover('connection');return}
      if(Number.isFinite(at)){
        // Delayed browser ticks can span more than five seconds of real
        // playback. Keep rejecting large seeks between closely spaced ticks.
        const elapsed=Math.max(0,now-lastSample)/1000;
        const delta=at-lastAt;
        if(lastAt!==null&&delta>0&&(delta<5||Math.abs(delta-elapsed)<=2)){
          if(waiting)clearWait();
          recordProgress();lastMove=now;
        }
        lastAt=at;lastSample=now;
      }
    }
    if(now-lastMove>=12000)recover('timeout');
  };
  setTimeout(()=>{
    if(!valid()||started||reconnecting||failed||needsGesture)return;
    if(!playerReady){recover('timeout');return}
    checkPlayer?.();
  },12000);
  try{
    if(!nativeFrame)await ensureYT();
    if(!valid()||failed)return;
    const live=position(versions,stationNow());
    if(live.key!==pos.key){tune(live);return}
    const mount=$('ytMount');mount.hidden=false;
    const params={autoplay:nativePlayOnly||(nativeFrame&&muted)?0:1,playsinline:1,start:Math.floor(live.offset),controls:1,disablekb:0,fs:0,rel:0,...(captionsOn?{cc_load_policy:1,cc_lang_pref:'en'}:{}),origin:location.origin};
    const host=document.createElement(nativeFrame?'iframe':'div');
    const options={videoId:live.p.videoId,width:'100%',height:'100%',playerVars:params};
    if(privacy)options.host='https://www.youtube-nocookie.com';
    if(nativeFrame){
      frame=host;
      host.title=live.p.title;
      host.referrerPolicy='strict-origin-when-cross-origin';
      host.allow='autoplay; encrypted-media; fullscreen; picture-in-picture';
      host.src=(options.host||'https://www.youtube.com')+'/embed/'+live.p.videoId+'?'+new URLSearchParams({...params,enablejsapi:1});
    }
    mount.replaceChildren(host);
    if(nativeFrame){
      tuning.textContent=loadingText;
      $('overlay').hidden=true;
      await ensureYT();
      if(!valid()||failed)return;
      const current=position(versions,stationNow());
      if(current.key!==pos.key){tune(current);return}
    }
    player=new YT.Player(host,{...options,events:{
      onReady:e=>{
        if(!valid()||failed||reconnecting||playerReady)return;
        playerReady=true;
        // The iframe has its own readiness deadline. A slow iframe must
        // not consume the time available for the first media frames.
        lastMove=lastSample=stationNow();
        // A late API handshake ends the first wait. If the media itself
        // then stalls, allow the same single failover as a fast handshake.
        if(waiting&&!retry&&!started&&!needsGesture){
          clearWait();tuning.textContent=loadingText;
        }
        e.target.setVolume(volume*100);
        if(muted)e.target.mute();
        if(captionsOn)applyYTCaption(e.target,true);
        // A native frame may already be playing when the API attaches.
        if(!started&&e.target.getPlayerState?.()===1){playing(e.target);return}
        if(nativePlayOnly&&!started){promptNativeYTPlay();return}
        if(nativeFrame&&muted&&!started){playRequested=true;e.target.playVideo?.()}
      },
      onApiChange:e=>{if(valid()&&captionsOn)applyYTCaption(e.target)},
      onStateChange:e=>{
        if(!valid()||reconnecting||failed)return;
        clearTimeout(stableTimer);
        if(e.data===1){
          playing(e.target);
        }else if(e.data===3&&needsGesture){
          needsGesture=false;lastMove=stationNow();tuning.textContent='Buffering…';
        }else if(e.data===2&&!needsGesture){clearWait();promptNativeYTPlay()}
        else if(e.data===0){
          if(started&&pos.end-stationNow()>15000)advancePlaybackFailure(pos,'ended_early',true);
          else show('Station break · next program at '+stamp(pos.end));
        }
      },
      onAutoplayBlocked:()=>{if(valid()&&!reconnecting&&!failed){clearWait();if(nativePlayOnly)promptNativeYTPlay();else advancePlaybackFailure(pos,'autoplay',started)}},
      onError:e=>{
        if(!valid()||reconnecting||failed)return;
        if(e.data===5){recover(5);return}
        if([100,101,150].includes(e.data)){
          reconnecting=true;
          reportPlaybackError(pos,e.data,started);reportSourceFailure(pos,e.data);return;
        }
        advancePlaybackFailure(pos,e.data,started);
      }
    }});

  }catch{recover('connection')}
}
video.addEventListener('loadedmetadata',()=>{if(!on||mediaType!=='direct')return;directCaptions();const pos=playbackPosition(position(versions,stationNow()),stationNow());if(pos.key!==active){tune(pos);return}if(pos.offset>=video.duration){video.pause();show('Station break · next program at '+stamp(pos.end));return}try{video.currentTime=pos.offset}catch{}});
video.addEventListener('timeupdate',()=>{if(on&&mediaType==='direct'&&!video.paused&&video.readyState>=2)recordProgress()});
video.addEventListener('playing',()=>{if(on&&mediaType==='direct'){needsGesture=false;$('overlay').hidden=true;$('notice').textContent=''}});
video.addEventListener('ended',()=>{if(on&&mediaType==='direct')show('Station break · next program shortly')});
video.addEventListener('error',()=>{if(on&&mediaType==='direct')signalError(active,'Video signal unavailable.')});
function tick(){
  const now=stationNow();$('clock').textContent=new Date(now).toLocaleTimeString([],{hour:'numeric',minute:'2-digit',second:'2-digit'});
  if(!ready)return;
  const live=position(versions,now),guideKey=signature+':'+detailsVersion+':'+live.key;
  if(guideKey!==lastGuide){lastGuide=guideKey;renderGuide(live)}
  if(!on)return;
  if(fallback&&fallback.slot!==live.key){fallback=null;fallbackSlot='';fallbackTried.clear()}
  if(fallback&&now>=fallback.pos.end&&now<live.end){skipLocally(fallback.pos);return}
  const pos=playbackPosition(live,now);
  if(active!==pos.key){tune(pos);return}
  if(!pos.p||failed===active)return;
  if(checkPlayer){
    const before=generation;
    checkPlayer();
    if(before!==generation||failed===active)return;
  }
  if(needsGesture)return;
  try{
    if(mediaType==='direct'&&video.readyState>=2&&pos.offset<video.duration){if(Math.abs(video.currentTime-pos.offset)>6)video.currentTime=pos.offset;if(video.paused)video.play().catch(()=>{needsGesture=true;show('Tap to start live playback','Watch live')})}
    else if(mediaType==='youtube'&&player?.getPlayerState?.()===1&&now-lastSync>10000&&Math.abs(player.getCurrentTime()-pos.offset)>8){lastSync=now;player.seekTo(pos.offset,true)}
  }catch{}
}
function power(){
  on=!on;$('power').setAttribute('aria-pressed',String(on));$('led').classList.toggle('off',!on);
  if(on){if(ready)tune();else show('Connecting to the station…')}
  else{stopMedia();active='';show('Television off','Turn on television')}
}
$('power').onclick=power;$('start').onclick=()=>{
  if(!on){power();return}if(failed===active){consecutivePlaybackFailures=0;nativePlayOnly=true;lastPlaybackFailureKey='';tune();return}
  if(needsGesture){needsGesture=false;if(mediaType==='youtube'&&player){promptNativeYTPlay();return}if(mediaType==='direct'){try{video.currentTime=playbackPosition(position(versions,stationNow()),stationNow()).offset}catch{}video.play().catch(()=>{needsGesture=true;show('Tap to start live playback','Watch live')});return}}
  tune();
};
function sound(){video.volume=volume;video.muted=muted;try{player?.setVolume?.(volume*100);if(muted)player?.mute?.();else player?.unMute?.()}catch{}$('mute').textContent=muted?'Unmute':'Mute';$('mute').setAttribute('aria-pressed',String(muted))}
for(const id of ['cc','ccFull']){const button=$(id);if(button)button.onclick=toggleCaptions}captionLabels();
$('mute').onclick=()=>{muted=!muted;sound()};$('volume').oninput=e=>{volume=Number(e.target.value)/100;muted=false;sound()};sound();
$('full').onclick=async()=>{try{if($('screen').requestFullscreen)await $('screen').requestFullscreen();else if(mediaType==='direct'&&video.webkitEnterFullscreen)video.webkitEnterFullscreen();else $('notice').textContent='Fullscreen is not supported by this browser.'}catch{$('notice').textContent='Fullscreen is unavailable in this browser.'}};$('exit').onclick=()=>document.exitFullscreen?.();
let detailHash='';
async function refreshDetails(){
  try{
    const r=await fetch('https://raw.githubusercontent.com/RavynLoony/binge-bones-tv/main/program-details.json?'+Math.floor(Date.now()/30000),{cache:'no-store'});
    if(!r.ok)return;
    const data=await r.json();if(data.schema!==1||!data.programs)return;
    const hash=JSON.stringify(data.programs);
    if(hash!==detailHash){details=data.programs;detailHash=hash;detailsVersion++;tick();}
  }catch{}
}
async function refresh(){
  try{
    const sent=performance.now();
    const r=await fetch('https://binge-bones-live.ravyngranholm.workers.dev/live-schedule',{cache:'no-store'});
    if(!r.ok)throw Error('Schedule unavailable');
    const data=await r.json(),received=performance.now(),rtt=received-sent;
    if(Number.isFinite(data.serverNow)&&(!clockAnchor||rtt<3000)){
      clockAnchor={server:data.serverNow+rtt/2,mono:received};
    }
    installSchedule(data);
  }catch{
    if(!ready){try{const backup=await fetch('https://raw.githubusercontent.com/RavynLoony/binge-bones-tv/main/schedule.json?'+Math.floor(Date.now()/5000),{cache:'no-store'});if(!backup.ok)throw Error('Backup unavailable');const base=await backup.json();installSchedule(broadcastSchedule(base,stationNow()));return}catch{}$('notice').textContent='Unable to load the broadcast schedule. Retrying automatically.';if(on)show('Connecting to the station…')}
  }
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){refresh();tick()}});
tick();refresh();refreshDetails();setInterval(tick,1000);setInterval(()=>{if(on)refresh()},5000);setInterval(refreshDetails,30000);
