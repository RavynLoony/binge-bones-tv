'use strict';
// Local programming helper. Publish the two files together in one Git commit.
const fs=require('node:fs');
const {prepareProgramming}=require('./station-queue.js');
const {checkEmbed}=require('./station-embed.js');
const {anniversaryList,pacificDay}=require('./station-catalog.js');
const queue='schedule.json',catalog='release-dates.json';
const read=path=>fs.readFileSync(path,'utf8');
const serialize=data=>JSON.stringify(data,null,2)+'\n';

function savePair(before,after){
  const temp=path=>path+'.'+process.pid+'.tmp';
  const staged=[];
  const unchanged=path=>{
    if(read(path)!==before[path])throw Error(path+' changed during verification. Retry on the latest version.');
  };
  try{
    for(const path of [catalog,queue]){
      fs.writeFileSync(temp(path),after[path],{flag:'wx'});
      staged.push(temp(path));
    }
    unchanged(queue);
    unchanged(catalog);
    fs.renameSync(temp(catalog),catalog);
    try{
      unchanged(queue);
      fs.renameSync(temp(queue),queue);
    }catch(error){
      // A failed schedule write must not leave phantom catalog additions.
      if(read(catalog)===after[catalog]){
        fs.writeFileSync(temp(catalog),before[catalog],{flag:'wx'});
        fs.renameSync(temp(catalog),catalog);
      }
      throw error;
    }
  }finally{for(const path of staged)fs.rmSync(path,{force:true})}
}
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
  if(args[0]==='--anniversaries'){
    const day=args[1]??pacificDay();
    const items=JSON.parse(read(queue)).versions.at(-1).items;
    console.log(JSON.stringify({day,works:anniversaryList(JSON.parse(read(catalog)),items,day)},null,2));
    return;
  }
  const input=JSON.parse(args[0]||'null');
  if(!input)throw Error('Supply a program or array of programs as JSON');
  const before={[queue]:read(queue),[catalog]:read(catalog)};
  const result=await prepareProgramming(JSON.parse(before[queue]),JSON.parse(before[catalog]),Array.isArray(input)?input:[input]);
  savePair(before,{[queue]:serialize(result.schedule),[catalog]:serialize(result.catalog)});
}
main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1});
