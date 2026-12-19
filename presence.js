'use strict';
(() => {
  const endpoint = 'https://binge-bones-live.ravyngranholm.workers.dev/presence';
  const indicator = document.getElementById('viewers');
  if (!indicator) return;
  const power = document.getElementById('power');
  const overlay = document.getElementById('overlay');
  const session = crypto.randomUUID();
  const heartbeat = 45000;
  let lastPlaying = 0, acknowledged = false, lastAttemptActive = null;
  let lastAttempt = 0, inFlight = false, paused = false, failed = false;
  function isWatching(){
    if (power.getAttribute('aria-pressed') !== 'true'){lastPlaying=0;return false}
    // The station hides its tuning overlay only after playback begins.
    // Keep tuned-in viewers connected through brief buffering or program changes.
    if (overlay.hidden) lastPlaying=Date.now();
    return lastPlaying>0 && Date.now()-lastPlaying<10000;
  }
  function display(n){
    const value=Number(n);
    if(!Number.isSafeInteger(value)||value<0)throw new Error('Invalid viewer count');
    indicator.textContent=value+' watching live';
    indicator.dataset.connected='true';
  }
  function unavailable(){
    indicator.textContent='Viewer count unavailable';
    indicator.dataset.connected='false';
  }
  async function update(force=false){
    if(inFlight||paused)return;
    const active=isWatching(),now=Date.now();
    if(!force && active===lastAttemptActive && now-lastAttempt<(failed?12000:heartbeat))return;
    inFlight=true;lastAttempt=now;lastAttemptActive=active;
    try{
      const post=active||acknowledged;
      const response=await fetch(endpoint,post?{
        method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'text/plain;charset=UTF-8'},
        body:JSON.stringify({id:session,active}),keepalive:true
      }:{method:'GET',credentials:'omit',cache:'no-store'});
      if(!response.ok)throw new Error('Presence unavailable');
      const result=await response.json();
      display(result.watching);acknowledged=active;failed=false;
    }catch{failed=true;unavailable()}
    finally{inFlight=false}
  }
  function leave(){
    paused=true;
    if(acknowledged||lastAttemptActive===true){
      try{navigator.sendBeacon(endpoint,JSON.stringify({id:session,active:false}))}catch{}
    }
    acknowledged=false;lastAttemptActive=null;
  }
  window.addEventListener('pagehide',leave);
  window.addEventListener('pageshow',()=>{paused=false;update(true)});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)update(true)});
  setInterval(update,2000);
  update(true);
})();
