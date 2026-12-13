import test from "node:test";
import assert from "node:assert/strict";
import {ACTIVE_VAULT as release} from "../src/vaultRelease.js";
import handler,{publicActivity} from "../api/proof-activity.js";
import {ANNOUNCED,FINALIZED,RECLAIMED} from "../src/launch.js";
import {CPMM} from "../src/launchverify.js";
import {liquidityState,verificationRows} from "../src/presaleVerification.js";

const cluster="mainnet-beta", address="A".repeat(44), prover="B".repeat(43),payee="C".repeat(43),
  market=release.market, sig="D".repeat(86), paid="950000000";
function fixture(change=()=>{}){
  const v={address,market,kind:"sol",submissions:1,state:"closed",award_index:0,winner:payee,
    statement:{cluster,title:"Claim\u202e tested",source:"private fixture"},
    events:[{name:"Release",paid,sig}],closed:{how:"released",paid,sig},
    submission_list:[{index:0,prover,payee,time:8,status:"paid"}]};
  const f={state:"accepted",program:address,prover,id:"a".repeat(64),statement_hash:"b".repeat(64),created:9,title:"Free"};
  const program={cluster,address,free_count:1,free_proofs:[f,{...f,id:"c".repeat(64),state:"pending"}]};
  const response={bounties:{bounties:[{...v}]},["bounties/"+address]:v,
    ["programs?cluster="+cluster]:{cluster,programs:[program]},["programs/"+address+"?cluster="+cluster]:{program}};
  change(v,program);
  return key=>response[key];
}
test("only public records and matched release amounts survive",async()=>{
  const result=await publicActivity(fixture());
  assert.equal(result.partial,false);
  assert.equal(result.items[0].program,address);
  assert.deepEqual(result.items.map(i=>i.kind),["free","vault"]);
  assert.deepEqual(result.items[1].payout,{to:payee,lamports:paid,signature:sig});
  assert.equal(result.items[1].title,"Claim  tested");
  assert.doesNotMatch(JSON.stringify(result),/private fixture|pending/);
});
test("flag incomplete data and never credit a mismatched payout",async()=>{
  for(const change of [v=>v.market=address,v=>v.winner=prover,v=>v.events[0].paid="1000000000",
    v=>v.events[0].sig=prover,v=>v.closed.how="refunded",v=>v.award_index=1,v=>v.statement.cluster="devnet"]){
    const x=await publicActivity(fixture(change));
    assert(x.partial);assert(!x.items.some(i=>i.payout));assert.equal(x.items[0].kind,"free");
  }
  await assert.rejects(()=>publicActivity(()=>{throw Error()}));
});
test("reject foreign origins, writes and wallet parameters before any fetch",async()=>{
  for(const [req,code] of [[{headers:{origin:"https://other.invalid"}},403],[{method:"POST"},400],[{query:{wallet:prover}},400]]){
    await handler({headers:{},method:"GET",...req},{setHeader(){},status(n){assert.equal(n,code);return this},end(){}});
  }
});
test("display the observed launch state separately from terms and proof scope",()=>{
  const l={state:ANNOUNCED,venue:CPMM,terms:{lpLock:0},raw:{lpDone:false}};
  assert.equal(liquidityState(l)[1],"Lock at launch");
  l.state=FINALIZED;assert.equal(liquidityState(l)[1],"Lock pending");
  l.raw.lpDone=true;assert.equal(liquidityState(l)[1],"Lock recorded");
  l.state=RECLAIMED;assert.equal(liquidityState(l)[1],"Reclaimed");
  const r={l,mint:{freezeAuthority:null},facts:{match:true,frozen:false}};
  assert.equal(verificationRows(r,true).at(-1)[2],"Unconfirmed");
  r.facts.frozen=true;
  const rows=verificationRows(r,true);
  assert.equal(rows[1][2],"Unknown");assert.equal(rows[2][2],"Revoked");
  assert.equal(rows.at(-1)[2],"Source proofs");
});
