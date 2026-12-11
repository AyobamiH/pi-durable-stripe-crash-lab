import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {verify} from '../experiments/recipient-delivery-20261211/verify.mjs';
test('recipient protocol fault matrix, independent journal verifier and tamper controls',{timeout:120000},()=>{
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'pi-recipient-ci-'));
 const out=path.join(parent,'run');
 try{
   execFileSync(process.execPath,['experiments/recipient-delivery-20261211/run.mjs',out],{env:{PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'UTC'},timeout:90000});
   const result=verify(out);
   assert.equal(result.cases,28);assert.equal(result.duplicateDeliveries,6);assert.equal(result.unconfirmedCases,2);
   for(const [relative,mutate] of [
     ['summary.json',x=>{x.source.newPaymentCreationRequests=1;}],
     ['raw--pi-result-retry--lost-ack/result.json',x=>{x.accepted=1;}],
     ['raw--deterministic-reconcile--crash/result.json',x=>{x.firstExit.signal=null;}],
     ['dedup--pi-result-retry--race/result.json',x=>{x.causality.find(e=>e.event==='sender-b-completed-before-release').firstStillRunning=false;}]
   ]){
     const p=path.join(out,relative),original=fs.readFileSync(p);
     const d=JSON.parse(original);mutate(d);fs.writeFileSync(p,JSON.stringify(d));
     assert.throws(()=>verify(out),relative);fs.writeFileSync(p,original);
   }
   const journal=path.join(out,'raw--pi-result-retry--lost-ack/recipient.jsonl');
   const original=fs.readFileSync(journal);
   const r=original.toString().trim().split('\n').map(JSON.parse);
   const last=r.findLast(e=>e.event==='accepted');last.receipt='forged-receipt';
   fs.writeFileSync(journal,r.map(e=>JSON.stringify(e)).join('\n')+'\n');
   assert.throws(()=>verify(out));
   fs.writeFileSync(journal,original);
   assert.deepEqual(verify(out),result);
 }finally{fs.rmSync(parent,{recursive:true,force:true});}
});

 test('retained recipient delivery archive integrity',()=>{const r=verify(path.resolve('docs/evidence/recipient-delivery-20261211'));assert.equal(r.cases,28);assert.equal(r.duplicateDeliveries,6);});
