// Network-free browser checks of the evidence page and downloadable replay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { ammEvidence as e } from "../src/ammEvidence.js";
import { dataAddress,loader,expectedAuthority } from "../src/ammCheck.js";
import { resolve,headers } from "./site.mjs";
const {chromium}=await import(process.env.PLAYWRIGHT_CORE||"playwright");
const host="proofs.test",base="https://"+host,reader="https://reader.test";
const elf=process.argv[2]?readFileSync(process.argv[2]):null;
const row=(body,executable=false)=>({owner:loader.toBase58(),executable,data:[body.toString("base64"),"base64"]});
const prog=Buffer.alloc(36),deploy=Buffer.alloc(45+2*e.size);
prog.writeUInt32LE(2);new PublicKey(dataAddress).toBuffer().copy(prog,4);
deploy.writeUInt32LE(3);deploy.writeBigUInt64LE(480486410n,4);deploy[12]=1;
new PublicKey(expectedAuthority).toBuffer().copy(deploy,13);
if(elf)elf.copy(deploy,45);
const browser=await chromium.launch({args:["--disable-dev-shm-usage"]});
let mode="normal",problems=[],stage="";
const shot=async(page,name)=>{if(process.env.SCREEN_DIR)await page.screenshot({path:process.env.SCREEN_DIR+"/"+name+".png"});};
try {
  const context=await browser.newContext({serviceWorkers:"block",reducedMotion:"reduce"});
  await context.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===reader) {
      const {method}=req.postDataJSON();
      if(mode==="fail" && url.pathname==="/2")return route.abort();
      if(method==="getGenesisHash")return route.fulfill({json:{result:"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"}});
      if(method!=="getMultipleAccounts"){problems.push("unexpected read");return route.abort();}
      const code=Buffer.from(deploy);
      if(mode==="frozen")code[12]=0;
      if(mode==="changed")code[13]^=1;
      if(mode==="different" || (mode==="split" && url.pathname==="/2")) code[68]^=57;
      return route.fulfill({json:{result:{value:mode==="empty"?[null,null]:[row(prog,true),row(code)],context:{slot:480486512}}}});
    }
    if(url.origin==="https://launch.leanclient.app" && req.isNavigationRequest())
      return route.fulfill({contentType:"text/html",body:"<title>Lean Launch</title>"});
    if(url.origin!==base)return route.abort();
    if(req.method()!=="GET"){problems.push("unexpected POST");return route.abort();}
    const path=url.pathname;
    if(path==="/config.js")return route.fulfill({contentType:"application/javascript",body:"window.LPM="+JSON.stringify({api:base,cluster:"mainnet-beta",verify:{"mainnet-beta":[reader+"/1",reader+"/2"]}})});
    if(path==="/api/config")return route.fulfill({json:{cluster:"mainnet-beta"}});
    if(path==="/api/programs")return route.fulfill({json:{programs:[]}});
    if(path.startsWith("/api/"))return route.fulfill({json:{}});
    const match=resolve(host,path);
    if(!match?.file)return route.abort();
    return route.fulfill({path:match.file,contentType:match.type,headers});
  });
  const page=await context.newPage();
  await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>{window.copied=t;}}}));
  page.setDefaultTimeout(6500);
  page.on("pageerror",e=>problems.push(e.name));
  const text=sel=>page.locator(sel).first().innerText();
  const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"page overflow at "+stage);
  const ready=()=>page.locator("#avCheckAgain:enabled").waitFor();
  for(const width of [1440,768,390,320]){
    stage="directory "+width;
    await page.setViewportSize({width,height:900});
    await page.goto(base+"/");
    await page.locator(".av-feature").waitFor();
    await fits();
    const launch=page.locator("#nav .tabs a").filter({hasText:/^Launch$/});
    assert(await launch.isVisible());
    await launch.click();
    await page.waitForURL("https://launch.leanclient.app/");
    await page.goto(base+"/");
    await page.locator(".av-feature").waitFor();
    await page.fill("#dq","not a program");
    assert(!await page.isVisible(".av-feature"));
    await page.fill("#dq",e.program);
    assert.equal(await text("#dCount"),"1 proof collection");
    await page.locator(".av-feature").click();
    stage="mainnet "+width;
    await ready();await fits();
    assert.equal(await text("#avCheckTitle"),elf?"Build matches mainnet":"Different program bytes");
    assert.equal(await page.locator(".av-property").count(),e.claims.length);
    await shot(page,"proofs-amm-"+width);
    await page.click(".av-build summary");await fits();
    assert((await text(".av-build")).includes(e.sha256));
    await page.click("#avCopyProgram");
    assert.equal(await page.evaluate(()=>window.copied),e.program);
    await page.click(".av-build summary");
    stage="filters "+width;
    for (const h of e.handlers) {
      if(width>=900)await page.click('[data-task="'+h.tag+'"]');
      else await page.selectOption("#avSelect",String(h.tag));
      assert.equal(await page.locator(".av-property").count(),e.claims.filter(c=>c.tags.includes(h.tag)).length);
    }
    await page.click("#avReset");
    await page.selectOption("#avKind","compiled");
    await page.fill("#avQuery","swap");
    assert((await page.locator(".av-property").count())>0);
    await page.locator(".av-property summary").first().click();
    await fits();
    await page.locator(".av-property[open] [data-copy-id]").click();
    const target=await page.evaluate(()=>window.copied);
    assert(target.startsWith(base+"/amm-v2?property="));
    await page.goto(target);await ready();
    assert.equal(await page.locator(".av-property[open]").count(),1);
    await fits();
    await shot(page,"proofs-detail-"+width);
    await page.click("#avJump");await page.click("#avCmd");
    assert.equal(await page.evaluate(()=>window.copied),e.replay);
    const archive=await page.evaluate(async url=>[...new Uint8Array(await (await fetch(url)).arrayBuffer())],e.archive);
    assert.equal(createHash("sha256").update(Buffer.from(archive)).digest("hex"),e.archiveSha256);
    await fits();
    await page.evaluate(()=>{document.documentElement.dataset.theme="night";});
    await shot(page,"proofs-replay-"+width);
  }
  if(elf)for(const [m,label] of [["frozen","Frozen build matches mainnet"],["changed","Upgrade status changed"]]){
    mode=m;await page.click("#avCheckAgain");await ready();
    assert.equal(await text("#avCheckTitle"),label);
  }
  stage="reader failure";
  for(const [m,label] of [["split","Readers disagree"],["empty","No mainnet program found"],["fail","Mainnet check unavailable"],["different","Different program bytes"]]) {
    mode=m;await page.click("#avCheckAgain");await ready();
    assert.equal(await text("#avCheckTitle"),label);
  }
  assert.deepEqual(problems,[]);
  console.log("AMM evidence UI passed at four widths, all nine instruction filters, links, archive hash, copy controls and four reader failures.");
} catch(e) {console.log("Stopped at",stage,"errors",problems);throw e;}
finally {await browser.close();}
