// Synthetic messages and files only. BROWSER=1 also runs the in-memory
// browser build. Every request is intercepted. No submitted source runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { addr, keyOf } from "../../server/test/world.mjs";
import { encodeConfig } from "../../server/test/encode.mjs";
import { signedBytes, sha256 } from "../../server/chain.mjs";
import { FIRST, firstVault } from "../src/firstVault.js";
import * as M from "../src/market.js";
import { checkPackage, checkArchive, readTar } from "../src/pkg.js";
import { makePackage, makeSolution } from "../src/sponsor.js";
import { assertEnabled, freeMessage, freeHeaders, proofId, verdict, receipt } from "../src/freeProof.js";
import { viewOfPath } from "../src/routes.js";
import { resolve } from "./site.mjs";
import { invariantMessage } from "../src/invariantMessage.js";

const read = p=>readFileSync(new URL(p,import.meta.url));
const sha = x=>sha256(Buffer.from(x)).toString("hex");
const program = addr("subject"), author = keyOf("uploader"), prover = author.publicKey;
const signer = keyOf("checker"), market = addr("market"), config = addr("config"), cluster = "mainnet-beta";
const envHash = sha("image"), api = "https://fixture.example.org", checker = signer.publicKey;
const enrollment = {api,market,config,cluster,envHash,checker,post:M.b58encode(Buffer.alloc(64,7)),receipt:addr("receipt")};
const release = {...enrollment,bounty:firstVault(market,config,envHash).address};
const cfg = {cluster,market_program:market,config,checker,lean_mint:FIRST.leanMint,receipt_key:release.receipt,
  instant:{program_id:FIRST.programId,statement_hash:FIRST.statementHash,package_sha256:FIRST.archiveSha256,
    market_sha256:FIRST.marketSha256,bounty:release.bounty,post_signature:release.post,env_hash:envHash},
  environments:[{name:FIRST.environment,env_hash:envHash}],
  directory:{version:1,minimum_sol:"100000000",posting_enabled:false,submission_enabled:false,reveal_enabled:false,
    free_version:1,free_enabled:true}};
const chain = {config:{checker},now:Math.floor(Date.now()/1000)};
assertEnabled(release,cfg);
for (const patch of [{free_version:2},{free_enabled:false},{free_enabled:null}])
  assert.throws(()=>assertEnabled(release,{...cfg,directory:{...cfg.directory,...patch}}));
assert.throws(()=>assertEnabled(release,{...cfg,checker:prover}));

const claim = "-- fixture: def Bounty.Target : Prop\n";
const proof = "-- fixture: Solution.target : Bounty.Target\n";
const title = "<img onerror=alert(1)> Independent claim";
const statement = Buffer.from(await (await makePackage(program,title,"",claim)).arrayBuffer());
const solution = Buffer.from(await (await makeSolution(proof)).arrayBuffer());
const pkg = await checkPackage(readTar(gunzipSync(statement)));
const archive = readTar(gunzipSync(solution));
assert.deepEqual(checkArchive(archive),[{path:"Solution.lean",size:Buffer.byteLength(proof)}]);
assert.equal(new TextDecoder().decode(archive[0].data),proof);
const statementHash = pkg.statementHash, archiveHash = sha(solution);
function expected(hash) {
  return ["Lean Proofs (mainnet-beta)","Publish this proof for free. No transaction or reward.",
    "program: "+program,"statement: "+statementHash,"archive: "+hash,""].join("\n");
}
const message = freeMessage(program,statementHash,archiveHash);
assert.equal(new TextDecoder().decode(message),expected(archiveHash));
const id = sha(expected(archiveHash)+prover);
assert.equal(proofId(program,statementHash,archiveHash,prover),id);
const signature = author.sign(message);
assert.deepEqual(freeHeaders(program,statementHash,archiveHash,prover,signature),
  {"Content-Type":"application/gzip","X-Wallet":prover,"X-Signature":M.b58encode(signature)});
for (const args of [[prover,statementHash,archiveHash,prover],[program,archiveHash,archiveHash,prover],
                    [program,statementHash,id,prover],[program,statementHash,archiveHash,checker]])
  assert.throws(()=>freeHeaders(...args,signature));
assert.throws(()=>freeMessage(program,statementHash+"\nx",archiveHash));
assert.deepEqual(viewOfPath("/directory/submit/"),["free",null]);
assert.deepEqual(viewOfPath("/proofs/"+id),["free",id]);
assert.deepEqual(viewOfPath("/directory/submit","",true),["launch","directory/submit"]);
assert.equal(viewOfPath("/proofs/"+id+"x")[0],"dir");
for (const p of ["/directory/submit","/directory/submit/","/proofs/"+id])
  assert(resolve("proofs.leanclient.app",p)?.file.endsWith("/index.html"));

function sign(data,key=signer) {
  const record = JSON.stringify(data), hash=sha(record);
  return {record,hash,signed:true,signature:M.b58encode(key.sign(signedBytes(Buffer.from(hash,"hex"),"verdict")))};
}
const common = {v:1,cluster,program,statement_hash:statementHash,env_hash:envHash,build_hash:""};
const preflight = sign({...common,kind:"preflight",result:"ok",flags:["MODEL_LEVEL"],kernel_print:"<script>untrusted</script>"});
const status = {preflight,statement_hash:statementHash,signed_by:[prover],build_hash:null,package_sha256:sha(statement)};
function makeRow(hash=archiveHash,state="accepted") {
  const record = {...common,kind:"proof",market,config,prover,archive_sha256:hash,preflight_hash:preflight.hash,
    export_sha256:state==="accepted"?sha("export"):"",log_sha256:sha("log"),
    result:state,reason:state==="rejected"?"Wrong target":""};
  return {id:sha(expected(hash)+prover),title,program,prover,statement_hash:statementHash,env_hash:envHash,build_hash:null,
    preflight_hash:preflight.hash,archive_sha256:hash,state,verdict:sign(record)};
}
const row = makeRow(), approved=JSON.parse(row.verdict.record);
assert.deepEqual(verdict(release,row,chain,program,id),approved);
assert.deepEqual(receipt(release,row,chain,id,{...status,signed_by:[]}).record,approved);
assert.equal(receipt(release,makeRow(archiveHash,"rejected"),chain,id,status).record.result,"rejected");
for (const change of [{program:prover},{v:2},{statement_hash:id},{prover:program},{preflight_hash:id},
                       {env_hash:id},{archive_sha256:id},{build_hash:id},{kind:"check"},{result:"rejected"},
                       {cluster:"devnet"},{market:config},{config:market},{export_sha256:""},{log_sha256:""}]) {
  const bad = {...row,verdict:sign({...approved,...change})};
  assert.throws(()=>receipt(release,bad,chain,id,status));
}
for (const change of [{program:prover},{state:"building"},{prover:checker},{archive_sha256:id},
                     {id:archiveHash},{verdict:sign(approved,author)},{verdict:{...row.verdict,hash:id}}])
  assert.throws(()=>receipt(release,{...row,...change},chain,id,status));
assert.throws(()=>verdict(release,row,chain,prover,id));
assert.throws(()=>receipt(release,row,{...chain,config:{checker,nextChecker:program,nextFrom:1}},id,status));
assert.throws(()=>receipt(release,row,chain,id,{...status,preflight:{...preflight,signature:row.verdict.signature}}));
console.log("Free proof signatures, bindings, active checker, archive writer and routes passed.");

if (process.env.BROWSER==="1" || process.argv.includes("--browser")) {
  const proposer=keyOf("invariant-proposer");
  const proposal={program,author:proposer.publicKey,statement_hash:statementHash,preflight_hash:preflight.hash,
    title:"Check transfer accounting",source:"vault.lean",impact:"Prevent double credits.",
    violation:"A withdrawal credits both sides.",assumptions:"Exact transfers."};
  proposal.signature=M.b58encode(proposer.sign(invariantMessage(proposal)));
  const { build } = await import("esbuild");
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
  const app = await build({entryPoints:[fileURLToPath(new URL("../src/app.js",import.meta.url))],
    bundle:true,format:"esm",write:false,target:"es2020",define:{global:"globalThis","process.env.NODE_ENV":'"production"'},
    plugins:[{name:"fixture",setup(builder){
      builder.onLoad({filter:/\/vaultRelease\.js$/},({path})=>{
        const src=readFileSync(path,"utf8");
        const contents=src.replace(/export const ACTIVE_VAULT = [^;]+;/,"export const ACTIVE_VAULT = "+JSON.stringify(enrollment)+";");
        assert.notEqual(contents,src);
        return {contents,loader:"js"};
      });
    }}]});
  const origin="https://browser.example.org", readers=["https://one.example.org","https://two.example.org"];
  const assets={
    "/config.js":["application/javascript","window.LPM="+JSON.stringify({api:"https://archive.example.org",verify:{[cluster]:readers}})],
    "/ui.css":["text/css",read("../dist/ui.css")],"/theme.js":["application/javascript",""],
    "/app.js":["application/javascript",Buffer.from(app.outputFiles[0].contents)]
  };
  const [canonBase,canonBump] = M.canonBase(config,market);
  const loader="BPFLoaderUpgradeab1e11111111111111111111111";
  const dataAddress=M.findProgramAddress([M.key(market)],loader)[0];
  const storage=Buffer.alloc(45+FIRST.marketBytes), pointer=Buffer.alloc(36), time=Buffer.alloc(40);
  storage.writeUInt32LE(3);
  storage.set(read("../../build/market-instant.so"),45);
  pointer.writeUInt32LE(2);
  pointer.set(M.key(dataAddress),4);
  time.writeBigInt64LE(BigInt(chain.now),32);
  const account = (owner,data,executable=false)=>({owner,lamports:1,executable,data:[Buffer.from(data).toString("base64"),"base64"]});
  const accounts = {
    [config]:account(market,encodeConfig({canonBase,canonBump,checker,admin:addr("admin"),feeVault:addr("fee"),
      leanMint:FIRST.leanMint,minSol:10000000n,delay:172800,term:2592000,grace:604800})),
    [market]:account(loader,pointer,true),[dataAddress]:account(loader,storage),
    SysvarC1ock11111111111111111111111111111111:account("Sysvar1111111111111111111111111111111111111",time),
    [program]:account(loader,pointer,true)
  };
  const vault = M.canonicalBounty({market,config,kind:M.SOL,programId:program,statementHash,envHash,buildHash:null}).address;
  const stored = Buffer.from(statement);
  stored[4] ^= 8;
  const browser=await chromium.launch({args:["--disable-dev-shm-usage"]});
  try {
    for (const width of [1280,320]) {
      const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:"block",isMobile:width<500});
      const errors=[], messages=[], uploads=[];
      let enabled=true, paid=false, accepted, state="queued", corrupt=false, hostile=false, solutionBytes, wrongBytes=true;
      await context.route("**/*",async route=>{
        const req=route.request(), u=new URL(req.url()), path=u.pathname;
        const headers={"access-control-allow-origin":origin,"access-control-allow-methods":"GET,OPTIONS,POST",
          "access-control-allow-headers":"x-wallet,x-signature,content-type"};
        const json=(data,status=200)=>route.fulfill({json:data,status,headers});
        try {
          if (req.method()==="OPTIONS") return route.fulfill({status:204,headers});
          if (u.origin===origin && req.method()==="GET") {
            if (req.isNavigationRequest()) return route.fulfill({contentType:"text/html",body:read("../index.html")});
            if (!assets[path]) return route.abort();
            const [contentType,body] = assets[path];
            return route.fulfill({contentType,body});
          }
          if (readers.includes(u.origin)) {
            const {method,params} = req.postDataJSON();
            if (method==="getGenesisHash") return json({result:"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"});
            assert.equal(method,"getMultipleAccounts");
            assert.equal(params[1].commitment,"finalized");
            assert.deepEqual(params[0].slice(4),params[0].length===4?[]:[program]);
            return json({result:{value:params[0].map(a=>accounts[a])}});
          }
          if (u.origin===origin && path==="/api/assess" && req.method()==="POST") {
            const policy=req.postDataJSON();
            assert.equal(policy.address,program);
            assert.equal(policy.require_frozen,true);
            return json({},503); // Directory live assessment unavailable. Proof checks still run.
          }
          if (u.origin!==api) {
            if (req.method()!=="GET") errors.push("Unexpected network action");
            return route.abort();
          }
          if (req.method()==="GET") {
            if (path==="/api/config") return json({...cfg,directory:{...cfg.directory,free_enabled:enabled}});
            if (path==="/api/invariants") {
              assert.equal(u.search,"?program="+program+"&statement="+statementHash);
              return json({cluster,proposals:[proposal],next:null});
            }
            if (path==="/api/programs/"+program) return json({program:{address:program,cluster,counts:{},properties:[],
              bounties:[],facts:{frozen:"frozen"},free_count:accepted?1:0,free_proofs:accepted?[accepted]:[]}});
            if (path==="/api/bounties/"+vault) return paid?json({state:"open"}):json({},404);
            if (path==="/api/statements/"+statementHash) return json({...status,package_sha256:sha(stored),
              preflight:hostile?{...preflight,signature:row.verdict.signature}:preflight});
            if (path==="/api/statements/"+statementHash+"/package") return route.fulfill({body:stored,contentType:"application/gzip",headers});
            if (accepted && path==="/api/proofs/"+accepted.id+"/archive")
              return route.fulfill({body:wrongBytes ? stored : solutionBytes,contentType:"application/gzip",headers});
            if (accepted && path==="/api/proofs/"+accepted.id)
              return json({...accepted,state,verdict:corrupt?{...accepted.verdict,hash:id}:accepted.verdict});
          }
          if (req.method()==="POST") {
            const body=req.postDataBuffer();
            assert.equal(req.headers()["x-wallet"],prover);
            assert.equal(req.headers()["content-type"],"application/gzip");
            uploads.push(path);
            const stmt = path==="/api/statements";
            const expectedSig=author.sign(stmt?M.uploadMessage(cluster,statementHash):Buffer.from(expected(sha(body))));
            assert.equal(req.headers()["x-signature"],M.b58encode(expectedSig));
            assert.deepEqual(gunzipSync(body),gunzipSync(stmt?statement:solution));
            if (stmt) return json({statement_hash:statementHash});
            assert.equal(path,"/api/proofs/"+statementHash);
            solutionBytes=body;
            accepted=makeRow(sha(body));
            return json({...accepted,state,verdict:null});
          }
          throw Error("Unexpected request");
        } catch(e) { errors.push(e.name+" "+path); return route.abort(); }
      });
      const page=await context.newPage();
      page.setDefaultTimeout(6500);
      page.on("pageerror",e=>errors.push(e.name));
      await page.exposeFunction("approve",bytes=>{
        const msg=Buffer.from(bytes);
        messages.push(msg.toString());
        return Array.from(author.sign(msg));
      });
      await page.addInitScript(address=>addEventListener("wallet-standard:app-ready",e=>e.detail.register({
        name:"Fixture",icon:"data:image/svg+xml,%3Csvg/%3E",chains:["solana:mainnet"],
        features:{"standard:connect":{connect:async()=>({accounts:[{address}]})},
          "solana:signMessage":{signMessage:async({message})=>[{signature:Uint8Array.from(await window.approve(Array.from(message)))}]}}
      })),prover);
      const fit=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      const waitText=(selector,part)=>page.waitForFunction(([s,t])=>document.querySelector(s)?.textContent.includes(t),[selector,part]);
      try {
        await page.goto(origin+"/p/"+program+"/"+cluster);
        await page.click('#program [href^="/directory/submit?program="]');
        assert.equal(await page.inputValue("#fpProgram"),program);
        if (width>600) {
          await page.fill("#fpTitle",title);
          await page.fill("#fpStatement",claim);
          await page.fill("#fpSolution",proof);
        } else {
          for (const [key,buffer] of [["Statement",statement],["Solution",solution]]) {
            await page.click("#fp"+key+"Upload");
            await page.setInputFiles("#fp"+key+"File",{name:"fixture.tar.gz",mimeType:"application/gzip",buffer});
            await page.waitForSelector("#fp"+key+"Preview");
          }
        }
        await fit();
        await page.click("#fpAction");
        await page.click("#walletList .w");
        assert(await page.isDisabled("#fpAction"));
        await page.check("#fpConsent");
        assert.equal(messages.length,0);
        if (width>600) {
          await page.fill("#fpTitle",title+"x");
          assert(!(await page.isChecked("#fpConsent")));
          await page.fill("#fpTitle",title);
          await page.check("#fpConsent");
          enabled=false;
          await page.click("#fpAction");
          await waitText("#fpNotice","paused");
          enabled=true;
          paid=true;
          await page.click("#fpAction");
          await waitText("#fpNotice","paid bounty");
          assert.equal(await page.getAttribute("#fpMatch a","href"),"/bounties/"+vault);
          assert.equal(messages.length,0);
          assert.equal(uploads.length,0);
          paid=false;
          await page.click("#fpEdit");
          await page.check("#fpConsent");
        }
        await page.click("#fpAction");
        await page.waitForSelector("#fpCheck");
        await page.waitForSelector("#fpProposer a");
        assert.equal(await page.getAttribute("#fpProposer a","href"),"/invariants?program="+program+"&statement="+statementHash);
        assert.equal(await page.textContent("#fpProposer code"),proposer.publicKey);
        assert.match(await page.textContent("#fpProposer"),/pay no SOL/);
        assert.equal(messages.length,1);
        assert.equal(messages[0],Buffer.from(M.uploadMessage(cluster,statementHash)).toString());
        assert.deepEqual(uploads,["/api/statements"]);
        assert.equal(await page.locator("#fpDetails script").count(),0);
        await fit();
        hostile=true;
        await page.click("#fpAction");
        await waitText("#fpNotice","could not be verified");
        assert.equal(messages.length,1);
        hostile=false;
        await page.click("#fpAction");
        await waitText(".fp-body","Waiting");
        assert.deepEqual(messages,[messages[0],expected(accepted.archive_sha256)]);
        assert.deepEqual(uploads,["/api/statements","/api/proofs/"+statementHash]);
        assert.equal(new URL(page.url()).pathname,"/proofs/"+accepted.id);
        state="accepted";
        corrupt=true;
        await page.click(".fp-status button");
        await waitText(".fp-status","No verified result");
        assert.equal(await page.locator(".fp-status a[href$=archive]").count(),0);
        corrupt=false;
        await page.click(".fp-status button");
        await waitText(".fp-status","Both signatures verified");
        assert.equal(await page.locator(".fp-status img").count(),0);
        assert.equal(await page.getAttribute('.fp-status [href$="/archive"]',"href"),api+"/api/proofs/"+accepted.id+"/archive");
        await page.click(".fp-body button");
        await waitText(".fp-body","Files unverified");
        wrongBytes=false;
        await page.click(".fp-body button");
        await waitText(".fp-body","match the signed hashes");
        assert((await page.textContent(".fp-body")).includes(proof));
        await page.evaluate(()=>document.querySelectorAll(".fp-status details").forEach(d=>d.open=true));
        await fit();
        await page.click(".fp-status a:has-text('View program')");
        await waitText("#freeProofs","Checker signature verified");
        assert.equal(await page.locator("#freeProofs img").count(),0);
        assert.equal(await page.getAttribute('#freeProofs a[href^="/proofs/"]',"href"),"/proofs/"+accepted.id);
        await fit();
        await page.click('#freeProofs a[href^="/proofs/"]');
        await waitText(".fp-status","Both signatures verified");
        assert.deepEqual(errors,[]);
        console.log("Free proof UI passed",width,"px, consent, two messages, server limits, status, receipts and model evidence.");
      } catch (e) {
        console.error("Browser check failed at",width,"px",errors,"messages",messages.length,"uploads",uploads.length,
          await page.locator("#fpNotice").textContent({timeout:100}).catch(()=>""));
        throw e;
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
