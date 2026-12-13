// No network or chain activity. Only authenticate synthetic proposal text.
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import * as M from "../src/market.js";
import {invariantFields,invariantMessage} from "../src/invariantMessage.js";
import {verifyProposal} from "../src/invariants.js";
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
assert.deepEqual(viewOfPath("/invariants/","",false),["invariants",null]);
assert.equal(viewOfPath("/invariants","",true)[0],"launch");
console.log("Proposal consent, signature binding, display limits and routing passed.");
