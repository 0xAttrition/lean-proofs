// Synthetic, offline mainnet fixtures. No wallet, RPC or outbound requests.
import assert from "node:assert/strict";
import {resolve,headers} from "./site.mjs";
import {ammEvidence as amm} from "../src/ammEvidence.js";
import {expectedAuthority} from "../src/ammCheck.js";
import {b58encode} from "../src/market.js";
import {badgeSvg} from "../api/directory-badge.js";
const {chromium}=await import(process.env.PLAYWRIGHT_CORE||"playwright-core");
const host="proofs.test", origin="https://"+host;
const address=amm.program, cluster="mainnet-beta",now=Math.floor(Date.now()/1000);
const code="f".repeat(64), other="a".repeat(64);
const p={address,cluster,name:"Liquidity program",listed_at:now-2000,records_here:true,counts:{bytecode:1,source:0,model:0,stale:0,flagged:0},
  facts:{frozen:"upgradeable",authority:expectedAuthority,read_slot:110,read_at:now-30,last_deploy_slot:14,code_sha256:code,code_length:1234},
  properties:[],free_proofs:[],bounties:[],builds:[],free_count:0,build_match:"match"};
const alt={...p,address:b58encode(Buffer.alloc(32,9)),name:"Sample model",listed_at:now-100,counts:{...p.counts,bytecode:0,model:4},build_match:"none"};
const browser=await chromium.launch({args:["--disable-dev-shm-usage"]});
const faults=[];
try {
  for(const width of [1280,390,320]){
    const context=await browser.newContext({serviceWorkers:"block",reducedMotion:"reduce",viewport:{width,height:900}});
    let changed=false,history=0,badges=0;
    await context.route("**/*",async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(path==="/config.js")return route.fulfill({contentType:"application/javascript",body:"window.LPM="+JSON.stringify({api:origin,cluster,verify:{[cluster]:["https://reader.test/1","https://reader.test/2"]}})});
      if(path==="/api/programs")return route.fulfill({json:{programs:[alt,changed?{...p,counts:{...p.counts,bytecode:0,stale:1},build_match:"stale"}:p]}});
      if(path==="/api/programs/"+address)return route.fulfill({json:{program:p,also:[]}});
      if(path==="/api/assess"){
        const policy=req.postDataJSON();
        assert.equal(policy.address,address);
        return route.fulfill({json:{address,cluster,policy,checked_at:Math.floor(Date.now()/1000),status:"unmet",
          checks:[{name:"immutable",status:"unmet"},{name:"code_sha256",status:changed?"unmet":"met"}],
          finalized:{deploy_slot:changed?120:14,code_sha256:changed?other:code,frozen:false,authority:expectedAuthority,slot:200}}});
      }
      if(path==="/api/deployments"){
        history++;
        return route.fulfill({json:{program:address,cluster,partial:false,events:[{type:"deploy",slot:14,at:now-3000,signature:"2".repeat(88)}]}});
      }
      if(path==="/api/directory-badge"){
        badges++;assert.equal(url.searchParams.get("build"),code);
        return route.fulfill({contentType:"image/svg+xml",body:badgeSvg(address,["1 bytecode claim","#0044cc"])});
      }
      if(path.startsWith("/api/"))return route.fulfill({json:{}});
      if(url.origin!==origin)return route.abort();
      const match=resolve(host,path);
      return match?.file ? route.fulfill({path:match.file,contentType:match.type,headers}):route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(4500);
    page.on("pageerror",e=>faults.push(e.name));
    await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>{window.copied=t;}}}));
    const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.goto(origin);
    const listing=page.locator("#dlist a.drow");
    await listing.first().waitFor();
    assert.equal(await listing.first().getAttribute("href"),"/p/"+address);
    await fits();
    await page.selectOption("#dSort","listed");
    assert.equal(await listing.first().getAttribute("href"),"/p/"+alt.address);
    await page.selectOption("#dSort","coverage");
    await listing.first().click();
    await page.locator('[data-state="matched"] [data-ds-watch]').click();
    await page.locator("[data-ds-saved]").waitFor();
    assert.equal(history,0);assert.equal(badges,0);
    await page.click(".ds-history summary");
    await page.waitForSelector('.ds-line [data-kind="loader"]');
    await page.click(".dc-share summary");
    await page.waitForFunction(()=>document.querySelector(".dc-share img")?.naturalWidth>0);
    assert.equal(history,1);assert.equal(badges,1);
    await page.selectOption(".dc-share select","html");
    await page.click("[data-copy=embedCode]");
    assert.match(await page.evaluate(()=>window.copied),/&amp;build=f{64}/);
    await fits();
    if(process.env.SCREEN_DIR)await page.screenshot({path:process.env.SCREEN_DIR+"/share-"+width+".png"});
    changed=true;
    await page.click("[data-ds-recheck]");
    await page.locator('[data-state="change"] [data-ds-heading]').waitFor();
    assert.equal(await page.locator(".dc-share").isVisible(),false);
    assert.match(await page.innerText("#policy"),/recorded statement/);
    await page.goto(origin);
    await page.click("[data-dlist=watch]");
    await page.waitForSelector("#dlist a.drow");
    assert.equal(await listing.count(),1);
    assert.equal(await page.innerText("#dcCount"),"1");
    await page.click("[data-dlist=changes]");
    assert.match(await page.innerText("#dlist"),/Changed/);
    await fits();
    if(process.env.SCREEN_DIR)await page.screenshot({path:process.env.SCREEN_DIR+"/dir-"+width+".png"});
    await context.close();
    console.log("ok",width,"coverage, badge, history, watch, upgrade and stale proof");
  }
  assert.deepEqual(faults,[]);
} finally {await browser.close();}
