import assert from "node:assert/strict";
import test from "node:test";
import {ed25519} from "@noble/curves/ed25519";
import {Keypair,SystemProgram,VersionedTransaction} from "@solana/web3.js";
import {prepareLaunch} from "../src/launchWallet.js";
import {inspectV1,V1_LOADED_BYTES} from "../src/launchWire.js";

const payer=Keypair.generate(), other=Keypair.generate(), blockhash=String(Keypair.generate().publicKey);
const feature={supportedTransactionVersions:[1,0,"legacy"]};
function setup(two=false) {
  const events=[];
  const instructions=[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:other.publicKey,lamports:1})];
  if(two)instructions.push(SystemProgram.transfer({fromPubkey:other.publicKey,toPubkey:payer.publicKey,lamports:1}));
  const request={payer:payer.publicKey,feature,instructions,extra:two?[other]:[],current:()=>true,
    connection:{getLatestBlockhash:async()=>({blockhash}),simulateTransaction:async(packet,options)=>{
      events.push("simulate");
      assert.deepEqual(options,{sigVerify:false,commitment:"confirmed"});
      assert(packet.serialize().length>64);
      return {value:{err:null}};
    }},
    sign:async bytes=>{
      events.push("wallet");
      if(bytes[0]===129){
        const a=inspectV1(bytes);
        assert(a.signatures.every(s=>!s.some(Boolean)));
        assert.equal(a.computeUnitLimit,1400000);
        assert.equal(a.loadedAccountsDataSizeLimit,V1_LOADED_BYTES);
        bytes.set(ed25519.sign(a.message,payer.secretKey.subarray(0,32)),a.message.length);
        return bytes;
      }
      const tx=VersionedTransaction.deserialize(bytes);
      assert(tx.signatures.every(s=>!s.some(Boolean)));
      tx.sign([payer]);
      return tx.serialize();
    }};
  return {request,events};
}

for(const two of [false,true]) for(const version of [1,0,"legacy"]) {
  test("simulate, wallet first, verify all signatures for "+version+" with "+(two?2:1)+" signer(s)",async()=>{
    const {request,events}=setup(two);
    if(version==="legacy")request.feature={supportedTransactionVersions:["legacy"]};
    request.preferV0=version===0;
    const wire=await prepareLaunch(request);
    const tx=version===1?inspectV1(wire):VersionedTransaction.deserialize(wire);
    if(version!==1)assert.equal(tx.version,version);
    const msg=version===1?tx.message:tx.message.serialize();
    for(const [i,s] of tx.signatures.entries())assert(ed25519.verify(s,msg,[payer,other][i].publicKey.toBytes()));
    assert.deepEqual(events,["simulate","wallet"]);
  });
}

test("a failed simulation never opens the wallet",async()=>{
  const {request,events}=setup();
  request.connection.simulateTransaction=async()=>({value:{err:"AccountNotFound"}});
  await assert.rejects(prepareLaunch(request),/rejected the simulation/);
  assert.deepEqual(events,[]);
});
test("a stale simulation refreshes only the unsigned packet and never retries a declined signature",async()=>{
  const {request,events}=setup();
  const fresh=String(other.publicKey);
  let reads=0;
  request.connection.getLatestBlockhash=async()=>({blockhash:++reads===1?blockhash:fresh});
  request.connection.simulateTransaction=async()=>({value:{err:reads===1?"BlockhashNotFound":null}});
  request.sign=async bytes=>{events.push(inspectV1(bytes).blockhash);throw Error("declined");};
  await assert.rejects(prepareLaunch(request),/declined/);
  assert.equal(reads,2);
  assert.deepEqual(events,[fresh]);
});
test("wallet edits and a changed account prevent co-signing",async()=>{
  for(const preferV0 of [false,true]){
    const {request,events}=setup(true);
    const sign=request.sign;
    await assert.rejects(prepareLaunch({...request,preferV0,sign:async wire=>{
      const bytes=await sign(wire);
      bytes[preferV0?1:inspectV1(bytes).message.length]^=1;
      return bytes;
    }}),/signature/);
    await assert.rejects(prepareLaunch({...request,preferV0,current:()=>!events.includes("wallet")}),/account changed/);
  }
});
