// Offline. Build in memory, pass static public account fixtures and deny every
// network request. No RPC, wallet extension, external assets or hosted config.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { addr, newWorld, setProgram, setAccount } from "../../server/test/world.mjs";
import { addLaunch } from "../../server/test/launchworld.mjs";
import * as M from "../src/market.js";

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const root = fileURLToPath(new URL("../", import.meta.url));
const now = Math.floor(Date.now()/1000), program = addr("fixture program"), creator = addr("creator"), user = addr("participant");
const world = newWorld(), so = Buffer.from("fixture"), SOL = 10n ** 9n;
setProgram(world, program, {so,pad:4});
const allocationHash=M.hex(M.sha256(Buffer.concat([so,Buffer.alloc(4)])));
setAccount(world,user,{owner:M.SYSTEM,lamports:50n*SOL});
const make = (name,symbol,token,start,state,launcher) => addLaunch(world, {
  name, launcher, program, token:{name:token,symbol,decimals:6},
  receipts:name === "live" ? [{contributor:user,amount:SOL}] : [],
  l:{start,announced:start-100000,end:start+10000,deadline:start+200000,state,soft:5n*SOL,hard:10n*SOL,
    raised:name === "live" ? SOL : 0n,poolBps:9500,venue:1,table:[{kind:1,amount:100000000000n},{kind:2,amount:95000000000n}]}
});
const live = make("live","ALTO","Alto",now-500,1,creator);
const upcoming = make("soon","Alto","New Alto",now+86400,1,addr("another"));
const cancelled = make("ended","OTHER","Alto",now-400000,3,creator);
// Reverse schedule order in the feed to check that featured cards are sorted.
const later = make("later","FRSH","Fresh",now+172800,1,addr("later"));
const ids = [later.launch,live.launch,upcoming.launch,cancelled.launch];
const accounts = [...world.accounts].map(([k,v])=>[k,{...v,data:Array.from(v.data),lamports:String(v.lamports)}]);
const pins = {"mainnet-beta":{amm:{program,build:M.hex(M.sha256(so)),size:so.length}}};
const entry = `
import {launchPage} from "./src/launchpage.js";
import {viewOfPath} from "./src/routes.js";
const {accounts,pins,ids,receipts,user}=window.fixture;
const ledger=new Map(accounts.map(([k,v])=>[k,{...v,data:Uint8Array.from(v.data),lamports:BigInt(v.lamports)}]));
const route=()=>viewOfPath(location.pathname,"",true);
const unexpected=()=>{throw Error("Unexpected transaction or outbound request");};
const esc=s=>String(s??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const page=launchPage({
  $:id=>document.getElementById(id),esc,route,pins,base:window.fixture.base,network(){},verifyOn:()=>[],readNote:()=>"fixture",
  short:k=>String(k).slice(0,4)+"…"+String(k).slice(-4),date:t=>new Date(t*1000).toLocaleString(),
  span:t=>Math.ceil(t/3600)+" hours", getJson:async()=>({}), readerOn:()=>async keys=>keys.map(k=>ledger.get(k)||null),
  rawRpc:async(name,[,opts])=>(opts.filters[0].dataSize===744?ids:receipts).map(pubkey=>({pubkey})),
  user:()=>sessionStorage.getItem("connected")?{toBase58:()=>user}:null,
  askWallet:async()=>{sessionStorage.setItem("connected","1");await page.show(route()[1],"nav");},
  go:unexpected, send:unexpected, signProject:unexpected, confirmTx:unexpected, runButton:unexpected, toast:unexpected,
});
await page.show(route()[1],"nav");
document.body.dataset.ready="1";`;
const bundle = { absWorkingDir:root, write:false, bundle:true, logLevel:"silent", target:"es2022" };
const js = (await build({...bundle,format:"esm",define:{global:"globalThis"},stdin:{contents:entry,resolveDir:root}})).outputFiles[0].text;
const css = (await build({...bundle,entryPoints:["src/ui.css"], loader:{".svg":"dataurl"}})).outputFiles[0].text;
const browser = await chromium.launch({args:["--disable-dev-shm-usage"]});
try {
  for (const [width,base] of [[320,"/presales"],[375,""],[768,"/presales"],[1024,"/presales"],[1344,"/presales"]]) {
    const tab = await browser.newPage({viewport:{width,height:920}, serviceWorkers:"block", acceptDownloads:true});
    tab.setDefaultTimeout(4500);
    const errors=[];
    tab.on("pageerror",e=>errors.push(e.message));
    await tab.addInitScript(f=>window.fixture=f,{accounts,pins,ids,receipts:live.receipts,user,base});
    const origin="https://launch.example.test";
    await tab.route("**/*",row=>{
      const url = new URL(row.request().url());
      if (url.origin!==origin) return row.abort();
      if(url.pathname==="/fixture.js") return row.fulfill({body:js,contentType:"text/javascript"});
      if(url.pathname==="/fixture.css") return row.fulfill({body:css,contentType:"text/css"});
      return row.fulfill({contentType:"text/html",body:'<!doctype html><meta charset="utf-8"><link href="/fixture.css" rel="stylesheet"><main class="wrap"><section class="view" id="view-launch"><div id="launch"></div></section></main><script type="module" src="/fixture.js"></script>'});
    });
    const go=async path=>{
      await tab.goto(origin+base+path);
      if(width===768 || width===1024) await tab.evaluate(()=>document.documentElement.dataset.theme="night");
      await tab.waitForSelector('body[data-ready="1"]').catch(e=>{if(errors.length)throw Error(errors[0]);throw e;});
    };
    const fit=async label=>{
      assert.equal(await tab.evaluate(()=>document.documentElement.scrollWidth),width,label+" overflows horizontally");
      if(process.env.PRESALE_SHOTS)await tab.screenshot({path:root+"test/presale-"+label+"-"+width+".png"});
    };
    await go("/");
    assert.equal(await tab.locator(".lcard").count(),4);
    assert.equal(await tab.innerText(".fair-hero h1"), "Fair Launches");
    assert.match(await tab.innerText(".fair-hero .primary"),/Create a Fair Launch/);
    assert.equal(await tab.locator(".fl-feature").count(),2);
    assert((await tab.locator(".fl-open .lcard").getAttribute("href")).includes(live.launch));
    assert((await tab.locator(".fl-notice .lcard").getAttribute("href")).includes(upcoming.launch));
    assert.match(await tab.innerText(".fl-open .fl-terms"), /0\.00005 – 0\.0001 SOL/);
    assert.match(await tab.innerText(".fl-notice .fl-terms"), /Proportional split/);
    assert.equal(await tab.locator(".lcard").evaluateAll(cards=>new Set(cards.map(a=>a.href)).size),4);
    assert.equal(await tab.locator(".mint-caution").count(),3);
    await fit("list");
    await tab.click('[data-stage="open"]');
    assert.equal(await tab.locator(".fl-feature").count(),0);
    assert.equal(await tab.locator(".lcard").count(),1);
    assert((await tab.locator(".lcard").getAttribute("href")).includes(live.launch));
    await tab.click('[data-stage="notice"]');
    assert.equal(await tab.locator(".fl-feature").count(),0);
    assert.equal(await tab.locator(".lcard").count(),2);
    await tab.fill("#lFind input","Fresh");
    assert.equal(await tab.locator(".lcard").count(),1);
    assert((await tab.locator(".lcard").getAttribute("href")).includes(later.launch));
    await tab.fill("#lFind input","");
    await tab.click('[data-stage=""]');
    assert.equal(await tab.locator(".fl-feature").count(),2);
    await tab.locator('[data-follow="'+upcoming.launch+'"]').click();
    await tab.locator('[data-stage="following"]').click();
    assert.equal(await tab.locator(".lcard").count(),1);
    const [download] = await Promise.all([tab.waitForEvent("download"),tab.locator("[data-calendar]").click()]);
    assert(download.suggestedFilename().endsWith(".ics"));
    const event = (await readFile(await download.path(),"utf8")).replaceAll("\r\n ","");
    assert(event.includes(upcoming.launch) && event.includes(upcoming.mint) && event.includes("BEGIN:VALARM"));
    assert(event.includes(base ? "URL:https://leanclient.app/presales/" : "URL:https://launch.leanclient.app/"));
    assert(event.includes("Fair Launch opens"));
    await go("/"+upcoming.launch);
    assert.match(await tab.innerText(".lraised"),/Minimum to launch/);
    for (const id of ["lPersonal","pricePreview","lvTitle","lDetails"]) {
      await tab.click('[data-fl-jump="'+id+'"]');
      assert.equal(await tab.evaluate(()=>document.activeElement.id),id);
    }
    assert.equal(await tab.locator("[data-follow]").getAttribute("aria-pressed"),"true");
    assert.equal(await tab.locator(".sale-verification .lv-row").count(),7);
    const check=tab.locator(".lv-row").filter({hasText:"Mint authority"});
    await check.locator("summary").click();
    assert.equal(await check.locator("a").count(),1);
    assert.match(await check.locator("a").getAttribute("href"),new RegExp(upcoming.mint));
    assert.doesNotMatch(await tab.innerText(".sale-verification"),/Lock recorded|Burn recorded/);
    await fit("verification");
    await tab.fill("#lPreviewAmount","2.5");
    assert.match(await tab.innerText("#lOutcomes"),/2\.5 SOL/);
    assert.equal(await tab.locator("#lAmount").count(),0);
    await go("/"+live.launch);
    await tab.waitForSelector("#lIdentity .mint-caution");
    assert.match(await tab.innerText("#lIdentity"),/different mints/);
    await tab.locator("#lIdentity summary").click();
    assert.equal(await tab.locator("#lIdentity a").count(),2);
    await tab.click("#lConnect");
    await tab.fill("#lAmount","5");
    assert.match(await tab.innerText("#lOutcomes"),/6 SOL/);
    assert.match(await tab.innerText("#lOutcomes"),/100,000/);
    await tab.fill("#lAmount","1,5");
    assert.match(await tab.innerText("#lOutcomes"),/decimal point/);
    await tab.fill("#lAmount","5");
    await fit("detail");
    await tab.locator("#lPersonal").scrollIntoViewIfNeeded();
    await fit("calculator");
    const number=tab.locator("#lOutcomes td .my-value").first();
    const split=await number.evaluate(node=>{
      const saved=node.textContent;
      node.textContent="2,564,102.564102";
      const range=document.createRange();
      range.selectNodeContents(node);
      const lines=range.getClientRects().length;
      node.textContent=saved;
      return lines!==1;
    });
    assert.equal(split,false,"the estimate split a number across lines");
    assert((await tab.locator(".sale-tools a").first().getAttribute("href")).startsWith(base+"/creator/"));
    await tab.locator(".sale-tools a").first().click();
    await tab.waitForSelector(".creator-counts");
    assert.equal(await tab.locator(".lcard").count(),2);
    assert.equal(await tab.locator(".creator-counts b").last().innerText(),"1");
    await fit("creator");
    await go("/new");
    assert.equal(await tab.innerText(".wizard-head h1"),"Create a Fair Launch");
    assert.equal(await tab.locator(".fl-step-meter i").count(),4);
    await tab.fill("#tName","River");
    await tab.fill("#tSym","RVR");
    await tab.click("#wResearch summary");
    const inspectProgram=tab.locator("#wResearchCheck");
    await tab.fill("#wResearchAddress",'<bad address>');
    assert(await inspectProgram.isDisabled());
    assert.equal(await tab.locator("#wResearchLinks a").count(),0);
    await tab.fill("#wResearchAddress",program);
    await inspectProgram.click();
    assert.match(await tab.innerText("#wResearchStatus"),/No upgrade authority/);
    assert((await tab.innerText("#wResearchStatus")).includes(allocationHash));
    const links=await tab.locator("#wResearchLinks a").evaluateAll(rows=>rows.map(a=>[a.pathname+a.search,a.target,a.rel]));
    assert.deepEqual(links.map(([path])=>path),["/p/"+program+"/mainnet-beta","/directory/submit?program="+program,"/bounties/post?program="+program]);
    assert(links.every(([,target,rel])=>target==="_blank" && rel.includes("noopener")));
    await tab.fill("#wResearchAddress",creator);
    assert(!(await tab.innerText("#wResearchStatus")).includes(allocationHash));
    await inspectProgram.click();
    assert.match(await tab.innerText("#wResearchStatus"),/Could not verify/);
    await tab.fill("#wResearchAddress",program);
    await fit("research");
    await tab.click('[data-step="1"] button');
    await tab.fill("#wSoft","5");
    await tab.fill("#wHard","20");
    await tab.waitForFunction(()=>document.getElementById("ecRaise")?.textContent==="5 SOL");
    assert.equal(await tab.inputValue("#wResearchAddress"),program);
    assert.match(await tab.innerText("#ecValues"),/Implied market cap/);
    const softCap=await tab.locator("#ecValues strong").nth(3).innerText();
    await tab.click('.ec-cap[data-ec-choose="hard"]');
    assert.notEqual(await tab.locator("#ecValues strong").nth(3).innerText(),softCap);
    await tab.click('[data-step="2"] button');
    assert(!await tab.locator("#wHand").isChecked());
    await tab.click('[data-venue="1"]');
    assert.match(await tab.innerText(".wg-pool"),/Lean AMM v1/);
    await tab.waitForSelector("#ecPoolSimulator:visible");
    assert.match(await tab.innerText("#ecQuote"),/Market cap after/);
    const quote=await tab.innerText("#ecQuote");
    await tab.click("#ecPoolPlot");
    assert.notEqual(await tab.innerText("#ecQuote"),quote);
    await tab.click('[data-lp="1"]');
    assert.match(await tab.innerText(".wg-pool"),/can withdraw/);
    await tab.click('[data-lp="2"]');
    assert.match(await tab.innerText(".wg-pool"),/burned/);
    await fit("pool");
    await tab.click('[data-step="1"] button');
    await tab.fill("#wWalletCap","2");
    await tab.click("#wSave");
    await tab.waitForSelector("#wResume");
    await go("/new");
    assert.equal(await tab.inputValue("#tName"),"");
    await tab.click("#wResume");
    assert.equal(await tab.inputValue("#tName"),"River");
    assert.equal(await tab.inputValue("#wResearchAddress"),"");
    await tab.click('[data-step="1"] button');
    assert.equal(await tab.inputValue("#wWalletCap"),"2");
    assert.equal(await tab.inputValue("#wHard"),"20");
    await fit("draft");
    await tab.click('[data-step="3"] button');
    assert(await tab.locator("#wGo").isDisabled());
    tab.once("dialog",d=>d.accept());
    await tab.click("#wRemove");
    assert.equal(await tab.locator("#wResume").count(),0);
    assert.deepEqual(errors,[]);
    console.log(width+"px passed Fair Launch discovery, watch, alarm, duplicate mint, buyer forecast, creator history, draft resume, read-only proof links and launch economics");
    await tab.close();
  }
} finally { await browser.close(); }
