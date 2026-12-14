// Offline sponsor coverage. Only synthetic wallet and account data. The
// executable fixture is hashed as bytes. No submitted source is executed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { addr, keyOf } from "../../server/test/world.mjs";
import { encodeConfig, encodeBounty } from "../../server/test/encode.mjs";
import { signedBytes, sha256 } from "../../server/chain.mjs";
import { FIRST, firstVault } from "../src/firstVault.js";
import * as M from "../src/market.js";
import { readTar } from "../src/pkg.js";
import * as S from "../src/sponsor.js";
import { invariantMessage } from "../src/invariantMessage.js";

const sha = x=>sha256(Buffer.from(x)).toString("hex");
const subject = addr("any-program"), account = keyOf("prospective-sponsor"), owner = account.publicKey;
const checker = keyOf("enrolled-checker"), market = addr("market"), config = addr("config");
const [base,bump] = M.canonBase(config,market);
const feeVault = addr("fee"), envHash = sha("image"), cluster = "mainnet-beta", now = Math.floor(Date.now()/1000);
const release = {api:"https://fixture.example.org",market,config,checker:checker.publicKey,envHash,cluster,
  post:M.b58encode(Buffer.alloc(64,7)),receipt:addr("receipt"),bounty:firstVault(market,config,envHash).address};
const cfg = {cluster,market_program:market,config,checker:release.checker,
  lean_mint:FIRST.leanMint,receipt_key:release.receipt,
  instant:{program_id:FIRST.programId,statement_hash:FIRST.statementHash,package_sha256:FIRST.archiveSha256,
    market_sha256:FIRST.marketSha256,bounty:release.bounty,post_signature:release.post,env_hash:envHash},
  environments:[{name:FIRST.environment,env_hash:envHash}],
  directory:{version:1,minimum_sol:String(S.MINIMUM),posting_enabled:true,submission_enabled:true,reveal_enabled:true}};
S.assertPosting(release,cfg);
for (const patch of [{version:2},{minimum_sol:"0"},{posting_enabled:false}])
  assert.throws(()=>S.assertPosting(release,{...cfg,directory:{...cfg.directory,...patch}}));
assert.throws(()=>S.assertPosting(release,{...cfg,cluster:"devnet"}));
assert.throws(()=>S.assertPosting(release,{...cfg,checker:subject}));

for (const amount of ["", "0.000000001", "-1", "1e0", "0.1e0", "0.1000000001", "9007199.254740991", "1,000", "3 SOL"]) assert.equal(S.reward(amount),null);
assert.equal(S.reward("0.1"),100000000n);
assert.equal(S.reward("0.100000001"),100000001n);
assert.equal(S.sol(100000001n), "0.100000001 SOL");
assert.equal(S.sol(S.RENT), "0.00412032 SOL");

async function read(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {bytes,sha256:sha(bytes),entries:readTar(gunzipSync(bytes))};
}
const source = "-- def Bounty.Target : Prop is a fixture string\n";
const pkg = await S.makePackage(subject,"A specific claim","Input metadata only",source);
const selection = await S.inspectPackage(release,subject,pkg,read);
assert.equal(selection.pkg.meta.program,subject);
assert.equal(selection.pkg.meta.cluster,cluster);
assert.equal(selection.pkg.meta.env,FIRST.environment);
assert.equal(selection.pkg.buildHash,null);
assert.equal(selection.pkg.files.length,3);
assert.equal(selection.vault,M.canonicalBounty(selection.statement).address);
const {statementHash} = selection.statement;
await assert.rejects(S.inspectPackage(release,owner,pkg,read),/bounty.json/);
await assert.rejects(S.inspectPackage(release,subject,new Blob(["invalid"]),read));
await assert.rejects(S.makePackage("", "Title", "",source));
const proof = account.sign(M.uploadMessage(cluster,statementHash));
const auth = S.uploadHeaders(release,statementHash,owner,proof);
assert.equal(auth["X-Wallet"],owner);
assert.throws(()=>S.uploadHeaders(release,statementHash,subject,proof));
assert.throws(()=>S.uploadHeaders(release,sha("other"),owner,proof));

const storage = Buffer.alloc(45+FIRST.marketBytes+10), pointer=Buffer.alloc(36);
const loader="BPFLoaderUpgradeab1e11111111111111111111111";
storage.writeUInt32LE(3);
storage.set(readFileSync(new URL("../../build/market-instant.so",import.meta.url)),45);
pointer.writeUInt32LE(2);
const programData=M.findProgramAddress([M.key(market)],loader)[0];
pointer.set(M.key(programData),4);
const clock=Buffer.alloc(40);
clock.writeBigInt64LE(BigInt(now),32);
const accounts = [
  {owner:market,data:encodeConfig({canonBase:base,canonBump:bump,checker:checker.publicKey,admin:addr("admin"),feeVault,
    leanMint:FIRST.leanMint,minSol:10000000n,delay:172800,term:2592000,grace:604800})},
  {owner:loader,executable:true,data:pointer},
  {owner:loader,executable:false,data:storage},
  {owner:"Sysvar1111111111111111111111111111111111111",data:clock},
  {owner:loader,executable:true,data:pointer}, null
];
const chain = await S.sponsorAccounts(release,async keys=>{
  assert.deepEqual(keys,[config,market,programData,"SysvarC1ock11111111111111111111111111111111",subject,selection.vault]);
  return accounts;
},selection);
for (const [i,patch] of [[0,{owner:subject}],[1,{executable:false}],[2,{data:Buffer.concat([storage,Buffer.from([1])])}],
                         [3,{data:Buffer.alloc(40)}],[4,{executable:false}],[5,{owner:market,data:Buffer.alloc(0)}]]) {
  const bad = accounts.slice();
  bad[i] = {...bad[i],...patch};
  await assert.rejects(S.sponsorAccounts(release,async()=>bad,selection));
}
const withDust = [...accounts.slice(0,-1),{owner:M.SYSTEM,lamports:1000000n,executable:false,data:Buffer.alloc(0)}];
await S.sponsorAccounts(release,async()=>withDust,selection);

const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const readers = ["https://one.example.org","https://two.example.org"];
const successful = {signature:release.post,err:null};
const dust = {meta:{err:null},transaction:{signatures:[release.post],message:{
  accountKeys:[owner,selection.vault,M.SYSTEM],instructions:[{programIdIndex:2,accounts:[0,1],
    data:M.b58encode(M.transfer({from:owner,to:selection.vault,lamports:1000000n}).data)}]}}};
async function history(result,tx=dust) {
  const read = S.sponsorReader(readers,async(url,init)=>{
    const {method,params} = JSON.parse(init.body);
    if (method==="getGenesisHash") return Response.json({result:genesis});
    assert.equal(params[1].commitment,"finalized");
    if (method==="getMultipleAccounts") return Response.json({result:{value:[null]}});
    if (method==="getSignaturesForAddress") {
      assert.equal(params[0],selection.vault);
      return Response.json({result:typeof result==="function"?result(url):result});
    }
    assert.equal(method,"getTransaction");
    return Response.json({result:tx});
  });
  await read([selection.vault]);
  await read.unused(selection.vault);
}
await history([]);
await history([{...successful,err:{InstructionError:2}}]);
await history([successful]);
await assert.rejects(history([successful],null),/readers/);
await assert.rejects(history([successful],{...dust,meta:{err:null,innerInstructions:[{}]}}),/prior/);
await assert.rejects(history(url=>url===readers[0]?[successful]:[]),/readers/);
await assert.rejects(history(Array(100).fill(successful)),/readers/);
await assert.rejects(history([{err:null}]),/readers/);
// Providers sometimes return a JSON-RPC transport error with HTTP 200.
const historyCalls = new Map();
await history(url=>{
  historyCalls.set(url,1+(historyCalls.get(url)||0));
  if (historyCalls.get(url)===1) throw new DOMException("interrupted","AbortError");
  return [];
});
assert.deepEqual([...historyCalls.values()],[2,2]);
const expected = {kind:"preflight",cluster,statement_hash:statementHash,env_hash:envHash,build_hash:"",program:subject,result:"ok",flags:["MODEL_LEVEL"]};
const status = record => {
  const text=JSON.stringify(record);
  return {statement_hash:statementHash,build_hash:null,package_sha256:selection.archive.sha256,signed_by:[owner],
    preflight:{record:text,hash:sha(text),signature:M.b58encode(checker.sign(signedBytes(sha256(Buffer.from(text)),"verdict")))}};
};
assert.deepEqual(S.reviewRecord(release,selection,owner,status(expected),chain),expected);
for (const patch of [{statement_hash:sha("other")},{program:owner},{cluster:"devnet"},{env_hash:sha("other")},{result:"refused"},
                     {kind:"check"},{build_hash:sha("other")},{flags:["TRIVIAL"]},{flags:["REFUTED"]},{flags:["CHAIN_DIFFERS"]},
                     {flags:["TRIVIAL:by_decide"]},{flags:["CHAIN_NOT_CHECKED"]},{flags:null}])
  assert.throws(()=>S.reviewRecord(release,selection,owner,status({...expected,...patch}),chain));
assert.throws(()=>S.reviewRecord(release,selection,subject,status(expected),chain));
const bad = status(expected);
bad.preflight.signature = release.post;
assert.throws(()=>S.reviewRecord(release,selection,owner,bad,chain));

const stake = 100000001n;
const ixs = S.fundingInstructions(release,selection,owner,stake);
assert.deepEqual(ixs,[...M.postCanonical({...selection.statement,sponsor:owner}).ixs,
  M.transfer({from:owner,to:selection.vault,lamports:stake})]);
assert.throws(()=>S.fundingInstructions(release,selection,owner,S.MINIMUM-1n));
assert.throws(()=>S.fundingInstructions(release,{...selection,vault:subject},owner,stake));

let sent=0, pending=0;
const tx = {
  sponsor:owner, ixs, connection:{
    getLatestBlockhash:async()=>({blockhash:addr("blockhash")}),
    simulateTransaction:async()=>({value:{err:null}}),
    sendRawTransaction:async bytes=>{
      sent++;
      return M.b58encode(VersionedTransaction.deserialize(bytes).signatures[0]);
    }
  },
  sign:async bytes=>{
    const t=VersionedTransaction.deserialize(bytes);
    t.signatures[0]=account.sign(t.message.serialize());
    return t.serialize();
  },
  current:()=>true, pending:()=>pending++
};
const send = patch => S.sendSponsorTransaction({...tx,...patch});
await assert.rejects(send({current:()=>false}));
await assert.rejects(send({sign:async bytes=>{bytes[bytes.length-1]^=1;return tx.sign(bytes);}}));
await assert.rejects(send({sign:async bytes=>{
  const changed = VersionedTransaction.deserialize(bytes);
  changed.message.recentBlockhash = addr("unapproved");
  return tx.sign(changed.serialize());
}}),/wallet changed the transaction/);
await assert.rejects(send({sign:async()=>{throw {code:4001};}}),/declined the signature/);
await assert.rejects(send({sign:async()=>{throw Error("details withheld");}}),/wallet didn’t return/);
let simulations=0, requests=0;
await assert.rejects(send({
  connection:{...tx.connection,simulateTransaction:async()=>({value:{err:++simulations===1?"BlockhashNotFound":null}})},
  sign:async()=>{requests++;throw Error("rejected");}
}),/wallet declined/);
assert.deepEqual([simulations,requests,sent,pending],[2,1,0,0]);
// A successful retry for a blockhash must not consume the simulation retry.
const reads=[];
let simulated;
const interrupted=()=>{ throw new DOMException("interrupted","AbortError"); };
const peers=[0,1].map(i=>({
  getLatestBlockhash:async()=>{
    reads.push("block"+i);
    return i ? tx.connection.getLatestBlockhash() : interrupted();
  },
  simulateTransaction:async(packet,options)=>{
    reads.push("sim"+i);
    assert.deepEqual(options,{sigVerify:false,commitment:"confirmed"});
    if (i) { simulated=packet.serialize();return interrupted(); }
    assert.deepEqual(packet.serialize(),simulated);
    return {value:{err:null}};
  }
}));
await assert.rejects(send({simulators:peers,sign:async bytes=>{
  requests++;
  assert.deepEqual(bytes,simulated);
  throw {code:4001};
}}),/declined/);
assert.deepEqual(reads,["block0","block1","sim1","sim0"]);
assert.deepEqual([requests,sent,pending],[2,0,0]);
await assert.rejects(send({simulators:[{...tx.connection,simulateTransaction:async()=>({value:{err:"InsufficientFundsForRent"}})},peers[0]]}),/insufficient/);
assert.equal(reads.length,4);
await assert.rejects(send({connection:{...tx.connection,simulateTransaction:async()=>({value:{err:{}}})}}));
let live=true;
await assert.rejects(send({current:()=>live,sign:async bytes=>{live=false;return tx.sign(bytes);}}));
assert.deepEqual([sent,pending],[0,0]);
await send({});
assert.deepEqual([sent,pending],[1,1]);

// Reproduce a wallet adjusting priority fees on the funded Post. The
// original and changed messages must simulate without a usable signature.
const priceChange=(m,price=50001n)=>new DataView(m.compiledInstructions[1].data.buffer,
  m.compiledInstructions[1].data.byteOffset).setBigUint64(1,price,true);
async function fund(change,options={}) {
  const events=[];
  let wire;
  const connection={...tx.connection,
    simulateTransaction:async(packet,opts)=>{
      assert.deepEqual(opts,{sigVerify:false,commitment:"confirmed"});
      assert(packet.signatures[0].every(n=>!n));
      if (wire) assert.deepEqual(packet.serialize().slice(65),wire.slice(65));
      events.push("simulate");
      return {value:{err:wire ? options.error??null : null}};
    },
    sendRawTransaction:async(bytes,opts)=>{
      assert.deepEqual(opts,{skipPreflight:false,maxRetries:3});
      assert.deepEqual(bytes,wire);
      events.push("send");
      return M.b58encode(VersionedTransaction.deserialize(bytes).signatures[0]);
    }};
  let active=true;
  const operation=send({funding:true,connection,sign:async bytes=>{
    events.push("sign");
    const packet=VersionedTransaction.deserialize(bytes);
    change(packet.message);
    wire=await tx.sign(packet.serialize());
    if (options.invalid) wire[1]^=1;
    return wire;
  },current:()=>active,reviewPriority:async(fee,bound)=>{
    events.push([fee,bound]);
    if (options.switched) active=false;
    return options.ok===true;
  },pending:()=>events.push("pending")});
  if (options.reject) {
    await assert.rejects(operation,options.reject);
    assert(!events.includes("pending") && !events.includes("send"));
  } else await operation;
  return events;
}
assert.deepEqual(await fund(()=>{}),["simulate","sign","pending","send"]);
assert.deepEqual(await fund(priceChange,{ok:true}),["simulate","sign","simulate",[10001n,false],"pending","send"]);
assert.deepEqual(await fund(priceChange,{reject:/not approved/}),["simulate","sign","simulate",[10001n,false]]);
assert.deepEqual(await fund(m=>{
  priceChange(m,100000n);
  m.compiledInstructions.shift();
},{ok:true}),["simulate","sign","simulate",[140000n,true],"pending","send"]);
await fund(m=>{m.recentBlockhash=addr("refreshed");},{error:"BlockhashNotFound",reject:/stale/});
await fund(priceChange,{error:"InsufficientFundsForRent",reject:/rejected/});
await fund(priceChange,{ok:true,switched:true,reject:/changed/});
await fund(priceChange,{ok:true,invalid:true,reject:/signature did not verify/});
for(const change of [
  m=>{priceChange(m);m.compiledInstructions[4].data[4]^=1;},
  m=>{m.compiledInstructions[3].data[3]^=1;},
  m=>{m.compiledInstructions[2].accountKeyIndexes[1]=0;},
  m=>{m.compiledInstructions.push(m.compiledInstructions[4]);},
  m=>{m.compiledInstructions[0].accountKeyIndexes.push(0);},
  m=>{m.compiledInstructions.push(m.compiledInstructions[1]);},
  m=>{m.compiledInstructions[0].data[0]=1;},
  m=>{m.header.numReadonlyUnsignedAccounts--;},
  m=>{m.staticAccountKeys[0]=new PublicKey(subject);},
  m=>{m.staticAccountKeys[2]=new PublicKey(addr("unexpected"));},
  m=>{m.addressTableLookups.push({accountKey:new PublicKey(market),writableIndexes:[0],readonlyIndexes:[]});}
]) assert.deepEqual(await fund(change,{ok:true,reject:/Nothing was sent/}),["simulate","sign"]);
await fund(m=>{
  m.staticAccountKeys[m.compiledInstructions[0].programIdIndex]=new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
},{ok:true,reject:/Lighthouse/});

const lighthouseCheck=(m,tag=6,index=0)=>{
  const programIdIndex=m.staticAccountKeys.push(new PublicKey(M.LIGHTHOUSE))-1;
  m.header.numReadonlyUnsignedAccounts++;
  const data=Buffer.from("060403009e18700f000000000403000001000000000000000000","hex");
  data[0]=tag;
  m.compiledInstructions.push({programIdIndex,accountKeyIndexes:[index],data});
};
assert.deepEqual(await fund(m=>{priceChange(m);lighthouseCheck(m);},{ok:true}),
  ["simulate","sign","simulate",[10001n,false],"pending","send"]);
await fund(m=>lighthouseCheck(m),{error:"AssertionFailed",reject:/rejected/});
for(const tag of [0,1,4,10,15,255])await fund(m=>lighthouseCheck(m,tag),{reject:/Lighthouse/});
await fund(m=>lighthouseCheck(m,6,m.compiledInstructions[3].accountKeyIndexes[2]),{reject:/Lighthouse/});
await fund(m=>{lighthouseCheck(m);m.compiledInstructions[4].data[4]^=1;},{reject:/Nothing was sent/});

const grant = {...release,bounty:selection.vault,directory:{version:1,programId:subject,statementHash,archiveSha256:selection.archive.sha256,
  sponsor:owner,expiry:now+2592000,buildHash:null,stake:String(stake)}};
const record = fields => async()=>[...accounts.slice(0,4),{owner:market,lamports:stake+S.RENT,
  data:encodeBounty({sponsor:owner,config,feeVault,programId:subject,envHash,statementHash,delay:0,expiry:grant.directory.expiry,grace:604800,...fields})}];
const cancel = await S.verifiedRefund(grant,record({}),owner,true);
assert.equal(cancel.amount,stake+S.RENT);
assert.deepEqual(cancel.ixs,[M.refundSol({market,bounty:selection.vault,sponsor:owner,sponsorSigns:true})]);
await assert.rejects(S.verifiedRefund(grant,record({receipts:1}),owner,true));
await assert.rejects(S.verifiedRefund(grant,record({submissions:1}),owner,true));
await assert.rejects(S.verifiedRefund(grant,record({}),owner,false));
await assert.rejects(S.verifiedRefund(grant,record({}),subject,true));
await assert.rejects(S.verifiedRefund(grant,record({programId:owner}),owner,true));
const partial = await S.verifiedRefund(grant,record({state:M.REFUNDING,receipts:1,contributed:1000n}),owner);
assert.deepEqual([partial.cancel,partial.closes,partial.amount],[false,false,stake-1000n]);
const paid = async()=>[...accounts.slice(0,4),{...(await record({state:M.PAID})())[4],lamports:S.RENT}];
const rent = await S.verifiedRefund(grant,paid,owner);
assert.deepEqual([rent.cancel,rent.closes,rent.amount],[false,true,S.RENT]);
await assert.rejects(S.verifiedRefund(grant,record({state:M.AWARDED}),owner));
await assert.rejects(S.verifiedRefund(grant,record({state:M.REFUNDING,receipts:1,contributed:stake}),owner));
console.log("Mainnet sponsor checks passed. Package, signed preflight, market, funding, wallet integrity and cancellation tested offline.");

// Optional offline browser pass. The bundle and market enrollment are replaced
// in memory. No request (including wallet, API and reader calls) leaves the fixture.
if (process.argv.includes("--browser")) {
  const { build } = await import("esbuild");
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
  const { fileURLToPath } = await import("node:url");
  const { bounty, ...enrollment } = release;
  const proposer=keyOf("invariant-proposer");
  const proposal={program:subject,author:proposer.publicKey,statement_hash:statementHash,
    preflight_hash:status(expected).preflight.hash,title:"Check balance conservation",source:"pool.lean",
    impact:"Prevent double credits.",violation:"A payment credited twice.",assumptions:"Exact transfers."};
  proposal.signature=M.b58encode(proposer.sign(invariantMessage(proposal)));
  const active = await build({
    entryPoints:[fileURLToPath(new URL("../src/app.js",import.meta.url))],
    format:"esm",bundle:true,write:false,platform:"browser",target:"es2020",minify:true,
    define:{global:"globalThis","process.env.NODE_ENV":'"production"'},
    plugins:[{name:"synthetic-enrollment",setup(builder) {
      builder.onLoad({filter:/\/vaultRelease\.js$/},args=>{
        const src=readFileSync(args.path,"utf8");
        const changed=src.replace(/export const ACTIVE_VAULT = [^;]+;/,"export const ACTIVE_VAULT = "+JSON.stringify(enrollment)+";");
        assert.notEqual(src,changed);
        return {contents:changed,loader:"js"};
      });
    }}]
  });
  const origin = "https://browser.example.org", archive = "https://archive.example.org";
  const program = {address:subject,cluster,tier:"listed",name:"Fixture",
    facts:{frozen:"frozen",loader:"upgradeable",read_at:now},properties:[],counts:{},bounties:[],records_here:true};
  const pageHTML = readFileSync(new URL("../index.html",import.meta.url));
  const files = {
    "/config.js":["application/javascript","window.LPM="+JSON.stringify({cluster:"devnet",api:archive,verify:{[cluster]:readers}})],
    "/theme.js":["application/javascript",""],
    "/ui.css":["text/css",readFileSync(new URL("../dist/ui.css",import.meta.url))],
    "/app.js":["application/javascript",Buffer.from(active.outputFiles[0].contents)],
    ["/p/"+subject+"/mainnet-beta"]:["text/html",pageHTML],
    "/bounties/post":["text/html",pageHTML],
    "/invariants":["text/html",pageHTML],
  };
  const browser = await chromium.launch({args:["--disable-dev-shm-usage"]});
  try {
    const c = await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
    let refusal = true, reused = false, uploads = 0, approvals = 0, broadcasts = 0, checked = 0;
    const failures = [];
    let abortReads=false, walletChange="priority";
    const interruptedReads=new Set();
    let tipMode=false, switched=false;
    const uaccounts = accounts.map(a=>a && ({owner:a.owner,executable:!!a.executable,lamports:5000000,
      data:[Buffer.from(a.data).toString("base64"),"base64"],rentEpoch:0}));
    // Use a different gzip header to exercise signed reuse of the stored archive.
    const stored = Buffer.from(selection.archive.bytes);
    stored[4] ^= 3;
    await c.route("**/*",async route=>{
      const req=route.request(), u=new URL(req.url()), path=u.pathname;
      const headers={"access-control-allow-origin":origin,"access-control-allow-methods":"GET,OPTIONS,POST",
        "access-control-allow-headers":"x-wallet,x-signature,content-type,solana-client"};
      const json=(data,status=200)=>route.fulfill({json:data,headers,status});
      try {
        if (req.method()==="OPTIONS") return route.fulfill({status:204,headers});
        if (req.method()==="GET" && u.origin===origin && files[path]) {
          const [contentType,body]=files[path];
          return route.fulfill({contentType,body});
        }
        if (u.origin===release.api) {
          if (path==="/api/config") return json(cfg);
          if (path==="/api/invariants") {
            assert.equal(req.method(),"GET");
            assert.equal(u.search,"?program="+subject+"&statement="+statementHash);
            return json({cluster,proposals:[{...proposal,state:"proposed"}],next:null});
          }
          if (path==="/api/programs/"+subject) {
            assert.equal(u.searchParams.get("cluster"),cluster);
            return json({program,also:["devnet"]});
          }
          if (path==="/api/bounties/"+selection.vault) return json({},404);
          if (path==="/api/statements" && req.method()==="POST") {
            assert.equal(req.headers()["x-wallet"],owner);
            assert.equal(req.headers()["x-signature"],auth["X-Signature"]);
            assert.deepEqual(gunzipSync(req.postDataBuffer()),gunzipSync(stored));
            uploads++;
            return json({statement_hash:statementHash});
          }
          if (path==="/api/statements/"+statementHash) {
            const record = refusal ? {...expected,flags:["REFUTED"]} : expected;
            return json({...status(record),signed_by:tipMode&&!switched?[proposer.publicKey,owner]:[owner],package_sha256:sha(stored)});
          }
          if (path==="/api/statements/"+statementHash+"/package") {
            checked++;
            return route.fulfill({headers,contentType:"application/gzip",body:stored});
          }
        }
        if (readers.includes(u.origin) && req.method()==="POST") {
          const {id,method,params} = req.postDataJSON();
          const result=r=>json({id,jsonrpc:"2.0",result:r});
          const value=v=>result({context:{slot:99},value:v});
          if (abortReads && ["getMultipleAccounts","getSignaturesForAddress","getLatestBlockhash","simulateTransaction"].includes(method)) {
            const call=method+readers.indexOf(u.origin);
            if (!interruptedReads.has(call)) {
              interruptedReads.add(call);
              if (method==="getSignaturesForAddress") return json({id,jsonrpc:"2.0",error:{code:-32005,message:"unavailable"}});
              return route.abort("aborted");
            }
          }
          if (method==="getGenesisHash") return result(genesis);
          if (method==="getMultipleAccounts") {
            assert.equal(params[1].commitment,"finalized");
            if(tipMode){
              if(params[0].length===1){assert.equal(params[0][0],proposer.publicKey);return value([null]);}
              assert.equal(params[0].length,5);
              assert.equal(params[0][4],subject);
              return value(uaccounts.slice(0,5));
            }
            assert.deepEqual(params[0].slice(-2),[subject,selection.vault]);
            return value(uaccounts);
          }
          if (method==="getSignaturesForAddress") {
            assert.equal(params[1].commitment,"finalized");
            return result(reused ? [successful] : []);
          }
          if (method==="getTransaction") return result({...dust,meta:{err:null,innerInstructions:[{}]}});
          if (method==="getLatestBlockhash") return value({blockhash:addr("blockhash"),lastValidBlockHeight:120});
          if (method==="simulateTransaction") return value({err:null,logs:[]});
          if (method==="sendTransaction") {
            broadcasts++;
            return result(M.b58encode(VersionedTransaction.deserialize(Buffer.from(params[0],"base64")).signatures[0]));
          }
        }
        if (u.origin===archive) failures.push("archive contacted");
        return route.abort();
      } catch (err) {
        failures.push(err.name+" at "+path);
        return route.abort();
      }
    });
    const p = await c.newPage();
    p.setDefaultTimeout(6000);
    p.on("pageerror",e=>failures.push(e.name));
    await p.exposeFunction("approveMessage",bytes=>{
      assert.deepEqual(Buffer.from(bytes),Buffer.from(M.uploadMessage(cluster,statementHash)));
      return Array.from(account.sign(Buffer.from(bytes)));
    });
    await p.exposeFunction("approveTransfer",async bytes=>{
      const t = VersionedTransaction.deserialize(Buffer.from(bytes));
      const decoded = t.message.compiledInstructions;
      if(tipMode) {
        assert.equal(decoded.length,1);
        const ix=decoded[0];
        assert.equal(t.message.staticAccountKeys[ix.programIdIndex].toBase58(),M.SYSTEM);
        assert.deepEqual(ix.accountKeyIndexes.map(n=>t.message.staticAccountKeys[n].toBase58()),[owner,proposer.publicKey]);
        assert.equal(Buffer.from(ix.data).readUInt32LE(),2);
        assert.equal(Buffer.from(ix.data).readBigUInt64LE(4),10000001n);
        approvals++;
        return Array.from(await tx.sign(Uint8Array.from(bytes)));
      }
      assert.equal(decoded.length,5);
      for(const ix of decoded.slice(0,2)) {
        assert.equal(t.message.staticAccountKeys[ix.programIdIndex].toBase58(),"ComputeBudget111111111111111111111111111111");
        assert.equal(ix.accountKeyIndexes.length,0);
        assert([2,3].includes(ix.data[0]));
        if (ix.data[0]===3) assert.equal(Buffer.from(ix.data).readBigUInt64LE(1),0n);
      }
      for (let i=0;i<3;i++) {
        assert.equal(t.message.staticAccountKeys[decoded[i+2].programIdIndex].toBase58(),ixs[i].programId);
        assert.deepEqual(Buffer.from(decoded[i+2].data),Buffer.from(ixs[i].data));
        assert.deepEqual(decoded[i+2].accountKeyIndexes.map(n=>t.message.staticAccountKeys[n].toBase58()),ixs[i].keys.map(a=>a.pubkey));
      }
      approvals++;
      priceChange(t.message);
      if(walletChange==="deposit") decoded[4].data[4]^=1;
      const returned=await tx.sign(t.serialize());
      if(walletChange==="signature") returned[1]^=1;
      return Array.from(returned);
    });
    await p.addInitScript(address=>{
      window.addEventListener("wallet-standard:app-ready",e=>e.detail.register({
        name:"Fixture",icon:"data:image/svg+xml,%3Csvg/%3E",chains:["solana:mainnet"],
        features:{
          "standard:connect":{connect:async()=>({accounts:[{address}]})},
          "solana:signMessage":{signMessage:async({message})=>[{signature:Uint8Array.from(await window.approveMessage(Array.from(message)))}]},
          "solana:signTransaction":{signTransaction:async({transaction,chain})=>{
            if (chain!=="solana:mainnet") throw Error("wrong network");
            return [{signedTransaction:Uint8Array.from(await window.approveTransfer(Array.from(transaction)))}];
          }}
        }
      }));
    },owner);
    // Independent tabs share the sender's origin, history and browser locks.
    // A second tab must never reach a signature or broadcast.
    const rewardTab=async feature=>{
      const tab=await c.newPage();
      tab.setDefaultTimeout(6000);
      tab.on("pageerror",e=>failures.push(e.name));
      await tab.addInitScript(({address,feature})=>{
        window.addEventListener("wallet-standard:app-ready",e=>e.detail.register({
          name:"Fixture",icon:"data:image/svg+xml,%3Csvg/%3E",chains:["solana:mainnet"],
          features:{
            "standard:connect":{connect:async()=>({accounts:[{address}]})},
            ["solana:"+feature]:{[feature]:async()=>{
              window.unexpectedApproval=true;
              throw Error("Unexpected wallet prompt");
            }}
          }
        }));
      },{address:owner,feature});
      await tab.goto(origin+"/invariants?program="+subject+"&statement="+statementHash);
      await tab.click(".iv-reward summary");
      await tab.fill(".iv-pay input","0.010000001");
      await tab.click(".iv-pay button");
      await tab.waitForFunction(()=>document.querySelector("#walletList .w")?.offsetWidth ||
        document.querySelector(".iv-reward [role=status]")?.textContent);
      if(await tab.isVisible("#walletList .w")){
        await tab.click("#walletList .w");
        await tab.click(".iv-pay button");
      }
      return tab;
    };
    try {
      await p.goto(origin+"/p/"+subject+"/mainnet-beta");
      await p.waitForSelector(".sb-run");
      assert.equal(await p.getAttribute(".sb-run .sb-link","href"),"https://launch.leanclient.app/new?program="+subject);
      assert(!(await p.innerText("#program")).includes("Devnet"));
      await p.click(".sb-run .go");
      await p.waitForSelector("#sbProgram");
      assert.equal(await p.inputValue("#sbProgram"),subject);
      await p.click("#sbUpload");
      await p.setInputFiles("#sbFile",{name:"challenge.tar.gz",mimeType:"application/gzip",buffer:stored});
      await p.waitForSelector("#sbPreview");
      assert((await p.innerText("#sbContents")).includes(statementHash));
      assert.equal(uploads,0);
      await p.click("#sbWrite");
      await p.fill("#sbTitle","A specific claim");
      await p.fill("#sbDescription","Input metadata only");
      await p.fill("#sbSource",source);
      await p.fill("#sbAmount","0.100000001");
      await p.check("#sbConsent");
      await p.click("#sbAction");
      await p.click("#walletList .w");
      assert.equal(await p.textContent("#sbAction"),"Sign and check statement");
      await p.click("#sbAction");
      await p.waitForSelector("#sbNotice.bad");
      assert.match(await p.textContent("#sbNotice"),/flagged/);
      assert.deepEqual([uploads,approvals,broadcasts],[1,0,0]);
      refusal = false;
      await p.click("#sbAction");
      await p.waitForSelector("#sbCheck");
      await p.waitForSelector("#sbProposer a");
      assert.equal(await p.getAttribute("#sbProposer a","href"),"/invariants?program="+subject+"&statement="+statementHash);
      assert.equal(await p.textContent("#sbProposer code"),proposer.publicKey);
      assert.match(await p.textContent("#sbProposer"),/automatically awards/);
      assert.equal(checked,1);
      assert.deepEqual([uploads,approvals,broadcasts],[2,0,0]);
      await p.click("#sbAction");
      await p.waitForSelector("#txDialog[open]");
      assert((await p.innerText("#txBody")).includes(selection.vault));
      assert((await p.innerText("#txBody")).includes(proposer.publicKey));
      assert((await p.innerText("#txBody")).includes("0.104120321 SOL"));
      await p.click("#txDialog [data-close]");
      assert.equal(approvals,0);
      reused = true;
      await p.click("#sbAction");
      await p.click("#txGo");
      await p.waitForSelector("#sbNotice.bad");
      assert.match(await p.textContent("#sbNotice"),/prior mainnet/);
      assert.equal(approvals,0);
      reused = false;
      // A previously checked sponsor link resumes without another signature
      // or upload. All funding checks must still run after confirmation.
      await p.goto(origin+"/bounties/post?program="+subject+"&statement="+statementHash);
      await p.waitForSelector("#sbPreview");
      await p.waitForFunction(()=>document.querySelector("#sbAction").textContent==="Check statement");
      await p.fill("#sbAmount","0.100000001");
      await p.check("#sbConsent");
      await p.click("#sbAction");
      await p.waitForSelector("#sbCheck");
      await p.waitForSelector("#sbProposer a");
      assert.deepEqual([uploads,approvals,broadcasts],[2,0,0]);
      for (const [change,reason] of [["deposit",/changed the bounty/],["signature",/signature did not verify/],
        ["priority",/fee was not approved/]]) {
        walletChange=change;
        await p.click("#sbAction");
        await p.waitForSelector("#txDialog[open]");
        assert.equal(await p.textContent("#txGo"),"Review in wallet");
        await p.click("#txGo");
        if(change==="priority") {
          await p.waitForFunction(()=>document.querySelector("#txDialog[open] #txGo")?.textContent==="Send signed transaction");
          await p.click("#txDialog [data-close]");
        }
        await p.waitForSelector("#sbAction:enabled");
        await p.waitForSelector("#sbNotice.bad");
        assert.match(await p.textContent("#sbNotice"),reason);
        assert.equal(broadcasts,0);
      }
      assert.equal(approvals,3);
      approvals=0; // Start counting the successful retry and subsequent tip separately.
      await p.click("#sbAction");
      await p.waitForSelector("#txDialog[open]");
      abortReads=true;
      await p.click("#txGo");
      await p.waitForFunction(()=>document.querySelector("#txDialog[open] #txGo")?.textContent==="Send signed transaction",null,{timeout:14000});
      assert.equal(broadcasts,0);
      assert((await p.innerText("#txBody")).includes("0.000010001 SOL"));
      assert((await p.innerText("#txBody")).includes("0.104130322 SOL"));
      await p.click("#txGo");
      await p.waitForSelector("#sbReceipt a",{timeout:14000});
      abortReads=false;
      assert.equal(interruptedReads.size,8);
      await p.waitForTimeout(100);
      assert.deepEqual([uploads,approvals,broadcasts],[2,1,1]);
      tipMode=true;
      await p.setViewportSize({width:320,height:840});
      await p.goto(origin+"/invariants?program="+subject+"&statement="+statementHash);
      await p.locator(".iv-reward summary").click();
      await p.fill(".iv-pay input","0.010000001");
      await p.click(".iv-pay button");
      await p.waitForSelector("#walletList .w, #txDialog[open]");
      if(await p.isVisible("#walletList .w")){
        await p.click("#walletList .w");
        await p.click(".iv-pay button");
      }
      await p.waitForSelector("#txDialog[open]");
      const body=await p.innerText("#txBody");
      assert(body.includes(proposer.publicKey)&&body.includes("0.010000001 SOL")&&body.includes(statementHash));
      await p.click("#txDialog [data-close]");
      assert.deepEqual([uploads,approvals,broadcasts],[2,1,1]);
      await p.click(".iv-pay button");
      await p.waitForSelector("#txDialog[open]");
      switched=true;
      await p.click("#txGo");
      await p.waitForFunction(()=>document.querySelector(".iv-reward [role=status]").textContent.includes("original author"));
      assert.deepEqual([approvals,broadcasts],[1,1]);
      switched=false;
      const messageOnly=await rewardTab("signMessage");
      await messageOnly.getByText(/wallet that can sign mainnet transactions/).waitFor();
      assert(!await messageOnly.evaluate(()=>window.unexpectedApproval));
      await messageOnly.close();
      await p.click(".iv-pay button");
      await p.waitForSelector("#txDialog[open]");
      const other=await rewardTab("signTransaction");
      await other.getByText(/review is already open/).waitFor();
      assert(!await other.isVisible("#txDialog[open]"));
      assert.deepEqual([approvals,broadcasts],[1,1]);
      await p.click("#txGo");
      await p.waitForSelector(".iv-reward [role=status] a");
      await p.waitForTimeout(200);
      await other.click(".iv-pay button");
      await other.waitForSelector(".iv-reward [role=status] a");
      assert.equal(await other.getAttribute(".iv-reward [role=status] a","href"),
        await p.getAttribute(".iv-reward [role=status] a","href"));
      assert(await other.isDisabled(".iv-pay button"));
      assert(!await other.evaluate(()=>window.unexpectedApproval));
      await other.close();
      assert.deepEqual([uploads,approvals,broadcasts],[2,2,2]);
      assert(await p.isDisabled(".iv-pay button"));
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
      assert.deepEqual(failures,[]);
      console.log("Offline sponsor browser passed. Directory, wallet consent, refusal, gzip reuse, repost protection and exact transaction tested.");
    } catch (err) {
      console.error("Fixture state",failures,uploads,approvals,broadcasts,checked,await p.locator("#sbNotice, .iv-reward [role=status]").allTextContents());
      throw err;
    }
  } finally { await browser.close(); }
}
