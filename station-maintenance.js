// Binge Bones TV maintenance: only prune verified complete, consecutive zero-viewer showings.
// Pure function; caller must fetch current schedule and fresh history, then use GitHub's blob SHA.
function planPruning(schedule,history,now=Date.now(),confirmedRemoved=[]){
  const MINUTE=60000,DAY=86400000;
  if(schedule?.schema!==1||!Array.isArray(schedule.versions)||!schedule.versions.length)throw Error('Invalid schedule');
  const versions=schedule.versions.map((v,i)=>{
    const start=Date.parse(v.startAt);
    if(!Number.isFinite(start)||!Array.isArray(v.items)||!v.items.length||v.items.some(p=>!Number.isInteger(p.duration)||p.duration<=0||p.duration>604800))throw Error('Invalid schedule version');
    if(i&&start<=Date.parse(schedule.versions[i-1].startAt))throw Error('Unordered versions');
    return {start,items:v.items,total:v.items.reduce((n,p)=>n+p.duration*1000,0)};
  });
  const latest=versions.at(-1),active=versions.findLast(v=>v.start<=now);
  if(!active)return {removed:[],reason:'No active broadcast',schedule:null};
  const ids=new Set(latest.items.filter(p=>p.kind==='youtube').map(p=>p.videoId));
  const cutoff=now-3*MINUTE;
  const fresh=history?.schema===1&&Number.isFinite(history.latestSample)&&history.latestSample<=now+MINUTE&&history.latestSample>=now-5*MINUTE&&Array.isArray(history.airings);
  const records=new Map();
  if(fresh)for(const a of history.airings){
    const start=Date.parse(a.startAt),end=Date.parse(a.endAt);
    if(!ids.has(a.videoId)||!Number.isFinite(start)||!Number.isFinite(end)||end>cutoff||end<=start)continue;
    const key=[a.videoId,start,end].join(':');
    if(records.has(key)){records.set(key,{complete:false,watched:true});continue;}
    records.set(key,{complete:a.complete===true,watched:a.watched!==false});
  }
  const recent=new Map();
  if(fresh)for(let i=0;i<versions.length;i++){
    const v=versions[i],limit=Math.min(cutoff,versions[i+1]?.start??Infinity);
    if(limit<=Math.max(v.start,now-30*DAY))continue;
    let begin=v.start+Math.max(0,Math.floor((now-30*DAY-v.start)/v.total))*v.total;
    for(;begin<limit;begin+=v.total){
      let t=begin;
      for(const p of v.items){
        const end=t+p.duration*1000;
        if(end>limit)break;
        if(p.kind==='youtube'&&ids.has(p.videoId)&&t>=now-30*DAY){
          const old=recent.get(p.videoId)||[];
          old.push({key:[p.videoId,t,end].join(':'),start:t,end});
          recent.set(p.videoId,old.slice(-3));
        }
        t=end;
      }
    }
  }
  const removed=[];
  const verified=new Set(confirmedRemoved.filter(id=>ids.has(id)));
  for(const p of latest.items){
    if(p.kind!=='youtube'||removed.some(r=>r.videoId===p.videoId))continue;
    const slots=recent.get(p.videoId)||[];
    if(verified.has(p.videoId))removed.push({videoId:p.videoId,title:p.title,reason:'Confirmed removed from YouTube'});
    else if(slots.length===3&&slots.every(s=>{let r=records.get(s.key);return r?.complete===true&&r.watched===false;}))removed.push({videoId:p.videoId,title:p.title,reason:'Three consecutive complete airings with zero measured viewers',airings:slots.map(s=>({startAt:new Date(s.start).toISOString(),endAt:new Date(s.end).toISOString()}))});
  }
  if(!removed.length)return {removed,reason:fresh?'No eligible titles':'Monitoring history missing or stale',schedule:null};
  let keep=latest.items.filter(p=>p.kind!=='youtube'||!removed.some(x=>x.videoId===p.videoId));
  // Do not leave the TV station without any programming. Keep its final title until a replacement exists.
  if(!keep.length){
    const hold=latest.items.findLast(p=>!verified.has(p.videoId));
    if(hold){keep=latest.items.filter(p=>p.videoId===hold.videoId);removed.splice(removed.findIndex(x=>x.videoId===hold.videoId),1);}
    else keep=[{kind:'off',title:'Off air',duration:60}];
  }
  if(!removed.length)return {removed,reason:'Preserved final title to avoid an empty station',schedule:null};
  const result=JSON.parse(JSON.stringify(schedule));
  let effective=latest.start;
  if(latest.start>now+5*MINUTE){result.versions.at(-1).items=keep;}
  else if(latest.start>now){return {removed:[],reason:'Pending schedule is too near its cutover; retry later',schedule:null};}
  else {
    effective=active.start+(Math.floor((now+5*MINUTE-active.start)/active.total)+1)*active.total;
    if(latest.start>now&&effective<=latest.start)return {removed:[],reason:'Pending schedule is too near its cutover; retry later',schedule:null};
    if(effective<=latest.start)return {removed:[],reason:'Schedule version conflict',schedule:null};
    result.versions.push({startAt:new Date(effective).toISOString(),items:keep});
  }
  return {removed,effectiveAt:new Date(effective).toISOString(),schedule:result};
}
