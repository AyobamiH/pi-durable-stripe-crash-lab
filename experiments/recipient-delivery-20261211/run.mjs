import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {assertUniqueReconciliationTranscript} from '../../scripts/recovery-acceptance.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../..');
const input='docs/evidence/reconciliation-fault-race-20261207/recovery-race/result.json';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const lines=p=>fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const git=(...a)=>execFileSync('git',a,{cwd:root,encoding:'utf8'}).trim();
const archiveBytes=fs.readFileSync(path.join(root,input));
const archive=JSON.parse(archiveBytes);
const rec=archive.reconciliation;
const t=assertUniqueReconciliationTranscript(rec.transcript,archive.operationId,rec.terminal);
assert.deepEqual(rec.admissions.map(a=>a.accepted),[true,false]);
assert.equal(archive.providerFinal.complete,true);
assert.equal(archive.providerFinal.pages.at(-1).hasMore,false);
const matches=archive.providerFinal.pages.flatMap(p=>p.data).filter(p=>p.metadata?.lab_operation===archive.operationId);
assert.equal(matches.length,1);assert.equal(matches[0].livemode,false);
assert.equal(matches[0].status,'succeeded');assert.equal(rec.gateway.stripeCreateRequests,1);
const observed=t.toolEvidence.accepted[archive.operationId];
assert.equal(observed.id,matches[0].id);assert.equal(observed.status,'succeeded');
assert.equal(observed.livemode,false);assert.equal(observed.amount,100);assert.equal(observed.amountReceived,100);assert.equal(observed.currency,'gbp');
assert.equal(t.toolEvidence.reconciliation.complete,true);assert.equal(t.toolEvidence.reconciliation.outcome,'succeeded');assert.equal(t.toolEvidence.stripeCreateRequests,1);
const deterministicText='Payment succeeded: '+observed.id+' (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.';
assert.equal(deterministicText,rec.terminal.text);
const source={archive:input,archiveSha256:sha(archiveBytes),historicalSource:archive.provenance.sourceCommit,
 historicalPaymentCreationRequests:1,historicalMatchingPaymentIntents:1,historicalAdmittedRecoveries:1,historicalCommittedMessages:t.finalAssistantCount,
 operationId:archive.operationId,conversationId:t.conversationId,finalEntryId:t.finalEntryId,
 newPaymentCreationRequests:0, newProviderReads:0, newPiAdmissions:0, newPiMessages:0,
 note:'Archived actual hosted Pi result consumed verbatim; comparator derives the same text from the archived read-only tool result. No new Pi run or payment.'};
const out=path.resolve(process.argv[2]??path.join(root,'.evidence/recipient-delivery'));
assert(!fs.existsSync(out),'Output exists; preserve existing evidence');fs.mkdirSync(out,{recursive:true,mode:0o700});
const env={PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C.UTF-8',TZ:'UTC'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const kids=new Set();
function start(file,args){const p=spawn(process.execPath,[path.join(here,file),...args],{env,stdio:['ignore','pipe','pipe']});kids.add(p);let stdout='',stderr='';p.stdout.on('data',c=>stdout+=c);p.stderr.on('data',c=>stderr+=c);const done=new Promise((resolve,reject)=>{p.once('error',reject);p.once('exit',(code,signal)=>{kids.delete(p);resolve({code,signal,stdout,stderr,pid:p.pid});});});return {p,done,get stdout(){return stdout;}};}
async function until(fn,label){const end=Date.now()+10000;while(Date.now()<end){const v=fn();if(v)return v;await sleep(10);}throw Error('Timeout: '+label);}
const write=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const cases=[];
try{
for(const protocol of ['raw','dedup'])for(const controller of ['pi-result-retry','deterministic-reconcile'])for(const fault of ['normal','lost-ack','race','before-accept','crash','lookup-fails','race-before-accept']){
 const id=protocol+'--'+controller+'--'+fault;const dir=path.join(out,id);fs.mkdirSync(dir);
 const msg={messageId:'message-'+sha(JSON.stringify([archive.operationId,t.conversationId,t.finalEntryId,'lab-recipient'])),text:controller==='pi-result-retry'?rec.terminal.text:deterministicText};
 write(path.join(dir,'message.json'),msg);
 const receiverFile=path.join(dir,'recipient.jsonl');const receiver=start('recipient.mjs',[receiverFile,protocol,fault]);
 const port=await until(()=>/^\d+\n/.test(receiver.stdout)&&receiver.stdout.trim(),'receiver ready');
 const endpoint='http://127.0.0.1:'+port;
 const causality=[];const note=(event,details={})=>causality.push({seq:causality.length+1,event,...details});
 const a=start('sender.mjs',[path.join(dir,'sender-a.jsonl'),endpoint,'send',path.join(dir,'message.json'),'a']);
 note('sender-a-started',{pid:a.p.pid});let first,second;
 const spawnSecond=()=>{const b=start('sender.mjs',[path.join(dir,'sender-b.jsonl'),endpoint,controller==='pi-result-retry'?'retry':'reconcile',path.join(dir,'message.json'),'b']);note('sender-b-started',{pid:b.p.pid});return b;};
 const held=['race','crash','race-before-accept'].includes(fault);
 if(held){
   const marker=fault==='race-before-accept'?'held-before-accept':'held-after-accept';
   const e=await until(()=>lines(receiverFile).find(x=>x.event===marker),'held receipt boundary');
   assert.equal(a.p.exitCode,null);note('first-request-held',{recipientSequence:e.seq,attempt:e.attempt});
   if(fault==='crash'){assert(a.p.kill('SIGKILL'));first=await a.done;assert.equal(first.signal,'SIGKILL');note('sender-a-killed',{signal:first.signal});}
   const b=spawnSecond();second=await b.done;assert.equal(second.code,0);
   const before=lines(receiverFile);assert(!before.some(x=>x.event==='released'));
   note('sender-b-completed-before-release',{recipientSequence:before.at(-1).seq,firstStillRunning:fault==='crash'?false:a.p.exitCode===null});
   if(fault!=='crash')assert.equal(a.p.exitCode,null);
   const release=await fetch(endpoint+'/release',{method:'POST',signal:AbortSignal.timeout(3000)});assert.equal(release.status,200);
   note('release-acknowledged');
   if(!first)first=await a.done;
 }else{
   first=await a.done;assert.equal(first.code,0);
   if(fault!=='normal'){const b=spawnSecond();second=await b.done;assert.equal(second.code,0);}
 }
 assert(first.code===0||first.signal==='SIGKILL');
 receiver.p.kill('SIGTERM');const receiverExit=await receiver.done;assert.equal(receiverExit.code,0);
 const receiverLog=lines(receiverFile);const senderA=lines(path.join(dir,'sender-a.jsonl'));const senderB=second?lines(path.join(dir,'sender-b.jsonl')):[];
 const senderLog=[...senderA,...senderB];
 const acceptances=receiverLog.filter(x=>x.event==='accepted');
 const attempted=senderLog.filter(x=>x.event==='outbound-attempt').length;
 const received=receiverLog.filter(x=>x.event==='received').length;
 assert.equal(attempted,received);assert(acceptances.every(x=>x.messageId===msg.messageId&&x.text===msg.text));
 assert(!receiverLog.some(x=>x.event==='server-error'));
 if(fault==='crash')assert(!senderA.some(x=>x.event.startsWith('confirmed')));
 const expected=protocol==='raw' && (fault==='race-before-accept'||(controller==='pi-result-retry'&&['lost-ack','race','crash','lookup-fails'].includes(fault)))?2:1;
 assert.equal(acceptances.length,expected,id);
 const confirmed=senderLog.filter(x=>x.event.startsWith('confirmed-')).length;
 if(fault==='lookup-fails'&&controller==='deterministic-reconcile')assert.equal(confirmed,0);
 else assert(confirmed>=1);
 const result={id,protocol,controller,fault,source,attempted,received,accepted:acceptances.length,duplicateDeliveries:acceptances.length-1,
 deduplicatedRequests:receiverLog.filter(x=>x.event==='deduplicated').length,localConfirmations:confirmed,
 unknownReports:senderLog.filter(x=>x.event==='unknown-held').length,firstExit:first,secondExit:second??null,receiverExit,causality};
 write(path.join(dir,'result.json'),result);cases.push(result);
 console.log(id,JSON.stringify({attempted,accepted:result.accepted,duplicates:result.duplicateDeliveries,confirmed}));
}
const summary={schemaVersion:1,source,execution:{node:process.version,platform:process.platform,revision:git('rev-parse','HEAD'),sourceHashes:Object.fromEntries(['recipient.mjs','sender.mjs','run.mjs'].map(p=>[p,sha(fs.readFileSync(path.join(here,p)))]))},cases:cases.map(({source,firstExit,secondExit,receiverExit,causality,...x})=>x)};
write(path.join(out,'summary.json'),summary);
console.log('RECIPIENT_DELIVERY_MATRIX_PASSED',cases.length);
}finally{for(const p of kids)p.kill('SIGKILL');}
