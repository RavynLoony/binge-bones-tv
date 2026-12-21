'use strict';
// node station-add.js '{"title":"Example (2000)","kind":"youtube","videoId":"abcdefghijk","duration":600}'
// node station-add.js --check VIDEO_ID [VIDEO_ID ...] checks only, without touching the schedule.
const fs=require('node:fs');
const {appendPrograms}=require('./station-queue.js');
const {checkEmbed}=require('./station-embed.js');

async function main(args){
  if(args[0]==='--check'){
    if(args.length<2)throw Error('Supply at least one YouTube video ID');
    for(const videoId of args.slice(1)){
      const result=await checkEmbed(videoId);
      console.log(JSON.stringify({videoId,...result}));
      if(result.status!=='allowed')process.exitCode=1;
    }
    return;
  }
  const input=JSON.parse(args[0]||'null');
  if(!input)throw Error('Supply a program or array of programs as JSON');
  const path='schedule.json';
  const original=fs.readFileSync(path,'utf8');
  const result=await appendPrograms(JSON.parse(original),Array.isArray(input)?input:[input]);
  const temp=path+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  try{
    if(fs.readFileSync(path,'utf8')!==original)throw Error('Schedule changed during verification. Retry on the latest version.');
    fs.renameSync(temp,path);
  }finally{fs.rmSync(temp,{force:true})}
}
main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1});
