'use strict';
// Usage: node station-add.js '{"title":"Example (2000)","kind":"youtube","videoId":"abcdefghijk","duration":600}'
// Writes only schedule.json. Supply multiple JSON objects as an array to preserve their order.
const fs=require('node:fs');
const {appendPrograms}=require('./station-queue.js');
const input=JSON.parse(process.argv[2]||'null');
if(!input)throw Error('Supply a program or array of programs as JSON');
const schedule=JSON.parse(fs.readFileSync('schedule.json','utf8'));
const result=appendPrograms(schedule,Array.isArray(input)?input:[input]);
fs.writeFileSync('schedule.json',JSON.stringify(result,null,2)+'\n');
