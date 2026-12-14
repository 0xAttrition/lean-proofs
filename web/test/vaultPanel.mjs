// In-memory browser fixture. Every request is intercepted and no proof is run.
// Run after npm run build with node test/vaultPanel.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { addr, keyOf } from "../../server/test/world.mjs";
import { pkgTar } from "../../server/test/tar.mjs";
import { signedBytes,sha256 } from "../../server/chain.mjs";
import { FIRST,firstVault } from "../src/firstVault.js";
import { publicRelease } from "../src/vaultRelease.js";
import { checkPackage, readTar } from "../src/pkg.js";
import { gunzipSync } from "node:zlib";
import * as M from "../src/market.js";
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");

const read = path => readFileSync(new URL(path,import.meta.url));
const module = await build({
  entryPoints:[fileURLToPath(new URL("../src/vaultPanel.js",import.meta.url))],
  format:"esm",bundle:true,write:false,platform:"browser",target:"es2020",minify:true,
  define:{global:"globalThis","process.env.NODE_ENV":'"production"'}
});
const origin = "https://fixture.example.org", api = "https://checker.example.org";
const statement = read("../../market-challenges/RequireSolvent.tar.gz");
const proof = pkgTar({"Solution.lean":"-- synthetic compression fixture\n"});
const wrong = pkgTar({"Unexpected.lean":"-- unsupported layout\n"});
const digest = sha256(proof).toString("hex");
const actor = addr("participant"), market = addr("isolated-market"), config = addr("isolated-config");
const envHash = M.hex(M.sha256(Buffer.from("environment")));
const receiptKey = keyOf("isolated-receipt"), signature = M.b58encode(Buffer.alloc(64,22));
const {address:bounty} = firstVault(market,config,envHash);
const release = {cluster:"mainnet-beta",api,market,config,bounty,envHash,post:M.b58encode(Buffer.alloc(64,21)),checker:addr("isolated-checker"),receipt:receiptKey.publicKey};
const time = Math.floor(Date.now()/1000);
const receipt = {v:1,kind:"receipt",bounty,index:2,archive_sha256:digest,uploaded:time};
const receiptSignature = M.b58encode(receiptKey.sign(signedBytes(sha256(Buffer.from(JSON.stringify(receipt))),"receipt")));
const data = {
  actor,other:addr("second-solver"),release,signature,receipt,receiptSignature,digest,
  base64:proof.toString("base64"),commitment:M.hex(M.commitment(bounty,actor,digest)),
  terms:{
    cluster:"mainnet-beta",bounty,market,config,instant_vault:bounty,program:FIRST.programId,
    checker:release.checker,canonical:true,preflight:"ok",build_hash:null,accounts_verified:true,
    statement_hash:FIRST.statementHash,env_hash:envHash,environment:FIRST.environment,statement_verified:true,
    package_sha256:FIRST.archiveSha256,market_sha256:FIRST.marketSha256,subject_cluster:"mainnet-beta",
    state:"open",expires_at:time+4000,reveal_seconds:7200,award_delay_seconds:0,
    reward:{ token:"SOL",decimals:9,gross_base_units:"1000000000",winner:"999",fee:"0" },
    title_untrusted:"<img src=untrusted onerror=alert(0)>"
  }
};

const programId = addr("another-program"), sponsor = addr("sponsor");
const source = pkgTar({
  "README.md":"# Independent statement",
  "Bounty.lean":"def Bounty.Target : Prop := 1 = 1\n",
  "bounty.json":JSON.stringify({version:1,env:FIRST.environment,cluster:release.cluster,program:programId})
});
const {statementHash:target} = await checkPackage(readTar(gunzipSync(source)));
const account = M.canonicalBounty({market,config,kind:M.SOL,programId,statementHash:target,envHash,buildHash:null}).address;
const directory = {version:1,program_id:programId,build_hash:null,package_sha256:sha256(source).toString("hex"),
  post_signature:M.b58encode(Buffer.alloc(64,29)),stake:"200000000"};
const sponsorRow = {
  directory,market,address:account,sponsor,program_id:programId,statement_hash:target,build_hash:null,env_hash:envHash,
  canonical:true,kind:"sol",delay:0,expiry:time+4000,posted:{sig:directory.post_signature,slot:350,time:time-40},
  statement:{title:data.terms.title_untrusted,env:FIRST.environment,cluster:release.cluster,preflight_result:"ok",preflight:digest},
  state:"open",chain_state:"open",grace:604800,submissions:0,listed:true,reward:directory.stake,submission_enabled:true,reveal_enabled:true};
const publicData = {...data,release:publicRelease(release,sponsorRow),commitment:M.hex(M.commitment(account,actor,digest)),
  terms:{...data.terms,program:programId,bounty:account,instant_vault:account,statement_hash:target,
    package_sha256:directory.package_sha256,post_signature:directory.post_signature,sponsor,posted_stake_lamports:directory.stake,
    reward:{token:"SOL",decimals:9,gross_base_units:directory.stake}}};
assert(publicData.release);

async function setup(d) {
  const { mountVault } = await import("/panel.js");
  const f = window.fixture = {
    owner:null,history:[],signs:0,uploads:0,downloads:[],upload:true,commit:true,
    found:false,uploaded:false,fail:"",hold:"",badHash:false,mount:null
  };
  document.addEventListener("click",e=>{
    if (e.target.download) { e.preventDefault(); f.downloads.push(e.target.download); }
  });
  const pause = async tag => {
    if (f.hold===tag) await new Promise(resolve=>{ f.resume=()=>{ f.hold="";f.resume=null;resolve(); }; });
  };
  const options = {
    release:d.release,wallet:()=>f.owner,connect:()=>{ f.owner=d.actor; },
    signAndSend:async (p,signal)=>{
      if (f.fail==="queue") throw Error("The reward, verifier, expiry or queue changed. Refresh before signing.");
      f.signs++;
      if (p.commitment!==d.commitment || p.archive_sha256!==d.digest) f.badHash=true;
      await pause("sign");
      if (signal.aborted) { f.aborted=true; throw Error(); }
      if (f.fail==="cancel") throw Object.assign(new Error("User rejected"),{code:4001});
      if (f.fail==="wallet") throw Error("Confirmation uncertain");
      f.found=true;
      return d.signature;
    },
    call:async (name,args)=>{
      f.history.push(name);
      if (name!=="reveal_submission" && Object.hasOwn(args,"archive_base64")) f.disclosed=true;
      if (args.archive_sha256 && args.archive_sha256!==d.digest) f.badHash=true;
      await pause(name);
      const ctx = {...d.terms, wallet:f.owner, eligible:!!f.owner,can_submit:!!f.owner && f.commit,
        submission_enabled:f.commit && !!f.owner,reveal_enabled:f.upload && !!f.owner};
      if (name==="get_bounty") return {...ctx,...f.override};
      const bound = {...ctx,prover:d.actor,payee:d.actor,archive_sha256:d.digest,commitment:d.commitment};
      if (name==="get_submission") return {...bound,found:f.found,finalized:f.found,index:2,signature:d.signature,
        status:f.uploaded?"revealed":"committed",can_reveal:f.upload && !f.uploaded && !f.deny,
        uploaded_at:f.uploaded ? d.receipt.uploaded : null,reveal_by:d.receipt.uploaded+(f.late?-1:7200)};
      if (name==="prepare_submission") {
        if (f.fail==="race") throw Error("The submission index changed");
        return {...bound,payer:f.fail==="payee"?d.other:d.actor,expected_expiry:ctx.expires_at,
          expected_index:2,signed:false,sent:false,simulation:"passed"};
      }
      if (name==="reveal_submission") {
        f.uploads++;
        if (args.archive_base64!==d.base64) f.badHash=true;
        if (f.fail==="upload") throw Error("Connection ended");
        if (f.fail!=="receipt") f.uploaded=true;
        return {...bound,index:2,reveal_by:d.receipt.uploaded+7200,signer:d.release.receipt,
          receipt_verified:true,signature:f.fail==="receipt"?d.signature:d.receiptSignature,receipt:d.receipt};
      }
      throw Error("Unknown operation");
    }
  };
  f.mount = () => f.ui=mountVault(document.querySelector("#bounty"), options);
  f.mount();
}

const browser = await chromium.launch({args:["--disable-dev-shm-usage"]});
try {
  for (const width of [1360,390,320]) {
    const context = await browser.newContext({viewport:{width,height:840},isMobile:width<600,hasTouch:width<600,
      serviceWorkers:"block",reducedMotion:"reduce"});
    context.setDefaultTimeout(6000);
    const faults = [];
    const deadline = setTimeout(()=>{ console.error("fixture timed out",width);void context.close(); },24000);
    deadline.unref();
    let invalidDownload = true;
    await context.route("**/*",route=>{
      const req=route.request(),url=new URL(req.url());
      if (req.method()==="GET" && url.origin===origin) {
        if (url.pathname==="/") return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main class="wrap"><section id="bounty"></section></main>'});
        if (url.pathname==="/style.css") return route.fulfill({contentType:"text/css",body:Buffer.concat([read("../dist/ui.css"),read("../src/vaultPanel.css")])});
        if (url.pathname==="/panel.js") return route.fulfill({contentType:"text/javascript",body:Buffer.from(module.outputFiles[0].contents)});
      }
      if (req.method()==="GET" && req.url()===api+"/api/statements/"+FIRST.statementHash+"/package") {
        return route.fulfill({contentType:"application/gzip",headers:{"access-control-allow-origin":origin},body:invalidDownload ? proof : statement});
      }
      if (req.method()==="GET" && req.url()===api+"/api/statements/"+target+"/package") {
        return route.fulfill({contentType:"application/gzip",headers:{"access-control-allow-origin":origin},body:source});
      }
      faults.push("unexpected request");
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror",e=>faults.push(e.name));
    await page.goto(origin);
    await page.evaluate(setup,data);
    const idle = () => page.waitForSelector('.vp-panel:not([aria-busy])');
    const fit = async () => assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
      [...document.querySelectorAll(".vp-panel *")].every(el=>el.getBoundingClientRect().right<=innerWidth+1)));
    const phase = async name => {
      await idle();
      assert.equal(await page.locator(".vp-panel").getAttribute("data-phase"),name);
      await fit();
    };
    const set = values => page.evaluate(v=>{ Object.assign(window.fixture,v); },values);
    const state = name => page.evaluate(k=>window.fixture[k],name);
    const action = async name => {await page.click('[data-action="'+name+'"]');await idle();};
    const next = () => action("next"), check = () => action("refresh");
    const ok = () => page.locator(".vp-consent input").check();
    const disabled = async () => assert(await page.locator('[data-action="next"]').isDisabled());
    const select = async (buffer=proof) => {
      await page.locator(".vp-file").setInputFiles({name:"solution.tar.gz",mimeType:"application/gzip",buffer});
      await idle();
    };
    await phase("connect");
    await page.locator(".vp-facts summary").last().click(); await fit();
    await page.locator(".vp-facts summary").last().click();
    assert.equal(await page.locator(".vp-panel h1").count(),1);
    await set({override:{remote_checker_enabled:false}}); await check();
    assert.equal(await page.locator(".vp-state").innerText(),"Commitments paused");
    await set({override:null}); await check();
    const summary = await page.locator(".vp-stats").innerText();
    for (const amount of ["0.95 SOL","1 SOL","0.05 SOL"]) assert(summary.includes(amount));
    assert.equal(await page.locator(".vp-panel img").count(),0);
    assert.equal(await page.locator('.vp-panel [href="/agents"]').count(),1);
    await action("download");
    assert.equal((await state("downloads")).length,0);
    invalidDownload=false;
    await action("download");
    assert.deepEqual(await state("downloads"),["RequireSolvent.tar.gz"]);
    await next();
    await phase("status");
    await select(wrong);
    assert.match(await page.locator(".vp-result").innerText(),/Solution\.lean/);
    await select(Buffer.alloc((2<<20)+1));
    assert.match(await page.locator(".vp-result").innerText(),/2 MiB/);
    assert(!((await state("history")).includes("get_submission")));
    await select();
    await phase("prepare");
    assert.equal(await state("uploads"),0);
    await set({fail:"race"});
    await next();
    assert.match(await page.locator(".vp-result").innerText(),/index changed/);
    await check();
    await phase("prepare");
    await set({fail:"payee"});
    await next();
    assert.equal(await state("signs"),0);
    await set({fail:"queue"}); await next(); await phase("sign"); await next(); await phase("status");
    assert.match(await page.locator(".vp-result").innerText(),/queue changed/);
    await check(); await phase("prepare");
    await set({fail:"cancel"});
    await next(); await phase("sign");
    await next(); await phase("prepare");
    assert.equal(await state("signs"),1);
    await set({fail:"wallet"});
    await next(); await next();
    await phase("prepare");
    await disabled();
    await check(); await disabled();
    await page.evaluate(()=>{fixture.ui.dispose(); fixture.mount();});
    await idle(); await select(); await phase("prepare"); await disabled();
    await ok();
    await set({fail:""});
    await next(); await phase("sign");
    await next(); await phase("upload");
    assert.equal(await state("signs"),3);
    assert.equal(await state("uploads"),0);
    await disabled();
    await page.evaluate(()=>{fixture.ui.dispose(); fixture.commit=false; fixture.mount();});
    await idle(); await select(); await phase("upload");
    await disabled();
    await set({deny:true}); await check(); await phase("status");
    await set({deny:false,upload:false}); await check(); await phase("status");
    await set({upload:true,late:true}); await check(); await phase("status");
    await set({late:false,fail:"receipt"}); await check(); await phase("upload");
    await ok(); await next();
    assert.match(await page.locator(".vp-result").innerText(),/receipt/i);
    assert(await page.locator('[data-action="receipt"]').isHidden());
    await set({fail:"upload"}); await check(); await ok(); await next();
    assert.match(await page.locator(".vp-result").innerText(),/status/i);
    await set({fail:""}); await check(); await phase("upload"); await ok(); await next();
    await phase("status");
    await action("receipt");
    assert.deepEqual(await state("downloads"),["RequireSolvent.tar.gz","receipt-2.json"]);
    await check();
    await phase("status");
    assert.equal(await state("uploads"),3);
    assert.equal(await state("signs"),3);
    assert(!(await state("badHash")) && !(await state("disclosed")));
    console.log("ok",width,"payout, hash, review, wallet retry, resume, separate consent, signed receipt");

    const remount = async overrides => {
      await page.evaluate(v=>{fixture.ui.dispose();Object.assign(fixture,v);fixture.mount();},overrides);
      await idle();await select();await phase("prepare");await next();await phase("sign");
    };
    await set({override:{statement_hash:data.digest}});await check();
    assert.match(await page.locator(".vp-result").innerText(),/pinned vault/i);
    await remount({commit:true,found:false,uploaded:false,override:null});
    await set({commit:false}); await next(); await phase("status");
    assert.equal(await state("signs"),3);
    await remount({commit:true});
    await set({found:true});await next();await phase("upload");
    assert.equal(await state("signs"),3);
    const callsBeforeSwap = (await state("history")).filter(x=>x==="get_submission").length;
    await set({owner:data.other});await check();await phase("status");
    assert.equal((await state("history")).filter(x=>x==="get_submission").length,callsBeforeSwap);
    assert(await page.locator(".vp-archive").isHidden());
    await remount({found:false,owner:data.actor});
    await set({hold:"sign"});await page.click('[data-action="next"]');
    await page.waitForFunction(()=>!!fixture.resume);
    const before=await state("history");
    await page.evaluate(()=>{fixture.ui.dispose();fixture.resume();});
    await page.waitForFunction(()=>fixture.aborted);
    assert.deepEqual(await state("history"),before);
    assert.equal(await page.locator(".vp-panel").count(),0);
    await set({hold:"get_bounty"});
    await page.evaluate(()=>{fixture.mount();});
    await page.waitForFunction(()=>!!fixture.resume);
    const last=await state("history");
    await page.evaluate(()=>{fixture.ui.dispose();fixture.resume();});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(await state("history"),last);
    assert.equal(await page.locator(".vp-panel").count(),0);
    // Reuse the same client with a sponsor-defined mainnet statement.
    await page.evaluate(setup,publicData);
    await phase("connect");
    assert.equal(await page.textContent(".vp-panel h1"),data.terms.title_untrusted);
    assert.equal(await page.locator(".vp-panel img").count(),0);
    assert.match(await page.innerText(".vp-stats"),/0\.19 SOL/);
    assert.match(await page.innerText(".vp-source"),new RegExp(programId));
    assert.equal(await page.locator('[href="/p/'+programId+'/mainnet-beta"]').count(),1);
    await page.getByText("Read Bounty.lean",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".vp-target").textContent.includes("def Bounty.Target"));
    await phase("connect");
    await action("download");
    assert.deepEqual(await state("downloads"),["Statement-"+target.slice(0,12)+".tar.gz"]);
    await next();
    await select();
    await phase("prepare");
    await next();
    await phase("sign");
    await set({override:{post_signature:release.post}});
    await next();
    assert.equal(await state("signs"),0);
    assert.match(await page.innerText(".vp-result"),/pinned vault/);
    assert.deepEqual(faults,[]);
    clearTimeout(deadline);
    await context.close();
    console.log("ok",width,"stale pins, duplicate avoidance, cancellation, public download and sponsor mismatch");
  }

  // The application must not request the archive, including on bad links,
  // refresh failures, direct loads and history navigation.
  // Inject a synthetic release into an in-memory build only.
  const {bounty:derived,...enrollment}=release;
  const active = await build({
    entryPoints:[fileURLToPath(new URL("../src/app.js",import.meta.url))],
    format:"esm",bundle:true,write:false,platform:"browser",target:"es2020",minify:true,
    define:{global:"globalThis","process.env.NODE_ENV":'"production"'},
    plugins:[{ name:"synthetic-vault",setup(builder) {
      builder.onLoad({filter:/\/vaultRelease\.js$/},args=>{
        const src=readFileSync(args.path,"utf8");
        const changed=src.replace(/export const ACTIVE_VAULT = [^;]+;/,"export const ACTIVE_VAULT = "+JSON.stringify(enrollment)+";");
        assert.notEqual(src,changed);
        return {contents:changed,loader:"js"};
      });
    }}]
  });
  const archive="https://archive.example.org";
  const uiConfig={cluster:"devnet",api:archive,markets:{devnet:{program:addr("archive"),config:addr("config"),mint:addr("mint")}},
    verify:{"mainnet-beta":["https://reader1.example.org","https://reader2.example.org"]}};
  const d={...data.terms,remote_checker_enabled:true,submission_enabled:false,wallet:null,can_submit:false};
  for (const width of [1360,320]) {
    const c=await browser.newContext({viewport:{width,height:880},serviceWorkers:"block"});
    const failures=[],calls=[];
    let unavailable=false, settled=false, patch={};
    const additional = [1,2].map(i=>{
      const statementHash=M.hex(M.sha256(Buffer.from("other-statement-"+i)));
      const address=M.canonicalBounty({market,config,kind:M.SOL,programId,statementHash,envHash,buildHash:null}).address;
      return {...sponsorRow,address,statement_hash:statementHash,statement:{...sponsorRow.statement,title:"Other proof "+i}};
    });
    const closed = {how:"released",sig:signature,time:time-10,paid:"950000000",fee:"50000000",lamports:"1004120320",escrow:null};
    const paid = {market,address:derived,grace:604800,delay:0,env_hash:envHash,program_id:FIRST.programId,statement_hash:FIRST.statementHash,
      posted:{sig:release.post},kind:"sol",state:"closed",award_index:0,closed};
    const local={
      "/config.js":["application/javascript","window.LPM="+JSON.stringify(uiConfig)],
      "/app.js":["application/javascript",Buffer.from(active.outputFiles[0].contents)],
      "/theme.js":["application/javascript",""],
      "/ui.css":["text/css",read("../dist/ui.css")],
      "/bounties":["text/html",read("../index.html")],
      "/checker":["text/html",read("../index.html")],
      "/treasury":["text/html",read("../index.html")],
      "/bounties/mine":["text/html",read("../index.html")],
      ["/bounties/"+addr("unlisted")]:["text/html",read("../index.html")],
      ["/bounties/"+account]:["text/html",read("../index.html")],
      ["/bounties/"+derived]:["text/html",read("../index.html")]
    };
    await c.route("**/*",route=>{
      const req=route.request(),u=new URL(req.url()),path=u.pathname;
      const response = json=>route.fulfill({json,headers:{"access-control-allow-origin":origin}});
      if (req.method()==="GET" && u.origin===origin && local[path]) {
        const [contentType,body]=local[path]; return route.fulfill({contentType,body});
      }
      if (req.method()==="GET" && u.origin===api) {
        if (path==="/api/config") return response({cluster:release.cluster,market_program:market,config,checker:release.checker,
          fee_vault:addr("fees"),delay:172800,lean_mint:FIRST.leanMint,receipt_key:release.receipt,
          environments:[{name:FIRST.environment,env_hash:envHash}],
          directory:{version:1,minimum_sol:"100000000",posting_enabled:true,submission_enabled:true,reveal_enabled:true},
          instant:{bounty:derived,env_hash:envHash,post_signature:release.post,market_sha256:FIRST.marketSha256,
            statement_hash:FIRST.statementHash,program_id:FIRST.programId,package_sha256:FIRST.archiveSha256}});
        if (path==="/api/verdicts") return response({records:[]});
        if (path==="/api/bounties") return response({bounties:settled ? [paid,sponsorRow,...additional] :
          [{market,address:derived,env_hash:envHash,delay:0,grace:604800},sponsorRow]});
        if (path==="/api/bounties/"+derived && settled) return response({...paid,...patch});
        if (path==="/api/programs/"+FIRST.programId) return response({program:{
          address:FIRST.programId,name:"Reserve program",cluster:release.cluster,facts:{frozen:"upgradeable",authority:sponsor,read_at:time},
          records_here:true,build_match:"stale",counts:{model:1,stale:1,flagged:1},
          properties:[
            {title:"Reserve balance rule",subject:"model",counts:true,bounty:derived,index:0,record:digest,preflight:digest,proven_at:time},
            {title:"Earlier reserve build",subject:"bytecode",build:"stale",build_hash:digest,counts:false,flags:["REFUTED"]},
            {title:"Older statement",subject:"source",counts:false,superseded:true}],
          bounties:[{address:derived,title:"Reserve balance rule",subject:"model",state:"closed",kind:"sol",reward:"1000000000"}]
        }});
        if (path==="/api/bounties/"+account) return response(sponsorRow);
        if (path==="/api/bounties/"+addr("unlisted"))
          return route.fulfill({status:404,json:{},headers:{"access-control-allow-origin":origin}});
      }
      if (req.method()==="POST" && u.origin===origin && path==="/api/assess") {
        const policy=req.postDataJSON();
        assert.equal(policy.address,FIRST.programId);
        assert.equal(policy.require_frozen,true);
        return route.fulfill({status:503,json:{}}); // Snapshot stays visible if a live check fails.
      }
      if (req.method()==="POST" && u.origin===origin && path==="/mcp") {
        const msg=req.postDataJSON();
        if (msg.method==="tools/call" && msg.params.name==="get_bounty" && msg.params.arguments.bounty===account)
          return response({jsonrpc:"2.0",id:msg.id,result:{structuredContent:{...d,...publicData.terms}}});
        if (msg.method==="tools/call" && msg.params.name==="get_bounty" && msg.params.arguments.bounty===derived) {
          calls.push(derived);
          if (unavailable) return route.abort();
          return response({jsonrpc:"2.0",id:msg.id,result:{structuredContent:settled ?
            {...d,state:"closed",practice_only:true,accounts_verified:false} : d}});
        }
      }
      if (["image","font","stylesheet"].includes(req.resourceType())) return route.abort();
      failures.push("unexpected "+req.method()+" "+req.resourceType());
      return route.abort();
    });
    const p=await c.newPage();
    p.setDefaultTimeout(7000);
    p.on("pageerror",e=>failures.push(e.name));
    async function verifyPanel(detail) {
      const sel=detail?"#bounty":"#paidVault";
      await p.locator(sel+" .vp-panel:not([aria-busy])").waitFor();
      assert.match(await p.innerText(sel),/0\.95 SOL/);
      assert.equal(await p.locator(".vp-panel").count(),1);
      assert(await p.locator("#betaNote").isHidden());
      assert.equal(await p.textContent("#cluster"),"Mainnet");
      assert.doesNotMatch(await p.innerText("body"),/devnet|test tokens|practice/i);
      assert(!await p.locator("#proofHistory:visible, #bToolbar:visible, #blist:visible, #bStats:visible").count());
      assert.equal(await p.locator("[data-view=post]").count(),0);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    try {
      await p.goto(origin+"/bounties/"+derived);
      await verifyPanel(true);
      assert.equal(await p.locator("#cluster").textContent(),"Mainnet");
      await p.click("#bounty a.back");
      await verifyPanel(false);
      await p.goBack();
      await verifyPanel(true);
      await p.goForward();
      await verifyPanel(false);
      await p.click("#paidVault a[href^='/bounties/']");
      assert.equal(p.url(),origin+"/bounties/"+derived);
      await verifyPanel(true);
      await p.goto(origin+"/bounties/"+addr("unlisted"));
      await p.waitForSelector("#bounty .empty-state:not([role=status])");
      assert.match(await p.innerText("#bounty"),/no listed mainnet bounty/);
      assert.doesNotMatch(await p.innerText("body"),/devnet/i);
      unavailable=true;
      await p.click("#bounty .back");
      await p.waitForSelector("#paidVault .vp-panel:not([aria-busy])");
      assert.equal(await p.textContent(".vp-state"),"Unverified");
      assert.doesNotMatch(await p.innerText("body"),/devnet|practice/i);
      unavailable=false;
      await p.click("#paidVault [data-action=refresh]");
      await verifyPanel(false);
      assert(calls.length>=6);
      await p.click("#sbPublic a.brow");
      await p.waitForSelector("#bounty .vp-open");
      assert.equal(p.url(),origin+"/bounties/"+account);
      assert.equal(await p.textContent("#bounty h1"),data.terms.title_untrusted);
      assert.match(await p.innerText("#bounty"),/0\.19 SOL/);
      assert.equal(await p.locator(".vp-panel").count(),1);
      assert.equal(await p.locator(".vp-panel img").count(),0);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await p.reload();
      await p.waitForSelector("#bounty .vp-open");
      assert.match(await p.innerText("#bounty"),/0\.19 SOL/);
      await p.click("#bounty .back");
      await verifyPanel(false);
      settled=true;
      await p.reload();
      await p.waitForSelector("#paidVault .vp-compact");
      await p.waitForSelector("#sbPublic a.brow");
      assert.equal(await p.locator("#sbPublic a.brow").count(),3);
      assert.equal(await p.locator("#sbPublic img").count(),0);
      assert.doesNotMatch(await p.innerText("#paidVault"),/Submit a proof|0\.95 SOL/);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await p.click("#paidVault a[href^='/bounties/']");
      await p.waitForSelector("#bounty .vp-outcome a");
      assert.match(await p.innerText("#bounty .vp-outcome"),/Paid · submission #0/);
      assert.equal(await p.getAttribute("#bounty .vp-outcome a","href"),"https://explorer.solana.com/tx/"+signature);
      assert.deepEqual(await p.locator("#bounty .vp-stats b").allTextContents(),["0.95 SOL","1 SOL","0.05 SOL"]);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      for (patch of [{posted:{sig:signature}}, {closed:{...closed,fee:"1"}}, {closed:null}, {closed:{...closed,sig:"invalid"}}]) {
        await p.click("#bounty [data-action=refresh]");
        await p.waitForSelector("#bounty .vp-panel:not([aria-busy])");
        assert.equal(await p.locator("#bounty .vp-outcome a").count(),0);
        assert.doesNotMatch(await p.innerText("#bounty"),/Paid · submission|0\.95 SOL/);
      }
      patch={closed:{...closed,how:"refunded"}};
      await p.click("#bounty [data-action=refresh]");
      await p.waitForSelector("#bounty .vp-outcome a");
      assert.match(await p.innerText("#bounty .vp-outcome"),/Refunded/);
      assert.doesNotMatch(await p.innerText("#bounty"),/Paid · submission|0\.95 SOL/);
      assert.equal(await p.locator('#bounty a[href="/amm-v2"]').count(),1);
      await p.click("#bounty a[href^='/p/']");
      await p.waitForSelector("#programId");
      // The Directory snapshot now shows the scope directly.
      assert.match(await p.innerText("#policy"),/1 recorded statement/i);
      const evidence = await p.innerText("#program");
      assert.match(evidence,/1\s+model/i);
      assert.match(evidence,/Covers a Lean model\. Whether it matches the deployed program remains unproven/i);
      assert.match(evidence,/Upgradeable/);
      assert.match(evidence,/Stale/i);
      assert.match(evidence,/REFUTED/);
      assert.match(evidence,/Superseded statements/);
      assert.doesNotMatch(evidence,/Paid · submission|\bP[1-7]\b|\btier\b|standard properties/i);
      assert.equal(await p.locator('#program a[href="/amm-v2"]').count(),1);
      const evidenceLink=p.locator('#program a[href="/amm-v2"]');
      assert(await evidenceLink.isVisible());
      assert(await evidenceLink.evaluate(el=>{
        const box=el.getBoundingClientRect();
        return box.width>0 && box.left>=0 && box.right<=innerWidth+1;
      }));
      assert(await p.locator("#policy").evaluate(el=>el.clientWidth>200));
      assert.equal(await p.getAttribute("#program .prog-submit","href"),"/directory/submit?program="+FIRST.programId);
      assert.equal(await p.getAttribute("#sbDirectoryLinks .primary","href"),"/directory/submit");
      assert.equal(await p.locator('#program a[href="/bounties/'+derived+'"]').count(),2);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      for (const [path,selector] of [["/checker","#ckLog p"],["/treasury","#trList a"],["/bounties/mine","#mineConnect"]]) {
        await p.goto(origin+path);
        await p.waitForSelector(selector);
        assert.doesNotMatch(await p.innerText("body"),/devnet|test tokens|practice/i);
        assert.equal(await p.textContent("#cluster"),"Mainnet");
        if (path==="/checker") assert.match(await p.innerText("#ckFacts"),/payout delay[\s\S]*None/);
      }
      assert.deepEqual(failures,[]);
      console.log("ok",width,"mainnet vault, open bounties, closed results, program evidence, network failures and navigation");
    } finally { await c.close(); }
  }
} finally { await browser.close(); }
