// No network or chain activity. Only authenticate synthetic proposal text.
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import * as M from "../src/market.js";
import {invariantFields,invariantMessage} from "../src/invariantMessage.js";
import {verifyProposal} from "../src/invariants.js";
import {invariantCredit} from "../src/invariantCredit.js";
import {viewOfPath} from "../src/routes.js";

const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const author=M.b58encode(publicKey.export({format:"der",type:"spki"}).subarray(-32));
const proposal={author,program:M.b58encode(M.sha256(new Uint8Array([1,2]))),
  statement_hash:"a".repeat(64),preflight_hash:"b".repeat(64),title:"Held funds cover liabilities",
  impact:"Withdrawals could become impossible.",violation:"A deposit credits more funds than were received.",
  source:"Example@12345 core",assumptions:"A single asset with exact transfers."};
const message=invariantMessage(proposal);
proposal.signature=M.b58encode(sign(null,message,privateKey));
assert.equal(verifyProposal(proposal),true);
assert.notDeepEqual(message,M.uploadMessage("mainnet-beta",proposal.statement_hash));
for(const key of invariantFields) {
  assert.equal(verifyProposal({...proposal,[key]:proposal[key]+"!"}),false);
  for(const bad of ["","unsafe\nfield","<b>untrusted</b>","https://invalid.example","invisible\u200dtext","A".repeat(481)])
    assert.throws(()=>invariantMessage({...proposal,[key]:bad}));
}
for(const key of ["statement_hash","preflight_hash"])
  assert.equal(verifyProposal({...proposal,[key]:"c".repeat(64)}),false);
assert.equal(verifyProposal({...proposal,program:proposal.author}),false);
assert.equal(verifyProposal({...proposal,author:proposal.program}),false);

const cluster="mainnet-beta", statement={programId:proposal.program,statementHash:proposal.statement_hash};
const checked={hash:proposal.preflight_hash,record:{kind:"preflight",cluster,result:"ok",
  program:proposal.program,statement_hash:proposal.statement_hash}};
const query="invariants?program="+proposal.program+"&statement="+proposal.statement_hash;
const credit=async (rows,patch={})=>invariantCredit(async path=>{
  assert.equal(path,query);
  return {cluster,proposals:rows,next:null,...patch};
},statement,checked);
assert.deepEqual(await credit([proposal]),{author,href:"/"+query});
assert.equal(await credit([],{}),null);
assert.equal(await credit([proposal,proposal]),null);
assert.equal(await credit([proposal],{cluster:"devnet"}),null);
assert.equal(await credit([proposal],{next:"a".repeat(64)}),null);
assert.equal(await invariantCredit(async()=>{throw Error("offline");},statement,checked),null);
for (const patch of [{signature:"??"},{author:proposal.program},{source:"Changed source text"},{title:"<script>"}])
  assert.equal(await credit([{...proposal,...patch}]),null);
// A valid wallet signature on a different proposal cannot attach credit here.
for (const patch of [{program:author},{statement_hash:"c".repeat(64)},{preflight_hash:"d".repeat(64)}]) {
  const other={...proposal,...patch};
  other.signature=M.b58encode(sign(null,invariantMessage(other),privateKey));
  assert(verifyProposal(other));
  assert.equal(await credit([other]),null);
}
for (const patch of [{kind:"proof"},{result:"error"},{statement_hash:"d".repeat(64)},{cluster:"devnet"},{program:author}]) {
  const api=async()=>({cluster,proposals:[proposal]});
  assert.equal(await invariantCredit(api,statement,{...checked,record:{...checked.record,...patch}}),null);
}
assert.deepEqual(viewOfPath("/invariants/","",false),["invariants",null]);
assert.equal(viewOfPath("/invariants","",true)[0],"launch");
console.log("Proposal consent, signature binding, review attribution, display limits and routing passed.");
