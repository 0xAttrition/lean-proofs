// Offline tests only. All proposals, accounts, signatures and RPCs are synthetic.
import assert from "node:assert/strict";
import {test} from "node:test";
import {VersionedTransaction} from "@solana/web3.js";
import {addr,keyOf} from "../../server/test/world.mjs";
import {invariantMessage} from "../src/invariantMessage.js";
import {approveReward,exampleStatement,rewardAmount,rewardIx} from "../src/authorReward.js";
import * as M from "../src/market.js";

const payer=keyOf("reward-payer"), writer=keyOf("proposal-author");
const wallet=payer.publicKey, author=writer.publicKey, amount=10000001n;
function proposal(extra={}) {
  const p={program:addr("reward-program"),author,statement_hash:"b".repeat(64),
    preflight_hash:"c".repeat(64),title:"Check balance conservation",source:"pool.lean",
    impact:"Prevent double credits.",violation:"A payment credited twice.",assumptions:"Exact transfers.",...extra};
  return {...p,signature:M.b58encode(writer.sign(invariantMessage(p)))};
}

function fixture() {
  const events=[];
  const rpc={
    getLatestBlockhash:async()=>({blockhash:addr("reward-slot")}),
    simulateTransaction:async()=>({value:{err:null}}),
    sendRawTransaction:async bytes=>{
      events.push("submit");
      return M.b58encode(VersionedTransaction.deserialize(bytes).signatures[0]);
    }
  };
  const ctx={
    wallet:()=>wallet,canSignTransaction:()=>true,connection:()=>rpc,
    confirm:async(_title,fields)=>{
      events.push("review");
      const info=Object.fromEntries(fields);
      assert.equal(info.Recipient,author);
      assert.equal(info.From,wallet);
      assert.equal(info["Author receives"],"0.010000001 SOL");
      assert.equal(info["Statement SHA-256"],"b".repeat(64));
      return true;
    },
    signTransaction:async bytes=>{
      events.push("sign");
      const tx=VersionedTransaction.deserialize(bytes);
      tx.signatures[0]=payer.sign(tx.message.serialize());
      return tx.serialize();
    }
  };
  const state={current:true,recipient:author};
  const request={wallet,ctx,amount,p:proposal(),current:()=>state.current,
    authenticate:async()=>{events.push("authenticate");return state.recipient;},
    pending:()=>events.push("receipt")};
  return {request,rpc,ctx,events,state};
}

test("SOL parsing is exact, positive and bounded",()=>{
  for(const value of [null,0,"", "0", "0.0000000001", "1e2","-1","1,2","00.01","1.","9007199.254740992"])
    assert.equal(rewardAmount(value),null);
  assert.equal(rewardAmount("0.000000001"),1n);
  assert.equal(rewardAmount(" 0.010000001 "),amount);
  assert.equal(rewardAmount("9007199.254740991"),BigInt(Number.MAX_SAFE_INTEGER));
});

test("only a signed eligible proposal and an exact direct transfer qualify",()=>{
  const p=proposal();
  assert.deepEqual(rewardIx(p,wallet,amount),M.transfer({from:wallet,to:author,lamports:amount}));
  for(const q of [proposal({statement_hash:exampleStatement}),{...p,title:"Replaced title"},
    {...p,author:addr("unrelated")},{...p,signature:"x"}])
    assert.throws(()=>rewardIx(q,wallet,amount));
  for(const payer of [M.SYSTEM,author,"bad"])assert.throws(()=>rewardIx(p,payer,amount));
  for(const n of [1,0n,-1n,BigInt(Number.MAX_SAFE_INTEGER)+1n])assert.throws(()=>rewardIx(p,wallet,n));
});

test("missing transaction capability, rejected review and cancelled review stop early",async()=>{
  const {ctx,request,events}=fixture();
  ctx.canSignTransaction=()=>false;
  await assert.rejects(approveReward(request),/sign mainnet transactions/);
  assert.deepEqual(events,[]);
  for(const choice of [false,null,"yes"]){
    const f=fixture();
    f.ctx.confirm=async()=>choice;
    assert.equal(await approveReward(f.request),null);
    assert.deepEqual(f.events,["authenticate"]);
  }
});

test("a changed wallet, signed proposal, recipient or page cannot authorize a transfer",async()=>{
  for(const change of [
    f=>f.ctx.wallet=()=>addr("different-wallet"),
    f=>f.ctx.canSignTransaction=()=>false,
    f=>Object.assign(f.request.p,proposal({title:"Another legitimate signed title"})),
    f=>f.request.p.title="Altered claim",
    f=>f.state.recipient=addr("different-author"),
    f=>f.state.current=false
  ]){
    const f=fixture();
    f.ctx.confirm=async()=>{change(f);return true;};
    await assert.rejects(approveReward(f.request));
    assert.deepEqual(f.events,f.state.recipient===author?["authenticate"]:["authenticate","authenticate"]);
  }
});

test("a concurrent receipt arriving during signing blocks broadcast",async()=>{
  const {ctx,request,events,state}=fixture(),sign=ctx.signTransaction;
  ctx.signTransaction=async bytes=>{
    const signed=await sign(bytes);
    state.current=false;
    return signed;
  };
  await assert.rejects(approveReward(request));
  assert.deepEqual(events,["authenticate","review","authenticate","sign"]);
});

test("recording a signed receipt precedes broadcast, including on an ambiguous RPC outcome",async()=>{
  for(const outcome of ["success","storage unavailable","lost response"]){
    const {request,rpc,events}=fixture();
    if(outcome==="storage unavailable")request.pending=()=>{throw Error(outcome);};
    if(outcome==="lost response")rpc.sendRawTransaction=async()=>{events.push("submit");throw Error(outcome);};
    const result=approveReward(request);
    if(outcome==="success")assert.equal(M.b58decode(await result).length,64);
    else await assert.rejects(result,new RegExp(outcome));
    const expected=["authenticate","review","authenticate","sign"];
    if(outcome!=="storage unavailable")expected.push("receipt","submit");
    assert.deepEqual(events,expected);
  }
});
