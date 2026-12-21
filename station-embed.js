'use strict';
// Programming only. Never start a player, update presence or report a live failure.
const {setTimeout: delay}=require('node:timers/promises');
const origin='https://ravynloony.github.io/';
const unverified=reason=>({status:'unverified',reason});

// A YouTube embed returns HTTP 200 even when the owner has disabled playback.
// Read only JSON for this exact video, never execute scripts from the response.
function readPreview(html,id){
  for(const match of html.matchAll(/ytcfg\.set\(\s*(\{.*?\})\s*\);/gs)){
    let config,player;
    try{
      config=JSON.parse(match[1]);
      const vars=config.PLAYER_VARS;
      if(!vars)continue;
      if(vars.video_id!==id||(config.VIDEO_ID && config.VIDEO_ID!==id))
        return unverified('Video ID mismatch');
      player=JSON.parse(vars.embedded_player_response);
    }catch{continue}
    const preview=player?.previewPlayabilityStatus;
    if(!preview)continue;
    const error=preview.errorScreen?.playerInterstitialRenderer?.content?.interstitialViewModel;
    const reason=[preview.reason,error?.title?.content,error?.description?.content].join(' ');
    if(/playback on other websites has been disabled by the video owner|embedding disabled by owner/i.test(reason))
      return {status:'blocked',reason:'Owner disabled embedding'};
    if(/this video is private|this video has been removed|this video has been deleted/i.test(reason))
      return {status:'blocked',reason:'Private or removed upload'};
    if(preview.status==='OK' && preview.playableInEmbed===true &&
       player.videoFlags?.playableInEmbed!==false && !preview.errorScreen)
      return {status:'allowed',reason:'YouTube permits embedded playback'};
    return unverified('YouTube did not confirm embedded playback');
  }
  return unverified('No matching YouTube player status');
}

async function checkEmbed(id){
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(id))throw Error('Invalid video ID');
  for(let attempt=0;attempt<2;attempt++){
    try{
      const response=await fetch('https://www.youtube.com/embed/'+id,{
        headers:{Referer:origin,'Accept-Language':'en-US,en;q=0.9'},
        redirect:'error',signal:AbortSignal.timeout(10000),cache:'no-store'
      });
      if(response.ok)return readPreview(await response.text(),id);
      await response.body?.cancel();
      if(response.status<500||attempt)return unverified('YouTube HTTP '+response.status);
    }catch{
      if(attempt)return unverified('YouTube could not be reached');
    }
    await delay(500);
  }
}

async function requireEmbeds(programs){
  const failures=[];
  for(const p of programs){
    if(p.kind!=='youtube')continue;
    const outcome=await checkEmbed(p.videoId);
    if(outcome.status!=='allowed')
      failures.push(p.title+' ['+p.videoId+'] '+outcome.status+' - '+outcome.reason);
  }
  if(failures.length)throw Error('No programs added.\n'+failures.join('\n'));
}
module.exports={checkEmbed,requireEmbeds};
