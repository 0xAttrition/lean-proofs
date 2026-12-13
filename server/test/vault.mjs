// Loopback only. The API handles an inert test blob and synthetic transaction
// metadata. No prover, container, external host, signing wallet or validator.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { addr,newWorld,addTx,setAccount,checker,ENV_HASH } from "./world.mjs";
import { encodeBounty,encodeConfig } from "./encode.mjs";
import { boot,api,gz } from "./harness.mjs";
import { tar } from "./tar.mjs";
import { vaultPlan,checkFunding } from "../../scripts/vault-plan.mjs";
import { FIRST } from "../../web/src/firstVault.js";
import * as M from "../../web/src/market.js";
import * as C from "../../checker/common.mjs";
import * as V from "../vault.mjs";

const w=newWorld(), ck=checker("pilot");
const market=addr("market"),config=addr("config"),sponsor=addr("sponsor"),feeVault=addr("fee"),wallet=addr("prover");
const opts={market,config,admin:sponsor,sponsor,checker:ck.key.publicKey,feeVault,envHash:ENV_HASH,
  configRent:1091800,term:2592000,grace:604800,minSol:100000};
const plan=vaultPlan(opts), {p,init,fund,balances}=plan;
assert.equal(init.length,2);
assert.equal(fund.length,3);
assert.equal(balances.winner,950000000n);
assert.equal(balances.fee,50000000n);
assert.equal(fund[0].programId,M.SYSTEM);
assert.equal(fund[1].programId,market);
assert.equal(fund[2].programId,M.SYSTEM);
assert.equal(Buffer.from(fund[0].data).readBigUInt64LE(4),4120320n);
assert.equal(Buffer.from(fund[2].data).readBigUInt64LE(4),1000000000n);
for(const patch of [{checker:feeVault},{sponsor:feeVault},{envHash:""},{configRent:0},{term:0},{grace:86400}])
  assert.throws(()=>vaultPlan({...opts,...patch}));
assert.throws(()=>V.admission(market,config,[{name:FIRST.environment,env_hash:ENV_HASH,digest:"sha256:"+ENV_HASH}],"wrong"));
const cf={...opts,delay:172800,leanMint:FIRST.leanMint,canonBase:p.base,canonBump:p.baseBump};
const acct=(extra={})=>({owner:market,data:encodeConfig({...cf,...extra}),lamports:opts.configRent});
assert.deepEqual(await checkFunding(plan,async()=>[acct(),null,null]),fund);
for(const patch of [{checker:wallet},{delay:60},{feeVault:wallet},{term:604800}])
  await assert.rejects(checkFunding(plan,async()=>[acct(patch),null,null]));
const ts=Math.floor(Date.now()/1000)-120, expiry=ts+opts.term;
setAccount(w,config,acct());
const post=addTx(w,{ixs:fund,payer:sponsor,time:ts});
const bound={...p,base:balances.refundableBase,sponsor,feeVault,expiry,submissions:1,grace:opts.grace,delay:0};
setAccount(w,p.address,{owner:market,lamports:balances.reward+balances.refundableBase,data:encodeBounty(bound)});
await assert.rejects(checkFunding(plan,async()=>[acct(),w.accounts.get(p.address),null]));
const blob=tar([{path:"Solution.lean",data:"-- inert test fixture"}]);
const sha=C.hex(C.sha256(blob)), commitment=C.commitment(p.address,wallet,sha);
const ix=M.submit({market,bounty:p.address,payee:wallet,prover:wallet,commitment,expectedIndex:0,expectedExpiry:expiry});
assert.equal(ix.data.length,45);
assert.equal(M.decodeIx(ix.data,ix.keys.map(k=>k.pubkey)).expectedIndex,0);
for(const [expectedIndex,expectedExpiry] of [[1,undefined],[undefined,expiry],[0,0],[-1,expiry],[0xffffffff,expiry],[1.1,expiry]])
  assert.throws(()=>M.submit({market,bounty:p.address,payee:wallet,prover:wallet,commitment,expectedIndex,expectedExpiry}));
const sig=addTx(w,{ixs:[ix],payer:wallet,time:ts+10,logs:[]});
const last=w.txs.at(-1), row={signature:sig,slot:last.tx.slot};
const expected=last.tx;
for(const bad of [null,{...expected,blockTime:null},{...expected,slot:0},{...expected,meta:{err:null}}])
  assert.throws(()=>V.requireTransaction(row,bad));
V.requireTransaction(row,expected);
const checkRPC=V.finalized({call:(method,[addr,o])=>o.commitment});
for(const method of ["getAccountInfo","getMultipleAccounts","getProgramAccounts","getSignaturesForAddress","getTransaction"])
  assert.equal(checkRPC.call(method,["x",{commitment:"confirmed"}]),"finalized");
assert.throws(()=>checkRPC.call("sendTransaction",[]));

const build=randomBytes(32).toString("hex"), sign=randomBytes(32).toString("hex");
let seconds=1000;
const health=V.workerHealth({...p,post},"1",()=>seconds);
const paused=V.workerHealth({...p,post},undefined,()=>seconds);
for(const controller of [health,paused]) {
  controller.poll("sign",post,ck.key.publicKey);
  assert.equal(controller.available(ck.key.publicKey),false);
  controller.poll("build",post);
}
assert(!paused.available(ck.key.publicKey));
assert.throws(()=>V.workerHealth(p,"1"));
assert.throws(()=>V.workerHealth({...p,post},"yes"));
assert(health.available(ck.key.publicKey));
assert(!health.available(wallet));
seconds+=119;assert(health.available(ck.key.publicKey));
seconds+=1;assert(!health.available(ck.key.publicKey));
health.poll("build",post); assert(!health.available(ck.key.publicKey));
health.poll("sign",post,ck.key.publicKey); assert(health.available(ck.key.publicKey));
health.poll("build",sig); assert(!health.available(ck.key.publicKey));

const env={ LPM_OPEN_SUBMISSIONS:"1", CLUSTER:"mainnet-beta", DEVNET_RPC_URL:"http://127.0.0.1:1", ALLOW_LIST:"open",
  LPM_PROFILE:"offhost-mainnet", LPM_VAULT_POST:post, CHECKER_TOKEN:"", CHECKER_BUILD_TOKEN:build, CHECKER_SIGN_TOKEN:sign };
let h=await boot({env,port:18835,world:{w,market,config}});
try {
  const inspect=async()=> (await api(h,"/api/config")).json;
  const first=await inspect();
  const healthView=await api(h,"/health");
  assert.equal(healthView.status,200);
  assert(!("upstream" in healthView.json));
  for (const route of ["programs", "programs/"+market+"/mints", "treasury", "farms", "farms/positions", "faucet", "rpc"]) {
    for (const method of ["GET","POST"])
      assert.equal((await fetch(h.base+"/api/"+route,{method})).status,404);
  }
  assert.equal(first.instant.bounty,p.address);
  assert.equal(first.instant.submission_enabled,false);
  const pkg=readFileSync(new URL("../../market-challenges/RequireSolvent.tar.gz",import.meta.url));
  const st=await api(h,"/api/statements",gz(pkg));
  assert.equal(st.status,200);
  const signer=C.api(h.base,sign,"sign"),builder=C.api(h.base,build,"build");
  const [pf]=await signer.jobs("sign",1);
  assert.equal(pf.statement_hash,FIRST.statementHash);
  const record=ck.signRec({v:1,kind:"preflight",cluster:env.CLUSTER,statement_hash:FIRST.statementHash,env_hash:ENV_HASH,
    program:FIRST.programId,build_hash:"",result:"ok",flags:["MODEL_LEVEL","NO_SANITY"]});
  const ack=await signer.postResult(pf.id,{record:record.text,signature:record.signature});
  assert(ack.ok);
  assert.equal((await inspect()).instant.submission_enabled,false);
  const paying={post,checker:ck.key.publicKey};
  assert.deepEqual(await builder.jobs("build",1,{post}),[]);
  assert.deepEqual(await signer.jobs("sign",1,{post,checker:wallet}),[]);
  assert.equal((await inspect()).instant.submission_enabled,false);
  assert.deepEqual(await signer.jobs("sign",1,paying),[]);
  assert.equal((await inspect()).instant.submission_enabled,true);
  const view=async()=>(await api(h,"/api/bounties/"+p.address)).json;
  const chain=await view();
  assert.equal(chain.listed,true);
  assert.equal(chain.reward,String(FIRST.gross));
  assert.equal(chain.expiry,expiry);
  assert.equal(chain.delay,0);
  assert.equal(chain.canonical,true);
  const upload="/api/submissions/"+p.address+"/0/archive";
  // A dry signer pauses new work while an existing commitment can still be revealed.
  assert.deepEqual(await signer.jobs("sign",1),[]);
  const holding=await inspect();
  assert(!holding.instant.submission_enabled && holding.instant.reveal_enabled);
  const r=await api(h,upload,gz(blob));
  assert.equal(r.status,200);
  assert(C.verifyReceipt(r.json,first.receipt_key));
  const [j]=await builder.jobs("build",1,{post});
  assert.equal(j.index,0);
  assert.equal(j.archive_sha256,sha);
  assert.equal(j.statement_file,FIRST.archiveSha256);
  assert.deepEqual(await builder.file(j.archive_sha256),blob);
  assert.deepEqual(await builder.file(j.statement_file),pkg);
  assert.equal((await signer.jobs("sign",1)).length,0);
  await builder.postExport(j.id,{exitCode:0,log:Buffer.from("synthetic"),exp:Buffer.from("test only")});
  const [verify]=await signer.jobs("sign",1,paying);
  assert.equal(verify.id,j.id);
  assert.equal(verify.archive_sha256,j.archive_sha256);
  await assert.rejects(builder.file(j.archive_sha256));
  assert.equal((await signer.file(verify.export_sha256)).toString(),"test only");
  const signResult=(patch={})=>ck.signRec({v:1,kind:"check",cluster:env.CLUSTER,market,config,bounty:p.address,index:0,
    payee:wallet,commitment,archive_sha256:sha,statement_hash:FIRST.statementHash,env_hash:ENV_HASH,
    build_hash:"",result:"rejected",prev:ack.hash,...patch});
  const publish=rec=>signer.postResult(j.id,{record:rec.text,signature:rec.signature});
  const goodResult=signResult();
  await assert.rejects(publish(signResult({env_hash:sha})));
  await assert.rejects(publish(signResult({build_hash:sha})));
  assert((await publish(goodResult)).ok);
  assert((await inspect()).instant.submission_enabled);
  // Preserve the public receipt and signed record across a clean API restart.
  const previous=h, exit=once(previous.child,"exit");
  previous.stop();
  await exit;
  h=await boot({env,port:18836,world:{w,market,config},dataDir:previous.data});
  const freshSigner=C.api(h.base,sign,"sign"),freshBuilder=C.api(h.base,build,"build");
  assert.equal((await inspect()).instant.submission_enabled,false);
  assert.equal((await inspect()).receipt_key,first.receipt_key);
  assert.deepEqual((await api(h,upload,gz(blob))).json,r.json);
  assert.deepEqual(await freshSigner.jobs("sign",1,paying),[]);
  assert.deepEqual(await freshBuilder.jobs("build",1,{post}),[]);
  assert.equal((await freshSigner.verdict(goodResult.hash)).record,goodResult.text);
  assert((await inspect()).instant.submission_enabled);
  // A chain clock ahead of the backend must never create a too-early receipt.
  const future=M.submit({market,bounty:p.address,payee:wallet,prover:wallet,commitment,expectedIndex:1,expectedExpiry:expiry});
  addTx(w,{ixs:[future],payer:wallet,time:ts+700,logs:[]});
  setAccount(w,p.address,{owner:market,lamports:balances.reward+balances.refundableBase,
    data:encodeBounty({...bound,submissions:2})});
  for(let i=0;i<20 && (await view()).submission_list.length!==2;i++) await new Promise(r=>setTimeout(r,125));
  assert.equal((await api(h,upload.replace("/0/","/1/"),gz(blob))).status,503);
  assert.deepEqual(await freshBuilder.jobs("build",1,{post}),[]);
  // A second Post on the same address must never inherit submission history.
  addTx(w,{ixs:fund,payer:sponsor,time:ts+900});
  for (let i=0;i<15 && (await inspect()).instant.submission_enabled;i++)
    await new Promise(r=>setTimeout(r,150));
  assert.equal((await inspect()).instant.submission_enabled,false);
  assert.equal((await view()).listed,false);
  assert.equal((await api(h,upload,gz(blob))).status,409);
  assert.equal(w.sent.length,0);
  console.log("Verified unsigned 1 SOL plan, finalized indexing, pinned Post, preflight, receipt, separate roles and refusal of a second posting");
} finally { h.stop(); }
