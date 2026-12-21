import test from 'node:test';
import assert from 'node:assert/strict';
import {createEmailOtpGate} from '../../src/auth/EmailOtp.js';

const make=()=>{
  let t=1000;
  const map=new Map();
  const storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  const gate=createEmailOtpGate({now:()=>t,storage});
  return {gate,storage,advance:ms=>{t+=ms;},now:()=>t};
};
test('successful send prevents duplicate and persists cooldown across reloads',async()=>{
  const {gate,storage,advance,now}=make();
  let requests=0;
  const send=()=>gate.send(async()=>++requests);
  assert.equal(await send(),1);
  assert.equal(gate.remainingSeconds(),60);
  await assert.rejects(send,/Подождите/);
  const reloaded=createEmailOtpGate({now,storage});
  assert.equal(reloaded.remainingSeconds(),60);
  advance(60_000);
  assert.equal(await send(),2);
});
test('parallel sends are blocked; server retry-after is respected',async()=>{
  const {gate,advance}=make();
  let rejectRequest;
  const first=gate.send(()=>new Promise((resolve,reject)=>{rejectRequest=reject;}));
  await assert.rejects(gate.send(async()=>{}),/уже выполняется/);
  const error=Object.assign(new Error('rate limit'),{status:429,retryAfter:'120'});
  rejectRequest(error);
  await assert.rejects(first,/Слишком много/);
  assert.equal(gate.remainingSeconds(),120);
  advance(120_000);
  assert.equal(await gate.send(async()=>123),123);
});
test('network failures do not establish an artificial rate limit',async()=>{
  const {gate}=make();
  await assert.rejects(gate.send(async()=>{throw new Error('network');}),/network/);
  assert.equal(gate.remainingSeconds(),0);
});
