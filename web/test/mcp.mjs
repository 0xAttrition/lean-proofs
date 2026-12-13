import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import handler from "../api/mcp.js";
import previewHandler from "../api/presales.js";
import { tools as hostedTools } from "../src/hostedLaunch.js";
import { launchTools } from "../src/mcp.js";
import { v5SourceFor } from "../src/launchpage.js";
import { CAP_SOURCE, capBuilds, capBuildMatches, capSourceFor } from "../src/walletCapEvidence.js";
import { readDraft } from "../src/draft.js";
import * as L from "../src/launch.js";
import * as LV from "../src/launchverify.js";
import { newWorld, addr, setAccount, setProgram } from "../../server/test/world.mjs";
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
assert.deepEqual(replaySchema.properties.family.enum,["v5","wallet_caps"]);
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
const venueNames={1:"lean_amm",2:"raydium",3:"meteora"};
const about=JSON.parse((await call("about")).content[0].text);
assert.deepEqual(about.programs,hostedMain.programs.map(p=>({
  program:p.program,venue:venueNames[p.venue],size:p.size,build_sha256:p.build,wallet_caps:!!p.walletCaps
})));
assert.deepEqual(steps[1].published.map(p=>p.program),hostedMain.programs.filter(p=>!p.walletCaps).map(p=>p.program));
const hostedCaps=hostedMain.programs.filter(p=>p.walletCaps);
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
const previewPins=structuredClone(win.LPM.launches);
for (const pin of Object.values(previewPins)) delete pin.capped;
for (const cluster of ["mainnet-beta","devnet"]) {
  const original=LV.pinnedLaunches(win.LPM.launches,cluster).programs.filter(p=>!p.walletCaps);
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
const tools=launchTools({pins:win.LPM.launches,verify:{"mainnet-beta":["https://fixture.invalid"]},
  fetchFn: async()=>new Response(JSON.stringify({result:{value:[null]}}))});
const plan=await tools.call("plan_presale",{token:{name:"Sample",symbol:"SMP",supply:"1000000000"},min_sol:1,max_sol:2,venue:"lean_amm",stop_at_max:true});
assert(!plan.isError);
assert.match(JSON.parse(plan.content[0].text).warnings.join(" "), /rent minimum/);
const link=new URL(JSON.parse(plan.content[0].text).review_and_sign_link);
assert.equal(link.origin+link.pathname,"https://leanclient.app/presales/new");
const parse=h=>readDraft(h,"mainnet-beta");
assert.equal(parse(link.hash).tm.name,"Sample");
assert.equal(parse(link.hash).fill,1);
assert.throws(()=>readDraft(link.hash,"devnet"));
assert.throws(()=>parse("#draft=%"));
const raw=JSON.parse(Buffer.from(link.hash.slice(7),"base64url"));
const changed=patch=>parse("#draft="+Buffer.from(JSON.stringify({...raw,...patch})).toString("base64url"));
assert.equal(raw.v,1);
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
  assert.equal(answer.isError, undefined);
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
const replayTools=pins=>launchTools({pins,verify:{},fetchFn:async()=>{reads++;throw Error("unexpected read");}});
const releaseTools=replayTools(releasePins);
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
    else if (method === "getMultipleAccounts") result = {value:params[0].map(k=>{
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
// The home feed only exposes open and upcoming sales using the pinned program and network.
const home = localServer({amm:legacy,capped:{amm:capPin}}, "mainnet-beta");
searched=[open.launch, done.launch, capSale.launch];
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
assert(!preview.presales.some(p => p.presale === done.launch));
assert(preview.presales.every(p => p.currency === "SOL" && p.phase === "open"));
searched=[];
assert.deepEqual((await home.previewPresales()).presales,[]);
const savedPreview=hostedTools.previewPresales;
async function getPreview(method) {
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(o){this.body=o;},end(){}};
  await previewHandler({method,query:{cluster:"devnet"}},res);
  return res;
}
try {
  hostedTools.previewPresales=async (...args)=>{assert.deepEqual(args,[]);return preview;};
  assert.equal((await getPreview("POST")).code,405);
  const response=await getPreview("GET");
  assert.equal(response.code,200);
  assert.equal(response.headers["Access-Control-Allow-Origin"],"https://leanclient.app");
  assert.deepEqual(response.body,preview);
  hostedTools.previewPresales=async ()=>{throw Error("private provider error");};
  const unavailable=await getPreview("GET");
  assert.equal(unavailable.code,503);
  assert.equal(unavailable.headers["Cache-Control"],"no-store");
  assert.deepEqual(unavailable.body,{error:"Presale data unavailable"});
} finally { hostedTools.previewPresales=savedPreview; }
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
assert(!fixtureMethods.includes("sendTransaction"));
console.log("MCP HTTP, replay and draft checks passed");
