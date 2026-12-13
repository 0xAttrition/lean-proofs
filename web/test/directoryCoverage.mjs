import {test} from "node:test";
import {strict as assert} from "node:assert";
import {coverage,rankPrograms} from "../src/directoryCoverage.js";
import {embedLinks} from "../src/directoryTools.js";
import {listedProgram} from "../src/directoryRead.js";
import {b58encode} from "../src/market.js";
import {dataAddress,loader} from "../src/ammCheck.js";
import {ammEvidence} from "../src/ammEvidence.js";
import badge,{badgeState,badgeSvg} from "../api/directory-badge.js";
import history,{decodeEvents,getHistory} from "../api/deployments.js";

const hash="a".repeat(64),now=1_800_000_000, address=ammEvidence.program;
const item=(model,source=0,bytecode=0)=>({cluster:"mainnet-beta",address,records_here:true,build_match:bytecode?"match":"none",
  facts:{read_at:now-20,read_slot:200,frozen:"upgradeable",code_sha256:hash,programdata:dataAddress},
  free_count:1, counts:{bytecode,source,model,flagged:0,stale:0}});
const p=item(2),src=item(0,1),compiled=item(0,0,1);

test("lexicographic coverage, ties and filter-independent ranks",()=>{
  const many=item(1e6), tied=item(0,1), empty=item(0);
  empty.free_count=0;
  const rows=[p,tied,many,src,compiled,empty];
  const ranked=rankPrograms(rows,"coverage",now);
  assert.deepEqual(ranked.map(r=>r.rank),[1,2,2,4,5,null]);
  assert.deepEqual(ranked.map(r=>r.level),["Bytecode","Source","Source","Model","Model",""]);
  many.listed_at=50;
  assert.equal(rankPrograms(rows,"listed",now)[0].rank,4);
  const held=rankPrograms(rows,"coverage",now,x=>x===compiled);
  assert.equal(held.find(r=>r.p===compiled).rank,null);
  assert.equal(held.find(r=>r.p===src).rank,1);
  assert.equal(badgeState(p,hash,now)[0],"3 model claims");
  assert.equal(badgeState(compiled,hash,now)[0],"1 bytecode claim");
  assert.equal(badgeState(src,hash,now)[0],"1 source claim");
  assert.equal(badgeState(empty,hash,now)[0],"No receipts");
});
test("old, inconsistent or stale snapshots never get a positive badge or rank",()=>{
  for(const row of [
    {...p,cluster:"devnet"},{...p,records_here:false},{...p,counts:null},{...p,free_count:1.4},
    {...p,counts:{...p.counts,stale:1}},{...p,counts:{...p.counts,source:-5}},
    {...compiled,build_match:"none"},{...p,build_match:"stale"},{...p,build_match:"differs"},
    ...[{read_at:now-2701},{read_at:now+90},{read_slot:null},{code_sha256:"?"},{frozen:"closed"}].map(f=>({...p,facts:{...p.facts,...f}}))
  ]){
    assert.equal(coverage(row,now).level,"");
    assert.doesNotMatch(badgeState(row,hash,now)[0],/claim/);
  }
  assert.equal(badgeState(p,"b".repeat(64),now)[0],"Code changed");
  const links=embedLinks({...p,name:"<evil>"});
  assert.match(links.html,/&amp;build=/);
  assert.ok(links.md.includes(address+"&build="+hash));
  assert.doesNotMatch(links.html+links.md+badgeSvg("<evil>",badgeState(p,hash,now)),/evil/);
  assert.equal(embedLinks({...p,cluster:"devnet"}),null);
});
test("mainnet-only, fixed data source and no spoofable badge fields",async()=>{
  let count=0;
  const mock=async url=>{count++;assert.ok(url.endsWith("/api/programs/"+address+"?cluster=mainnet-beta"));return Response.json({program:{...p,address:dataAddress}})};
  for(const id of ["../x",address+"?cluster=devnet",null,[address]])assert.equal(await listedProgram(id,mock),null);
  assert.equal(count,0);
  await assert.rejects(listedProgram(address,mock),/mismatch/);
  const res={setHeader(){},status(v){this.n=v;return this},end(x){this.svg=x},json(){}};
  for(const endpoint of [badge,history]){
    await endpoint({method:"POST",query:{}},res);assert.equal(res.n,405);
    await endpoint({method:"GET",query:{program:"<evil>"}},res);assert.equal(res.n,400);assert.doesNotMatch(res.svg,/evil/);
  }
});
const signature=b58encode(Buffer.alloc(64,5)),entry={signature,err:null,slot:122};
function tx(tag,accounts){
  const data=Buffer.alloc(tag===2?12:4);data.writeUInt32LE(tag);
  return {transaction:{signatures:[signature],message:{accountKeys:[loader.toBase58(),address],
    instructions:[{programIdIndex:0,accounts,data:b58encode(data)}]}},meta:{err:null,loadedAddresses:{writable:[dataAddress],readonly:[]}},
    blockTime:now-200,slot:entry.slot};
}
test("history binds loader, ProgramData PDA, program, slot, signature and successful execution",async()=>{
  for(const [tag,accounts,type] of [[2,[0,2,1],"deploy"],[3,[2,1],"upgrade"],[4,[2],"authority"],[7,[2],"authority"],[5,[2,0,0,1],"close"]]){
    assert.equal(decodeEvents(tx(tag,accounts),entry,address)[0].type,type);
    assert.equal(decodeEvents(tx(tag,accounts),entry,dataAddress).length,0);
  }
  const sample=tx(3,[2,1]);
  assert.equal(decodeEvents(tx(3,[1,2]),entry,address).length,0);
  assert.equal(decodeEvents(tx(6,[2,1]),entry,address).length,0);
  assert.throws(()=>decodeEvents(sample,{...entry,slot:1},address));
  assert.throws(()=>decodeEvents(sample,{...entry,signature:"invalid"},address));
  assert.throws(()=>decodeEvents({...sample,meta:{err:"failed"}},entry,address));
  sample.transaction.message.instructions[0].programIdIndex=1;
  assert.deepEqual(decodeEvents(sample,entry,address),[]);
  let calls=0;
  const result=await getHistory(p,async m=>{
    if(m==="getSignaturesForAddress")return Array(99).fill(entry);
    calls++;if(calls===1)throw Error("No transaction");
    return tx(3,[2,1]);
  });
  assert.equal(calls,10);assert.equal(result.partial,true);assert.equal(result.events.length,1);
  await assert.rejects(getHistory({...p,facts:{programdata:address}},()=>assert.fail()));
});
