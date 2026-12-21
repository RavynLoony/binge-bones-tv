'use strict';
// One permanent work per catalog entry. A new upload can have an old work ID.
function validDate(date){
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const ms=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date;
}
function sourced(date,source){
  return validDate(date)&&typeof source==='string'&&URL.canParse(source)&&/^https?:\/\//i.test(source);
}
function indexCatalog(catalog){
  const byId=new Map(),byUpload=new Map();
  let lastId=0;
  if(!Array.isArray(catalog))throw Error('Invalid release catalog');
  for(const work of catalog){
    if(!Number.isSafeInteger(work.id)||work.id<1||byId.has(work.id)||!Array.isArray(work.videoIds))
      throw Error('Invalid or duplicate catalog ID');
    byId.set(work.id,work);
    lastId=Math.max(lastId,work.id);
    for(const key of [...work.videoIds,...(work.directUrls||[])]){
      if(byUpload.has(key))throw Error('Duplicate catalog upload: '+key);
      byUpload.set(key,work);
    }
  }
  return {byId,byUpload,lastId};
}
function catalogAdditions(original,programs){
  const catalog=structuredClone(original);
  const {byId,byUpload,lastId}=indexCatalog(catalog);
  let nextId=lastId+1;
  const items=programs.map(({workId,releaseDate,releaseSource,releaseCheckedAt,...p})=>{
    if(!['direct','youtube'].includes(p.kind))throw Error('Expected a direct or YouTube program');
    const direct=p.kind==='direct',key=direct?p.url:p.videoId;
    let work=byUpload.get(key);
    if(workId!=null){
      if(!byId.has(workId)||work&&work.id!==workId)throw Error('Unknown or conflicting work ID');
      work=byId.get(workId);
    }
    if(!work){
      if(!Number.isSafeInteger(nextId))throw Error('Catalog ID limit reached');
      work={id:nextId++,title:p.title,videoIds:[],date:null,source:null};
      catalog.push(work);
    }
    if(!byUpload.has(key)){
      if(direct)(work.directUrls??=[]).push(key);
      else work.videoIds.push(key);
      byUpload.set(key,work);
    }
    if(releaseDate!=null||releaseSource!=null){
      if(!sourced(releaseDate,releaseSource))throw Error('Supply a valid original date with a source URL or leave both null');
      if(work.date!=null&&work.date!==releaseDate)throw Error('Conflicting release date for work '+work.id);
      work.date=releaseDate;
      work.source??=releaseSource;
    }
    if(releaseCheckedAt!=null){
      const ms=Date.parse(releaseCheckedAt);
      if(!Number.isFinite(ms)||ms>Date.now()+60000)throw Error('Invalid release check timestamp');
      if(!work.checkedAt||Date.parse(work.checkedAt)<ms)work.checkedAt=new Date(ms).toISOString();
    }
    return p;
  });
  return {catalog,items};
}
function pacificDay(now=Date.now()){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',month:'2-digit',day:'2-digit'}).formatToParts(now);
  return parts.find(p=>p.type==='month').value+'-'+parts.find(p=>p.type==='day').value;
}
// Read-only catalog view. No clock edits, network requests or broadcasts.
// Intersect with the latest programmed lineup so a historical upload cannot return.
function anniversaryList(catalog,items,day=pacificDay()){
  if(!validDate('2000-'+day))throw Error('Expected a month and day in MM-DD form');
  const {byUpload}=indexCatalog(catalog),matches=new Map();
  for(const p of items){
    if(p.kind==='off')continue;
    const work=byUpload.get(p.kind==='youtube'?p.videoId:p.url);
    if(!work||!sourced(work.date,work.source)||work.date.slice(5)!==day)continue;
    if(!matches.has(work.id))matches.set(work.id,{id:work.id,title:work.title,date:work.date,source:work.source,uploads:[]});
    matches.get(work.id).uploads.push(p.kind==='youtube'?p.videoId:p.url);
  }
  return [...matches.values()].sort((a,b)=>a.id-b.id);
}
module.exports={catalogAdditions,anniversaryList,pacificDay};
