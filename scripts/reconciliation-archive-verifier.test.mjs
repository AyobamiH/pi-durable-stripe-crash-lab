import test from "node:test";
import assert from "node:assert/strict";
import { verifyReadState } from "./verify-reconciliation-fault-race.mjs";

const at = "2026-12-07T22:00:00.000Z", op = "lab-verifier-control", readId = "00000000-0000-4000-8000-000000000001";
const query = { limit:"100", "created[gte]":"1796670000", "created[lte]":"1796680800" };
function failed() {
  return { operationId:op, scenario:"reconciliation-failure", reconciliation:{ readState:{
    operationId:op, fault:"fail", readRequests:1, forwardRequests:0,
    attempts:[{readId,number:1,query,held:false,inflight:false,phase:"failed",enteredAt:at,
      enteredSequence:1,completedAt:at,completedSequence:2,httpStatus:503,error:"Deliberate HTTP 503"}],
    observations:[{sequence:1,at,event:"read_entered",readId,method:"GET",query},
      {sequence:2,at,event:"read_failed",readId,httpStatus:503}]
  } } };
}
function race() {
  const entered = {sequence:1,at,event:"read_entered",readId,method:"GET",query};
  const pending = { readId,number:1,query,held:true,inflight:true,phase:"held",enteredAt:at,enteredSequence:1 };
  const held = {operationId:op,fault:"hold",readRequests:1,forwardRequests:0,attempts:[pending],observations:[entered]};
  const finished = {...pending,inflight:false,phase:"completed",releasedSequence:2,releasedAt:at,
    completedSequence:4,completedAt:at,httpStatus:200,providerRequestId:"req_test",responseApiVersion:null};
  return {operationId:op,scenario:"recovery-race",reconciliation:{
    heldBeforeSecond:structuredClone(held),heldAfterSecond:structuredClone(held),
    release:{operationId:op,readId,released:true,attempt:{...pending,releasedSequence:2}},
    gateway:{reconciliation:{pages:[{request:query,requestId:"req_test",responseApiVersion:null}]}},
    readState:{operationId:op,fault:"hold",readRequests:1,forwardRequests:1,attempts:[finished],
      observations:[entered,{sequence:2,at,event:"read_released",readId},
        {sequence:3,at,event:"provider_read_started",readId,method:"GET",path:"/v1/payment_intents"},
        {sequence:4,at,event:"read_completed",readId}]}
  }};
}
test("retained failed GET proves zero forwarding and complete failure journal",()=>verifyReadState(failed()));
test("held read proof joins pending snapshots, release and actual provider page",()=>verifyReadState(race()));
test("a released or completed read cannot prove overlap",()=>{
  const value=race();value.reconciliation.heldAfterSecond.attempts[0].releasedSequence=2;
  assert.throws(()=>verifyReadState(value),/already released/);
});
test("wrong provider request identity cannot anchor the held read",()=>{
  const value=race();value.reconciliation.readState.attempts[0].providerRequestId="req_other";
  assert.throws(()=>verifyReadState(value),/does not match/);
});
test("forwarding on the injected failure path invalidates the evidence",()=>{
  const value=failed();value.reconciliation.readState.forwardRequests=1;
  assert.throws(()=>verifyReadState(value));
});
test("missing read-journal events cannot be replaced by counters",()=>{
  const value=race();value.reconciliation.readState.observations.splice(2,1);
  assert.throws(()=>verifyReadState(value));
});
