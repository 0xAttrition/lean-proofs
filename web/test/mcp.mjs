import assert from "node:assert/strict";
import { VersionedTransaction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import handler from "../api/mcp.js";
import previewHandler from "../api/presales.js";
import { tools as hostedTools } from "../src/hostedLaunch.js";
import { launchTools } from "../src/mcp.js";
import { v5SourceFor } from "../src/launchpage.js";
import { CAP_SOURCE, capBuilds, capBuildMatches, capSourceFor } from "../src/walletCapEvidence.js";
import { scheduledSource, scheduledBuilds, scheduledBuildFor, scheduledSourceFor } from "../src/scheduledEvidence.js";
import { nativeBuilds, nativeSource, nativeBuildFor, nativeSourceFor } from "../src/ammV2Evidence.js";
import { readDraft } from "../src/draft.js";
import * as L from "../src/launch.js";
import * as LM from "../src/launchmint.js";
import { parsePool, describePool } from "../src/creatorMcp.js";
import { encodeV2Fees } from "../src/ammV2Fees.js";
import { hookKeys } from "../src/creatorHook.js";
import * as LV from "../src/launchverify.js";
import * as M from "../src/market.js";
import { newWorld, addr, setAccount, setProgram, tokenAccount, mintData } from "../../server/test/world.mjs";
import { addLaunch } from "../../server/test/launchworld.mjs";

async function post(method, params, extra = {}) {
  const res = { setHeader() {}, status(n) { this.code=n; return this; }, json(v) { this.body=v; }, end() {} };
  await handler({ method:"POST", headers:{"content-type":"application/json"}, body:{jsonrpc:"2.0",id:1,method,params}, ...extra },res);
  return res;
}
assert.equal((await post("initialize")).body.result.serverInfo.name,"lean-launch");
assert.equal((await post("ping",null,{method:"GET"})).code,405);
assert.equal((await post("ping",null,{headers:{origin:"https://invalid.example"}})).code,403);
assert.equal((await post("ping",null,{body:"{"})).code,400);
assert.equal((await post("ping",null,{body:" ".repeat(32769)})).code,413);
assert.equal((await post("",null,{body:{jsonrpc:"2.0",method:"notifications/initialized"}})).code,202);
const list=(await post("tools/list")).body.result.tools;
assert(list.every(t => !t.inputSchema.properties.rpc));
const call=async(name,args={})=>(await post("tools/call",{name,arguments:args})).body.result;
assert((await call("check_programs",{rpc:"https://invalid.example"})).isError);
assert((await call("about",{cluster:"invalid"})).isError);
const replaySchema=list.find(t=>t.name==="replay_proofs").inputSchema;
assert.deepEqual(replaySchema.properties.family.enum,["v5","wallet_caps","scheduled","amm-v2","creator"]);
assert((await call("replay_proofs",{family:"unknown"})).isError);
const hostedReplay=JSON.parse((await call("replay_proofs")).content[0].text);
assert.deepEqual(JSON.parse((await call("replay_proofs",{family:"v5"})).content[0].text),hostedReplay);
assert.equal(hostedReplay.family,"v5");
const {steps}=hostedReplay;
assert.match(steps[0].run[0],/checkout --detach 5728a7aa479b0895e82adfc83d286be288858d75$/);
assert.deepEqual(steps[1].run,["make check-built"]);
assert.equal(steps[1].published.length,3);
steps[1].published.forEach((p,i)=>{assert(steps[2].run[i].includes(p.sha256));assert(steps[2].run[i].includes(p.program));});
assert.deepEqual(steps[3].run,["make proofs"]);
const scope=JSON.parse((await call("proof_status")).content[0].text);
assert.deepEqual(scope.wallet_caps,CAP_SOURCE);
assert.deepEqual(scope.scheduled,scheduledSource);
assert.match(scope.applies_to,/scheduled_evidence/);
assert.equal(scope.scheduled.guide,"https://github.com/Lean-Client/lean-launch/blob/6f8f0a182a1b03d8c583072de223c29ae28e1874/SCHEDULED.md");
assert.match(scope.scheduled.manifest,/build\/SCHEDULED-SHA256SUMS$/);
assert.match(scope.scheduled.assumptions,/parsed Finalize.*stack.*instruction entry.*Equality/);
assert.match(scope.scheduled.limits,/account histories.*compiled.*external.*timely/);
assert.match(scope.applies_to,/wallet_cap_evidence/);
assert.match(scope.wallet_caps.limits,/receipt continuity.*solvency.*compiler/);
assert.match(scope.wallet_caps.assumptions,/LockLp custody/);
assert.match(scope.wallet_caps.status,/settlement.*SOL refunds/);
assert(scope.wallet_caps.statements.includes("trace_lock_once"));
assert.equal(scope.wallet_caps.revision,"3c52029cf1d559b90bc4f4bd186dff4fc678d1c4");
assert.notEqual(scope.wallet_caps.revision,scope.revision);
assert.equal(scope.revision,"5728a7aa479b0895e82adfc83d286be288858d75");
assert.match(scope.status,/Finalize.*LockLp/);
assert.match(scope.assumptions,/Laid.*OwnedKept/);
assert.match(scope.limits,/compiled.*Wallet-cap/i);
assert.match(steps[3].note,/dispatch_verified.*dispatchNF/);
const slot=id=>scope.slots.find(s=>s.id===id);
assert.equal(slot("F4").theorem,scope.dispatcher);
assert.equal(slot("F4").file,"Ix/V5Run.lean");
assert.equal(slot("F2").theorem,null);
assert.match(slot("F8").scope,/sale-wide/);
assert.equal(slot("F8r").file,"Live.lean");
assert.equal(slot("F7").scope,scope.lp);
assert.match(scope.lp,/lpDone = 0.*lpLock ≠ 2/);
assert.match(scope.handover,/lpMode = 0/);
assert.match(scope.custody,/USDC.*LockLp/);
assert.equal(slot("F7").file,"Ix/V5History.lean");
assert(scope.source.endsWith(scope.revision+"/LeanLaunch/Proofs/Ix/V5History.lean"));
for (const page of ["agents.html","src/app.js"]) {
  assert(readFileSync(new URL("../" + page,import.meta.url),"utf8").includes(scope.guide));
}
assert.equal(slot("H1").scope,scope.handover);
assert.match(slot("H1").theorem,/reachable_handover$/);
assert.match(slot("F7").theorem,/reachable_slots$/);
assert.match(scope.combined,/SeparateVaults/);
assert.match(scope.history,/no launches.*latest 744-byte record/);
assert(scope.history_theorems.includes("LeanLaunch.Proofs.Fin.V5.lock_once"));
assert.match(steps[3].note,/lock_once/);
const win={};
new Function("window", readFileSync(new URL("../config.js",import.meta.url),"utf8"))(win);
const mainnet="mainnet-beta";
const hostedMain=LV.pinnedLaunches(win.LPM.launches,mainnet);
const venueNames={1:"lean_amm",2:"raydium",3:"meteora",4:"lean_amm_v2"};
const about=JSON.parse((await call("about")).content[0].text);
assert.deepEqual(about.programs,hostedMain.programs.map(p=>({
  program:p.program,venue:venueNames[p.venue],size:p.size,build_sha256:p.build,wallet_caps:!!p.walletCaps,...(p.scheduled ? {scheduled:true} : {})
})));
assert.deepEqual(steps[1].published.map(p=>p.program),hostedMain.programs.filter(p=>!p.walletCaps && !p.scheduled).map(p=>p.program));
const hostedCaps=hostedMain.programs.filter(p=>p.walletCaps && !p.scheduled);
if (win.LPM.launches[mainnet].capped) assert.equal(hostedCaps.length,3);
for (const p of hostedCaps) assert(capBuildMatches(mainnet,p));
const capQuery={family:"wallet_caps"};
const hostedCapReplay=JSON.parse((await call("replay_proofs",capQuery)).content[0].text);
assert.equal(hostedCapReplay.family,"wallet_caps");
assert.equal(hostedCapReplay.revision,CAP_SOURCE.revision);
assert.deepEqual(hostedCapReplay.steps[1].published,hostedCaps.map(p=>({
  program:p.program,venue:venueNames[p.venue],size:p.size,sha256:p.build
})));
assert.equal(hostedCapReplay.steps[2].run.length,hostedCaps.length);
const scheduledQuery={family:"scheduled"};
const hostedScheduled=JSON.parse((await call("replay_proofs",scheduledQuery)).content[0].text);
const configuredScheduled=hostedMain.programs.filter(p=>p.scheduled && p.venue!==LV.AMM_V2);
assert.deepEqual(hostedScheduled.steps[1].published.map(p=>p.program),configuredScheduled.map(p=>p.program));
for(const p of configuredScheduled) assert(scheduledBuildFor(mainnet,p));
const agentGuide=readFileSync(new URL("../agents.html",import.meta.url),"utf8");
for (const term of ["lean_amm_v2","settlement_dependency","pool_program","launch_program","amm_v2_evidence","amm-v2","position NFT","upgradeable","strand the rent"])
  assert(agentGuide.includes(term));
const creatorReplay = JSON.parse((await call("replay_proofs",{family:"creator"})).content[0].text);
assert.equal(creatorReplay.revision,"d7ed451cd299c338b4d07352cdd3ea0e52c588ae");
assert.deepEqual(creatorReplay.steps[1].published.map(p=>p.program),hostedMain.programs.filter(p=>p.configurableFees).map(p=>p.program));
assert.equal(creatorReplay.steps[1].published.length,2);
assert.equal(creatorReplay.steps.at(-2).run[0],"make -j1 creator-proofs");
const nativeQuery={family:"amm-v2"};
assert.deepEqual(scope["amm-v2"],nativeSource);
const configuredNative=hostedMain.programs.filter(p=>p.venue===LV.AMM_V2 && !p.configurableFees);
const configuredCreators=hostedMain.programs.filter(p=>p.venue===LV.AMM_V2 && p.configurableFees);
assert.equal(hostedMain.programs.length,16);
assert.equal(about.default_venue,"lean_amm_v2");
assert.equal(about.lean_amm.default_wallet_cap_bps,200);
assert.equal(configuredCreators.length,2);
for (const p of configuredCreators) {
  const policy=about.lean_amm.pool_terms.find(t=>t.wallet_caps===!!p.walletCaps);
  assert.equal(policy.launch_program,p.program);
  assert(policy.configurable_fees && policy.custom_tokens);
  assert.equal(nativeSourceFor(mainnet,p,{match:true,frozen:true}),null);
}
for (const p of configuredNative) {
  const facts={match:true,frozen:true};
  assert(nativeBuildFor(mainnet,p));
  assert.equal(nativeSourceFor(mainnet,p,facts),nativeSource);
  assert.equal(nativeSourceFor("devnet",p,facts),null);
  assert.equal(scheduledSourceFor(mainnet,p,facts),null);
  for (const patch of [{match:false},{frozen:false},{authority:addr("admin")},{problem:"missing"}])
    assert.equal(nativeSourceFor(mainnet,p,{...facts,...patch}),null);
  for (const patch of [{venue:1},{walletCaps:!p.walletCaps},{scheduled:false},{build:"0".repeat(64)},{size:p.size+1},{program:addr("wrong")}])
    assert.equal(nativeSourceFor(mainnet,{...p,...patch},facts),null);
}
assert(agentGuide.includes(nativeSource.guide));
assert.equal(configuredNative.length,2);
assert.equal(nativeBuilds.length,2);
assert.equal(nativeSource.revision,"f861cc04a1f964f4ea0cededbb5a560f5305b136");
{
  const result=JSON.parse((await call("replay_proofs",nativeQuery)).content[0].text);
  assert.equal(result.revision,nativeSource.revision);
  assert.match(result.revision,/^[a-f0-9]{40}$/);
  const [checkout,build,compare,amm,proofs,svm]=result.steps;
  assert(checkout.run[0].endsWith("checkout --detach "+result.revision));
  assert.deepEqual(build.run,["make -j1 check-amm-v2-built"]);
  assert.deepEqual(build.published.map(p=>p.program),configuredNative.map(p=>p.program));
  assert.equal(compare.run.length,configuredNative.length);
  for (const p of nativeBuilds) {
    const row=build.published.find(r=>r.program===p.program);
    if (!row) continue;
    assert.equal(row.venue,"lean_amm_v2");
    assert.equal(row.sha256,p.build);
    assert(compare.run.some(cmd=>cmd.includes(p.program) && cmd.includes(p.build) && cmd.includes(p.file)));
  }
  if (configuredNative.length) assert(amm.run[0].includes(LV.NATIVE_AMM));
  assert.deepEqual(proofs.run,["make -j1 scheduled-proofs amm-v2-proofs"]);
  assert.deepEqual(svm.run,["make -j1 amm-v2-test"]);
}
const previewPins=structuredClone(win.LPM.launches);
for (const pin of Object.values(previewPins)) { delete pin.capped; delete pin.scheduled; }
for (const cluster of ["mainnet-beta","devnet"]) {
  const original=LV.pinnedLaunches(previewPins,cluster).programs.filter(p=>!p.walletCaps);
  assert.equal(original.length,3);
  const ok={frozen:true,match:true};
  for (const prog of original) {
    assert.equal(v5SourceFor(cluster,prog,ok)?.revision,scope.revision);
    assert.equal(capSourceFor(cluster,prog,ok),null);
    for (const facts of [null,{}, {...ok,match:false}, {...ok,frozen:false}, {...ok,problem:"unavailable"}]) {
      assert.equal(v5SourceFor(cluster,prog,facts),null);
    }
    assert.equal(v5SourceFor(cluster,{...prog,walletCaps:true},ok),null);
    assert.equal(v5SourceFor(cluster,{...prog,build:"0".repeat(64)},ok),null);
    assert.equal(v5SourceFor(cluster==="devnet"?"mainnet-beta":"devnet",prog,ok),null);
  }
}
const tools=launchTools({pins:previewPins,verify:{"mainnet-beta":["https://fixture.invalid"]},
  fetchFn: async()=>new Response(JSON.stringify({result:{value:[null]}}))});
const plan=await tools.call("plan_presale",{token:{name:"Sample",symbol:"SMP",supply:"1000000000"},min_sol:1,max_sol:2,venue:"lean_amm"});
assert(!plan.isError);
assert.match(JSON.parse(plan.content[0].text).warnings.join(" "), /rent minimum/);
const link=new URL(JSON.parse(plan.content[0].text).review_and_sign_link);
assert.equal(link.origin+link.pathname,"https://leanclient.app/presales/new");
const parse=h=>readDraft(h,"mainnet-beta");
assert.equal(parse(link.hash).tm.name,"Sample");
assert.equal(parse(link.hash).fill,0);
assert.throws(()=>readDraft(link.hash,"devnet"));
assert.throws(()=>parse("#draft=%"));
const raw=JSON.parse(Buffer.from(link.hash.slice(7),"base64url"));
const changed=patch=>parse("#draft="+Buffer.from(JSON.stringify({...raw,...patch})).toString("base64url"));
assert.equal(raw.v,1);
assert.equal(changed({fill:1}).fill,1); // historic stop-at-cap SOL links
assert(!Object.hasOwn(raw,"walletCap"));
assert(!Object.hasOwn(parse(link.hash),"walletCap"));
for (const patch of [{ack:true}, {walletCap:"0.5"}, {wallet_cap_sol:"0.5"}, {walletCap:""}, {walletCap:null},
  {tm:{...raw.tm,made:true}}, {tm:{...raw.tm,walletCap:"0.5"}}, {v:2}, {v:3,walletCap:"1"}])
  assert.throws(()=>changed(patch));
assert.throws(()=>changed({team:"<script>"}));
assert.throws(()=>changed({venue:99}));
assert.throws(()=>changed({team:"z".repeat(44)}));
const sample={token:{name:"Trader's token",symbol:"T",supply:"1000000000"},min_sol:".5",max_sol:2,venue:"lean_amm"};
const rent=Buffer.alloc(17);
rent.writeBigUInt64LE(2575n);
rent.writeDoubleLE(1,8);
const withRent=launchTools({pins:previewPins,verify:{"mainnet-beta":["https://fixture.invalid"]},
  fetchFn: async(_url,opts)=>{
    const keys=JSON.parse(opts.body).params[0];
    const value=keys.map(key=>key.startsWith("SysvarRent") ? {owner:"11111111111111111111111111111111",lamports:1,data:[rent.toString("base64"),"base64"]} : null);
    return new Response(JSON.stringify({result:{value}}));
  }});
const caps=async min_sol=>JSON.parse((await withRent.call("plan_presale",{...sample,min_sol})).content[0].text);
assert.deepEqual((await caps("0.02")).warnings,[]);
assert.match((await caps("0.012")).warnings.join(" "), /treasury/);
const half=await tools.call("plan_presale",sample);
assert.equal(parse(new URL(JSON.parse(half.content[0].text).review_and_sign_link).hash).soft,"0.5");
for (const patch of [{min_sol:"1.2.3"},{team_pct:1.234},{token:{...sample.token,decimals:99999}}])
  assert((await tools.call("plan_presale",{...sample,...patch})).isError);
const readResult = async (server, name, args) => {
  const answer = await server.call(name, args);
  assert.equal(answer.isError, undefined, answer.isError ? answer.content[0]?.text : undefined);
  return JSON.parse(answer.content[0].text);
};
const reject = async (server, name, args, reason = /./) => {
  const answer = await server.call(name, args);
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, reason);
  assert.doesNotMatch(answer.content[0].text, /transaction_base64|do-not-echo|:\/\//);
};
const normal = await readResult(withRent,"plan_presale",{...sample, max_sol:"2.000000039"});
assert.equal(normal.ok,true);
assert.equal(normal.preview_only,false);
assert.equal(normal.wallet_cap_sol,null);
assert.equal(normal.split.token_fee,"0");
assert.deepEqual(normal.split.at_maximum,{
  accepted_sol:"2.000000039",fee_sol:"0.100000001",treasury_sol:"0.05",
  buyback_sol:"0.050000001",pool_offer_sol:"1.900000038",
});
assert.equal(normal.split.rounding_burn_base_units,"0");
const firstCome = await readResult(withRent,"plan_presale",{...sample,stop_at_max:true});
assert.equal(firstCome.preview_only,true);
assert.equal(firstCome.ok,false);
assert.match(firstCome.link_note,/allow early finalization/);
assert.match(firstCome.summary.join(" "),/must wait for the scheduled close/);
const draftOf = p => new URL(p.review_and_sign_link).hash;
const payloadOf = p => JSON.parse(Buffer.from(draftOf(p).slice(7),"base64url"));
assert.equal(payloadOf(firstCome).v,3);
assert.equal(parse(draftOf(firstCome)).fill,1);
assert.equal(parse(draftOf(firstCome)).quote,0);
assert.throws(()=>changed({v:3,quote:0,fill:0}));
assert.throws(()=>changed({v:3,fill:1}));
assert.throws(()=>changed({v:3,quote:2}));
assert.throws(()=>changed({v:2,quote:1,walletCap:"1"}));
assert.throws(()=>changed({v:1,quote:1}));
assert.throws(()=>changed({v:3,quote:1,soft:"1.0000001"}));
assert.throws(()=>changed({v:3,quote:1,soft:"3",hard:"2"}));
assert.throws(()=>changed({v:3,quote:1,hard:"18446744073709.551616"}));
assert.throws(()=>changed({v:3,quote:1,walletCap:"0.999999"}));
assert.throws(()=>changed({v:3,quote:1,walletCap:"2.000001"}));
assert.throws(()=>changed({v:3,quote:1,ack:true}));
const usdcArgs={token:sample.token,venue:"lean_amm",min_usdc:"1",max_usdc:"20.000039"};
const stable=await readResult(withRent,"plan_presale",usdcArgs);
assert.equal(stable.ok,false);
assert.equal(stable.preview_only,true);
assert.match(stable.link_note,/USDC is preview only/);
assert(!Object.hasOwn(stable,"transaction_base64"));
assert(!Object.hasOwn(stable,"wallet_cap_sol"));
assert.equal(stable.wallet_cap_usdc,null);
assert.equal(stable.split.fee_currency,"USDC");
assert.deepEqual(stable.split.at_maximum,{
  accepted_usdc:"20.000039",fee_usdc:"1.000001",treasury_usdc:"0.5",
  buyback_usdc:"0.500001",pool_offer_usdc:"19.000038",
});
assert.equal(payloadOf(stable).v,3);
assert.equal(parse(draftOf(stable)).quote,1);
assert.equal(parse(draftOf(stable)).hard,"20.000039");
assert.equal(parse(draftOf(stable)).fill,0);
const stableFees=await readResult(withRent,"plan_presale",{...usdcArgs,venue:"meteora",wallet:"11111111111111111111111111111111",fees_in_usdc_only:false});
assert.equal(parse(draftOf(stableFees)).qOnly,false);
assert.throws(()=>readDraft(draftOf(stable),"devnet"));
const scheduled = await readResult(withRent,"plan_presale",{...usdcArgs,stop_at_max:true,wallet_cap_usdc:"1.000001"});
assert.equal(scheduled.preview_only,true);
assert.equal(scheduled.wallet_cap_available,false);
assert.equal(parse(draftOf(scheduled)).fill,1);
assert.equal(parse(draftOf(scheduled)).walletCap,"1.000001");
assert.match(scheduled.link_note,/USDC.*Scheduled first-come/);
const equal=await readResult(withRent,"plan_presale",{...sample,min_sol:"2",max_sol:"2"});
assert(equal.ok);
assert.deepEqual(equal.split.at_minimum,equal.split.at_maximum);
const odd=await readResult(withRent,"plan_presale",{...sample,token:{...sample.token,supply:"1000000000.000001"}});
assert.equal(odd.split.rounding_burn_base_units,"1");
assert.equal(odd.split.rounding_burn_tokens,"0.000001");
assert(odd.summary.some(s=>s.includes("burns one base unit")));
assert.equal(odd.split.token_fee,"0");
assert.equal(odd.split.at_minimum.fee_sol,"0.025");
assert.equal(odd.split.at_maximum.pool_offer_sol,"1.9");
const base = s => BigInt(s.split(".")[0])*1000000n+BigInt((s.split(".")[1] || "").padEnd(6,"0"));
assert.equal(base(odd.split.tokens_to_buyers)+base(odd.split.tokens_to_pool)+base(odd.split.rounding_burn_tokens),1000000000000001n);

// A site with only the v5 pins can still preview the requested limit.
// Any attempt to construct the transaction must stop before the first read.
for (const [wallet_cap_sol, expected] of [["0.010000000","0.01"],[".5","0.5"],["0.010000001","0.010000001"],["2","2"]]) {
  const cap = await readResult(withRent,"plan_presale",{...sample,wallet_cap_sol});
  assert.equal(cap.ok,false);
  assert.equal(cap.preview_only,true);
  assert.equal(cap.wallet_cap_available,false);
  assert.equal(cap.wallet_cap_sol,expected);
  assert.match(cap.wallet_cap_reason,/V5 cannot enforce/);
  assert(cap.problems.includes(cap.wallet_cap_reason));
  assert.match(cap.summary.join(" "),/before any refunds/);
  assert(!Object.hasOwn(cap,"transaction_base64"));
  const h = new URL(cap.review_and_sign_link).hash;
  assert.equal(JSON.parse(Buffer.from(h.slice(7),"base64url")).v,2);
  assert.equal(parse(h).walletCap,expected);
}
const largest="18446744073.709551615";
const large=await readResult(withRent,"plan_presale",{...sample,wallet_cap_sol:largest,max_sol:largest});
assert.equal(parse(new URL(large.review_and_sign_link).hash).walletCap,largest);
assert.equal(changed({v:2,walletCap:"0.01",tm:undefined,mint:"11111111111111111111111111111111"}).walletCap,"0.01");
assert.throws(()=>changed({v:2,walletCap:"1",hard:"18446744073.709551616"}));
assert.throws(()=>changed({v:2,walletCap:"1",handover:true}));
assert.throws(()=>changed({v:2,walletCap:"1",tm:{...raw.tm,issued:true}}));
let reads=0;
const blocked=launchTools({pins:previewPins,verify:{"mainnet-beta":["https://fixture.invalid"]},fetchFn:async()=>{reads++;throw Error("do-not-echo");}});
for (const value of [null,0.5,false,{},"","0","-1",".009999999","0.0100000001","2.000000001","1e0","1,2"," 1","1 ","18446744073.709551616"]) {
  await reject(blocked,"plan_presale",{...sample,wallet_cap_sol:value});
  assert.throws(()=>changed({v:2,walletCap:value}));
}
for (const tool of list) {
  assert.equal(tool.inputSchema.additionalProperties,false);
  await reject(blocked,tool.name,{unknown:"do-not-echo"},/Unknown argument/);
}
for (const name of ["plan_presale","build_announce"]) {
  const props = list.find(t => t.name === name).inputSchema.properties;
  assert.equal(props.wallet_cap_sol.type,"string");
  assert.equal(props.token.additionalProperties,false);
  await reject(blocked,name,{...sample,walletCap:"1"},/Unknown argument/);
}
await reject(blocked,"plan_presale",{...sample,token:{...sample.token,wallet_cap_sol:"1"}},/Unknown argument/);
await reject(blocked,"plan_presale",{...sample,anti_sniper:{start_pct:5,minutes:5,wallet_cap_sol:"1"}},/Unknown argument/);
const announce={wallet:"11111111111111111111111111111111",mint:"11111111111111111111111111111111",min_sol:1,max_sol:2,venue:"lean_amm",wallet_cap_sol:"1"};
await reject(blocked,"build_announce",announce,/V5 cannot enforce/);
for (const patch of [{min_usdc:1},{max_usdc:"3.0000001"},{min_sol:1},{wallet_cap_sol:"2"},{fees_in_sol_only:true},
  {wallet_cap_usdc:1},{wallet_cap_usdc:"0.999999"},{wallet_cap_usdc:"20.00004"},{wallet_cap_usdc:"1e0"}])
  await reject(blocked,"plan_presale",{...usdcArgs,...patch});
await reject(blocked,"plan_presale",{min_usdc:"1"},/both min_usdc/);
await reject(blocked,"plan_presale",{min_sol:1},/both min_sol/);
await reject(blocked,"plan_presale",{...sample,fees_in_usdc_only:true},/only with USDC/);
await reject(blocked,"build_announce",{...announce,min_usdc:"1",max_usdc:"2"},/mix SOL and USDC/);
await reject(blocked,"build_announce",{wallet:announce.wallet,mint:announce.mint,venue:"lean_amm",min_usdc:"1",max_usdc:"2"},/USDC is preview/);
const unquoted={wallet:announce.wallet,presale:announce.mint};
for (const patch of [{},{amount_sol:"1",amount_usdc:"1"},{amount_usdc:"1.0000001"},{amount_usdc:1}])
  await reject(blocked,"build_buy",{...unquoted,...patch});
const plainAnnounce = {...announce};
delete plainAnnounce.wallet_cap_sol;
for (const venue of ["raydium","lean_amm","meteora"]) {
  await reject(blocked,"build_announce",{...plainAnnounce,venue,stop_at_max:true},/Scheduled first-come/);
  await reject(blocked,"build_announce",{...announce,venue,stop_at_max:true},/Scheduled first-come/);
}
const originalFetch=globalThis.fetch;
try {
  globalThis.fetch=async()=>{reads++;throw Error("unexpected network request");};
  // On an activated host a valid capped announcement would fetch mint data.
  // The explicit preview-only rejection above must still happen before any read.
  const invalid=LV.capProgram(hostedMain,LV.AMM) ? {...announce,wallet_cap_sol:"2.000000001"} : announce;
  assert((await call("build_announce",invalid)).isError);
  assert((await call("plan_presale",{...sample,walletCap:"1"})).isError);
} finally { globalThis.fetch=originalFetch; }
assert.equal(reads,0);

// Exercise all three release pins even if this checkout has not yet activated them.
// These addresses are synthetic. The published sizes and hashes come from the release.
const venues=["amm","cpmm","damm"];
const releasePins=structuredClone(previewPins);
releasePins[mainnet].capped=Object.fromEntries(venues.map((name,i)=>[
  name,{program:addr("capped release "+name),...capBuilds[i+1]}
]));
const reviewTool=hostedTools.list().find(t=>t.name==="review_fair_launch");
assert(reviewTool && !("rpc" in reviewTool.inputSchema.properties));
for(const bad of [{presale:"mint; run"},{presale:addr("review"),rpc:"do-not-echo"},{presale:addr("review"),cluster:"devnet"},
  {presale:addr("review"),expected_launcher:"<invalid>"},{presale:addr("review"),max_opening_fee_bps:-1},
  {presale:addr("review"),max_opening_fee_bps:12.5},{presale:addr("review"),require_wallet_cap:1}])
  await reject(hostedTools,"review_fair_launch",bad);
const missingReview=await readResult(launchTools({pins:{},verify:{}}),"review_fair_launch",{presale:addr("review")});
assert.equal(missingReview.status,"unknown");
assert.equal(missingReview.replay,null);

const replayTools=pins=>launchTools({pins,verify:{},fetchFn:async()=>{reads++;throw Error("unexpected read");}});
// Separate the published release pins from a verified read of a deployment.
assert.equal(scheduledBuilds.length,6);
assert.equal(new Set(scheduledBuilds.map(row=>row.program)).size,6);
assert.equal(new Set(scheduledBuilds.map(row=>row.build)).size,6);
const schedulePins=structuredClone(releasePins);
const releases=schedulePins[mainnet].scheduled={capped:{}};
for(const row of scheduledBuilds) {
  const {venue,program,size,build,walletCaps}=row;
  (walletCaps?releases.capped:releases)[venues[venue-1]]={program,size,build};
  const pin={program,venue,size,build,scheduled:true,...(walletCaps?{walletCaps:true}:{})};
  const good={frozen:true,match:true,authority:null};
  assert.equal(scheduledSourceFor(mainnet,pin,good),scheduledSource);
  assert.equal(scheduledSourceFor("devnet",pin,good),null);
  for (const patch of [{frozen:false},{match:false},{match:null},{problem:"failed"},{authority:addr("not frozen")}])
    assert.equal(scheduledSourceFor(mainnet,pin,{...good,...patch}),null);
  for (const patch of [{venue:venue%3+1},{walletCaps:!walletCaps},{build:"0".repeat(64)},{scheduled:false},{size:size+1},{program:addr("wrong address")}])
    assert.equal(scheduledSourceFor(mainnet,{...pin,...patch},good),null);
}
const replayScheduled=await readResult(replayTools(schedulePins),"replay_proofs",scheduledQuery);
assert.equal(replayScheduled.family,"scheduled");
assert.equal(replayScheduled.revision,scheduledSource.revision);
const [checkoutScheduled,buildScheduled,compareScheduled,proofScheduled,svmScheduled]=replayScheduled.steps;
assert(checkoutScheduled.run[0].endsWith("checkout --detach "+scheduledSource.revision));
assert.deepEqual(buildScheduled.run,["make -j1 check-scheduled"]);
assert.match(buildScheduled.do,/build\/SCHEDULED-SHA256SUMS/);
assert.equal(buildScheduled.published.length,6);
assert.equal(compareScheduled.run.length,6);
for(const row of scheduledBuilds) {
  const i=buildScheduled.published.findIndex(p=>p.program===row.program);
  assert.deepEqual(buildScheduled.published[i],{program:row.program,venue:venueNames[row.venue],wallet_caps:row.walletCaps,size:row.size,sha256:row.build,file:row.file});
  assert(compareScheduled.run[i].includes("solana program dump "+row.program+" "+row.file+".chain"));
  assert(compareScheduled.run[i].includes("cmp "+row.file+" "+row.file+".chain"));
  assert(compareScheduled.run[i].includes("grep -F "+row.build));
}
assert.deepEqual(proofScheduled.run,["make -j1 scheduled-proofs"]);
assert.deepEqual(svmScheduled.run,["make -j1 scheduled-test"]);
for(const field of ["status","assumptions","limits"])assert(proofScheduled.note.includes(scheduledSource[field]));
for(const cluster of [mainnet,"devnet"]) {
  const missing=await readResult(replayTools(previewPins),"replay_proofs",{...scheduledQuery,cluster});
  assert.deepEqual(missing.steps[1].published,[]);
  assert.deepEqual(missing.steps[2].run,[]);
}
releases.amm.size++;
releases.capped.damm.build="0".repeat(64);
assert.equal((await readResult(replayTools(schedulePins),"replay_proofs",scheduledQuery)).steps[1].published.length,4);
const releaseTools=replayTools(releasePins);
for (const venue of ["raydium", "lean_amm", "meteora"])
  await reject(releaseTools,"build_announce",{...announce,venue,stop_at_max:true},/Scheduled first-come/);
assert.equal(reads,0);
const capReplay=await readResult(releaseTools,"replay_proofs",capQuery);
assert.deepEqual(await readResult(releaseTools,"replay_proofs",{}),hostedReplay);
assert.equal(capReplay.family,"wallet_caps");
assert.equal(capReplay.revision,CAP_SOURCE.revision);
const [checkout,rebuild,compare,proof]=capReplay.steps;
assert(checkout.run[0].endsWith("checkout --detach "+CAP_SOURCE.revision));
assert.match(rebuild.do,/CAPPED-SHA256SUMS/);
assert.deepEqual(rebuild.run,["make check-capped-built"]);
assert.equal(rebuild.published.length,3);
assert.equal(compare.run.length,3);
assert.deepEqual(proof.run,["make capped-proofs"]);
for(const text of [CAP_SOURCE.status,CAP_SOURCE.assumptions,CAP_SOURCE.limits]) assert(proof.note.includes(text));
for (const [i,name] of venues.entries()) {
  const venue=i+1, p=LV.capProgram(LV.pinnedLaunches(releasePins,mainnet),venue);
  const good={frozen:true,match:true};
  assert(capBuildMatches(mainnet,p));
  assert.equal(capSourceFor(mainnet,p,good),CAP_SOURCE);
  assert.equal(v5SourceFor(mainnet,p,good),null);
  assert.equal(capSourceFor("devnet",p,good),null);
  for (const facts of [null,{}, {...good,frozen:false},{...good,match:false},{...good,problem:"unavailable"}])
    assert.equal(capSourceFor(mainnet,p,facts),null);
  for (const patch of [{walletCaps:false},{size:p.size+1},{build:"0".repeat(64)},{venue:venue%3+1}])
    assert.equal(capSourceFor(mainnet,{...p,...patch},good),null);
  assert.deepEqual(rebuild.published[i],{program:p.program,venue:venueNames[venue],size:p.size,sha256:p.build});
  const file="build/lean_launch_"+name+"_capped.so";
  assert(compare.run[i].includes("solana program dump "+p.program+" "+file+".chain"));
  assert(compare.run[i].includes("cmp -n "+p.size+" "+file+" "+file+".chain"));
  assert(compare.run[i].includes("grep -F "+p.build));
  assert(compare.run[i].includes("tail -c +"+(p.size+1)+" "+file+".chain"));
}
const mismatched=structuredClone(releasePins);
mismatched[mainnet].capped.cpmm.size++;
mismatched[mainnet].capped.damm.build="0".repeat(64);
const partial=await readResult(replayTools(mismatched),"replay_proofs",capQuery);
assert.deepEqual(partial.steps[1].published,rebuild.published.slice(0,1));
assert.deepEqual(partial.steps[2].run,compare.run.slice(0,1));
const devnetPins=structuredClone(previewPins);
devnetPins.devnet.capped=releasePins[mainnet].capped;
for (const [server,cluster] of [[blocked,mainnet],[replayTools(devnetPins),"devnet"]]) {
  const local=await readResult(server,"replay_proofs",{...capQuery,cluster});
  assert.deepEqual(local.steps[1].published,[]);
  assert.deepEqual(local.steps[2].run,[]);
  assert.match(local.steps[2].do,/No matching deployments/);
  assert.deepEqual(local.steps[3].run,["make capped-proofs"]);
}
assert.equal(reads,0);

// Fixed offline account snapshots. Every signer is a public address only.
// No transaction is sent.
const world = newWorld(), wallet = addr("mcp buyer"), program = addr("mcp v5");
const coin = 1_000_000_000n, now = 1800000000, clock = Buffer.alloc(40);
clock.writeBigInt64LE(BigInt(now),32);
setAccount(world,LV.CLOCK,{owner:"Sysvar1111111111111111111111111111111111111",data:clock,lamports:1});
setAccount(world,wallet,{owner:"11111111111111111111111111111111",lamports:50n*coin});
function sale(name, extra, amounts = [], owner = program) {
  return addLaunch(world,{program:owner, name, token:{name,symbol:"PRE",decimals:6},
    l:{venue:LV.AMM,poolBps:9500n,announced:now-200,start:now-100,end:now+100,deadline:now+700,
      soft:coin,hard:10n*coin,raised:3n*coin,table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}],...extra},
    receipts:amounts.map(amount=>({contributor:wallet,amount}))});
}
const open = sale("MCP open",{terms:{fill:1}},[coin,2n*coin]);
const done = sale("MCP done",{state:L.FINALIZED,end:now-10,opened:now-9,raised:12n*coin,used:10n*coin});
const missed = sale("MCP missed",{end:now-10,raised:coin/2n});
let searched = open.receipts;
const fixtureMethods = [];
function localServer(pins, network = "devnet") {
  return launchTools({pins:{[network]:pins},verify:{[network]:["https://fixture.invalid"]},fetchFn:async (_url,opts)=>{
    const {method,params} = JSON.parse(opts.body);
    fixtureMethods.push(method);
    let result;
    if (method === "getProgramAccounts") result = searched.filter(k=>world.accounts.get(k)?.owner===params[0]).map(pubkey=>({pubkey}));
    else if (method === "getGenesisHash") result = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    else if (method === "getMultipleAccounts") result = {context:{slot:1234},value:params[0].map(k=>{
      const x=world.accounts.get(k);
      return x ? {owner:x.owner,lamports:Number(x.lamports),executable:x.executable,data:[x.data.toString("base64"),"base64"]} : null;
    })};
    else if (method === "getLatestBlockhash") result = {value:{blockhash:addr("offline block"),lastValidBlockHeight:100}};
    else if (method === "getBalance") result = {value:Number(50n*coin)};
    else if (method === "simulateTransaction") result = {value:{err:null,accounts:[{lamports:Number(49n*coin)}]}};
    else throw Error("unexpected fixture method");
    return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result}));
  }});
}
const fake=localServer({amm:{program}});
const readSale = (server, record) => readResult(server,"check_presale",{cluster:"devnet",presale:record.launch});
const current = await readSale(fake,open);
assert.equal(current.raise.wallet_cap_sol,null);
assert.equal(current.source_evidence,null);
assert.equal(current.raise.wallet_cap_enforced,false);
assert.equal(current.split.fee_charged,"0");
assert.equal(current.split.fee_if_finalized_now,"0.15");
assert.equal(current.split.token_fee,"0");
assert.equal(current.split.tokens_to_pool,"1.9");
const launched = await readSale(fake,done);
assert.equal(launched.split.accepted_at_finalize,"10");
assert.equal(launched.split.fee_charged,"0.5");
assert.equal(launched.split.fee_if_finalized_now,null);
const refund = await readSale(fake,missed);
assert.equal(refund.split.fee_charged,"0");
assert.equal(refund.split.fee_if_finalized_now,null);
const mine = await readResult(fake,"my_presales",{cluster:"devnet",wallet});
assert.equal(mine.bought_into.length,1);
assert.equal(mine.bought_into[0].deposited,"3");
assert.equal(mine.bought_into[0].wallet_remaining_sol,null);
const buy = await readResult(fake,"build_buy",{cluster:"devnet",wallet,presale:open.launch,amount_sol:"9.000000001"});
assert.equal(buy.requested_sol,"9.000000001");
assert.equal(buy.estimated_deposit_sol,"7");
assert.equal(buy.receipt,open.receipts[0]);
assert.deepEqual(buy.already_signed_by_fresh_keys,[]);
assert.equal(fixtureMethods.filter(x=>x==="simulateTransaction").length,1);

// An offline cap-enabled build shares the same venue with the legacy build.
// Only the former can interpret the extra table bytes as a wallet limit.
const capProgram = addr("mcp cap program");
function pinFixture(program, tag) {
  const so = Buffer.from(tag);
  setProgram(world,program,{so});
  return { program, build:createHash("sha256").update(so).digest("hex"), size:so.length };
}
const legacy=pinFixture(program,"sample v5"), capPin=pinFixture(capProgram,"sample capped");
const mixed=localServer({amm:legacy,capped:{amm:capPin}});
const replay=await readResult(mixed,"replay_proofs",{cluster:"devnet"});
const unrelated=await readResult(mixed,"check_programs",{cluster:"devnet"});
assert.equal(unrelated.programs.length,2);
assert(unrelated.programs.every(p=>p.bytes_match_build===true && p.source_evidence===null && p.wallet_cap_evidence===null));
assert.deepEqual(replay.steps[1].published.map(p=>p.program),[program]);
assert(!JSON.stringify(replay).includes(capProgram));
const previewArgs={...sample,cluster:"devnet",wallet_cap_sol:"0.5"};
const ready=await readResult(mixed,"plan_presale",previewArgs);
assert.equal(ready.wallet_cap_available,true);
assert.equal(ready.wallet_cap_reason,null);
assert.equal(ready.preview_only,false);
assert.equal(ready.ok,true);
assert.equal(readDraft(new URL(ready.review_and_sign_link).hash,"devnet").walletCap,"0.5");
const devnetFirstCome=await readResult(mixed,"plan_presale",{...previewArgs,stop_at_max:true});
assert.equal(devnetFirstCome.ok,true);
assert.equal(devnetFirstCome.preview_only,false);
assert.match(devnetFirstCome.summary.join(" "),/can finalize early/);
assert.equal(readDraft(draftOf(devnetFirstCome),"devnet").fill,1);
const missingHash=localServer({amm:legacy,capped:{amm:{program:capProgram}}});
assert.equal((await readResult(missingHash,"plan_presale",previewArgs)).preview_only,true);
await reject(missingHash,"build_announce",{...announce,cluster:"devnet"},/V5 cannot enforce/);

function cappedSale(name,limit,deposit,extra={}) {
  const f=sale(name,{raised:deposit,...extra},deposit?[deposit]:[],capProgram);
  const d=world.accounts.get(f.launch).data;
  d.writeUInt32LE(Number(limit&0xffffffffn),356);
  d.writeUInt32LE(Number(limit>>32n),372);
  const receipt=LV.walletReceipt(f.launch,wallet,capProgram);
  if (deposit) {
    world.accounts.set(receipt,world.accounts.get(f.receipts[0]));
    world.accounts.delete(f.receipts[0]);
  }
  return {...f,receipt};
}
const capSale=cappedSale("capped",5n*coin+1n,5n*coin);
const capRead=await readSale(mixed,capSale);
assert.equal(capRead.raise.wallet_cap_sol,"5.000000001");
assert.equal(capRead.raise.wallet_cap_enforced,true);
assert.match(capRead.proofs,/No frozen match to the wallet-cap proof build/);
assert.equal(capRead.wallet_cap_evidence,null);
assert.equal(capRead.source_evidence,null);
assert(capRead.checks[1].ok);
searched=[open.launch,capSale.launch];
const index=await readResult(mixed,"list_presales",{cluster:"devnet"});
assert.equal(index.count,2);
assert.equal(index.presales.find(p => p.presale === open.launch).launcher, current.launcher);
// The home feed excludes settled sales and uses the pinned program and network.
const home = localServer({amm:legacy,capped:{amm:capPin}}, "mainnet-beta");
searched=[open.launch, done.launch, capSale.launch];
const browse=await home.browsePresales();
assert.equal(browse.cluster,mainnet);
assert.deepEqual(new Set(browse.addresses),new Set([open.launch,done.launch,capSale.launch]));
assert.equal(browse.programs.length,2);
assert.equal(browse.preview.names.length,3);
assert(!JSON.stringify(browse).includes("fixture.invalid"));
const preview=await home.previewPresales();
assert.equal(preview.cluster,"mainnet-beta");
assert.equal(preview.unreadable,0);
assert.equal(preview.truncated,false);
for (const sale of preview.presales){
  assert(sale.program && sale.creatorStats.total>=1);
  const {total,launched,cancelled,refunding}=sale.creatorStats;
  assert(total>launched+cancelled+refunding);
}
assert.equal(preview.presales.find(p => p.presale === open.launch).launcher,current.launcher);
assert.deepEqual(preview.presales.find(p => p.presale === open.launch).starting_fdv,
  {soft:1.95,hard:19.5,current:5.85});
assert(!preview.presales.some(p => p.presale === done.launch));
assert(preview.presales.every(p => p.currency === "SOL" && p.phase === "open"));
searched=[];
assert.deepEqual((await home.previewPresales()).presales,[]);
const savedPreview=hostedTools.previewPresales, savedIndex=hostedTools.browsePresales;
async function getPreview(method,view) {
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(o){this.body=o;},end(){}};
  await previewHandler({method,query:{cluster:"devnet",view}},res);
  return res;
}
try {
  hostedTools.previewPresales=async (...args)=>{assert.deepEqual(args,[]);return preview;};
  assert.equal((await getPreview("POST")).code,405);
  const response=await getPreview("GET");
  assert.equal(response.code,200);
  assert.equal(response.headers["Access-Control-Allow-Origin"],"https://leanclient.app");
  assert.deepEqual(response.body,preview);
  let scans=0;
  hostedTools.browsePresales=async (...args)=>{assert.deepEqual(args,[]);scans++;return browse;};
  const both=await Promise.all([getPreview("GET","index"),getPreview("GET","index")]);
  assert.equal(scans,1);
  for(const x of both){
    assert.equal(x.code,200);
    assert.match(x.headers["Cache-Control"],/s-maxage=15/);
    assert.deepEqual(x.body,browse);
  }
  hostedTools.browsePresales=async()=>{throw Error("upstream details withheld");};
  const missing=await getPreview("GET","index");
  assert.equal(missing.code,503);
  assert.equal(missing.headers["Cache-Control"],"no-store");
  assert.deepEqual(missing.body,{error:"Presale data unavailable"});
  hostedTools.previewPresales=async ()=>{throw Error("private provider error");};
  const unavailable=await getPreview("GET");
  assert.equal(unavailable.code,503);
  assert.equal(unavailable.headers["Cache-Control"],"no-store");
  assert.deepEqual(unavailable.body,{error:"Presale data unavailable"});
} finally { hostedTools.previewPresales=savedPreview;hostedTools.browsePresales=savedIndex; }
assert.equal(index.presales.find(p=>p.presale===capSale.launch).wallet_cap_sol,"5.000000001");
assert.equal(index.presales.find(p=>p.presale===open.launch).wallet_cap_enforced,false);
searched=[capSale.receipt];
const [position]=(await readResult(mixed,"my_presales",{cluster:"devnet",wallet})).bought_into;
assert.equal(position.wallet_remaining_sol,"0.000000001");
assert.equal(position.deposited,"5");
const buyArgs=(f,amount_sol)=>({cluster:"devnet",wallet,presale:f.launch,amount_sol});
// The scan is unavailable. The derived receipt still binds this contribution.
searched=[];
const last=await readResult(mixed,"build_buy",buyArgs(capSale,"0.000000001"));
assert.equal(last.receipt,capSale.receipt);
assert.equal(last.estimated_deposit_sol,"0.000000001");
assert.equal(last.wallet_remaining_sol,"0.000000001");
assert.equal(last.estimated_wallet_remaining_after_sol,"0");
assert.deepEqual(last.already_signed_by_fresh_keys,[]);
assert.equal(last.instructions,1);
await reject(mixed,"build_buy",buyArgs(capSale,"0.000000002"),/allowance/);
await reject(mixed,"build_buy",buyArgs(capSale,"0.01"),/limit|cap/i);
const exhausted=cappedSale("exhausted",coin,coin);
searched=[exhausted.receipt];
assert.equal((await readResult(mixed,"my_presales",{cluster:"devnet",wallet})).bought_into[0].next,null);
await reject(mixed,"build_buy",buyArgs(exhausted,"0.01"),/limit|cap/i);
const clipped=cappedSale("clipped",coin,coin/2n,{raised:10n*coin-coin/2n,terms:{fill:1}});
const clippedBuy=await readResult(mixed,"build_buy",buyArgs(clipped,"1"));
assert.equal(clippedBuy.estimated_deposit_sol,"0.5");
assert.equal(clippedBuy.estimated_wallet_remaining_after_sol,"0");
const first=cappedSale("first",coin,0n);
const fresh=await readResult(mixed,"build_buy",buyArgs(first,"0.5"));
assert.equal(fresh.receipt,first.receipt);
assert.equal(fresh.instructions,3);
assert.deepEqual(fresh.already_signed_by_fresh_keys,[]);
world.accounts.get(first.launch).owner=program;
await reject(mixed,"check_presale",{cluster:"devnet",presale:first.launch},/limit|cap/i);
const expired=cappedSale("expired",coin,coin/2n,{end:now-1});
searched=[];
const refundTx=await readResult(mixed,"build_refund",{cluster:"devnet",wallet,presale:expired.launch});
assert.equal(refundTx.transactions.length,1);
assert(refundTx.transactions[0].what.includes(expired.receipt));
// Synthetic releases and accounts only. A mainnet quote or fill rule must
// never silently fall back to a legacy program at the same venue.
const timed=pinFixture(addr("scheduled"),"scheduled program");
const timedCap=pinFixture(addr("scheduled cap"),"scheduled capped program");
const legacyPins={amm:legacy,capped:{amm:capPin}};
const partialSchedule=localServer({...legacyPins,scheduled:{amm:timed}},mainnet);
const cappedTerms={...usdcArgs,stop_at_max:true,wallet_cap_usdc:"1"};
assert.equal((await readResult(partialSchedule,"plan_presale",usdcArgs)).preview_only,false);
assert.equal((await readResult(partialSchedule,"plan_presale",cappedTerms)).preview_only,true);
const enabled=localServer({...legacyPins,scheduled:{amm:timed,capped:{amm:timedCap}}},mainnet);
const activePlan=await readResult(enabled,"plan_presale",cappedTerms);
assert.equal(activePlan.ok,true);
assert.equal(activePlan.preview_only,false);
assert.equal(activePlan.wallet_cap_available,true);
assert.deepEqual((await readResult(enabled,"replay_proofs",{})).steps[1].published.map(p=>p.program),[program]);
const stableNet=LV.scheduledNet(), stableMint=String(stableNet.usdc);
const stableSale=(name,raised)=>addLaunch(world,{program:timed.program,name,token:{name,symbol:"USD",decimals:6},
  usdc:stableMint,net:stableNet,l:{venue:LV.AMM,poolBps:9500n,announced:now-100000,start:now-100,end:now+100,
    deadline:now+172900,soft:1000000n,hard:2000000n,raised,terms:{fill:1},
    table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]},
  receipts:[{contributor:wallet,amount:1000000n}]});
const filled=stableSale("At capacity",2000000n), accepting=stableSale("USDC sale",1000000n);
const status=await readResult(enabled,"check_presale",{presale:filled.launch});
assert.equal(status.phase,"filled");
assert.equal(status.raise.early_finalization,false);
assert.equal(status.raise.currency,"USDC");
assert.equal(status.source_evidence,null);
assert.equal(status.scheduled_evidence,null);
assert((await readResult(enabled,"check_programs",{})).programs.every(p=>p.scheduled_evidence===null));
assert.match(status.what_now,/scheduled close/);
assert.equal(current.raise.early_finalization,true);
searched=[filled.launch,accepting.launch];
assert.equal((await readResult(enabled,"list_presales",{phase:"filled"})).count,1);
const scheduledFeed=await enabled.previewPresales();
assert.deepEqual(scheduledFeed.presales.map(p=>[p.phase,p.full,p.currency]),[
  ["open",false,"USDC"], ["filled",true,"USDC"]
]);
assert.equal(scheduledFeed.presales[1].closes,status.window.closes);
assert.deepEqual(scheduledFeed.presales.map(p=>p.starting_fdv),[
  {soft:1.95,hard:3.9,current:1.95}, {soft:1.95,hard:3.9,current:3.9}
]);
await reject(enabled,"build_buy",{wallet,presale:filled.launch,amount_usdc:"1"},/full/);
world.accounts.get(LV.CLOCK).data.writeBigInt64LE(BigInt(now+100),32);
assert.equal((await readResult(enabled,"check_presale",{presale:filled.launch})).phase,"finalize");
world.accounts.get(LV.CLOCK).data.writeBigInt64LE(BigInt(now),32);
const buyUsdc={wallet,presale:accepting.launch,amount_usdc:"1.000001"};
searched=accepting.receipts;
await reject(enabled,"build_buy",{wallet,presale:accepting.launch,amount_sol:"1"},/currency/);
await reject(enabled,"build_buy",buyUsdc,/fee accounts/);
const fixtureAta=(mint,owner,amount)=>setAccount(world,M.ataAddress(owner,mint,M.TOKEN),{
  owner:M.TOKEN,lamports:2039280,data:tokenAccount(mint,owner,amount)});
for (const owner of [stableNet.treasury,stableNet.buyback]) fixtureAta(stableMint,owner,0n);
fixtureAta(stableMint,wallet,4000000n);
const stableBuy=await readResult(enabled,"build_buy",buyUsdc);
assert.equal(stableBuy.requested_usdc,"1.000001");
assert.equal(stableBuy.estimated_deposit_usdc,"1");
assert.equal(stableBuy.estimated_deposit_sol,undefined);
assert.equal(stableBuy.receipt,accepting.receipts[0]);
world.accounts.get(stableNet.treasuryUsdc).data[108]=2;
await reject(enabled,"build_buy",buyUsdc,/fee accounts/);
world.accounts.get(stableNet.treasuryUsdc).data[108]=1;

// The real builders run against an in-memory mint. The mocked RPC only
// simulates, and no launcher signature is provided.
const saleMint=addr("scheduled token"), whole=1950000000000n;
setAccount(world,saleMint,{owner:M.TOKEN,data:mintData({supply:whole}),lamports:2000000});
fixtureAta(saleMint,wallet,whole);
setAccount(world,"SysvarRent111111111111111111111111111111111",{owner:"Sysvar1111111111111111111111111111111111111",data:rent,lamports:1});
const originalDate=Date.now;
try {
  Date.now=()=>now*1000;
  for (const [caps,pin] of [
    [{min_sol:1,max_sol:2},legacy], [{min_sol:1,max_sol:2,stop_at_max:true},timed],
    [{min_sol:1,max_sol:2,stop_at_max:true,wallet_cap_sol:"1"},timedCap],
    [{min_usdc:"1",max_usdc:"2"},timed], [{min_usdc:"1",max_usdc:"2",stop_at_max:true,wallet_cap_usdc:"1"},timedCap]
  ]) {
    const announced=await readResult(enabled,"build_announce",{wallet,mint:saleMint,venue:"lean_amm",...caps});
    assert(announced.programs.includes(pin.program));
    assert.equal(announced.split.fee_currency,caps.min_usdc?"USDC":"SOL");
  }
} finally { Date.now=originalDate; }
// The in-memory network includes every earlier Lean AMM release. New sales
// must always choose the native family, even for uncapped proportional SOL.
const nativeRegular=pinFixture(addr("native regular"),"native regular");
const nativeCap=pinFixture(addr("native limited"),"native capped");
const nativeServer=(regular,capped)=>localServer({...legacyPins,scheduled:{
  amm:timed,ammV2:regular,capped:{amm:timedCap,ammV2:capped}
}},mainnet);
const native=nativeServer(nativeRegular,nativeCap);
const nativeAbout=await readResult(native,"about",{});
assert.equal(nativeAbout.default_venue,"raydium");
assert.equal(nativeAbout.lean_amm.new_launches,"lean_amm_v2");
assert.equal(nativeAbout.lean_amm.pool_program,LV.NATIVE_AMM);
assert.equal(nativeAbout.programs.filter(p=>p.venue==="lean_amm_v2").length,2);
assert.match(nativeAbout.lean_amm.venue_note,/Raydium/);
for (const variant of nativeAbout.lean_amm.pool_terms) {
  assert.equal(variant.configurable_fees,false);
  assert.match(variant.swap_fee,/1% total, 0.75% to LPs and 0.25% to the protocol/);
}
const feeArgs={opening_pct:"2.0000001",collection:"compound",compound_bps:3500,clock:"seconds",
  activation_delay:"360",virtual_token_units:"150000",virtual_quote_units:"999999",adjustable:true,
  schedule:"linear",periods:4,frequency:"900",step_pct:"0.1",
  dynamic:{filter_seconds:10,decay_seconds:90,reduction_bps:2000,max_volatility:9500,control:20000}};
const fees=parsePool(feeArgs), detail=describePool(fees), rawFees=encodeV2Fees(fees);
assert.deepEqual(detail.settings,feeArgs);
assert.equal(detail.opening_protocol_pct,"0.35");
assert.equal(detail.opening_lp_pct,"1.6500001");
assert.equal(detail.ending_base_pct,"1.6000001");
const exponential=parsePool({opening_pct:"2",schedule:"exponential",periods:2,frequency:"100",reduction_bps:1000});
assert.equal(describePool(exponential).ending_base_pct,"1.62");
for (const invalid of [{...feeArgs,opening_pct:"1.00000001"},{...feeArgs,step_pct:"0.5"},
  {...feeArgs,schedule:"fixed"},{...feeArgs,collection:"quote"},{...feeArgs,reduction_bps:1},
  {...feeArgs,frequency:"18446744073709551616"},{...feeArgs,activation_delay:"2678401"}])
  assert.throws(()=>parsePool(invalid));
for (const name of ["plan_presale","build_announce"]) {
  const props=list.find(t=>t.name===name).inputSchema.properties;
  assert.equal(props.amm_v2_fees.additionalProperties,false);
  assert.equal(props.amm_v2_fees.properties.dynamic.additionalProperties,false);
  const args=name==="plan_presale"?sample:{wallet,mint:saleMint,min_sol:"0.5",max_sol:"2",venue:"lean_amm_v2"};
  await reject(native,name,{...args,amm_v2_fees:feeArgs},/fixed 1%/);
  await reject(native,name,{...args,custom_token:true},/custom tokens/);
  await reject(native,name,{...args,wallet_cap_bps:200},/Wallet percentages/);
  await reject(native,name,{...args,mint_authority:"retain"},/custom_token/);
  await reject(native,name,{...args,amm_v2_fees:{...feeArgs,periods:2.5}},/integer/);
  await reject(native,name,{...args,amm_v2_fees:{...feeArgs,schedul:"linear"}},/Unknown/);
  await reject(native,name,{...args,amm_v2_fees:{...feeArgs,dynamic:{...feeArgs.dynamic,adjustable:true}}},/Unknown/);
  await reject(native,name,{...args,mint:saleMint,token:sample.token},/never both/);
  const {venue,...defaults}=args;
  await reject(withRent,name,{...defaults,amm_v2_fees:feeArgs},/Omitting venue selects Raydium/);
  await reject(withRent,name,{...defaults,meteora_fee_pct:1},/Fee settings/);
}
const delegate=addr("delegate"), hook=addr("hook program");
const extensions={freeze_authority:wallet,permanent_delegate:delegate,transfer_hook:hook,transfer_hook_authority:wallet,
  transfer_fee:{bps:275,max_fee_units:"18446744073709551615",authority:wallet,withdraw_authority:delegate}};
const customMint={wallet,...sample.token,extensions};
const mintTx=await readResult(native,"build_create_token",customMint);
assert.equal(mintTx.mint_authority,wallet);
assert.match(mintTx.warnings.join(" "),/permanent delegate.*hook.*tax/);
const mintWire=Buffer.from(mintTx.transaction_base64,"base64");
assert(mintWire.length<=1232);
const instructions=VersionedTransaction.deserialize(mintWire).message.compiledInstructions.map(ix=>Buffer.from(ix.data));
assert.deepEqual(instructions.slice(1,6).map(d=>d[0]),[39,35,36,26,20]);
assert.equal(instructions[0].readBigUInt64LE(12),450n);
assert.equal(instructions[0].readBigUInt64LE(4),M.rent(450+LM.metadataSize(sample.token.name,sample.token.symbol,"")));
assert.equal(M.b58encode(instructions[2].slice(1)),delegate);
assert.equal(M.b58encode(instructions[3].slice(2,34)),wallet);
assert.equal(M.b58encode(instructions[3].slice(34)),hook);
assert.equal(M.b58encode(instructions[4].slice(3,35)),wallet);
assert.equal(M.b58encode(instructions[4].slice(36,68)),delegate);
assert.equal(instructions[4].readUInt16LE(68),275);
assert.equal(instructions[4].readBigUInt64LE(70),(1n<<64n)-1n);
assert.equal(M.b58encode(instructions[5].slice(35)),wallet);
await reject(native,"build_create_token",{...customMint,token_program:"spl"},/Token-2022/);
for (const patch of [{transfer_fee:{bps:10001,max_fee_units:"0"}},{permanent_delegate:M.SYSTEM},
  {transfer_fee:{bps:1,max_fee_units:"-1"}},{transfer_hook:M.TOKEN_2022},{transfer_hook:"bad"},{fee_pct:1}])
  await reject(native,"build_create_token",{...customMint,extensions:patch});
const basic={launcher:wallet,mint:saleMint,name:"Coin",symbol:"C",decimals:6,supply:whole};
const noUpdate=LM.createToken({...basic,program:"2022",extensions:{transferFee:{bps:0,maxFee:0n},transferHookAuthority:wallet}});
assert.deepEqual([...noUpdate.ixs[3].data],[26,0,0,0,0,0,0,0,0,0,0,0,0,0]);
assert.equal(noUpdate.lamports,M.rent(414+LM.metadataSize("Coin","C",""))+M.rent(187));
assert.equal(M.b58encode(LM.createToken({...basic,program:"spl",extensions:{freezeAuthority:wallet}}).ixs[1].data.slice(35)),wallet);
const nativePlans=[];
for (const usdc of [false,true]) for (const capped of [false,true]) for (const fill of [false,true]) {
  const terms={...usdc ? usdcArgs : sample,stop_at_max:fill};
  if (capped) terms[usdc?"wallet_cap_usdc":"wallet_cap_sol"]="1";
  const p=await readResult(native,"plan_presale",terms);
  assert(p.ok && !p.preview_only && p.wallet_cap_available && p.scheduled);
  assert.equal(p.venue,"lean_amm_v2");
  assert.equal(p.launch_program,(capped?nativeCap:nativeRegular).program);
  assert.equal(p.pool_program,LV.NATIVE_AMM);
  assert.match(p.summary.join(" "),/Lean AMM v2.*position NFT/);
  assert.match(p.warnings.join(" "),/upgradeable.*strand rent/);
  assert.equal(payloadOf(p).v,4);
  assert.equal(p.swap_fee.configurable_at_announce,false);
  assert.equal(p.swap_fee.opening_lp_pct,"0.75");
  assert.equal(p.swap_fee.opening_protocol_pct,"0.25");
  assert.equal(p.split.fee_pct,5);
  const draft=parse(draftOf(p));
  assert.deepEqual([draft.venue,draft.quote,draft.fill,draft.lp,draft.walletCap],[4,+usdc,+fill,0,capped?"1":undefined]);
  assert.throws(()=>readDraft(draftOf(p),"devnet"));
  for (const patch of [{lp:2},{venue:1},{v:3},{quote:3},{dyn:true},{anti:true},{qOnly:true},{walletCap:"0"}])
    assert.throws(()=>parse("#draft="+Buffer.from(JSON.stringify({...payloadOf(p),...patch})).toString("base64url")));
  const partial=nativeServer(capped?nativeRegular:null,capped?null:nativeCap);
  const blockedPlan=await readResult(partial,"plan_presale",terms);
  assert(!blockedPlan.ok && blockedPlan.preview_only);
  assert.equal(blockedPlan.launch_program,null);
  const {token,...args}=terms;
  const request={...args,wallet,mint:saleMint};
  await reject(partial,"build_announce",request,/No matching native/);
  nativePlans.push({request,capped,usdc,fill});
}
const unlockedPlan=await readResult(native,"plan_presale",{...sample,wallet,venue:"lean_amm_v2",lp_locked:false,lp_to:addr("LP")});
assert.equal(parse(draftOf(unlockedPlan)).lp,1);
assert.equal(parse(draftOf(unlockedPlan)).lpOther,addr("LP"));
assert.match(unlockedPlan.summary.join(" "),/UNLOCKED/);
for (const terms of [{...sample,min_sol:"0.009999999"},{...usdcArgs,min_usdc:"0.999999"},{...sample,dynamic_fee:true},
  {...sample,lp_to:LV.NATIVE_AMM}]) {
  const invalidPlan=await readResult(native,"plan_presale",terms);
  assert.equal(invalidPlan.ok,false);
  assert.equal(invalidPlan.review_and_sign_link,null);
}
await reject(enabled,"plan_presale",{...sample,venue:"lean_amm_v2"},/no launch program/);
await reject(nativeServer({...nativeRegular,size:0},null),"plan_presale",sample,/no launch program/);
const pending=sale("native full",{venue:LV.AMM_V2,terms:{fill:1},raised:10n*coin},[],nativeRegular.program);
const pendingStatus=await readResult(native,"check_presale",{presale:pending.launch});
assert.equal(pendingStatus.phase,"filled");
assert.equal(pendingStatus.raise.early_finalization,false);
assert.equal(pendingStatus.pool.trading_fee,"1%");
assert.deepEqual(pendingStatus.pool.swap_fee,describePool());
assert.equal(pendingStatus.pool.program,LV.NATIVE_AMM);
assert.equal(pendingStatus.pool.position,null);
assert.equal(pendingStatus.settlement_dependency.verified,false);
assert.equal(pendingStatus.amm_v2_evidence,null);
assert.equal(pendingStatus.scheduled_evidence,null);
assert.equal(pendingStatus.source_evidence,null);
assert.equal((await readResult(native,"check_presale",{presale:open.launch})).venue,"lean_amm");
assert.equal((await readResult(native,"check_presale",{presale:filled.launch})).venue,"lean_amm");
await reject(native,"build_buy",{presale:pending.launch,wallet,amount_sol:"1"},/full/);
await reject(native,"build_finalize",{presale:pending.launch,wallet},/two steps.*strand rent.*presales/);
const positionAddress=addr("position"), poolAddress=addr("pool"), positionNft=addr("nft");
for (const usdc of [false,true]) {
  const finished=addLaunch(world,{program:nativeRegular.program,name:"finished "+usdc,token:{name:"Native",symbol:"NT",decimals:6},
    net:stableNet,usdc:usdc?stableMint:null,receipts:[{contributor:wallet,amount:coin}],l:{venue:LV.AMM_V2,poolBps:9500n,announced:now-100000,start:now-100,
      end:now-10,deadline:now+172790,soft:coin,hard:2n*coin,raised:coin,used:coin,state:L.FINALIZED,opened:now-9,
      pool:poolAddress,lpKey:positionNft,table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
  world.accounts.get(finished.launch).data.set(M.b58decode(positionAddress),usdc?676:80);
  const result=await readResult(native,"check_presale",{presale:finished.launch});
  assert.deepEqual([result.pool.address,result.pool.position,result.pool.position_nft_mint],[poolAddress,positionAddress,positionNft]);
  assert.equal(result.pool.position_observation,null);
  await reject(native,"build_claim_fees",{wallet,presale:finished.launch},/portfolio/);
  // If the AMM cannot be verified, holders can still claim or refund.
  searched=finished.receipts;
  const claimed=await readResult(native,"build_claim",{wallet,presale:finished.launch});
  assert(claimed.transactions[0].programs.includes(nativeRegular.program));
  const expired=addLaunch(world,{program:nativeRegular.program,name:"expired "+usdc,token:{name:"Expired",symbol:"EXP",decimals:6},
    net:stableNet,usdc:usdc?stableMint:null,receipts:[{contributor:wallet,amount:coin}],l:{venue:LV.AMM_V2,poolBps:9500n,
      announced:now-300000,start:now-200000,end:now-172800,deadline:now,soft:coin,hard:2n*coin,raised:coin,
      table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
  searched=expired.receipts;
  const refunded=await readResult(native,"build_refund",{wallet,presale:expired.launch});
  assert(refunded.transactions[0].programs.includes(nativeRegular.program));
}

// Optional local artifacts allow replay through the complete pinned verifier,
// including the upgradeable loader headers, the padded AMM and Announce bytes.
if (process.env.LEAN_LAUNCH_NATIVE) {
  const artifact=(file)=>readFileSync(process.env.LEAN_LAUNCH_NATIVE+"/"+file);
  const install=(program,so,pad=0,authority=null)=>{
    setProgram(world,program,{so,pad,authority});
    const data=world.accounts.get(program).data, old=M.b58encode(data.slice(4));
    const pd=String(L.programData(program));
    data.set(M.b58decode(pd),4);
    world.accounts.set(pd,world.accounts.get(old));
    return {program,size:so.length,build:createHash("sha256").update(so).digest("hex")};
  };
  const release=[false,true].map((cap,i)=>install(configuredNative.find(p=>!!p.walletCaps===cap)?.program ??
    [nativeRegular,nativeCap][i].program,artifact("build/lean_launch_amm_v2"+(cap?"_capped":"")+".so")));
  const amm=artifact("tests/fixtures/lean_amm_v2.so");
  install(LV.NATIVE_AMM,amm,amm.length,"FPgQsNzM9kyPYP9bVM5513mDJNbqKGLkAtirSGC9h37F");
  const liveFixture=nativeServer(...release);
  world.accounts.get(LV.CLOCK).data.writeBigUInt64LE(1234n);
  try {
    Date.now=()=>now*1000;
    const programs=(await readResult(liveFixture,"check_programs",{})).programs.filter(p=>p.venue==="lean_amm_v2");
    assert.equal(programs.length,2);
    for (const p of programs) {
      assert(p.frozen && p.bytes_match_build);
      assert.equal(p.settlement_dependency.verified,true,p.settlement_dependency.problem);
      assert.equal(p.settlement_dependency.frozen,false);
      assert.equal(p.settlement_dependency.finalized_slot,1234);
    }
    for (const {request,capped,usdc,fill} of nativePlans) {
      const announced=await readResult(liveFixture,"build_announce",request);
      const pin=release[+capped];
      assert.equal(announced.launch_program,pin.program);
      assert.equal(announced.pool_program,LV.NATIVE_AMM);
      assert.equal(announced.scheduled,true);
      const wire=Buffer.from(announced.transaction_base64,"base64");
      assert(wire.length<=1232);
      const {message}=VersionedTransaction.deserialize(wire);
      const ix=message.compiledInstructions.at(-1);
      assert.equal(String(message.staticAccountKeys[ix.programIdIndex]),pin.program);
      assert.equal(ix.data.length,capped?312:304);
      assert.deepEqual([ix.data[0],ix.data[196],ix.data[197]],[+usdc,+fill,0]);
      assert.equal(M.b58encode(ix.data.slice(240,272)),wallet);
      if (capped) assert.equal(Buffer.from(ix.data).readBigUInt64LE(304),usdc?1000000n:coin);
    }
    const explicit=await readResult(liveFixture,"build_announce",{...nativePlans[0].request,
      venue:"lean_amm_v2",lp_locked:false,lp_to:addr("chosen recipient")});
    const explicitIx=VersionedTransaction.deserialize(Buffer.from(explicit.transaction_base64,"base64")).message.compiledInstructions.at(-1);
    assert.equal(explicitIx.data[197],1);
    assert.equal(M.b58encode(explicitIx.data.slice(240,272)),addr("chosen recipient"));
    searched=[];
    for (const usdc of [false,true]) for (const capped of [false,true]) {
      const owner=release[+capped].program, amount=usdc?1000000n:coin;
      const record=addLaunch(world,{program:owner,name:"active native "+usdc+capped,token:{name:"Native",symbol:"NT",decimals:6},
        net:stableNet,usdc:usdc?stableMint:null,l:{venue:LV.AMM_V2,poolBps:9500n,announced:now-100000,start:now-100,
          end:now+100,deadline:now+172900,soft:amount,hard:2n*amount,raised:amount,terms:{fill:1},
          table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
      if (capped) world.accounts.get(record.launch).data.writeUInt32LE(Number(amount),356);
      const input={wallet,presale:record.launch,[usdc?"amount_usdc":"amount_sol"]:"2"};
      const order=await readResult(liveFixture,"build_buy",input);
      assert(order.programs.includes(owner));
      assert.equal(order[usdc?"estimated_deposit_usdc":"estimated_deposit_sol"],"1");
      if (capped) assert.equal(order.receipt,LV.walletReceipt(record.launch,wallet,owner));
    }
    // The current vault balances and NFT observations must come from a
    // separate finalized read. Recheck a shortfall after the first snapshot.
    const closed=addLaunch(world,{program:release[0].program,name:"native pool",token:{name:"LP",symbol:"LP",decimals:6,spl:true},
      net:stableNet,usdc:stableMint,l:{venue:LV.AMM_V2,poolBps:9500n,announced:now-100000,start:now-100,
        end:now-10,deadline:now+172790,soft:1000000n,hard:2000000n,raised:2000000n,used:2000000n,state:L.FINALIZED,opened:now-9,
        pool:poolAddress,lpKey:positionNft,terms:{lpDest:wallet},table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
    world.accounts.get(closed.launch).data.set(M.b58decode(positionAddress),676);
    const [auth,bump]=L.authority(poolAddress,LV.NATIVE_AMM);
    const pool=Buffer.alloc(1024),pos=Buffer.alloc(320),nft=Buffer.alloc(82);
    pool.write("LEANAMM2");
    pool.set([bump,6,6],8);
    const a=String(L.ata(auth,closed.mint)),b=String(L.ata(auth,stableMint));
    for (const [offset,id] of [[16,closed.mint],[48,stableMint],[80,a],[112,b],[144,String(auth)],[392,closed.auth]])
      pool.set(M.b58decode(id),offset);
    for(const [offset,value] of [[176,1200000n],[184,2400000n],[208,1900000n],[216,1900000n],[288,10000000n],[384,1n]])
      pool.writeBigUInt64LE(value,offset);
    pos.write("LEANPOS2");
    pos.set(M.b58decode(poolAddress),8);
    pos.set(M.b58decode(positionNft),40);
    pos.writeBigUInt64LE(1900000n,80);
    nft[45]=1;
    nft.writeBigUInt64LE(1n,36);
    setAccount(world,poolAddress,{owner:LV.NATIVE_AMM,data:pool,lamports:1});
    setAccount(world,positionAddress,{owner:LV.NATIVE_AMM,data:pos,lamports:1});
    setAccount(world,positionNft,{owner:M.TOKEN,data:nft,lamports:1});
    fixtureAta(positionNft,wallet,1n);
    fixtureAta(closed.mint,String(auth),1200000n);
    fixtureAta(stableMint,String(auth),2400000n);
    const inspect=async()=>readResult(liveFixture,"check_presale",{presale:closed.launch});
    const observed=(await inspect()).pool.position_observation;
    assert(observed.covered && observed.liquidity.permanentFloorMet);
    assert.equal(observed.nft.observedOwner,wallet);
    assert.equal(observed.original.poolQuote,"1900000");
    assert.equal(observed.vaultB.reserve,"2400000");
    world.accounts.get(b).data.writeBigUInt64LE(2399999n,64);
    assert.equal((await inspect()).pool.position_observation.covered,false);
    // Replay creator releases against the same mock node. No production pin
    // is needed, but each .so must match the exact SDK build hash.
    if (process.env.LEAN_LAUNCH_CREATOR) {
      const creators=[false,true].map(cap=>install(configuredCreators.find(p=>!!p.walletCaps===cap).program,readFileSync(process.env.LEAN_LAUNCH_CREATOR+
        "/build/lean_launch_creator"+(cap?"_capped":"")+".so")));
      const creatorServer=localServer({cpmm:legacy,damm:capPin,scheduled:{ammV2:release[0],ammV2Fees:creators[0],
        capped:{ammV2:release[1],ammV2Fees:creators[1]}}},mainnet);
      const creatorAbout=await readResult(creatorServer,"about",{});
      assert.equal(creatorAbout.default_venue,"lean_amm_v2");
      assert(creatorAbout.lean_amm.pool_terms.every(p=>p.configurable_fees && p.custom_tokens));
      const check=await readResult(creatorServer,"check_programs",{});
      assert(check.programs.filter(p=>p.configurable_fees).every(p=>p.amm_v2_evidence===null));
      const custom={custom_token:true,mint_authority:"retain",amm_v2_fees:feeArgs};
      const implicit={mint:saleMint,wallet,min_sol:"1",max_sol:"20"};
      const automatic=await readResult(creatorServer,"plan_presale",implicit);
      assert(automatic.ok);
      assert.equal(automatic.launch_program,creators[1].program);
      assert.equal(automatic.wallet_cap_bps,200);
      assert.equal(automatic.venue,"lean_amm_v2");
      const configBytes=Buffer.alloc(236);
      configBytes.set(Buffer.from("daf42168cbcb2b6f","hex"));
      configBytes.writeBigUInt64LE(2500n,12);
      setAccount(world,String(stableNet.cpmmTiers[0]),{owner:String(stableNet.cpmm),data:configBytes,lamports:2000000});
      for (const venue of ["raydium","meteora"]) {
        const explicit=await readResult(creatorServer,"plan_presale",{...implicit,venue});
        assert(explicit.ok);
        assert.equal(parse(draftOf(explicit)).venue,venue==="raydium"?LV.CPMM:LV.DAMM);
        assert.equal(explicit.wallet_cap_bps,undefined);
      }
      const reviewedBytes=Buffer.from("reviewed fixture"),seed=Buffer.from("treasury");
      const reviewed=install(addr("reviewed protocol"),reviewedBytes,16);
      const controlled=addr("controlled mint");
      setAccount(world,controlled,{owner:M.TOKEN,data:mintData({supply:whole,mintAuthority:wallet}),lamports:2000000});
      fixtureAta(controlled,wallet,whole);
      const [destination,bump]=M.findProgramAddress([seed],reviewed.program);
      const paddedHash=createHash("sha256").update(reviewedBytes).update(Buffer.alloc(16)).digest("hex");
      const protocol={program:reviewed.program,destination,seed_hex:seed.toString("hex"),program_data_sha256:paddedHash,
        token_bps:1000,pool_bps:6000};
      const request={...implicit,mint:controlled,lp_to:"protocol",mint_authority:"protocol",protocol};
      const handover=await readResult(creatorServer,"plan_presale",request);
      assert(handover.ok && handover.protocol.lp_rights);
      assert.equal(handover.review_and_sign_link,null);
      assert.equal(handover.protocol.bump,bump);
      assert.equal(handover.split.at_minimum.pool_offer_sol,"0.6");
      assert.equal(handover.split.at_minimum.protocol_offer_sol,"0.35");
      assert.equal(handover.split.at_maximum.protocol_offer_sol,"7");
      for (const amounts of [{min_sol:"1",max_sol:"20"},{min_usdc:"1",max_usdc:"20"}]) {
        const built=await readResult(creatorServer,"build_announce",{wallet,protocol,mint:controlled,lp_to:"protocol",
          mint_authority:"protocol",...amounts});
        assert.deepEqual(built.protocol,handover.protocol);
        const tx=VersionedTransaction.deserialize(Buffer.from(built.transaction_base64,"base64"));
        const instructions=tx.message.compiledInstructions;
        assert(instructions.some(i=>String(tx.message.staticAccountKeys[i.programIdIndex])===M.TOKEN && i.data[0]===6));
        const wire=Buffer.from(instructions.at(-1).data);
        assert.equal(wire[42],1);
        assert.equal(wire[45],bump);
        assert.equal(wire.readBigUInt64LE(34),6000n);
        assert.equal(wire[64],LV.PROTOCOL);
        assert.equal(wire.readBigUInt64LE(65),whole/10n);
        assert.equal(M.b58encode(wire.slice(100,132)),reviewed.program);
        assert.equal(wire.slice(132,164).toString("hex"),paddedHash);
        assert.deepEqual(wire.slice(164,164+seed.length),seed);
        assert.equal(M.b58encode(wire.slice(240,272)),destination);
      }
      for (const tool of ["plan_presale","build_announce"]) {
        for (const patch of [{program_data_sha256:reviewed.build},{seed_hex:"ab"},{destination:wallet},{seed_hex:"ZZ"}])
          await reject(creatorServer,tool,{...request,protocol:{...protocol,...patch}},/ProgramData hash|destination|seed_hex/);
        await reject(creatorServer,tool,{...implicit,mint_authority:"protocol"},/reviewed protocol/);
        await reject(creatorServer,tool,{...implicit,lp_to:"protocol"},/reviewed protocol/);
        await reject(creatorServer,tool,{...request,venue:"raydium"},/Lean AMM v2/);
      }
      const announced=addLaunch(world,{program:creators[0].program,name:"handover",
        token:{name:"Protocol",symbol:"P",decimals:6},net:stableNet,l:{venue:4,poolBps:6000n,
          announced:now-100000,start:now-100,end:now+100,deadline:now+172900,raised:coin,soft:coin,hard:2n*coin,
          protocol:{program:reviewed.program,destination,hash:paddedHash,seed,destBump:bump},mintMode:1,lpToProtocol:true,
          table:[{kind:1,amount:2000000n},{kind:2,amount:1200000n},{kind:4,amount:100000n}]}});
      world.accounts.get(announced.launch).data.set(rawFees.slice(0,42),602);
      const checkHandover=()=>readResult(creatorServer,"check_presale",{presale:announced.launch});
      const verified=await checkHandover();
      const reviewHandover=()=>readResult(creatorServer,"review_fair_launch",{presale:announced.launch});
      const reviewOK=await reviewHandover();
      assert.equal(reviewOK.protocol?.verified_handover,true);
      assert(reviewOK.follow_up_on_lean_mcp.some(x=>x.arguments.address===reviewed.program));
      assert.equal(reviewOK.replay.applicable_source_proofs,false);
      assert.equal(reviewOK.replay.source_proofs,"not_applicable");
      assert(verified.protocol.mint_authority && verified.protocol.lp_rights);
      assert.equal(verified.protocol.program_data_sha256,paddedHash);
      assert.equal(verified.protocol.destination,destination);
      assert.equal(verified.protocol.quote_if_finalized_sol,"0.35");
      assert(verified.checks.find(c=>c.check.startsWith("Frozen protocol")).ok);
      assert(!verified.checks.find(c=>c.check==="mint has no mint authority").ok);
      install(reviewed.program,reviewedBytes,16,wallet);
      await reject(creatorServer,"build_announce",request,/frozen protocol/);
      assert(!(await checkHandover()).checks.find(c=>c.check.startsWith("Frozen protocol")).ok);
      const badHandover=await reviewHandover();
      assert.equal(badHandover.protocol.verified_handover,false);
      assert(badHandover.findings.some(x=>x.id==="handover"&&x.severity==="unknown"));
      const sampleMint=addr("tax mint");
      const data=mintData({mintAuthority:wallet,freezeAuthority:wallet,supply:whole,extensions:[[1,108],[12,32],[14,64]]});
      data.set(M.b58decode(wallet),170);
      data.set(M.b58decode(delegate),202);
      data.writeBigUInt64LE(50000n,250);
      data.writeUInt16LE(275,258);
      data.writeBigUInt64LE(50n,260);
      data.writeBigUInt64LE(75000n,268);
      data.writeUInt16LE(500,276);
      data.set(M.b58decode(delegate),282);
      data.set(M.b58decode(wallet),318);
      data.set(M.b58decode(hook),350);
      const validation=String(hookKeys(hook,sampleMint)[1]),counter=addr("hook counter");
      const manifest=Buffer.alloc(51);
      manifest.set(createHash("sha256").update("spl-transfer-hook-interface:execute").digest().slice(0,8));
      manifest.writeUInt32LE(39,8);
      manifest.writeUInt32LE(1,12);
      manifest.set(M.b58decode(counter),17);
      manifest[50]=1;
      setProgram(world,hook,{so:Buffer.from("offline hook")});
      setAccount(world,validation,{owner:hook,data:manifest,lamports:1000000});
      setAccount(world,sampleMint,{owner:M.TOKEN_2022,data,lamports:3000000});
      setAccount(world,M.ataAddress(wallet,sampleMint,M.TOKEN_2022),{owner:M.TOKEN_2022,
        data:tokenAccount(sampleMint,wallet,whole),lamports:2000000});
      const noWallet=await readResult(native,"plan_presale",{mint:sampleMint,min_sol:1,max_sol:2,venue:"lean_amm"});
      assert(!noWallet.ok && !noWallet.review_and_sign_link);
      assert.match(noWallet.problems.join(" "),/extensions/);
      for (const {request,capped,usdc,fill} of nativePlans) {
        const args={...request,...custom,...(capped ? {} : {wallet_cap_bps:0}),mint:sampleMint,venue:fill?"lean_amm":"lean_amm_v2"};
        const plan=await readResult(creatorServer,"plan_presale",args);
        assert(plan.ok && !plan.preview_only,JSON.stringify(plan.problems));
        assert.equal(plan.launch_program,creators[+capped].program);
        assert.deepEqual(plan.swap_fee,detail);
        assert.equal(plan.token_controls.transferFee.older.maxFee,"50000");
        assert.equal(plan.token_controls.transferFee.newer.bps,500);
        assert.equal(plan.token_controls.permanentDelegate,delegate);
        assert.equal(plan.token_controls.transferHookAuthority,wallet);
        assert.equal(plan.token_controls.transferHook,hook);
        assert.equal(plan.net_deposit_units,String(whole-50000n-BigInt(plan.split.rounding_burn_base_units)));
        const draft=parse(draftOf(plan));
        assert.equal(payloadOf(plan).v,5);
        assert.deepEqual(draft.ammV2Fees,fees);
        assert.equal(draft.mintMode,2);
        assert.equal(draft.walletCapBps,0);
        assert.equal(plan.wallet_cap_mode,capped?"fixed":"off");
        assert.equal(draft.customToken,true);
        for (const patch of [{v:4},{walletCapBps:undefined},{walletCapBps:-1},{walletCapBps:10001},{walletCapBps:2,walletCap:"1"},{ammV2Fees:undefined},{ammV2Fees:"A".repeat(99)},{mintMode:1},{customToken:"false"}])
          assert.throws(()=>parse("#draft="+Buffer.from(JSON.stringify({...payloadOf(plan),...patch})).toString("base64url")));
        const built=await readResult(creatorServer,"build_announce",args);
        assert.deepEqual(built.swap_fee,detail);
        assert.equal(built.mint_authority,"retain");
        const tx=VersionedTransaction.deserialize(Buffer.from(built.transaction_base64,"base64"));
        const ix=tx.message.compiledInstructions.at(-1);
        assert.equal(String(tx.message.staticAccountKeys[ix.programIdIndex]),creators[+capped].program);
        assert(tx.serialize().length<=1232);
        assert.deepEqual([ix.data[0],ix.data[42],ix.data[43],ix.data[196]],[+usdc,2,1,+fill]);
        assert.deepEqual([...ix.accountKeyIndexes.slice(-3)].map(i=>String(tx.message.staticAccountKeys[i])),[counter,hook,validation]);
        assert.deepEqual(ix.data.slice(198,240),rawFees.slice(0,42));
        assert.deepEqual(ix.data.slice(272,304),rawFees.slice(42));
        assert.equal(ix.data.length,capped?312:304);
        const amt=usdc?1000000n:coin;
        const record=addLaunch(world,{program:built.launch_program,name:"creator "+usdc+capped+fill,token:{name:"Test",symbol:"S",decimals:6},
          usdc:usdc?stableMint:null,net:stableNet,l:{venue:4,poolBps:9500n,announced:now-100000,start:now-100,
          end:now+100,deadline:now+172900,raised:amt,soft:amt,hard:2n*amt,terms:{fill:+fill},
          table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
        const launchBytes=world.accounts.get(record.launch).data;
        if(capped) launchBytes.writeUInt32LE(Number(amt),356);
        launchBytes.set(rawFees.slice(0,42),602);
        for (const [i,offset] of [388,404,420,436,468].entries()) launchBytes.set(rawFees.slice(42+4*i,46+4*i),offset);
        launchBytes.set([2,1],464);
        world.accounts.get(record.mint).data=data;
        const current=await readResult(creatorServer,"check_presale",{presale:record.launch});
        const evaluate=options=>readResult(creatorServer,"review_fair_launch",{presale:record.launch,...options});
        const review=await evaluate({expected_mint:record.mint,expected_launcher:current.launcher,require_wallet_cap:true,
          require_revoked_authorities:true,max_opening_fee_bps:200});
        assert.equal(review.snapshot?.slot,1234);
        assert.equal(review.snapshot.commitment,"finalized");
        assert.equal(review.release.matched,true);
        assert.equal(review.release.settlement_dependency.verified,true);
        assert.equal(review.replay.family,"creator");
        assert.equal(review.replay.revision,creatorReplay.revision);
        assert.equal(review.replay.source_proofs,capped?"not_run":"not_applicable");
        assert.equal(review.replay.local.command,"node scripts/replay-fair-launch.mjs "+record.launch+" "+built.launch_program+" "+record.mint);
        assert.equal(review.status,"stop");
        assert.equal(review.policy_status,"unmet");
        assert.equal(review.policy.find(x=>x.id==="require_wallet_cap").status,capped?"met":"unmet");
        assert.equal(review.policy.find(x=>x.id==="require_revoked_authorities").status,"unmet");
        assert(review.policy.filter(x=>x.id.startsWith("expected_")).every(x=>x.status==="met"));
        assert.equal(review.token.name,null);
        assert(!("transactions" in review));
        for(const id of ["issuance","freeze","delegate","tax","hook","amm_upgrade"])
          assert(review.findings.some(x=>x.id===id),id);
        if(!usdc && !fill){
          for(const options of [{expected_mint:wallet},{expected_launcher:delegate},{max_opening_fee_bps:0}])
            assert.equal((await evaluate(options)).policy_status,"unmet");
          const vault=world.accounts.get(String(L.decodeLaunch(launchBytes).vault)).data;
          const old=vault.readBigUInt64LE(64);
          vault.writeBigUInt64LE(1n,64);
          assert((await evaluate()).findings.some(x=>x.id==="allocation_shortfall"&&x.severity==="stop"));
          vault.writeBigUInt64LE(old,64);
          const pd=world.accounts.get(String(L.programData(built.launch_program))).data;
          pd[100]^=1;
          const corrupted=await evaluate();
          assert.equal(corrupted.replay,null);
          assert.equal(corrupted.status,"stop");
          pd[100]^=1;
          pd[12]=1;
          assert.equal((await evaluate()).replay,null);
          pd[12]=0;
          const clock=world.accounts.get(LV.CLOCK).data;
          clock.writeBigInt64LE(BigInt(now)-200n,32);
          assert.equal((await evaluate()).status,"unknown");
          clock.writeBigInt64LE(BigInt(now),32);
        }
        assert.deepEqual(current.pool.swap_fee,detail);
        assert.equal(current.token.controls.permanentDelegate,delegate);
        assert.equal(current.token.mint_mode,"retain");
        assert.equal(current.amm_v2_evidence,null);
        assert.match(current.flags.join(" "),/permanent delegate/);
        searched=[record.launch];
        const [card]=(await creatorServer.previewPresales()).presales;
        assert.equal(card.presale,record.launch);
        assert.equal(card.mint_mode,"retain");
        assert.equal(card.token_supply,current.token.supply);
        assert.equal(card.wallet_cap,capped?"1":null);
        assert(card.custom_token && card.adjustable && card.virtual_curve && card.variable_fee);
        assert.equal(card.trade_fee_ppb,Number(fees.cliff));
        assert(card.opening_pool_fdv.current>0);
        assert.deepEqual(card.opening_pool_fdv,current.opening_pool_fdv);
      }
      const manifestAccount=world.accounts.get(validation);
      const hookRequest={...nativePlans[0].request,...custom,mint:sampleMint};
      manifestAccount.data[49]=1;
      await reject(creatorServer,"build_announce",hookRequest,/signer/);
      manifestAccount.data[49]=0;
      manifestAccount.owner=addr("wrong hook");
      await reject(creatorServer,"build_announce",hookRequest,/list owner/);
      manifestAccount.owner=hook;
      const make=await readResult(creatorServer,"plan_presale",{...sample,...custom,token:{...sample.token,extensions}});
      assert(make.ok);
      const mintDraft=parse(draftOf(make));
      assert.equal(mintDraft.walletCapBps,200);
      assert.equal(mintDraft.walletCap,undefined);
      assert.equal(make.wallet_cap_pct,"2");
      assert.equal(make.wallet_cap_sol,"0.01");
      assert.equal(make.launch_program,creators[1].program);
      assert.equal(mintDraft.tm.extensions.permanentDelegate,delegate);
      assert.equal(mintDraft.tm.extensions.transferFee.maxFee,(1n<<64n)-1n);
      for (const usdc of [false,true]) {
        const terms=usdc ? {min_usdc:"1",max_usdc:"20"} : {min_sol:"1",max_sol:"20"};
        const input={...terms,venue:"lean_amm_v2",mint:saleMint,wallet};
        const plan=await readResult(creatorServer,"plan_presale",input);
        assert.equal(plan.wallet_cap_mode,"percentage");
        assert.equal(plan.wallet_cap_bps,200);
        assert.equal(plan[usdc?"wallet_cap_usdc":"wallet_cap_sol"],"0.02");
        assert.equal(plan[usdc?"minimum_deposit_usdc":"minimum_deposit_sol"],usdc?"0.02":"0.01");
        assert.equal(parse(draftOf(plan)).walletCapBps,200);
        const built=await readResult(creatorServer,"build_announce",{...input,wallet_cap_bps:123});
        assert.equal(built.wallet_cap_pct,"1.23");
        const ix=VersionedTransaction.deserialize(Buffer.from(built.transaction_base64,"base64")).message.compiledInstructions.at(-1);
        const wire=Buffer.from(ix.data);
        assert.equal(wire.length,314);
        assert.equal(wire.readBigUInt64LE(304),0n);
        assert.equal(wire.readUInt16LE(312),123);
        const amt=usdc?1000000n:coin;
        const record=addLaunch(world,{program:creators[1].program,name:"percentage "+usdc,token:{name:"Share",symbol:"S",decimals:6},
          usdc:usdc?stableMint:null,net:stableNet,l:{venue:4,poolBps:9500n,announced:now-100000,start:now-100,
          end:now+100,deadline:now+172900,raised:3n*amt,soft:amt,hard:20n*amt,
          table:[{kind:1,amount:2000000n},{kind:2,amount:1900000n}]}});
        const account=world.accounts.get(record.launch).data;
        account.writeUInt16LE(200,14);
        account.writeUInt32LE(Number(amt/50n),356);
        account.set(rawFees.slice(0,42),602);
        const snapshot=await readResult(creatorServer,"check_presale",{presale:record.launch});
        assert.equal(snapshot.raise.wallet_cap_bps,200);
        assert.equal(snapshot.raise[usdc?"wallet_cap_usdc":"wallet_cap_sol"],"0.06");
        const buy={wallet,presale:record.launch,[usdc?"amount_usdc":"amount_sol"]:"0.06"};
        const order=await readResult(creatorServer,"build_buy",buy);
        assert.equal(order[usdc?"estimated_wallet_remaining_after_usdc":"estimated_wallet_remaining_after_sol"],"0.0012");
        await reject(creatorServer,"plan_presale",{...input,wallet_cap_bps:1,[usdc?"wallet_cap_usdc":"wallet_cap_sol"]:"1"},/fixed wallet cap/);
        for (const wallet_cap_bps of [-1,0.2,10001,"2"]) await reject(creatorServer,"plan_presale",{...input,wallet_cap_bps},/integer/);
      }
      const partial=localServer({scheduled:{ammV2Fees:creators[0],capped:{ammV2:release[1]}}},mainnet);
      await reject(partial,"plan_presale",{...sample,...custom,wallet_cap_sol:"1"},/No configurable/);
      await reject(creatorServer,"plan_presale",{...sample,amm_v2_fees:{...feeArgs,virtual_quote_units:String((1n<<64n)-1n)}},/overflow/);
      console.log("Creator MCP verified both SOL and USDC across wallet caps, fill rules, transfer tax and pool settings");
    }
    const ammData=world.accounts.get(String(L.programData(LV.NATIVE_AMM))).data;
    ammData[ammData.length-1]=1;
    await reject(liveFixture,"build_announce",nativePlans[0].request,/Wrong v2 program/);
  } finally { Date.now=originalDate; }
}
assert(!fixtureMethods.includes("sendTransaction"));
console.log("MCP HTTP, replay and draft checks passed");
