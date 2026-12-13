import assert from "node:assert/strict";
import {aheadOfIndex, directorySnapshot, deploymentStatus, differences, notifyWatched, programTimeline,
  readDeployment, watchChanges, watchedProgram} from "../src/directoryStatus.js";

const address="E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs";
const other="AE7m5Xh5aSFEBLsxV2Jukm87yswsC7QnNAt8iSvLkJEj";
const cluster="mainnet-beta", code="a".repeat(64), next="b".repeat(64);
const row={address,cluster,listed_at:1000,free_count:1,build_match:"match",
  facts:{frozen:"upgradeable",authority:other,last_deploy_slot:300,code_sha256:code,read_slot:500,read_at:2000},
  counts:{source:1,model:0,bytecode:1,stale:0},properties:[
    {bounty:other,statement_hash:code,subject:"bytecode",proven_at:1250,counts:true}],
  free_proofs:[{state:"accepted",program:address,statement_hash:next,id:code,created:1060,verdict:{at:1200}}]};
const edit=overrides=>({...row,facts:{...row.facts,...overrides}});
const same={slot:510,code_sha256:code,deploy_slot:300,frozen:false,authority:other};
const swapped={...same,code_sha256:next,deploy_slot:505};
const older=edit({read_slot:490,code_sha256:next});
assert.deepEqual(deploymentStatus(row,row,same).changes,[]);
assert.equal(deploymentStatus(row,row,same).stale,false);
assert.deepEqual(deploymentStatus(row,row,swapped).changes,["Code","Deployment"]);
assert.equal(deploymentStatus(row,row,swapped).stale,true);
assert.equal(deploymentStatus(row,row,{...same,deploy_slot:505}).codeChanged,true);
assert.equal(deploymentStatus(row,row,{...same,authority:null,frozen:true}).authorityChanged,true);
assert.equal(deploymentStatus(row,row,null).unavailable,true);
assert.equal(deploymentStatus(row,row,{...same,slot:490}).unavailable,true);
assert.equal(deploymentStatus(row,edit({frozen:"closed",code_sha256:null}),null).stale,true);
assert.equal(deploymentStatus(row,edit({code_sha256:null}),same).unavailable,true);
assert.equal(deploymentStatus(row,{...row,build_match:"differs"},same).stale,true);
assert.equal(deploymentStatus(row,{...row,counts:{...row.counts,stale:1}},same).stale,true);
assert.equal(deploymentStatus(row,{...row,free_count:0},same).proofsChanged,true);
assert.equal(deploymentStatus(row,{...row,properties:[]},same).proofsChanged,true);
assert.equal(deploymentStatus(row,{...row,properties:undefined,free_proofs:undefined},same).proofsChanged,false);
assert.deepEqual(differences(directorySnapshot(row),directorySnapshot(older)),[]);
assert.throws(()=>deploymentStatus(row,{...row,address:other},same));
assert.throws(()=>deploymentStatus(row,{...row,cluster:"devnet"},same));

const now=Math.floor(Date.now()/1000);
const response={address,cluster,status:"unmet",checked_at:now,finalized:same,
  policy:{address,require_frozen:true,code_sha256:code},
  checks:[{name:"immutable",status:"unmet"},{name:"code_sha256",status:"met"}]};
const from=body=>readDeployment(row,async(url,init)=>{
  assert.equal(url,"/api/assess");
  assert.equal(init.cache,"no-store");
  assert.deepEqual(JSON.parse(init.body),response.policy);
  return {ok:true,json:async()=>body};
});
assert.deepEqual(await from(response),{...same,checked:now});
for(const body of [{...response,address:other},{...response,cluster:"devnet"},{...response,checked_at:now-900},
  {...response,finalized:swapped},{...response,finalized:{...same,deploy_slot:600}},
  {...response,status:"unknown",checks:[]},{...response,status:"met"}])await assert.rejects(from(body));
await assert.rejects(readDeployment({...row,cluster:"devnet"},()=>assert.fail("unexpected network request")));

const history={program:address,cluster,partial:true,
  events:[{type:"upgrade",slot:300,at:1500,signature:"3".repeat(88)},
    {type:"authority",slot:399,at:null,signature:"4".repeat(88)},
    {type:"close",slot:350,at:1600,signature:"<img onerror=bad>"}]};
const events=programTimeline(row,history);
assert.deepEqual(events.map(e=>e.at),[2000,1500,1250,1200,1000,null]);
assert.equal(events.filter(e=>e.kind==="proof").length,2);
assert.equal(events[1].href,"https://explorer.solana.com/tx/"+"3".repeat(88));
assert.equal(events[2].href,"/bounties/"+other);
assert.equal(events[3].href,"/proofs/"+code);
assert.deepEqual(programTimeline({...row,cluster:"devnet"},history),[]);
assert.equal(programTimeline(row,{...history,program:other}).some(e=>e.kind==="loader"),false);
assert.equal(programTimeline({...row,free_proofs:[{...row.free_proofs[0],program:other}],properties:[{...row.properties[0],bounty:"<script>"}]}).length,2);

const storage=new Map(), nw=[];
globalThis.localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
globalThis.Notification=class{
  static permission="granted";
  constructor(title,options){nw.push({title,options})}
};
const key="lean.directory.watch.v1."+address;
assert.equal(watchedProgram(address),false);
storage.set(key,"broken");
assert.equal(watchedProgram(address),false);
const save=alerts=>storage.set(key,JSON.stringify({base:directorySnapshot(row),alerts}));
save(false);
assert.equal(watchedProgram(address),true);
assert.deepEqual(notifyWatched(row,swapped),["Code","Deployment"]);
assert.equal(aheadOfIndex(row),true);
assert.equal(aheadOfIndex({...row,facts:{...row.facts,read_slot:610,code_sha256:next,last_deploy_slot:505}}),false);
assert.equal(nw.length,0);
assert.deepEqual(watchChanges(row),["Code","Deployment"]);
assert.deepEqual(watchChanges({...row,cluster:"devnet"}),[]);
save(true);
notifyWatched(row,swapped);
notifyWatched(row,{...swapped,slot:540});
notifyWatched(row);
assert.equal(nw.length,1);
assert.deepEqual(notifyWatched({...row,free_count:2}),["Code","Deployment","Proofs"]);
assert.equal(nw.length,2);
assert.deepEqual(notifyWatched({...row,cluster:"devnet"}),[]);
assert.equal(nw.length,2);
console.log("Directory checks passed for mainnet deployment, delayed index, receipt changes, timeline and saved alerts.");
