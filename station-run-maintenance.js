'use strict';
const fs=require('node:fs');
const {planMaintenance,versionsOf,slotAt}=require('./station-queue.js');
const {effectiveSchedule}=require('./station-live.js');
(async()=>{
  const published=JSON.parse(fs.readFileSync('schedule.json','utf8'));
  const ledger=fs.existsSync('airing-records.json')?JSON.parse(fs.readFileSync('airing-records.json','utf8')):{schema:1,airings:[]};
  let history=null;
  try {
    const response=await fetch('https://binge-bones-live.ravyngranholm.workers.dev/history',{signal:AbortSignal.timeout(20000),cache:'no-store'});
    if(response.ok)history=await response.json();
    else console.log('History unavailable:',response.status);
  } catch(e){console.log('History unavailable:',e.message);}
  let failures=[];
  try {
    const response=await fetch('https://binge-bones-live.ravyngranholm.workers.dev/source-failures',{signal:AbortSignal.timeout(30000),cache:'no-store'});
    if(response.ok){const data=await response.json();if(Array.isArray(data.failures))failures=data.failures;}
    else console.log('Source history unavailable:',response.status);
  } catch(e){console.log('Source history unavailable:',e.message);}
  console.log('Confirmed source failures:',failures.length);
  const schedule=effectiveSchedule(published,failures);
  const skipped=JSON.stringify(schedule)!==JSON.stringify(published);
  const rows=Array.isArray(history?.airings)?history.airings:[];
  const versions=versionsOf(schedule);
  const matched=rows.filter(a=>{
    const t=Date.parse(a.startAt),end=Date.parse(a.endAt);
    if(!Number.isFinite(t)||!Number.isFinite(end))return false;
    const s=slotAt(versions,t+1);
    return s?.item.videoId===a.videoId&&s.start===t&&s.end===end;
  });
  console.log('History health:',JSON.stringify({
    schema:history?.schema??null,ageMs:Number.isFinite(history?.latestSample)?Date.now()-history.latestSample:null,
    records:rows.length,complete:rows.filter(a=>a.complete===true).length,
    zero:rows.filter(a=>a.complete===true&&a.watched===false).length,matched:matched.length
  }));
  const result=planMaintenance(schedule,history,ledger,Date.now(),failures);
  const write=(path,data)=>fs.writeFileSync(path,JSON.stringify(data,null,2)+'\n');
  if(result.schedule)write('schedule.json',result.schedule);
  else if(skipped)write('schedule.json',schedule);
  write('airing-records.json',result.ledger);
  console.log(JSON.stringify({retired:result.removed,effectiveAt:result.effectiveAt,reason:result.reason??null},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
