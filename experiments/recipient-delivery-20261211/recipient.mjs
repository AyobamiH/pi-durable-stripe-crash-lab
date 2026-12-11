import http from 'node:http';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const [journal, protocol, fault] = process.argv.slice(2);
assert(['raw','dedup'].includes(protocol));
assert(['normal','lost-ack','race','before-accept','crash','lookup-fails','race-before-accept'].includes(fault));
const fd=fs.openSync(journal,'ax',0o600);
const events=[]; const accepted=new Map(); let requests=0; let held;
function record(event, details={}) {
  const row={seq:events.length+1,event,at:new Date().toISOString(),...details};
  fs.writeSync(fd,JSON.stringify(row)+'\n'); fs.fsyncSync(fd); events.push(row); return row;
}
function reply(res,status,body){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));}
function accept(msg,attempt){
  const prior=accepted.get(msg.messageId);
  if(prior && prior.text!==msg.text){record('identity-conflict',{attempt,messageId:msg.messageId});return null;}
  if(prior && protocol==='dedup'){record('deduplicated',{attempt,messageId:msg.messageId,receipt:prior.receipt});return prior;}
  const value={...msg,receipt:'receipt-'+attempt};
  record('accepted',{attempt,...value});accepted.set(msg.messageId,value);return value;
}
const server=http.createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,'http://127.0.0.1');
  if(req.method==='GET' && u.pathname==='/lookup'){
    const id=u.searchParams.get('id');const value=accepted.get(id)??null;
    const status=fault==='lookup-fails'?503:200;
    record('lookup',{messageId:id,status,found:!!value});
    return reply(res,status,status===200?{value}:{error:'controlled lookup unavailable'});
  }
  if(req.method==='POST' && u.pathname==='/release'){
    assert(held,'no held request');const h=held;held=null;
    record('released',{attempt:h.attempt});
    const value=h.value??accept(h.msg,h.attempt);
    if(!h.res.destroyed)reply(h.res,200,{value});
    return reply(res,200,{released:true});
  }
  if(req.method!=='POST'||u.pathname!=='/deliver')return reply(res,404,{});
  let raw='';for await(const c of req){raw+=c;if(raw.length>10000)throw Error('too large');}
  const msg=JSON.parse(raw);
  assert(typeof msg.text==='string'&&msg.text.length>0&&/^message-[a-f0-9]{64}$/.test(msg.messageId));
  const attempt=++requests;
  record('received',{attempt,...msg});
  if(attempt===1 && fault==='before-accept'){
    record('rejected-before-accept',{attempt});return reply(res,503,{accepted:false,terminal:true});
  }
  if(attempt===1 && fault==='race-before-accept'){
    held={attempt,msg,res};record('held-before-accept',{attempt});return;
  }
  const value=accept(msg,attempt);
  if(!value)return reply(res,409,{error:'identity conflict'});
  if(attempt===1 && ['lost-ack','lookup-fails'].includes(fault)){
    record('ack-lost',{attempt});return res.destroy();
  }
  if(attempt===1 && ['race','crash'].includes(fault)){
    held={attempt,msg,value,res};record('held-after-accept',{attempt});return;
  }
  record('ack-sent',{attempt,receipt:value.receipt});reply(res,200,{value});
 }catch(e){record('server-error',{error:String(e)});if(!res.headersSent)reply(res,400,{error:String(e)});else res.destroy();}
});
server.listen(0,'127.0.0.1',()=>{record('listening',{pid:process.pid,protocol,fault});console.log(server.address().port);});
process.on('SIGTERM',()=>{record('shutdown');server.closeAllConnections();server.close(()=>{fs.closeSync(fd);process.exit(0);});});
