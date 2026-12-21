const test=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');
const s=fs.readFileSync('station.js','utf8');
const advance=s.slice(s.indexOf('function advancePlaybackFailure'),s.indexOf('function signalError'));
function run(reason){const calls=[];const ctx={on:true,active:'slot',lastPlaybackFailureKey:'',nativePlayOnly:false,reportPlaybackError:(...a)=>calls.push(['report',...a]),promptNativeYTPlay:()=>calls.push(['gesture']),signalError:(...a)=>calls.push(['signal',...a])};vm.runInNewContext(advance,ctx);ctx.advancePlaybackFailure({key:'slot'},reason,true);return {calls,ctx}}
test('autoplay waits for native play without advancing',()=>{const {calls}=run('autoplay');assert.deepEqual(calls.map(x=>x[0]),['report','gesture'])});
test('transient player errors retain current slot for retry',()=>{for(const reason of [5,'timeout','connection','ended_early']){const {calls,ctx}=run(reason);assert.deepEqual(calls.map(x=>x[0]),['report','signal']);assert.equal(ctx.nativePlayOnly,true)}});
test('duplicate playback errors do not trigger repeated actions',()=>{const {calls,ctx}=run(5);ctx.advancePlaybackFailure({key:'slot'},5,true);assert.equal(calls.length,2)});

