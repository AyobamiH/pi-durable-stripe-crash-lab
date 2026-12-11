import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../..');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const rows=p=>fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function sequence(r){assert.deepEqual(r.map(x=>x.seq),r.map((_,i)=>i+1));}
export function verifyCase(dir, c, source){
 const msg=read(path.join(dir,'message.json')), result=read(path.join(dir,'result.json'));
 assert.deepEqual(result.source,source);
 const a=rows(path.join(dir,'sender-a.jsonl'));
 const b=result.secondExit?rows(path.join(dir,'sender-b.jsonl')):[];
 const receiver=rows(path.join(dir,'recipient.jsonl'));
 for(const x of [a,b,receiver,result.causality])sequence(x);
 assert.equal(receiver[0].event,'listening');assert.equal(receiver.at(-1).event,'shutdown');
 assert.equal(receiver[0].protocol,c.protocol);assert.equal(receiver[0].fault,c.fault);
 assert.notEqual(receiver[0].pid,a[0].pid);
 if(b.length)assert.notEqual(a[0].pid,b[0].pid);
 assert(!receiver.some(e=>e.event==='server-error'||e.event==='identity-conflict'));
 const deliveries=receiver.filter(e=>e.event==='accepted');
 const requests=receiver.filter(e=>e.event==='received');
 const attempts=[...a,...b].filter(e=>e.event==='outbound-attempt');
 assert.equal(attempts.length,requests.length);
 const identity='message-'+crypto.createHash('sha256').update(JSON.stringify([source.operationId,source.conversationId,source.finalEntryId,'lab-recipient'])).digest('hex');
 assert.equal(msg.messageId,identity);
 const archive=read(path.join(root,source.archive));
 assert.equal(msg.text,archive.reconciliation.terminal.text);
 for(const e of [...requests,...deliveries])assert.deepEqual([e.messageId,e.text],[msg.messageId,msg.text]);
 const receipts=new Set(deliveries.map(e=>e.receipt));
 assert.equal(receipts.size,deliveries.length);
 for(const d of deliveries)assert(requests.some(r=>r.attempt===d.attempt&&r.seq<d.seq));
 const confirms=[...a,...b].filter(e=>e.event.startsWith('confirmed-'));
 assert(confirms.every(e=>receipts.has(e.receipt)));
 const duplicateRequests=receiver.filter(e=>e.event==='deduplicated');
 assert(duplicateRequests.every(e=>deliveries.some(d=>d.receipt===e.receipt&&d.seq<e.seq)));
 const expected=c.protocol==='raw'&&(c.fault==='race-before-accept'||(c.controller==='pi-result-retry'&&['lost-ack','race','crash','lookup-fails'].includes(c.fault)))?2:1;
 assert.equal(deliveries.length,expected);
 const actual={attempted:attempts.length,received:requests.length,accepted:deliveries.length,duplicateDeliveries:deliveries.length-1,deduplicatedRequests:duplicateRequests.length,localConfirmations:confirms.length,unknownReports:[...a,...b].filter(e=>e.event==='unknown-held').length};
 for(const [k,v] of Object.entries(actual)){assert.equal(result[k],v);assert.equal(c[k],v);}
 if(['race','race-before-accept','crash'].includes(c.fault)){
   const held=receiver.find(e=>e.event=== (c.fault==='race-before-accept'?'held-before-accept':'held-after-accept'));
   const release=receiver.find(e=>e.event==='released');
   assert(held&&release&&held.seq<release.seq);
   const second=receiver.find(e=>e.seq>held.seq&&['received','lookup'].includes(e.event));
   assert(second&&second.seq<release.seq);
   const barrier=result.causality.find(e=>e.event==='sender-b-completed-before-release');
   assert(barrier.recipientSequence<release.seq&&barrier.recipientSequence>=second.seq);
   if(c.fault==='crash'){
     assert.equal(result.firstExit.signal,'SIGKILL');
     assert(!a.some(e=>e.event.startsWith('confirmed')));
     assert(deliveries.some(d=>d.seq<held.seq));
     assert(result.causality.find(e=>e.event==='sender-a-killed').seq<barrier.seq);
   }else assert.equal(barrier.firstStillRunning,true);
 }
 if(c.fault==='before-accept')assert(receiver.some(e=>e.event==='rejected-before-accept'&&e.seq<deliveries[0].seq));
 if(c.fault==='lost-ack'||c.fault==='lookup-fails')assert(receiver.some(e=>e.event==='ack-lost'&&e.seq>deliveries[0].seq));
 if(c.fault==='lookup-fails'&&c.controller==='deterministic-reconcile'){
   assert.equal(confirms.length,0);assert(b.some(e=>e.event==='unknown-held'));
   assert(receiver.some(e=>e.event==='lookup'&&e.status===503));
 }else assert(confirms.length>=1);
 return actual;
}
export function verify(out){
 const manifestPath=path.join(out,'manifest.json');
 if(fs.existsSync(manifestPath)){
   const manifest=read(manifestPath);
   assert.equal(manifest.baselineCommit,'c6292ae862d08b1f1bea0d4dbe1f8a519328701f');
   const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.relative(out,path.join(dir,e.name))]);
   assert.deepEqual(walk(out).filter(p=>p!=='manifest.json').sort(),Object.keys(manifest.evidenceHashes).sort());
   for(const [p,h] of Object.entries(manifest.evidenceHashes))assert.equal(hash(path.join(out,p)),h,p);
   for(const [p,h] of Object.entries(manifest.sourceHashes))assert.equal(hash(path.join(root,p)),h,p);
 }
 const summary=read(path.join(out,'summary.json'));
 assert.equal(summary.source.archiveSha256,hash(path.join(root,summary.source.archive)));
 assert.equal(summary.source.historicalMatchingPaymentIntents,1);
 assert.equal(summary.source.historicalAdmittedRecoveries,1);
 assert.equal(summary.source.historicalCommittedMessages,1);
 assert.equal(summary.source.newPaymentCreationRequests,0);
 assert.equal(summary.source.newProviderReads,0);
 for(const [p,h] of Object.entries(summary.execution.sourceHashes))assert.equal(hash(path.join(here,p)),h);
 assert.equal(summary.cases.length,28);const names=new Set(summary.cases.map(c=>c.id));assert.equal(names.size,28);
 const totals={cases:0,attempted:0,accepted:0,duplicateDeliveries:0,deduplicatedRequests:0,localConfirmations:0,unconfirmedCases:0};
 for(const protocol of ['raw','dedup'])for(const controller of ['pi-result-retry','deterministic-reconcile'])for(const fault of ['normal','lost-ack','race','before-accept','crash','lookup-fails','race-before-accept']){
   const id=[protocol,controller,fault].join('--');
   const c=summary.cases.find(x=>x.id===id);assert(c);assert.deepEqual([c.protocol,c.controller,c.fault],[protocol,controller,fault]);
   const a=verifyCase(path.join(out,id),c,summary.source);totals.cases++;
   for(const k of ['attempted','accepted','duplicateDeliveries','deduplicatedRequests','localConfirmations'])totals[k]+=a[k];
   if(a.localConfirmations===0)totals.unconfirmedCases++;
 }
 return totals;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(verify(path.resolve(process.argv[2])),null,2));
