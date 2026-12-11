import fs from 'node:fs';
import assert from 'node:assert/strict';
const [journal, endpoint, mode, messageFile, identity] = process.argv.slice(2);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint));
assert(['send','retry','reconcile'].includes(mode));
const msg=JSON.parse(fs.readFileSync(messageFile,'utf8'));
const fd=fs.openSync(journal,'ax',0o600);let seq=0;
function record(event, details={}){fs.writeSync(fd,JSON.stringify({seq:++seq,event,at:new Date().toISOString(),pid:process.pid,identity,...details})+'\n');fs.fsyncSync(fd);}
function validate(value){assert.equal(value.messageId,msg.messageId);assert.equal(value.text,msg.text);assert(typeof value.receipt==='string');}
record('started',{mode,messageId:msg.messageId});
try{
 if(mode==='reconcile'){
   record('lookup-started');let value;
   try{const r=await fetch(endpoint+'/lookup?id='+msg.messageId,{signal:AbortSignal.timeout(5000)});
     record('lookup-response',{status:r.status});
     if(!r.ok)throw Error('lookup unavailable');
     value=(await r.json()).value;
   }catch(e){record('unknown-held',{reason:String(e)});process.exit(0);}
   if(value){validate(value);record('confirmed-by-read',{receipt:value.receipt});process.exit(0);}
   // Absence alone is NOT exclusion of an in-flight request. The race-before-accept
   // counterexample deliberately exercises this policy against both recipient protocols.
   record('not-found');
 }
 record('outbound-attempt',{messageId:msg.messageId});
 const r=await fetch(endpoint+'/deliver',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(msg),signal:AbortSignal.timeout(5000)});
 record('http-response',{status:r.status});
 if(!r.ok){record('unknown-held',{reason:'HTTP '+r.status});process.exit(0);}
 const {value}=await r.json();validate(value);record('confirmed-by-ack',{receipt:value.receipt});
}catch(e){record('unknown-held',{reason:String(e)});}
finally{fs.closeSync(fd);}
