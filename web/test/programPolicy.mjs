import {strict as assert} from "node:assert";
import {test} from "node:test";
import * as M from "../src/market.js";
import {assess,validPolicy,parseDeployment} from "../src/programPolicy.js";
import {ammEvidence as e} from "../src/ammEvidence.js";
import {statementOptions,releaseInfo,scheduledLaunchInfo} from "../src/policyUI.js";
import handler from "../api/assess.js";
import {nativeBuilds,nativeSource} from "../src/ammV2Evidence.js";
import {scheduledBuilds,scheduledSource} from "../src/scheduledEvidence.js";

const address=e.program, value="a".repeat(64), other="b".repeat(64);
const live={code_sha256:value,frozen:true,authority:null,slot:1234,amm_release_match:true};
const row={cluster:"mainnet-beta",address,name:"DO_NOT_RETURN",properties:[],free_proofs:[]};
const opts=(extra={})=>({get:async()=>({program:row}),read:async()=>({runtime:{now:100},live}),...extra});
test("policy rejects alternate networks, URLs, duplicates and empty policies before any read",async()=>{
  for (const a of [{address:"../"},{address,cluster:"devnet"},{address,rpc:"fake"},{address,require_frozen:false},
    {address,code_sha256:"1"},{address,statement_hashes:[value,value]},{address,statement_hashes:[1]},
    {address,require_frozen:1},{address,amm_claims:["../../"]},{address,amm_claims:Array(7).fill("source-solvent")}]){
    assert.equal(validPolicy(a),false);
    await assert.rejects(assess(a,opts({get:()=>assert.fail()})),RangeError);
  }
  const res={setHeader(){},status(n){this.n=n;return this;},json(x){return x;}};
  for(const [method,headers,body,code] of [["GET",{},null,405],["POST",{origin:"https://invalid.example"},null,403],
    ["POST",{"content-type":"application/json"},{address,transfer:1},400],["POST",{"content-type":"application/json"},"x".repeat(4200),413]]){
    await handler({method,headers,body},res);assert.equal(res.n,code);
  }
});
test("read errors, disagreement and the wrong listing cannot yield a match",async()=>{
  assert.equal((await assess({address},opts())).status,"met");
  for(const o of [{read:()=>{throw Error("sensitive reader detail")}}, {get:async()=>({program:{...row,address:"wrong"}})}]){
    const result=await assess({address},opts(o));
    assert.equal(result.status,"unknown");assert(!JSON.stringify(result).includes("sensitive"));
  }
  const x=await assess({address,code_sha256:other},opts());
  assert.equal(x.status,"unmet");assert(!JSON.stringify(x).includes("DO_NOT_RETURN"));
});
test("registry flags, counts, stale claims and unsigned receipts cannot pass",async()=>{
  const record={id:other,statement_hash:value,program:address,state:"accepted",title:"example",verdict:{signed:true}};
  const sample={...row,counts:{model:999},properties:[{...record,counts:true,superseded:true}],free_proofs:[record,record]};
  const result=await assess({address,statement_hashes:[value]},opts({get:async()=>({program:sample})}));
  assert.equal(result.status,"unknown");
  assert.equal((await assess({address,statement_hashes:[value]},opts())).status,"unmet");
  assert.equal(statementOptions(sample).size,1);
  assert.equal(releaseInfo(sample,null).compiled,true);
});
test("only selected release proofs and matching bytes apply",async()=>{
  for (const c of e.claims) {
    const r=await assess({address,amm_claims:[c.id]},opts());
    assert.equal(r.status,c.kind==="replay"?"unmet":"met");
  }
  assert.equal((await assess({address,amm_claims:["fake-claim"]},opts())).status,"unmet");
  const read=async()=>({runtime:{now:100},live:{...live,frozen:false,amm_release_match:false}});
  assert.equal((await assess({address},opts({read}))).status,"unmet");
  assert.equal((await assess({address,require_frozen:false,code_sha256:value},opts({read}))).status,"met");
  assert.equal((await assess({address,require_frozen:false,amm_claims:["compiled-swap-covered"]},opts({read}))).status,"unmet");
});
test("loader, derived address, authority and trimming are checked separately",()=>{
  const owner="BPFLoaderUpgradeab1e11111111111111111111111",pd=M.findProgramAddress([M.key(address)],owner)[0];
  const a=Buffer.alloc(36),b=Buffer.alloc(55);
  a.writeUInt32LE(2);a.set(M.key(pd),4);b.writeUInt32LE(3);b.writeBigUInt64LE(32n,4);b.set([127,69,76,70,1],45);
  const clients=[{owner,executable:true,data:a},{owner,executable:false,data:b}];
  const parse=()=>parseDeployment(address,clients,123);
  assert.equal(parse().frozen,true);assert.equal(parse().code_length,5);
  assert.equal(parse().amm_release_match,false);
  const exact=M.hex(M.sha256(b.subarray(45,52)));
  assert.equal(parse().matchesBuild(7,exact),true);
  assert.equal(parse().matchesBuild(5,exact),false);
  assert.equal(parse().matchesBuild(12,exact),false);
  assert(!JSON.stringify(parse()).includes("matchesBuild"));
  b[54]=1;assert.equal(parse().matchesBuild(7,exact),false);b[54]=0;
  b[12]=1;b.set(M.key(address),13);assert.equal(parse().authority,address);
  b[12]=2;assert.throws(parse);b[12]=0;
  a[4]^=1;assert.throws(parse);a[4]^=1;
  clients[0].executable=false;assert.throws(parse);
});


import checkedResponse from "../src/policyResponse.cjs";
test("responses must contain precisely the requested criteria, proof scope and receipt",async()=>{
  const q={address,amm_claims:["compiled-create-fresh"],code_sha256:value};
  const a=JSON.parse(JSON.stringify(await assess(q,opts())));
  assert(checkedResponse(a,q,e,100));
  assert(!checkedResponse(a,q,e,301));
  for(const mutate of [r=>r.checks.shift(),r=>r.policy.address="x",r=>r.finalized.slot=0,
    r=>r.checks[2].scope="source",r=>r.checks[2].archive_sha256=other,r=>r.checks[2].limits="",
    r=>r.checks[2].id="missing",r=>r.checks[2].receipt="elsewhere",r=>r.finalized.authority=address]){
    const r=structuredClone(a);mutate(r);assert(!checkedResponse(r,q,e,100));
  }
  const extra={...q,statement_hashes:[value]};
  a.policy.statement_hashes=[value];
  a.checks.push({name:"statement",statement_hash:value,status:"met",preflight:other,
    scope:"model",receipt:"https://proofs.leanclient.app/proofs/"+value,verdict_sha256:value,
    sanity_satisfiable:true,sanity_discriminates:false,build_sha256:null});
  assert(checkedResponse(a,extra,e,100));
  for(const key of ["receipt","scope","statement_hash","preflight","sanity_satisfiable","verdict_sha256"]) {
    const r=structuredClone(a);delete r.checks.at(-1)[key];assert(!checkedResponse(r,extra,e,100));
  }
});


test("Directory separates native Fair Launch source replays from scheduled, AMM and legacy evidence",()=>{
  for(const pin of [...scheduledBuilds,...nativeBuilds]) {
    const name=["amm","cpmm","damm","ammV2"][pin.venue-1], native=pin.venue===4;
    const selected={program:pin.program,build:pin.build,size:pin.size};
    const group={[name]:selected};
    const pins={scheduled:pin.walletCaps?{capped:group}:group};
    const p={cluster:"mainnet-beta",address:pin.program};
    const info=scheduledLaunchInfo(p,pins);
    assert.equal(info.native,native);
    assert.equal(info.name.includes("capped"),pin.walletCaps);
    assert.equal(info.name.includes("Lean AMM v2"),native);
    const release=releaseInfo(p,pins);
    assert.equal(release?.link,(native?nativeSource:scheduledSource)?.guide);
    assert.equal(release?.compiled,undefined);
    assert.equal(releaseInfo({...p,cluster:"devnet"},pins),null);
    for(const field of ["build","size"]) {
      const saved=selected[field];
      selected[field]=null;
      assert.equal(releaseInfo(p,pins),null);
      selected[field]=saved;
    }
    const wrong={scheduled:pin.walletCaps?group:{capped:group}};
    assert.equal(releaseInfo(p,wrong),null);
  }
});
