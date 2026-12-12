// Input is emitted by the local LiteSVM CPI test in this same run.
// Exercise both the signer and API decoders on the same instruction trace.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boundSubmits,eventsOf,instructionsOf } from "../server/chain.mjs";

const path=new URL("./target/instant-cpi.json",import.meta.url);
const {market,bounty,expiry,proxy,expected,tx}=JSON.parse(readFileSync(path,"utf8"));
const {list,keys}=instructionsOf(tx);
assert.equal(tx.meta.err,null);
assert.equal(tx.meta.logMessages?.length || 0,0);
assert(Number.isSafeInteger(expiry) && expiry>0);
assert.deepEqual(expected.map(s=>s.index),[0,1,2]);
assert(expected.every(s=>s.expiry===expiry && s.bounty===bounty && s.blockTime===tx.blockTime));
const invoked=list.filter(i=>i.program===market && i.data[0]===3);
assert.deepEqual(invoked.map(i=>i.inner),[false,true,false]);
assert(invoked.every(i=>i.data.length===45 && i.keys[1]===bounty));
const inner=invoked[1], wrapper=tx.transaction.message.instructions[inner.top];
assert.equal(keys[wrapper.programIdIndex],proxy);
assert.equal(inner.keys[0],expected[1].prover);
const required=tx.transaction.message.header.numRequiredSignatures;
assert(keys.indexOf(inner.keys[0])>=required,"CPI prover should not be a top-level signer");

function index(trace) {
  return eventsOf(trace,trace.transaction.signatures[0],{market,treasury:""})
    .filter(e=>e.name==="Submit")
    .map(e=>({bounty:e.accounts.bounty,payee:e.accounts.payee,prover:e.accounts.prover,
      commitment:e.commitment,index:e.index,expiry:e.expectedExpiry,blockTime:e.time}));
}
for (const logs of [null,[],["Log truncated"]]) {
  const value={...tx,meta:{...tx.meta,logMessages:logs}};
  assert.deepEqual(boundSubmits(value,market),expected);
  assert.deepEqual(index(value),expected);
}
// A trace left by a transaction that rolled back must never enter either queue.
const failed={...tx,meta:{...tx.meta,err:{InstructionError:[inner.top,{Custom:1}]}}};
assert.deepEqual(boundSubmits(failed,market),[]);
assert.deepEqual(index(failed),[]);
console.log("API and signer agree on direct, nested and direct Submit order from the LiteSVM trace without logs.");
