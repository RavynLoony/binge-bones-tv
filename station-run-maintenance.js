'use strict';
const fs=require('node:fs');
const {planMaintenance}=require('./station-queue.js');
(async()=>{
  const schedule=JSON.parse(fs.readFileSync('schedule.json','utf8'));
  const ledger=fs.existsSync('airing-records.json')?JSON.parse(fs.readFileSync('airing-records.json','utf8')):{schema:1,airings:[]};
  let history=null;
  try {
    const response=await fetch('https://binge-bones-live.ravyngranholm.workers.dev/history',{signal:AbortSignal.timeout(20000),cache:'no-store'});
    if(response.ok)history=await response.json();
    else console.log('History unavailable:',response.status);
  } catch(e){console.log('History unavailable:',e.message);}
  if(history)console.log('History metadata:',JSON.stringify({
    keys:Object.keys(history),schema:history.schema??null,
    latestSample:history.latestSample??null,
    sampleAgeMs:Number.isFinite(history.latestSample)?Date.now()-history.latestSample:null,
    airingCount:Array.isArray(history.airings)?history.airings.length:null,
    firstAiringKeys:Array.isArray(history.airings)&&history.airings.length?Object.keys(history.airings[0]):[]
  }));
  const result=planMaintenance(schedule,history,ledger,Date.now());
  const write=(path,data)=>fs.writeFileSync(path,JSON.stringify(data,null,2)+'\n');
  if(result.schedule)write('schedule.json',result.schedule);
  write('airing-records.json',result.ledger);
  console.log(JSON.stringify({retired:result.removed,effectiveAt:result.effectiveAt,reason:result.reason??null},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
