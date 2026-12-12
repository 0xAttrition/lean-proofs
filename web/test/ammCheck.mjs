// Offline tests for the two-reader build check. Pass a local ELF as argv[2]
// to include exact-build and modified-byte tests without shipping a binary.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { checkRelease,inspectRelease,dataAddress,loader,expectedAuthority } from "../src/ammCheck.js";
import { ammEvidence as e } from "../src/ammEvidence.js";
import { viewOfPath } from "../src/routes.js";
import { resolve } from "./site.mjs";
assert.deepEqual(viewOfPath("/amm-v2"),["amm",null]);
assert.deepEqual(viewOfPath("/amm-v2","",true),["launch","amm-v2"]);
assert(resolve("proofs.leanclient.app","/amm-v2").file.endsWith("index.html"));
assert(resolve("proofs.leanclient.app",e.archive).file.endsWith(".tar.gz"));
const owner=loader.toBase58();
const prog=Buffer.alloc(36);prog.writeUInt32LE(2);new PublicKey(dataAddress).toBuffer().copy(prog,4);
const elf=process.argv[2]?readFileSync(process.argv[2]):null;
const code=Buffer.alloc(45+2*e.size);code.writeUInt32LE(3);code.writeBigUInt64LE(25n,4);
code[12]=1;new PublicKey(expectedAuthority).toBuffer().copy(code,13);
elf?.copy(code,45);
const p={data:prog,owner,executable:true},d={data:code,owner,executable:false};
assert.equal((await inspectRelease([null,null])).status,"absent");
assert.equal((await inspectRelease([p,null])).status,"invalid");
assert.equal((await inspectRelease([p,p])).status,"invalid");
assert.equal((await inspectRelease([p,{...d,owner:e.program}])).status,"invalid");
assert.equal((await inspectRelease([{...p,executable:false},d])).status,"invalid");
const mutation=Buffer.from(code);mutation[77]^=8;
assert.equal((await inspectRelease([p,{...d,data:mutation}])).status,"mismatch");
const padding=Buffer.from(code);padding[45+e.size]=1;
assert.equal((await inspectRelease([p,{...d,data:padding}])).status,"mismatch");
const row=r=>({...r,data:[r.data.toString("base64"),"base64"]});
const fetcher=async (id,opts)=>{
  const {method,params}=JSON.parse(opts.body);
  if(id==="fail")throw Error("No response");
  if(method==="getGenesisHash") return Response.json({result:id==="other"?"other":"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"});
  assert.equal(method,"getMultipleAccounts");assert.deepEqual(params[0],[e.program,dataAddress]);
  assert.equal(params[1].commitment,"finalized");
  return Response.json({result:{context:{slot:27},value:id==="vacant"?[null,null]:[row(p),row(d)]}});
};
for(const [sources,state] of [
  [["a","a"],"incomplete"],[["a","fail"],"incomplete"],[["other","a"],"cluster"],
  [["a","vacant"],"disagree"],[["a","b"],elf?"match":"mismatch"]
])assert.equal((await checkRelease(sources,fetcher)).status,state);
if(elf) {
  assert.equal(elf.length,e.size);
  for(const length of [45+e.size,45+2*e.size]){
    const test=await inspectRelease([p,{...d,data:code.subarray(0,length)}]);
    assert.equal(test.status,"match");assert.equal(test.hash,e.sha256);assert.equal(test.slot,"25");
  }
  const changed=Buffer.from(code);changed[12]=0;
  assert.equal((await inspectRelease([p,{...d,data:changed}])).status,"authority");
}
console.log("AMM evidence routing and two-reader verification passed",elf?"with exact local ELF":"with synthetic accounts");
