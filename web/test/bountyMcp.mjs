// Synthetic signed proof records and a local transport. No chain sends, uploads
// to a real checker, account files or execution of any Lean source.
import assert from "node:assert/strict";
import { ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { gunzipSync } from "node:zlib";
import { ACTIVE_VAULT, resolveVault, routeTools, publicRelease, directoryConfig } from "../src/vaultRelease.js";
import { vaultActions, checkedCommit, receiptMatches } from "../src/vaultClient.js";
import { FIRST, firstVault } from "../src/firstVault.js";
import { checkPackage,readTar } from "../src/pkg.js";
import * as V from "../src/verify.js";
import { readFileSync } from "node:fs";
import { addr, keyOf } from "../../server/test/world.mjs";
import { encodeBounty, encodeConfig } from "../../server/test/encode.mjs";
import { pkgTar } from "../../server/test/tar.mjs";
import { signedBytes, sha256 } from "../../server/chain.mjs";
import { bountyTools, handleBountyMcp, matchSubmit } from "../src/bountyMcp.js";
import handler from "../api/bounty-mcp.js";
import * as M from "../src/market.js";
import { resolve } from "./site.mjs";

const api = "https://example.invalid", node = "https://rpc.example.invalid";
const market = addr("market"), config = addr("config"), mint = FIRST.leanMint, sponsor = addr("sponsor"), payee = keyOf("wallet").publicKey;
const checker = keyOf("checker"), receipt = keyOf("receipt"), base = M.canonBase(config,market);
const origin = "https://proofs.leanclient.app", feeVault = addr("fee");
const hex = b => sha256(Buffer.from(b)).toString("hex");
const sign = (k,bytes,kind = "verdict") => M.b58encode(k.sign(signedBytes(sha256(Buffer.from(bytes)),kind)));
const envHash = hex("test-image"), envName = FIRST.environment;
// Hash the reviewed files. No Lean module or program binary is run in this test.
const packageBytes = readFileSync(new URL("../../market-challenges/RequireSolvent.tar.gz",import.meta.url));
const programBytes = readFileSync(new URL("../../build/market-instant.so",import.meta.url));
assert.equal(hex(packageBytes),FIRST.archiveSha256);
assert.equal(hex(programBytes),FIRST.marketSha256);
assert.equal(programBytes.length,FIRST.marketBytes);
const pkg = await checkPackage(readTar(gunzipSync(packageBytes)));
const files = pkg.files.map(f => ({path:f.path,text:Buffer.from(f.data).toString("utf8"),sha256:f.sha256,size:f.data.length}));
const statementHash = pkg.statementHash;
assert.equal(statementHash,FIRST.statementHash);
const bounty = firstVault(market,config,envHash).address;
const cluster = "mainnet-beta";
const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const programData = M.findProgramAddress([M.key(market)],loader)[0];
const program = Buffer.alloc(36);
program.writeUInt32LE(2);
program.set(M.key(programData),4);
const programStorage = Buffer.alloc(45+FIRST.marketBytes+147);
programStorage.writeUInt32LE(3);
programStorage.writeBigUInt64LE(31n,4);
programStorage.set(programBytes,45);
const loaderAccount = (data,executable) => ({owner:loader,executable,space:data.length,data:[data.toString("base64"),"base64"]});
let wrongProgram = false, wrongArchive = false, indexRace = false;
const post = M.b58encode(Buffer.alloc(64,29));
const instant = {post_signature:post,env_hash:envHash,statement_hash:statementHash, program_id:FIRST.programId, package_sha256:FIRST.archiveSha256,
  market_sha256:FIRST.marketSha256, bounty, submission_enabled:true, reveal_enabled:true};
let now = Math.floor(Date.now()/1000), authorized = true, failSim = false, posted = 0, tamper = false, wrongGenesis = false;
const c = {cluster,market_program:market,config,checker:checker.publicKey,receipt_key:receipt.publicKey,instant,
  lean_mint:mint,checking:"allow-list",lean_decimals:6,reveal_window:300,environments:[{name:envName,env_hash:envHash}]};
const preflight = {kind:"preflight",result:"ok",cluster,program:FIRST.programId,env_hash:envHash,statement_hash:statementHash,build_hash:"",flags:["MODEL_LEVEL"]};
const record = JSON.stringify(preflight);
const statement = {statement_hash:statementHash,files,preflight:{record,signature:sign(checker,record)}};
const b = {posted:{slot:32,sig:post},address:bounty,market,sponsor,canonical:true,state:"open",chain_state:"open",listed:true,expiry:now+5000,submissions:1,
  grace:500,delay:0,reward:"1000000000",kind:"sol",program_id:FIRST.programId,build_hash:null,statement_hash:statementHash,env_hash:envHash,
  statement:{title:"Vault coverage",preflight_result:"ok",subject:"model"},submission_list:[],fee_vault:feeVault};
const closed = {...b,address:addr("closed"),state:"closed",closed:{how:"released"},chain_state:null};
const configData = encodeConfig({admin:addr("admin"),checker:c.checker,feeVault,leanMint:mint,canonBase:base[0],canonBump:base[1],delay:172800,grace:500});
const chain = {};
const data = () => encodeBounty({config,sponsor,feeVault,programId:FIRST.programId,base:BigInt(M.BOUNTY_RENT),expiry:b.expiry,
  grace:b.grace,delay:b.delay,statementHash,envHash,submissions:b.submissions,...chain});
const image = (raw,lamports) => ({owner:market,data:[Buffer.from(raw).toString("base64"),"base64"],lamports});
const archive = pkgTar({"Solution.lean":"-- synthetic submission, not compiled\n"});
const sha = hex(archive);
const args = {bounty,prover:payee,archive_sha256:sha}, prep = {...args,statement_hash:statementHash,env_hash:envHash};
const upload = {...args,archive_base64:archive.toString("base64")};
const operation = "prepare_submission", reveal = "reveal_submission";
let submitTx = null;
const fetchFn = async (url,opts = {}) => {
  const ok = o => Response.json(o);
  if (url === node || url === node+"2") {
    const {method,params} = JSON.parse(opts.body);
    if (method === "getGenesisHash") return ok({result:wrongGenesis ? "another" : "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"});
    if (method === "getMultipleAccounts" && params[0][0] === market) {
      assert.deepEqual(params[0],[market,programData]);
      assert.equal(params[1].commitment,"finalized");
      const storage = Buffer.from(programStorage);
      if (wrongProgram && url !== node) storage[100] ^= 1;
      return ok({result:{context:{slot:url === node ? 102 : 103},value:[loaderAccount(program,true),loaderAccount(storage,false)]}});
    }
    if (method === "getMultipleAccounts") return ok({result:{value:params[0].map(k => k === config ? image(configData,10000) : k === bounty ? image(data(),M.BOUNTY_RENT+1e9) : null)}});
    if (method === "getLatestBlockhash") return ok({result:{value:{blockhash:addr("block"),lastValidBlockHeight:12345}}});
    if (method === "simulateTransaction") {
      if (indexRace) chain.submissions = b.submissions+1;
      return ok({result:{value:{err:failSim || indexRace ? {} : null}}});
    }
    if (method === "getTransaction") { assert.equal(params[1].commitment,"finalized"); return ok({result:submitTx}); }
    throw Error("Unknown RPC");
  }
  assert(url.startsWith(api+"/api/"));
  const path = url.slice((api+"/api/").length);
  if (path === "config") return ok(c);
  if (path === "allowed?wallet="+payee) return ok({wallet:payee,allowed:authorized,checking:c.checking});
  if (path === "bounties?state=open") return ok({bounties:[b,closed,...[{listed:false},{superseded:true},{market:addr("old")},{expiry:now},{reward:"0"},{statement:null}].map(p=>({...b,...p}))]});
  if (path === "bounties?state=closed") return ok({bounties:[closed,closed]});
  if (path === "bounties/"+bounty) return ok(b);
  if (path === "bounties/"+closed.address) return ok(closed);
  if (path === "statements/"+statementHash) return ok(statement);
  if (path === "statements/"+statementHash+"/package") return new Response(wrongArchive ? Buffer.of(1) : packageBytes);
  if (path === "submissions/"+bounty+"/1/archive") {
    assert.equal(opts.method,"POST"); assert.deepEqual(opts.body,archive);
    posted++;
    const r = {v:1,kind:"receipt",bounty,index:1,archive_sha256:sha,uploaded:now};
    return ok({receipt:r,signature:sign(receipt,JSON.stringify(r)+(tamper ? "x" : ""),"receipt"),signer:c.receipt_key});
  }
  throw Error("Unknown API");
};
const options = {api,cluster,pins:{[cluster]:{program:market,config,mint}},verify:{[cluster]:[node,node+"2"]},
  verifyMin:{[cluster]:2},fetchFn,clock:()=>now};
const remote = {api,post,cluster,market,config,checker:c.checker,receipt:c.receipt_key,envHash};
const tools = bountyTools({...options,remote});
const pass = async (name,params,t=tools) => {
  const r = await t.call(name,params);
  assert(!r.isError, name+" failed. "+r.content[0].text.slice(0,75));
  assert.deepEqual(JSON.parse(r.content[0].text),JSON.parse(JSON.stringify(r.structuredContent)));
  return r.structuredContent;
};
const blocked = async (name,a,t=tools) => assert((await t.call(name,a)).isError,name+" should be refused");

// The devnet archive stays read-only even if its backend advertises a
// future instant profile and marks a wallet eligible.
const devRecord = JSON.stringify({...preflight,cluster:"devnet"});
const devArchive = bountyTools({
  ...options,cluster:"devnet",remote:{...remote,cluster:"devnet"},pins:{devnet:options.pins[cluster]},
  verify:{devnet:[node]},verifyMin:{devnet:1},fetchFn:(u,o) => u.endsWith("/config")
    ? Promise.resolve(Response.json({...c,cluster:"devnet"}))
    : u.endsWith("/statements/"+statementHash)
      ? Promise.resolve(Response.json({...statement,preflight:{record:devRecord,signature:sign(checker,devRecord)}}))
      : fetchFn(u,o)
});
const devAccess = await pass("check_eligibility",{wallet:payee},devArchive);
assert(devAccess.eligible && !devAccess.remote_checker_enabled && !devAccess.submission_enabled);
assert.equal((await pass("list_bounties",{},devArchive)).available,1);
assert((await pass("get_statement",{bounty:closed.address},devArchive)).practice_only);
await blocked(operation,prep,devArchive);
await blocked(reveal,upload,devArchive);

// Only canonical zero-delay SOL vaults use the new wire format.
const pin = {market,config,mint};
const makeSubmit = async (kind,delay,canonical,submissions=0) => {
  const address = canonical ? M.canonicalBounty({market,config,kind,programId:FIRST.programId,buildHash:null,statementHash,envHash}).address
    : addr("extra-vault");
  const account = encodeBounty({config,sponsor,feeVault,kind,vault:kind===M.LEAN ? addr("token-vault") : null,
    programId:FIRST.programId,base:BigInt(M.BOUNTY_RENT),expiry:b.expiry,grace:b.grace,delay,statementHash,envHash,submissions});
  const read = async keys => keys.map(k => k === config ? {owner:market,data:configData} : k === address ?
    {owner:market,data:account,lamports:BigInt(M.BOUNTY_RENT)+FIRST.gross} : null);
  return V.submitTx({read,pin,address,prover:payee,payee,archiveSha256:sha,now});
};
const first = await makeSubmit(M.SOL,0,true);
assert.equal(first.expectedIndex,0);
assert.equal(first.ixs[0].data.length,45);
for (const params of [[M.SOL,60,true],[M.SOL,0,false],[M.LEAN,0,true],[M.LEAN,60,true]]) {
  const legacy = await makeSubmit(...params);
  assert.equal(legacy.ixs[0].data.length,33);
  assert.equal(legacy.expectedIndex,undefined);
}
const old = await makeSubmit(M.SOL,60,true);
const oldRow = {prover:payee,payee,sig:M.b58encode(Buffer.alloc(64,42)),slot:42,index:1,commitment:old.commitment};
const oldTx = {slot:42,blockTime:now,meta:{err:null,logMessages:["Program "+market+" invoke [1]",
  "Program log: 0x4c504d53, 0x1, 0x0, 0x0, 0x0","Program "+market+" success"]},
  transaction:{signatures:[oldRow.sig],message:{accountKeys:[payee,bounty,market],header:{numRequiredSignatures:1},
    instructions:[{accounts:[0,1,0],programIdIndex:2,data:M.b58encode(old.ixs[0].data)}]}}};
assert(matchSubmit(oldTx,pin,oldRow,bounty));
oldTx.meta.logMessages=[];
assert(!matchSubmit(oldTx,pin,oldRow,bounty));
assert(!matchSubmit(oldTx,pin,oldRow,bounty,b.expiry));

assert.equal(tools.list().length,8);
assert.equal((await handleBountyMcp(tools,{id:1,method:"initialize"})).result.serverInfo.name,"lean-proofs");
assert.equal(await handleBountyMcp(tools,{method:"notifications/initialized"}),null);
assert.equal((await handleBountyMcp(tools,{id:2,method:"no"})).error.code,-32601);
const archiveOnly = bountyTools(options);
assert.equal((await pass("check_eligibility",{wallet:payee},archiveOnly)).submission_enabled,false);
await blocked(operation,prep,archiveOnly);
await blocked(reveal,upload,archiveOnly);
assert.equal((await pass("list_bounties",{})).available,1);
assert.equal((await pass("list_bounties",{kind:"lean"})).available,0);
assert.equal((await pass("list_practice",{})).examples.length,1);
assert.equal((await pass("get_statement",{bounty:closed.address})).practice_only,true);
await blocked(operation,{...prep,bounty:closed.address});
await blocked("list_bounties",{offset:-1});
await blocked("list_bounties",{limit:26});
await blocked("list_bounties",{rpc:"untrusted"});
await blocked("get_statement",{bounty,file:"../arbitrary"});
await blocked(operation,{...prep,privateKey:"refuse"});
const live = await pass("get_bounty",{bounty,wallet:payee});
assert(live.can_submit && live.accounts_verified && live.statement_verified && live.reward.gross==="1" && live.reward.winner==="0.95" && live.reward.fee==="0.05");
assert.equal((await pass("get_statement",{bounty})).source_untrusted,files[0].text);
assert.equal((await pass("get_statement",{bounty,offset:2})).source_untrusted,files[0].text.slice(2));
authorized=false;
await blocked(operation,prep);
authorized=true;
const verified = statement.preflight;
statement.preflight = {...verified,record:record+" "};
await blocked(operation,prep);
statement.preflight = verified;
files[0].text += " ";
await blocked(operation,prep);
files[0].text = files[0].text.slice(0,-1);
wrongGenesis=true;
await blocked(operation,prep);
wrongGenesis=false;
failSim=true;
await blocked(operation,prep);
failSim=false;
await blocked(operation,{...prep,env_hash:sha});
await blocked(operation,{...prep,statement_hash:sha});
// No unpinned market, package, checker, environment or program may be used.
for (const change of [{program_id:addr("program")},{statement_hash:sha},{package_sha256:sha},
  {market_sha256:sha},{post_signature:null},{env_hash:sha},{bounty:addr("another")},{submission_enabled:false}]) {
  c.instant={...instant,...change};
  assert(!(await pass("check_eligibility",{wallet:payee})).submission_enabled);
  await blocked(operation,prep);
}
c.instant=instant;
for (const change of [{receipt:addr("other-receipt")},{checker:addr("other-checker")},{envHash:sha},{config:addr("other-config")}]) {
  const other = bountyTools({...options,remote:{...remote,...change}});
  await blocked(operation,prep,other);
}
wrongProgram=true;
await blocked(operation,prep);
wrongProgram=false;
wrongArchive=true;
await blocked(operation,prep);
wrongArchive=false;
programStorage[programStorage.length-1]=1;
await blocked(operation,prep);
programStorage[programStorage.length-1]=0;
programStorage.writeBigUInt64LE(102n,4);
await blocked(operation,prep);
programStorage.writeBigUInt64LE(31n,4);
for (const patch of [{canonical:false},{posted:null},{delay:1},{kind:"lean"},{program_id:addr("other")},{statement_hash:sha}]) {
  const original = {...b};
  Object.assign(b,patch);
  await blocked(operation,prep);
  Object.assign(b,original);
}
chain.delay=60;
await blocked(operation,prep);
delete chain.delay;
for (const when of ["before","during"]) {
  indexRace = when==="during";
  if (!indexRace) chain.submissions=b.submissions+1;
  const response = await tools.call(operation,prep);
  assert(response.isError);
  assert.match(response.content[0].text,/index changed.*get_submission.*prepare_submission/);
  delete chain.submissions;
}
indexRace=false;
const prepared = await pass(operation,prep);
const release=resolveVault(remote,"https://dev.example.invalid");
assert.equal(release.bounty,bounty);
assert.equal(resolveVault(null,api),null);
const published=resolveVault(ACTIVE_VAULT,api);
assert.equal(published.cluster,"mainnet-beta");
assert.equal(published.bounty,"ANdDJVC2HJ7iwpPXP11DEznqSfcnv8f6PRqy6DCMtJRR");
assert.throws(()=>resolveVault(ACTIVE_VAULT,published.api));
for(const patch of [{post:""},{cluster:"devnet"},{foo:1},{receipt:checker.publicKey},{envHash:"f"},
  {api:"http://example.invalid"},{api:"https://example.invalid/path"},{api:"https://127.0.0.1"}])
  assert.throws(()=>resolveVault({...remote,...patch},"https://dev.example.invalid"));
assert.throws(()=>resolveVault(remote,api));
const routed=routeTools(devArchive,release,tools);
const selected=await pass("list_bounties",{wallet:payee},routed);
assert.equal(selected.cluster,"mainnet-beta");
assert.equal(selected.available,1);
let delivered=0;
const clientOptions = {wallet:()=>payee,connect:()=>{throw Error("unexpected connect");},
  read:V.rpcReader([node,node+"2"],fetchFn,{min:2,retryMs:0}),
  fetcher:async (path,{body})=>{
    assert.equal(path,"/mcp");
    return Response.json(await handleBountyMcp(routed,JSON.parse(body)));
  },
  async sign(wire) {
    const tx=VersionedTransaction.deserialize(wire);
    tx.signatures[0]=keyOf("wallet").sign(tx.message.serialize());
    return tx.serialize();
  },
  async send(signed) {
    delivered++;
    return M.b58encode(VersionedTransaction.deserialize(signed).signatures[0]);
  }
};
const ui=vaultActions(release,clientOptions);
assert.equal((await ui.call("get_statement",{bounty})).statement_hash,statementHash);
await assert.rejects(ui.signAndSend(prepared));
const approved=await ui.call(operation,prep);
await ui.signAndSend(approved);
assert.equal(delivered,1);
await assert.rejects(ui.signAndSend(approved));
for(const patch of [{expected_index:42},{market:config},{commitment:sha},{payer:config},
  {expected_expiry:now},{archive_sha256:envHash},{reward:{gross_base_units:"89",token:"SOL"}}])
  await assert.rejects(checkedCommit(release,{...prepared,...patch},payee,clientOptions.read));
const changed = Buffer.from(prepared.transaction_base64,"base64"); changed[changed.length-4]^=1;
await assert.rejects(checkedCommit(release,{...prepared,transaction_base64:changed.toString("base64")},payee,clientOptions.read));
const stale=vaultActions(release,{...clientOptions,sign:async wire=>{
  wire[wire.length-5]^=1;
  return clientOptions.sign(wire);
}});
await assert.rejects(stale.signAndSend(await stale.call(operation,prep)));
const cancellation=new AbortController();
const cancelled=vaultActions(release,{...clientOptions,sign:async wire=>{
  cancellation.abort();
  return clientOptions.sign(wire);
}});
await assert.rejects(cancelled.signAndSend(await cancelled.call(operation,prep),cancellation.signal));
const waiting=await ui.call(operation,prep);
chain.submissions=2;
await assert.rejects(ui.signAndSend(waiting));
delete chain.submissions;
assert.equal(delivered,1);

assert.equal(prepared.commitment,M.hex(M.commitment(bounty,payee,sha)));
assert(!prepared.sent && !prepared.signed);
const v = VersionedTransaction.deserialize(Buffer.from(prepared.transaction_base64,"base64"));
assert(v.signatures.length===1 && v.signatures[0].every(i=>i===0));
const m = v.message, keys = m.staticAccountKeys.map(String), ix = m.compiledInstructions[0];
assert.equal(m.compiledInstructions.length,1);
assert.equal(keys[ix.programIdIndex],market);
assert.deepEqual(ix.accountKeyIndexes.map(i=>keys[i]),[payee,bounty,payee]);
assert.equal(ix.data[0],3);
assert.equal(ix.data.length,45);
assert.equal(M.hex(ix.data.slice(1,33)),prepared.commitment);
assert.equal(prepared.expected_index,1);
assert.equal(prepared.expected_expiry,b.expiry);
assert.equal(Buffer.from(ix.data).readUInt32LE(33),prepared.expected_index);
assert.equal(Buffer.from(ix.data).readBigUInt64LE(37),BigInt(prepared.expected_expiry));
const decoded = M.decodeIx(ix.data,ix.accountKeyIndexes.map(i=>keys[i]));
assert.equal(decoded.expectedIndex,1);
assert.equal(decoded.expectedExpiry,b.expiry);
assert.equal((await pass("get_submission",args)).found,false);
await blocked(reveal,upload);
v.signatures[0] = keyOf("wallet").sign(m.serialize());
const signature = M.b58encode(v.signatures[0]);
const s = {index:1,commitment:prepared.commitment,prover:payee,payee,sig:signature,slot:42,time:now,reveal_by:now+300,status:"committed"};
b.submissions = 2;
b.submission_list.push(s);
// The successful bound instruction determines the index, with no complete log.
const signedWire = () => [Buffer.from(v.serialize()).toString("base64"),"base64"];
submitTx = {slot:s.slot,blockTime:now,meta:{err:null,logMessages:["Program "+market+" invoke [1]","Log truncated"]},
  transaction:signedWire()};
await blocked(operation,prep);
// Truncated and missing logs cannot change a signed 45-byte index. Changing
// the message invalidates its signature, even with the same indexed sig.
assert(matchSubmit(submitTx,pin,s,bounty,b.expiry));
submitTx.meta.logMessages=null;
assert(matchSubmit(submitTx,pin,s,bounty,b.expiry));
assert(!matchSubmit(submitTx,pin,s,bounty,b.expiry+1));
assert(!matchSubmit(submitTx,pin,{...s,index:0},bounty,b.expiry));
assert(!matchSubmit(submitTx,pin,{...s,prover:sponsor,payee:sponsor},bounty,b.expiry));
assert(!matchSubmit(submitTx,pin,{...s,commitment:envHash},bounty,b.expiry));
assert(!matchSubmit(submitTx,pin,s,addr("other-bounty"),b.expiry));
assert(!matchSubmit(submitTx,pin,s,bounty));
const originalBlockhash = m.recentBlockhash;
m.recentBlockhash=addr("different-blockhash");
submitTx.transaction=signedWire();
await blocked(reveal,upload);
m.recentBlockhash=originalBlockhash;
submitTx.transaction=signedWire();
const originalExpiry=b.expiry;
b.expiry++;
await blocked(reveal,upload);
b.expiry=originalExpiry;
chain.expiry=b.expiry+1;
await blocked(reveal,upload);
delete chain.expiry;
wrongArchive=true;
await blocked(reveal,upload);
wrongArchive=false;
wrongProgram=true;
await blocked(reveal,upload);
await blocked("get_submission",args);
wrongProgram=false;
c.instant={...instant,submission_enabled:false,reveal_enabled:false};
const disabled = await pass("get_submission",args);
assert(!disabled.can_reveal && !disabled.upload);
await blocked(reveal,upload);
c.instant=instant;
assert.equal(posted,0);
c.instant={...instant,submission_enabled:false,reveal_enabled:true};
assert((await pass("get_submission",args)).can_reveal);
await blocked(operation,prep);
c.instant=instant;
const sub = await pass("get_submission",args);
assert.equal(sub.index,1);
assert(sub.upload.url.endsWith("/1/archive"));
const pending = await pass("get_submission",args,archiveOnly);
assert(!pending.can_reveal && !pending.upload);
s.index=0;
await blocked(reveal,upload);
s.index=1;
submitTx.meta.err = {};
await blocked(reveal,upload);
submitTx.meta.err = null;
await blocked(reveal,{...upload,archive_base64:Buffer.alloc(300).toString("base64")});
authorized=false;
await blocked(reveal,upload);
authorized=true;
now+=300;
await blocked(reveal,upload);
now-=300;
assert.equal(posted,0);
tamper=true;
await blocked(reveal,upload);
tamper=false;
const receiptResult = await ui.call(reveal,upload);
assert(receiptMatches(release,receiptResult,sha));
assert(!receiptMatches(release,receiptResult,envHash));
assert(!receiptMatches(release,{...receiptResult,index:2},sha));
assert(receiptResult.receipt_verified && receiptResult.receipt.archive_sha256===sha && receiptResult.index===1);
const signedVerdict = JSON.stringify({kind:"check",cluster,market,config,bounty,index:1,statement_hash:statementHash,env_hash:envHash,
  commitment:s.commitment,payee,archive_sha256:sha,result:"accepted"});
b.verdicts=[{index:1,record:signedVerdict,signature:sign(checker,signedVerdict)}];
s.uploaded=now;
s.archive_sha256=sha;
assert.equal((await pass("get_submission",args)).verdict.result,"accepted");
b.verdicts[0].record+=" ";
assert(!(await pass("get_submission",args)).verdict);
assert.equal(posted,2);

// Fresh market data for an unrelated, sponsor-defined mainnet statement.
// No RPC requests, real funding, wallet files or Lean execution.
for (const includeBuild of [false,true]) {
  const poster = keyOf("directory-sponsor"), programId = addr("directory-program");
  const metadata = {version:1,cluster,program:programId,env:envName};
  const source = pkgTar({
    "README.md":"# Reserve rule", "bounty.json":JSON.stringify(metadata),
    "Bounty.lean":"def Bounty.Target : Prop := 0 = 0\n",
    ...(includeBuild && {"program.so":Buffer.of(0,1,255,2)})
  });
  const parsed = await checkPackage(readTar(gunzipSync(source)));
  const {buildHash,statementHash:target} = parsed;
  const spec = {market,config,sponsor:poster.publicKey,kind:M.SOL,envHash,statementHash:target,programId,buildHash};
  const {bounty:id,ixs} = M.postCanonical(spec);
  const stake = 100000000n, expiry = now+5000;
  const funding = (amount=stake,extra=false) => {
    const calls = [...ixs,M.transfer({from:poster.publicKey,to:id,lamports:amount})];
    if (extra) calls.push(calls[0]);
    if (!includeBuild) calls.push({programId:M.LIGHTHOUSE,
      keys:[{pubkey:poster.publicKey,isSigner:false,isWritable:false}],
      data:Buffer.from("060403009e18700f000000000403000001000000000000000000","hex")});
    const message = new TransactionMessage({payerKey:new PublicKey(poster.publicKey),recentBlockhash:addr("post-block"),
      instructions:[ComputeBudgetProgram.setComputeUnitLimit({units:120000}),
        ComputeBudgetProgram.setComputeUnitPrice({microLamports:50001n}), ...calls.map(i => new TransactionInstruction({
        programId:new PublicKey(i.programId), keys:i.keys.map(k=>({...k,pubkey:new PublicKey(k.pubkey)})), data:Buffer.from(i.data)
      }))]});
    const signed = new VersionedTransaction(includeBuild ? message.compileToLegacyMessage() : message.compileToV0Message());
    signed.signatures[0] = poster.sign(signed.message.serialize());
    return {sig:M.b58encode(signed.signatures[0]),slot:32,time:now-500,
      transaction:[Buffer.from(signed.serialize()).toString("base64"),"base64"]};
  };
  const funded = funding();
  let fundingTx = funded;
  const profile = {version:1,program_id:programId,build_hash:buildHash,package_sha256:hex(source),post_signature:funded.sig,stake:String(stake)};
  const pre = JSON.stringify({...preflight,program:programId,statement_hash:target,build_hash:buildHash || "",
    chain_match:includeBuild ? "match" : "none", flags:includeBuild ? [] : ["MODEL_LEVEL"]});
  const meta = {statement_hash:target,package_sha256:hex(source),signed_by:[poster.publicKey],files:parsed.files.map(f=>({path:f.path,size:f.data.length,sha256:f.sha256,
    text:f.path === "program.so" ? null : Buffer.from(f.data).toString("utf8")})),preflight:{record:pre,signature:sign(checker,pre)}};
  const row = {...b,address:id,sponsor:poster.publicKey,expiry,submissions:0,reward:String(stake),
    program_id:programId,build_hash:buildHash,statement_hash:target,statement:{...b.statement,env:envName,
      title:"Reserve rule",preflight:hex(pre),cluster},posted:{slot:funded.slot,sig:funded.sig,time:funded.time},
    submission_list:[],verdicts:[],directory:profile,submission_enabled:true,reveal_enabled:true};
  const settings = {...c,instant:{...instant,submission_enabled:false,reveal_enabled:false},
    directory:{version:1,minimum_sol:String(stake),submission_enabled:true,reveal_enabled:true,posting_enabled:true,free_version:1,free_enabled:true}};
  const liveAccount = { ...spec,expiry,grace:row.grace,feeVault };
  let executable = true, directoryUploads = 0, submit = null, archiveOverride;
  const publicFetch = async (url,opts={}) => {
    const ok = data => Response.json(data);
    if (url === node || url === node+"2") {
      const {method,params} = JSON.parse(opts.body);
      if (method === "getMultipleAccounts" && params[0][0] === config && params[0].includes(id)) return ok({result:{value:params[0].map(k =>
        k === config ? image(configData,10000) : k === id ?
          image(encodeBounty({...liveAccount,submissions:row.submissions}),M.BOUNTY_RENT+Number(stake)) : null)}});
      if (method === "getAccountInfo") {
        assert.equal(params[0],programId);
        assert.equal(params[1].commitment,"finalized");
        return ok({result:{context:{slot:102},value:{owner:loader,executable}}});
      }
      if (method === "getTransaction") {
        assert.equal(params[1].commitment,"finalized");
        return ok({result:params[0] === fundingTx.sig ? {slot:fundingTx.slot,blockTime:fundingTx.time,meta:{err:null},transaction:fundingTx.transaction} : submit});
      }
    }
    if (url === api+"/api/config") return ok(settings);
    if (url === api+"/api/bounties?state=open") return ok({bounties:[b,row]});
    if (url === api+"/api/bounties/"+id) return ok(row);
    if (url === api+"/api/statements/"+target) return ok(meta);
    if (url === api+"/api/statements/"+target+"/package") return new Response(archiveOverride || source);
    if (url === api+"/api/submissions/"+id+"/0/archive") {
      assert.equal(opts.method,"POST"); assert.deepEqual(opts.body,archive);
      directoryUploads++;
      const r={v:1,kind:"receipt",bounty:id,index:0,archive_sha256:sha,uploaded:now};
      return ok({receipt:r,signature:sign(receipt,JSON.stringify(r),"receipt"),signer:c.receipt_key});
    }
    return fetchFn(url,opts);
  };
  const dirTools = routeTools(devArchive,release,bountyTools({...options,remote,fetchFn:publicFetch}));
  const candidate = publicRelease(release,row);
  assert(directoryConfig(release,settings) && Object.isFrozen(candidate) && Object.isFrozen(candidate.directory));
  assert.equal(candidate.bounty,id);
  assert.equal(candidate.post,funded.sig);
  assert.equal(candidate.api,release.api);
  const listing = await pass("list_bounties",{wallet:payee},dirTools);
  const anonymous = await pass("list_bounties",{program:addr("other program")},dirTools);
  assert.equal(anonymous.available,0);
  assert.equal(anonymous.submission_enabled,false);
  assert.deepEqual(anonymous.directory_status,{config_url:"https://leanclient.app/api/config",
    posting_enabled:true,submission_enabled:true,reveal_enabled:true,free_enabled:true});
  assert.match(anonymous.next,/directory_status/);
  assert.match(anonymous.access,/public wallet/);
  assert.equal(listing.submission_enabled,true);
  settings.directory.submission_enabled=false;
  assert.equal((await pass("list_bounties",{wallet:payee},dirTools)).directory_status.submission_enabled,false);
  settings.directory.submission_enabled=true;
  assert.equal(listing.available,2);
  assert(!listing.instant_vault && listing.posting_enabled);
  assert.equal(listing.bounties.find(v=>v.bounty===id).package_sha256,profile.package_sha256);
  assert.equal((await pass("list_bounties",{wallet:payee,program:programId},dirTools)).available,1);
  assert((await pass("check_eligibility",{wallet:payee},dirTools)).submission_enabled);
  const primary = await pass("get_bounty",{bounty,wallet:payee},dirTools);
  assert(!primary.can_submit && !primary.submission_enabled);
  assert.equal(primary.directory_checker_enabled,true);
  assert.doesNotMatch(primary.access,/No external checker/);
  await blocked(operation,prep,dirTools);
  row.statement.title="unverified title";
  const detail = await pass("get_bounty",{bounty:id,wallet:payee},dirTools);
  assert.equal(detail.title_untrusted,"Reserve rule");
  assert.equal(detail.subject,"model","attaching a matching binary alone cannot establish a bytecode proof");
  assert(detail.can_submit && detail.accounts_verified && detail.reward.winner === "0.095" && detail.package_sha256 === hex(source));
  assert.equal((await pass("get_statement",{bounty:id},dirTools)).statement_hash,target);
  const prepare = {...prep,bounty:id,statement_hash:target};
  const denied = () => blocked(operation,prepare,dirTools);
  for (const [obj,patch] of [
    [settings,{directory:null}],[settings,{instant:{...instant,market_sha256:sha}}],
    [settings.directory,{version:2}],[settings.directory,{minimum_sol:"1"}],[settings.directory,{submission_enabled:false}],
    [row,{directory:null}],[row,{canonical:false}],[row,{program_id:addr("wrong")}],[row,{delay:1}],
    [row,{expiry:expiry+1}],[row,{submission_enabled:false}],[row,{sponsor:payee}],[row,{reward:"1"}],
    [row.statement,{cluster:"devnet"}],[row.statement,{preflight:sha}],
    [profile,{build_hash:sha}],[profile,{program_id:addr("wrong")}],[profile,{post_signature:post}],
    [profile,{stake:"99999999"}],[profile,{package_sha256:sha}],[profile,{version:0}],
    [liveAccount,{programId:addr("other")}],[liveAccount,{refundOwner:payee}],[liveAccount,{envHash:sha}],
    [meta,{signed_by:[payee]}],[meta,{package_sha256:sha}],[meta.preflight,{signature:sign(checker,pre+" ")}]
  ]) {
    const original={...obj}; Object.assign(obj,patch);
    await denied();
    for (const k in patch) if (!Object.hasOwn(original,k)) delete obj[k];
    Object.assign(obj,original);
  }
  for (const change of [{flags:["TRIVIAL"]},{flags:["REFUTED"]},{flags:["CHAIN_DIFFERS"]},...(includeBuild ? [{chain_match:"differs"}] : [])]) {
    const changed = JSON.stringify({...JSON.parse(pre),...change});
    meta.preflight={record:changed,signature:sign(checker,changed)};
    row.statement.preflight=hex(changed);
    await denied();
  }
  meta.preflight={record:pre,signature:sign(checker,pre)};
  row.statement.preflight=hex(pre);
  executable=false; await denied(); executable=true;
  archiveOverride=packageBytes; await denied(); archiveOverride=null;
  for (fundingTx of [funding(stake-1n),funding(stake,true)]) {
    row.posted.sig=profile.post_signature=fundingTx.sig;
    await denied();
  }
  fundingTx=funded; row.posted.sig=profile.post_signature=funded.sig;
  const dirUI=vaultActions(candidate,{...clientOptions,
    read:V.rpcReader([node,node+"2"],publicFetch,{min:2,retryMs:0}),
    fetcher:async(path,{body})=>Response.json(await handleBountyMcp(dirTools,JSON.parse(body)))});
  const unsigned = await dirUI.call(operation,prepare);
  assert.equal(unsigned.expected_index,0);
  assert.equal(unsigned.expected_expiry,expiry);
  await assert.rejects(checkedCommit(candidate,{...unsigned,post_signature:post},payee,clientOptions.read));
  await dirUI.signAndSend(unsigned);
  const sent = VersionedTransaction.deserialize(Buffer.from(unsigned.transaction_base64,"base64"));
  sent.signatures[0] = keyOf("wallet").sign(sent.message.serialize());
  submit={slot:44,blockTime:now,meta:{err:null},transaction:[Buffer.from(sent.serialize()).toString("base64"),"base64"]};
  row.submissions=1;
  row.submission_list.push({index:0,prover:payee,payee,sig:M.b58encode(sent.signatures[0]),commitment:unsigned.commitment,
    slot:44,time:now,reveal_by:now+300,status:"committed"});
  row.submission_enabled=false;
  const revealArgs={...upload,bounty:id};
  settings.directory.reveal_enabled=false; await blocked(reveal,revealArgs,dirTools); settings.directory.reveal_enabled=true;
  row.reveal_enabled=false; await blocked(reveal,revealArgs,dirTools); row.reveal_enabled=true;
  row.statement.preflight=sha; await blocked(reveal,revealArgs,dirTools); row.statement.preflight=hex(pre);
  assert.equal(directoryUploads,0);
  assert((await pass("get_submission",{...args,bounty:id},dirTools)).can_reveal);
  assert((await dirUI.call(reveal,revealArgs)).receipt_verified);
  assert.equal(directoryUploads,1);
}
console.log("Directory solver passed independent v0 and legacy funding, build and model statements, closed first-vault gates, wallet review and held uploads.");

const routes = JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url))).rewrites;
const route = host => routes.find(r => r.source === "/mcp" && (r.has||[]).every(x=>x.value===host))?.destination;
assert.equal(route("proofs.leanclient.app"),"/api/bounty-mcp");
assert.equal(route("launch.leanclient.app"),"/api/mcp");
assert(resolve("proofs.leanclient.app","/agents").file.endsWith("/proof-agents.html"));
assert(resolve("launch.leanclient.app","/agents").file.endsWith("/agents.html"));
const http = async (body,headers={},method="POST") => {
  const res={setHeader(){},status(s){this.s=s;return this},json(r){this.body=r},end(){}};
  await handler({method,headers:{"content-type":"application/json",origin,...headers},body},res);
  return res;
};
const msg = {jsonrpc:"2.0",id:1,method:"tools/list"};
assert.equal((await http(msg)).body.result.tools.length,8);
assert.equal((await http(msg,{origin:"https://launch.leanclient.app"})).s,403);
assert.equal((await http(msg,{},"GET")).s,405);
assert.equal((await http(msg,{"content-type":"text/plain"})).s,415);
assert.equal((await http(msg,{"mcp-protocol-version":"bad"})).s,400);
assert.equal((await http({jsonrpc:"2.0",method:"notifications/initialized"})).s,202);
assert.equal((await http("bad")).s,400);
assert.equal((await http({...msg,params:{x:"A".repeat(33000)}})).s,413);
console.log("Bounty MCP passed devnet read-only mode, pinned profile, market bytes, wallet signature, bound and legacy submits, index retries, receipt, verdict and host routes.");
