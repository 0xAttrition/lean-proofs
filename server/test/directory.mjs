import { invariantMessage } from "../../web/src/invariantMessage.js";
// Synthetic ledger, isolated local API. No Lean compilation, real wallets or external network.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { addr,newWorld,addTx,setAccount,checker,ENV_HASH } from "./world.mjs";
import { encodeBounty,encodeConfig } from "./encode.mjs";
import { boot,api,gz } from "./harness.mjs";
import { tar,pkgTar } from "./tar.mjs";
import { FIRST,firstVault } from "../../web/src/firstVault.js";
import * as M from "../../web/src/market.js";
import * as C from "../../checker/common.mjs";
import * as Checks from "../../checker/directory.mjs";
import * as D from "../directory-vault.mjs";
import { signer } from "../chain.mjs";

const w=newWorld(),ck=checker("directory");
const market=addr("public market"),config=addr("cfg"),feeVault=addr("fees");
const key=signer(randomBytes(32)),sponsor=key.publicKey;
const program=addr("example program"),prover=addr("solver"),cluster="mainnet-beta";
const p=firstVault(market,config,ENV_HASH);
const pins={...p,cluster,directory:true,post:M.b58encode(randomBytes(64))};
const ts=Math.floor(Date.now()/1000)-90,term=2592000,grace=604800,expiry=ts+term;
const stake=175000000n;
setAccount(w,config,{owner:market,lamports:1091800,data:encodeConfig({
  checker:ck.key.publicKey,admin:sponsor,feeVault,canonBase:p.base,canonBump:p.baseBump,leanMint:FIRST.leanMint,
  delay:172800,term,grace,minSol:10000000
})});
setAccount(w,program,{owner:"BPFLoader1111111111111111111111111111111111",executable:true,data:Buffer.alloc(80),lamports:9999999});
const build=randomBytes(32).toString("hex"),sign=randomBytes(32).toString("hex");
const env={CLUSTER:cluster,LPM_OPEN_SUBMISSIONS:"1",LPM_PROFILE:"offhost-mainnet",LPM_VAULT_POST:pins.post,
  CHECKER_TOKEN:"",CHECKER_BUILD_TOKEN:build,CHECKER_SIGN_TOKEN:sign,LPM_PUBLIC_BOUNTIES:"1"};
const make=(patch={})=>{
  const bytes=pkgTar({"Bounty.lean":"def Bounty.Target : Prop := ∀ n : Nat, n + 0 = n\n","README.md":"# Test statement\n",
    "bounty.json":JSON.stringify({version:1,env:FIRST.environment,cluster,program,...patch})});
  const hash=C.manifestHash(C.packageFiles(bytes));
  const opts=gz(bytes);
  opts.headers["X-Wallet"]=sponsor;
  opts.headers["X-Signature"]=M.b58encode(key.sign(M.uploadMessage(cluster,hash)));
  return {bytes,opts,hash};
};
const {bytes,opts,hash}=make();
const spec=D.target(pins,{meta:{env:FIRST.environment,cluster,program},statementHash:hash,buildHash:null,packageSha256:M.hex(M.sha256(bytes))});
const bounty=spec.address,world={w,market,config};
let h=await boot({port:18839,env,world});
const request=(path,opts)=>api(h,path,opts);
const lease=async(role,ready=true,free=false)=>{
  const headers={Authorization:"Bearer "+(role==="build"?build:sign)};
  if(free) headers["x-free-proof-version"]="1";
  if(ready) {
    headers["x-directory-version"]="1";
    headers["x-directory-preflight"]="1";
    if(role==="sign") headers["x-directory-checker"]=ck.key.publicKey;
  }
  return (await request("/internal/jobs?role="+role,{headers})).json.jobs;
};
const status=async()=>(await request("/api/config")).json;
const path="/api/bounties/"+bounty;
const poll=async condition=>{
  for(let i=0;i<50;i++){if(await condition())return;await sleep(100);}
  assert.fail("Timed out waiting for synthetic index");
};
try {
  assert.equal((await status()).directory.posting_enabled,false);
  assert.equal((await request("/api/statements",opts)).status,503);
  await lease("build"); await lease("sign");
  assert.equal((await status()).instant.submission_enabled,false);
  assert.equal((await status()).directory.posting_enabled,true);
  assert.equal((await request("/api/statements",gz(bytes))).status,403);
  const bad=make().opts; bad.headers["X-Wallet"]=addr("intruder");
  assert.equal((await request("/api/statements",bad)).status,400);
  for(const patch of [{program:null},{program:config},{cluster:"devnet"},{env:"other"}])
    assert.equal((await request("/api/statements",make(patch).opts)).status,400);
  assert.equal((await request("/api/rpc")).status,404);
  assert.equal((await request(path)).status,404);
  const bom=pkgTar({"Bounty.lean":"def Bounty.Target : Prop := True","README.md":"test",
    "bounty.json":"\uFEFF"+JSON.stringify({version:1,env:FIRST.environment,cluster,program})});
  const ambiguous=gz(bom);
  ambiguous.headers=opts.headers;
  assert.equal((await request("/api/statements",ambiguous)).status,400);
  const opened=await request("/api/statements",opts);
  assert.equal(opened.status,200);
  assert.equal(opened.json.statement_hash,hash);
  assert.equal((await request("/api/statements",opts)).json.job,opened.json.job);
  assert.equal((await request("/api/programs")).json.programs[0].address,program);
  assert.equal((await request("/api/programs/"+program+"?cluster=devnet")).status,400);
  assert.equal((await lease("sign",false)).length,0);
  const [pf]=await lease("sign");
  const controller=C.api(h.base,sign,"sign"),builder=C.api(h.base,build,"build");
  assert.equal(pf.directory.post_signature,null);
  assert.equal(pf.directory.stake,null);
  assert.equal(Checks.validateJob(pf,pins).address,bounty);
  Checks.validatePackage(pf,pins,await controller.file(pf.statement_file));
  const record=ck.signRec({v:1,kind:"preflight",cluster,statement_hash:hash,env_hash:ENV_HASH,
    program,build_hash:"",result:"ok",flags:["MODEL_LEVEL","NO_SANITY"]});
  assert((await controller.postResult(pf.id,{record:record.text,signature:record.signature})).ok);
  assert.equal((await request("/api/statements/"+hash)).json.package_sha256,pf.statement_file);
  // Synthetic records only. Neither RPC nor the kernel runs a submitted solution here.
  const proposal={program,author:sponsor,statement_hash:hash,preflight_hash:record.hash,
    title:"All balances fit",source:"example/core@1234567",
    impact:"Losses could exceed a recorded credit.",violation:"A debit exceeds the available balance.",assumptions:"Assume valid inputs."};
  const postProposal = patch=>request("/api/invariants",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...proposal,...patch})});
  const signed=M.b58encode(key.sign(invariantMessage(proposal)));
  assert.equal((await postProposal({})).status,403);
  assert.equal((await postProposal({signature:signed,title:"Another proposed title"})).status,403);
  assert.equal((await postProposal({signature:signed,author:prover})).status,403);
  assert.equal((await postProposal({signature:signed,impact:"https://invalid.example/"})).status,400);
  assert.equal((await postProposal({signature:signed,reward:1})).status,400);
  assert.equal((await postProposal({signature:signed})).json.state,"proposed");
  assert.equal((await postProposal({signature:signed})).status,200);
  const edited={...proposal,impact:"Prevent a different loss entirely."};
  assert.equal((await postProposal({...edited,signature:M.b58encode(key.sign(invariantMessage(edited)))})).status,409);
  assert.equal((await request("/api/invariants?program="+program)).json.proposals.length,1);
  assert.equal((await request("/api/invariants?program="+prover)).json.proposals.length,0);
  assert.equal((await request("/api/invariants?program="+program+"&program="+program)).status,400);
  assert.equal((await request("/api/invariants?after=1")).status,400);
  const url="/api/proofs/"+hash;
  function unsignedSolution(body) {
    const o=gz(body), a=C.hex(C.sha256(body));
    const message=C.proofMessage(program,hash,a);
    o.headers["X-Wallet"]=sponsor;
    o.headers["X-Signature"]=M.b58encode(key.sign(message));
    return {opts:o,a,id:C.hex(C.sha256(Buffer.concat([Buffer.from(message),Buffer.from(sponsor)])))};
  }
  const archive=tar([{path:"Solution.lean",data:"-- data only, no execution"}]);
  const upload=unsignedSolution(archive), link="/api/proofs/"+upload.id;
  assert.equal((await status()).directory.free_enabled,false);
  assert.equal((await request(url,upload.opts)).status,503);
  await lease("build",true,true); await lease("sign",true,true);
  assert.equal((await status()).directory.free_enabled,true);
  assert.equal((await request(url,gz(archive))).status,403);
  const swapped=gz(tar([{path:"Solution.lean",data:"-- swapped"}]));
  Object.assign(swapped.headers,upload.opts.headers);
  assert.equal((await request(url,swapped)).status,403);
  const badSolution=unsignedSolution(tar([{path:"not-allowed",data:"test"}]));
  assert.equal((await request(url,badSolution.opts)).status,400);
  const queued=await request(url,upload.opts);
  assert.equal(queued.status,200);
  assert.equal(queued.json.id,upload.id);
  assert.equal(queued.json.prover,sponsor);
  assert.equal(queued.json.state,"queued");
  assert.equal((await request(url,upload.opts)).json.id,upload.id);
  assert.equal((await request(link+"/archive")).status,404);
  assert.equal((await request(path)).status,404);
  assert.equal((await lease("build")).length,0);
  const [fj]=await lease("build",true,true);
  assert.equal(fj.type,"proof");
  assert.equal(fj.proof.prover,sponsor);
  assert.equal(fj.proof.preflight_hash,record.hash);
  assert.equal(fj.bounty,null);
  assert.equal(fj.upload_receipt,null);
  assert.equal(fj.directory.stake,null);
  assert.equal((await request(link)).json.state,"building");
  assert.deepEqual(await builder.file(fj.archive_sha256),archive);
  await builder.postExport(fj.id,{exitCode:0,log:Buffer.from("no real log"),exp:Buffer.from("mock export")});
  assert.equal((await request(link)).json.state,"checking");
  assert.equal((await lease("sign")).length,0);
  const [signJob]=await lease("sign",true,true);
  assert.equal(signJob.id,fj.id);
  const signedRecord={v:1,kind:"proof",cluster,market,config,program,prover:sponsor,statement_hash:hash,
    env_hash:ENV_HASH,build_hash:"",preflight_hash:record.hash,archive_sha256:upload.a,
    result:"accepted",reason:"",tools:{},export_sha256:signJob.export_sha256,log_sha256:signJob.log_sha256,
    started:ts,finished:ts+1,checker_commit:"test"};
  const signedProof=ck.signRec(signedRecord);
  const submitVerdict=async(body)=>controller.postResult(fj.id,body);
  for(const patch of [{kind:"check"},{prover},{program:config},{archive_sha256:hash},{preflight_hash:hash},{export_sha256:hash},{bounty}]) {
    await assert.rejects(()=>submitVerdict({record:{...JSON.parse(signedProof.text),...patch},signature:signedProof.signature}));
  }
  assert((await submitVerdict({record:signedProof.text,signature:signedProof.signature})).ok);
  const found=(await request(link)).json;
  assert.equal(found.state,"accepted");
  assert.equal((await request("/api/invariants?statement="+hash)).json.proposals[0].state,"solved");
  assert.equal(found.verdict.hash,signedProof.hash);
  assert.equal((await request(link+"/archive")).status,200);
  assert.equal((await request("/api/bounties")).json.bounties.length,0);
  const d=(await request("/api/programs/"+program)).json.program;
  assert.equal(d.free_count,1);
  assert.equal(d.free_proofs[0].id,upload.id);
  assert.equal(d.counts.bytecode,0);
  const list=(await request("/api/programs")).json.programs[0];
  assert.equal(list.free_count,1);
  assert(!list.free_proofs);
  const ixs=M.postCanonical({...spec,sponsor}).ixs;
  ixs.push(M.transfer({from:sponsor,to:bounty,lamports:stake}));
  const post=addTx(w,{ixs,payer:sponsor,time:ts});
  const {tx}=w.txs.at(-1);
  tx.transaction.message.header={numRequiredSignatures:1};
  assert.equal(D.funding(tx,spec,sponsor),String(stake));
  assert.equal(D.funding(tx,spec,prover),null);
  const guarded=structuredClone(tx);
  const message=guarded.transaction.message;
  const guard={programIdIndex:message.accountKeys.push(M.LIGHTHOUSE)-1,accounts:[0],
    data:M.b58encode(Buffer.from("060403009e18700f000000000403000001000000000000000000","hex"))};
  message.instructions.push(guard);
  assert.equal(D.funding(guarded,spec,sponsor),String(stake));
  guard.data=M.b58encode(Buffer.from([0,0,0,0]));
  assert.equal(D.funding(guarded,spec,sponsor),null);
  for(const amount of [1n,99999999n]){
    const copy=structuredClone(tx);
    copy.transaction.message.instructions.at(-1).data=M.b58encode(M.transfer({from:sponsor,to:bounty,lamports:amount}).data);
    assert.equal(D.funding(copy,spec,sponsor),null);
  }
  const blob=tar([{path:"Solution.lean",data:"-- inert test fixture"}]);
  const digest=C.hex(C.sha256(blob)),commitment=C.commitment(bounty,prover,digest);
  addTx(w,{ixs:[M.submit({market,bounty,payee:prover,prover,commitment,expectedIndex:0,expectedExpiry:expiry})],payer:prover,time:ts+2});
  const account={...spec,base:M.BOUNTY_RENT,sponsor,feeVault,expiry,submissions:1,grace,delay:0};
  setAccount(w,bounty,{owner:market,data:encodeBounty(account),lamports:stake+BigInt(M.BOUNTY_RENT)});
  await poll(async()=>(await request(path)).json?.listed);
  const row=(await request(path)).json;
  assert.equal(row.directory.post_signature,post);
  assert.equal(row.directory.stake,String(stake));
  assert.equal(row.submission_enabled,true);
  assert.equal(row.statement.subject,"model");
  assert.equal(row.delay,0);
  assert.equal((await request(url,unsignedSolution(blob).opts)).status,409);
  assert.equal(row.program_id,program);
  assert.equal((await request("/api/bounties?program="+program)).json.bounties.length,1);
  const receipt=await request("/api/submissions/"+bounty+"/0/archive",gz(blob));
  assert.equal(receipt.status,200);
  assert(C.verifyReceipt(receipt.json,(await status()).receipt_key));
  assert.equal((await lease("build",false)).length,0);
  const [task]=await lease("build");
  assert.equal(Checks.validateJob(task,pins).post,post);
  Checks.validatePackage(task,pins,await builder.file(task.statement_file));
  assert(Checks.signedUpload(task.statement_auth,hash,sponsor));
  await builder.postExport(task.id,{exitCode:0,log:Buffer.from("inert"),exp:Buffer.from("synthetic")});
  const [verify]=await lease("sign");
  assert.deepEqual(verify.directory,task.directory);
  const verdict=ck.signRec({v:1,kind:"check",cluster,market,config,bounty,index:0,payee:prover,commitment,
    archive_sha256:digest,statement_hash:hash,env_hash:ENV_HASH,build_hash:"",result:"accepted"});
  assert((await controller.postResult(verify.id,{record:verdict.text,signature:verdict.signature})).ok);
  const evidence=(await request("/api/programs/"+program)).json.program;
  assert.equal(evidence.properties[0].subject,"model");
  assert.equal(evidence.counts.bytecode,0);
  assert.equal(evidence.free_count,0);
  assert.equal(evidence.free_total,1);
  const exit=once(h.child,"exit"); h.stop(); await exit;
  h=await boot({env,port:18840,world,dataDir:h.data});
  await lease("build"); await lease("sign");
  await poll(async()=>(await request(path)).json?.listed);
  assert.equal((await request(path)).json.verdicts[0].hash,verdict.hash);
  assert.equal((await request(link)).json.verdict.hash,signedProof.hash);
  assert.equal((await request("/api/invariants")).json.proposals[0].signature,signed);
  const again=addTx(w,{ixs,payer:sponsor,time:ts+20});
  assert.notEqual(post,again);
  await poll(async()=>(await request(path)).status===409);
  assert.equal((await request("/api/programs/"+program)).json.program.properties[0].record,verdict.hash);
  console.log("Public Directory sponsor, finalized funding, job isolation, signed receipt, independent record, restart and replay checks passed");
} finally { h.stop(); }
