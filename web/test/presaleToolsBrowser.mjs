// Offline. Build in memory, pass static public account fixtures and deny every
// network request. No RPC, wallet extension, external assets or hosted config.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { encodeV2Fees } from "../src/ammV2Fees.js";
import { addr, newWorld, setProgram, setAccount } from "../../server/test/world.mjs";
import { addLaunch } from "../../server/test/launchworld.mjs";
import {buildLaunchIndex} from "../src/launchIndex.js";
import {pinnedLaunches} from "../src/launchverify.js";
import * as M from "../src/market.js";
import * as L from "../src/launch.js";
import { tokenAccountBytes } from "../../server/test/farmworld.mjs";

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
function fixturePin(name) {
  const program=addr(name), code=Buffer.from("fixture "+name);
  setProgram(world,program,{so:code,pad:4});
  return {program,build:M.hex(M.sha256(code)),size:code.length};
}
const scheduled={capped:{}}, legacy={capped:{}};
for (const key of ["amm","cpmm","damm"]) {
  legacy[key]=key==="amm"?{program,build:M.hex(M.sha256(so)),size:so.length}:fixturePin("legacy "+key);
  legacy.capped[key]=fixturePin("legacy capped "+key);
  scheduled[key]=fixturePin("scheduled "+key);
  scheduled.capped[key]=fixturePin("scheduled capped "+key);
}
const net=L.NETS.mainnet, usdc=net.usdc;
const pending=addLaunch(world,{name:"full",launcher:creator,program:scheduled.amm.program,
  usdc,net,token:{name:"Pending",symbol:"PEND",decimals:6},
  receipts:[{contributor:user,amount:10000000n}],
  l:{announced:now-150000,start:now-500,end:now+10000,deadline:now+182800,state:1,
    soft:5000000n,hard:10000000n,raised:10000000n,poolBps:9500,venue:1,terms:{fill:1},
    table:[{kind:1,amount:100000000000n},{kind:2,amount:95000000000n}]}});
const scheduledSale=(name,venue,program,raised,end)=>addLaunch(world,{
  name,launcher:creator,program,usdc,net,token:{name,symbol:name.slice(0,4),decimals:6},
  l:{announced:now-150000,start:now-10000,end,deadline:end+172800,state:1,
    soft:5000000n,hard:10000000n,raised,poolBps:9500,venue,terms:{fill:1},
    table:[{kind:1,amount:100000000000n},{kind:2,amount:95000000000n}]}});
const nativePin=fixturePin("native AMM v2"), nativeCap=fixturePin("capped native AMM v2");
const native=scheduledSale("Native",4,nativePin.program,10000000n,now-1);
const capped=scheduledSale("Limited",3,scheduled.capped.damm.program,1000000n,now+10000);
const capData=Buffer.from(world.accounts.get(capped.launch).data);
capData.writeUInt32LE(2500001,356);
capData.writeUInt32LE(0,372);
world.accounts.get(capped.launch).data=capData;
const ready=scheduledSale("Ready",2,scheduled.cpmm.program,10000000n,now-1);
const almost=scheduledSale("Nearly",1,scheduled.amm.program,9999999n,now+10000);
setAccount(world,M.ataAddress(user,usdc,M.TOKEN),{owner:M.TOKEN,lamports:2039280,
  data:tokenAccountBytes({owner:user,mint:usdc,amount:50000000n})});
const table=L.altAddresses(net), lut=Buffer.alloc(56+table.length*32);
lut.writeUInt32LE(1);
lut.writeBigUInt64LE((1n<<64n)-1n,4);
table.forEach((pk,i)=>lut.set(pk.toBytes(),56+32*i));
setAccount(world,L.ALTS.mainnet,{owner:"AddressLookupTab1e1111111111111111111111111",lamports:3000000,data:lut});
const clock=Buffer.alloc(40);
clock.writeBigInt64LE(BigInt(now),32);
setAccount(world,"SysvarC1ock11111111111111111111111111111111",{owner:"Sysvar1111111111111111111111111111111111111",lamports:1,data:clock});
const creatorBuilds = [];
if (process.env.LEAN_LAUNCH_CREATOR) {
  for (const suffix of ["","_capped"]) {
    const bytes = await readFile(process.env.LEAN_LAUNCH_CREATOR+"/build/lean_launch_creator"+suffix+".so");
    const {program} = fixturePin("custom "+suffix);
    creatorBuilds.push({program,build:M.hex(M.sha256(bytes)),size:bytes.length});
  }
}
const accounts = [...world.accounts].map(([k,v])=>[k,{...v,data:Array.from(v.data),lamports:String(v.lamports)}]);
const pins = {"mainnet-beta":{amm:legacy.amm}};
const browseFeed=await buildLaunchIndex(pinnedLaunches(pins,"mainnet-beta"),ids,
  async keys=>keys.map(k=>world.accounts.get(k)||null));
assert(browseFeed.preview);
const entry = `
import {launchPage} from "./src/launchpage.js";
import {viewOfPath} from "./src/routes.js";
const {accounts,pins,ids,receipts,user}=window.fixture;
const ledger=new Map(accounts.map(([k,v])=>[k,{...v,data:Uint8Array.from(v.data),lamports:BigInt(v.lamports)}]));
const route=()=>viewOfPath(location.pathname,"",true);
const unexpected=()=>{throw Error("Unexpected transaction or outbound request");};
const esc=s=>String(s??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
window.receiptScans=[];
window.scanCount=0;
const feedMode=sessionStorage.getItem("feed");
const delay=feedMode==="hold"?new Promise(r=>window.releaseLive=r):null;
const page=launchPage({
  $:id=>document.getElementById(id),esc,route,pins,base:window.fixture.base,network(){},verifyOn:()=>[],readNote:()=>"fixture",
  short:k=>String(k).slice(0,4)+"…"+String(k).slice(-4),date:t=>new Date(t*1000).toLocaleString(),
  span:t=>Math.ceil(t/3600)+" hours", getJson:async()=>({}),
  browseIndex:feedMode?async()=>{
    const feed=structuredClone(window.fixture.browseFeed);
    feed.at=Date.now();
    if(feedMode==="stale")feed.at-=120000;
    if(feedMode==="wrong")feed.programs=[];
    if(feedMode==="outage")throw Error("No index");
    if(feedMode==="omitted")feed.addresses=feed.addresses.filter(a=>a!==sessionStorage.getItem("omit"));
    return feed;
  }:null,
  readerOn:()=>async keys=>{
    if(delay)await delay;
    if(feedMode==="failed")throw Error("RPC unavailable");
    return keys.map(k=>ledger.get(k)||null);
  },
  rawRpc:async(name,[owner,opts])=>{
    const launches=opts.filters[0].dataSize===744;
    if (launches)window.scanCount++;
    else window.receiptScans.push(owner);
    if (owner===sessionStorage.getItem("unavailable")) throw Error("offline release");
    return (launches?ids:receipts).filter(id=>ledger.get(id)?.owner===owner).map(pubkey=>({pubkey}));
  },
  user:()=>sessionStorage.getItem("connected")?{toBase58:()=>user}:null,
  askWallet:async()=>{sessionStorage.setItem("connected","1");await page.show(route()[1],"nav");},
  go:unexpected, send:unexpected, signProject:unexpected, confirmTx:unexpected,
  runButton:(button,fn)=>button.id==="lReadAgain"?fn():unexpected(), toast:unexpected,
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
    await tab.addInitScript(f=>{
      window.fixture=f;
      if (sessionStorage.getItem("published")) {
        const all=sessionStorage.getItem("published")==="all";
        if(all) f.pins["mainnet-beta"]=f.legacy;
        f.pins["mainnet-beta"].scheduled=all?f.scheduled:{amm:f.scheduled.amm};
        if(all)f.ids.push(f.capped.launch,f.ready.launch,f.almost.launch);
        if (sessionStorage.getItem("native")) {
          f.scheduled.ammV2=f.nativePin;
          f.scheduled.capped.ammV2=f.nativeCap;
          f.ids.push(f.native.launch);
          if (sessionStorage.getItem("creator")) {
            [f.scheduled.ammV2Fees,f.scheduled.capped.ammV2Fees]=f.creatorBuilds;
          }
        }
        f.ids.push(f.pending.launch);
        f.receipts.push(...f.pending.receipts);
      }
    },{accounts,pins,ids,browseFeed,receipts:live.receipts,user,base,legacy,scheduled,pending,capped,ready,almost,nativePin,nativeCap,native,creatorBuilds});
    const origin="https://launch.example.test";
    let fxCalls=0,fxAge=0;
    const fx={quotes:{
      So11111111111111111111111111111111111111112:{usd:100,decimals:9},
      [usdc]:{usd:0.98,decimals:6}
    }};
    await tab.route("**/*",row=>{
      const url = new URL(row.request().url());
      if (url.href==="https://leanclient.app/api/market?feed=prices") {
        fxCalls++;
        return row.fulfill({json:{...fx,observed:Date.now()-fxAge},headers:{"Access-Control-Allow-Origin":"*"}});
      }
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
    await tab.waitForFunction(()=>document.querySelector(".fl-open .fl-fdv")?.textContent==="≈ $975 – $1,950");
    assert.equal(fxCalls,1,"All listing cards share a price request");
    assert.equal(await tab.locator(".lcard .fl-fdv").count(),3,"Cancelled sales have no opening cap");
    await fit("list");
    if(width===320 || width===1344){
      // Simulate a slow pair of nodes. Cards appear and remain searchable
      // before either direct reader responds. The index cannot attest code.
      await tab.evaluate(()=>sessionStorage.setItem("feed","hold"));
      await tab.goto(origin+base+"/",{waitUntil:"commit"});
      await tab.waitForSelector("[data-preview-loading]");
      assert.equal(await tab.locator(".lcard").count(),4);
      assert.equal(await tab.locator(".mint-caution").count(),3);
      assert.equal(await tab.locator(".lc-foot .good[data-build]").count(),0);
      assert.equal(await tab.evaluate(()=>window.scanCount),0);
      await fit("browse preview");
      await tab.fill("#lFind input",live.mint);
      assert.equal(await tab.locator(".lcard").count(),1);
      await tab.evaluate(()=>window.releaseLive());
      await tab.waitForSelector('body[data-ready="1"]');
      await tab.waitForSelector('.lc-foot .good[data-build]');
      assert.equal(await tab.locator("[data-preview-loading]").count(),0);
      assert.equal(await tab.inputValue("#lFind input"),live.mint);
      assert(await tab.locator("#lFind input").evaluate(el=>el===document.activeElement));
      assert.equal(await tab.evaluate(()=>window.scanCount),0);
      await tab.evaluate(()=>sessionStorage.setItem("feed","failed"));
      await go("/");
      assert.equal(await tab.locator(".lcard").count(),4);
      assert.match(await tab.innerText("#lResults"),/Live checks were unavailable/);
      assert.equal(await tab.locator(".lc-foot .good[data-build]").count(),0);
      for(const mode of ["stale","wrong","outage"]){
        await tab.evaluate(key=>sessionStorage.setItem("feed",key),mode);
        await go("/");
        assert.equal(await tab.locator(".lcard").count(),4);
        assert.equal(await tab.evaluate(()=>window.scanCount),1);
      }
      await tab.evaluate(()=>sessionStorage.removeItem("feed"));
      await go("/");
    }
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
    const reviewPrompt=await tab.textContent("#lReviewPrompt");
    assert(await tab.locator('[data-copy="lReviewPrompt"]').isVisible());
    for(const text of ["review_fair_launch",upcoming.launch,upcoming.mint,"Stop before any transaction"]) assert(reviewPrompt.includes(text));
    assert.match(await tab.innerText(".lraised"),/Minimum to launch/);
    await tab.waitForFunction(()=>document.querySelector(".lfacts .fl-fdv")?.textContent==="≈ $975");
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
    if (width===375) {
      await tab.evaluate(a=>{sessionStorage.setItem("feed","omitted");sessionStorage.setItem("omit",a);},live.launch);
      await go("/mine");
      assert.equal(await tab.evaluate(()=>window.scanCount),0);
      assert.equal(await tab.locator('.lmyrow[href$="'+live.launch+'"]').count(),1);
      await tab.evaluate(p=>{sessionStorage.removeItem("feed");sessionStorage.setItem("unavailable",p);},program);
      await go("/"+live.launch);
      assert.match(await tab.innerText(".you"),/receipts could not be checked/);
      await tab.evaluate(()=>sessionStorage.removeItem("unavailable"));
      await tab.click("#lReadAgain");
      await tab.waitForSelector(".lmine");
      assert.equal(await tab.locator("#lReadAgain").count(),0);
    }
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
    assert.equal(await tab.inputValue("#wSoft"),"");
    assert.equal(await tab.locator("#ecSoft").count(),0,"sample caps must be explicitly selected");
    await tab.click("#wSample");
    assert.equal(await tab.inputValue("#wHard"),"250");
    await tab.click('[data-adjust="hard-1"]');
    assert.equal(await tab.inputValue("#wHard"),"249");
    await tab.fill("#wSoft","5");
    await tab.fill("#wHard","20");
    await tab.waitForFunction(()=>document.getElementById("ecRaise")?.textContent==="5 SOL");
    assert.equal(await tab.inputValue("#wResearchAddress"),program);
    assert.match(await tab.innerText("#ecValues"),/Implied market cap/);
    const softCap=await tab.locator("#ecValues strong").nth(3).innerText();
    assert.equal(softCap,"≈ $975");
    assert.equal(await tab.innerText("#wSum .fl-fdv"),"≈ $975 – $3,900");
    assert.equal(await tab.innerText('.ec-cap[data-ec-choose="hard"] .fl-fdv'),"≈ $3,900");
    await tab.click('.ec-cap[data-ec-choose="hard"]');
    assert.notEqual(await tab.locator("#ecValues strong").nth(3).innerText(),softCap);
    if (width === 375) {
      // A chart selection never edits a draft until explicitly applied.
      await tab.fill("#ecRange","300");
      assert.equal(await tab.inputValue("#wSoft"),"5");
      await tab.click("#ecSoft");
      assert.equal(await tab.inputValue("#wSoft"),"7.5");
      await tab.click("#ecHard");
      assert.equal(await tab.inputValue("#wHard"),"7.5");
      assert.equal(await tab.innerText("#wCapIssue"),"");
      await tab.fill("#wSoft","7.500000001");
      await tab.waitForFunction(()=>document.getElementById("wCapIssue").innerText.includes("exceed"));
      await tab.click('[data-adjust="soft-1"]');
      assert.equal(await tab.inputValue("#wSoft"),"6.500000001");
      await tab.fill("#wSoft","5");
      await tab.fill("#wHard","20");
    }
    await tab.click('[data-quote="1"]');
    assert.equal(await tab.inputValue("#wSoft"),"");
    assert.equal(await tab.inputValue("#wHard"),"");
    assert.match(await tab.innerText(".w-preview-only"),/USDC/);
    await tab.fill("#wSoft","100.000001");
    await tab.fill("#wHard","500");
    await tab.fill("#wWalletCap","1");
    await tab.click('[data-fill="1"]');
    assert.match(await tab.innerText("#ecStatus"),/scheduled close/);
    assert.match(await tab.innerText("#pricePreview"),/100\.000001 USDC/);
    assert.match(await tab.innerText("#pricePreview"),/1 USDC/);
    assert.equal(await tab.innerText('.ec-cap[data-ec-choose="hard"] .fl-fdv'),"≈ $955.50");
    await fit("usdc");
    await tab.click('[data-quote="0"]');
    assert.equal(await tab.inputValue("#wSoft"),"5");
    assert.equal(await tab.inputValue("#wHard"),"20");
    assert.equal(await tab.inputValue("#wWalletCap"),"");
    assert.match(await tab.innerText(".w-preview-only"),/scheduled/);
    await tab.click('[data-step="0"] button');
    assert(await tab.locator("#tGo").isDisabled());
    await tab.click("#wPriceJump");
    await tab.click('[data-quote="1"]');
    assert.equal(await tab.inputValue("#wSoft"),"100.000001");
    assert.equal(await tab.inputValue("#wWalletCap"),"1");
    await tab.click('[data-quote="0"]');
    await tab.click('[data-fill="0"]');
    assert.equal(await tab.locator(".w-preview-only").count(),0);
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
    await tab.check("#wAck");
    await tab.click("#wPriceJump");
    await tab.waitForSelector("#wSoft");
    const draft = {v:3,cluster:"mainnet-beta",quote:1,fill:1,soft:"2.2",hard:"5",walletCap:"1",
      venue:1,lp:2,lpTo:"me",lpOther:"",tier:null,start:now+200000,end:now+400000,
      teamPct:"0",team:"",dfee:"1",anti:false,aStart:"25",aMin:"10",dyn:false,qOnly:true,
      tm:{mode:"new",name:"Example",symbol:"EX",decimals:"6",supply:"1000000000",uri:""}};
    await go("/");
    await go("/new#draft="+Buffer.from(JSON.stringify(draft)).toString("base64url"));
    assert(await tab.locator("#tGo").isDisabled());
    await tab.click('[data-step="1"] button');
    assert.equal(await tab.inputValue("#wWalletCap"),"1");
    assert.match(await tab.innerText("#pricePreview"),/2\.2 USDC/);
    await tab.click("#wSave");
    await go("/new");
    await tab.click("#wResume");
    assert.match(await tab.innerText(".w-preview-only"),/USDC/);
    await tab.click('[data-step="3"] button');
    await tab.check("#wAck");
    assert(await tab.locator("#wGo").isDisabled());
    await tab.evaluate(()=>sessionStorage.setItem("published","1"));
    await go("/");
    await tab.click('[data-stage="filled"]');
    assert.equal(await tab.locator(".lcard").count(),1);
    assert.match(await tab.innerText(".lcard"),/Launch from/);
    await tab.waitForFunction(()=>document.querySelector(".lcard .fl-fdv")?.textContent==="≈ $19.11");
    await fit("filledList");
    await go("/"+pending.launch);
    assert.match(await tab.innerText(".you"),/Deposits have stopped/);
    assert.match(await tab.innerText("#ecStatus"),/scheduled close/);
    for (const action of ["#lContribute","#lFinalize","#lPrepare","#lPreviewAmount","#ecSoft"]) {
      assert.equal(await tab.locator(action).count(),0,action);
    }
    assert.doesNotMatch(await tab.textContent("#lDetails"),/LeanLaunch\.Proofs|dispatchNF/);
    assert.match(await tab.textContent(".sale-verification"),/Timing and deposits\s*Unconfirmed/);
    assert.equal(await tab.locator('#lDetails a[href*="SCHEDULED.md"]').count(),0,"an unrelated scheduled build cannot inherit proofs");
    await fit("filledDetail");
    if (width===375) {
      fxAge=181000;
      await go("/"+pending.launch);
      await tab.waitForFunction(()=>document.querySelector(".ec-small").textContent.includes("USDC/USD unavailable"));
      assert.equal(await tab.innerText(".lfacts .fl-fdv"),"19.5 USDC");
      assert.equal(await tab.locator("#ecValues strong").nth(3).innerText(),"19.5 USDC");
      fxAge=0;
    }
    await go("/mine");
    assert.match(await tab.innerText('.lmyrow[href$="'+pending.launch+'"]'),/Deposits closed\. Launch from/);
    await fit("filledReceipt");
    await go("/new");
    await tab.click('[data-step="1"] button');
    await tab.click('[data-quote="1"]');
    await tab.click('[data-fill="1"]');
    assert.equal(await tab.locator(".w-preview-only").count(),0);
    await tab.fill("#wWalletCap","1");
    await tab.waitForSelector(".w-preview-only"); // Capped release has a different pin.
    await tab.evaluate(()=>sessionStorage.setItem("published","all"));
    await go("/check");
    const groups=tab.locator("#checkRows .launch-releases");
    assert.equal(await groups.count(),2);
    assert.equal(await groups.first().locator(".lprog").count(),6);
    assert.equal(await groups.first().locator('a[href$="SCHEDULED.md#mainnet-releases"]').count(),1);
    assert.equal(await groups.first().locator('a[href$="SCHEDULED.md#reproduce-and-review"]').count(),1);
    assert.equal(await groups.last().locator(".lprog").count(),6);
    assert.equal(await groups.first().locator("small",{hasText:/^Wallet limit$/}).count(),3);
    await fit("programs");
    await go("/new#draft="+Buffer.from(JSON.stringify(draft)).toString("base64url"));
    const expectProgram=async pin=>assert((await tab.textContent("#wResearchDefault")).endsWith(pin.program));
    for (const venue of [1,2,3]) {
      const key=["","amm","cpmm","damm"][venue];
      await tab.click('[data-step="2"] button');
      await tab.click('[data-venue="'+venue+'"]');
      await tab.click('[data-step="1"] button');
      assert.equal(await tab.getAttribute('[data-quote="1"]',"aria-pressed"),"true");
      assert.equal(await tab.getAttribute('[data-fill="1"]',"aria-pressed"),"true");
      assert.equal(await tab.inputValue("#wWalletCap"),"1");
      assert.match(await tab.innerText("#wWalletNote"),/One limit per wallet/);
      assert.doesNotMatch(await tab.innerText("#wPanel"),/Preview only|Wallet limit preview|USDC · Preview/i);
      await expectProgram(scheduled.capped[key]);
      await tab.click("#wNoLimit");
      assert.equal(await tab.locator(".w-preview-only").count(),0);
      await expectProgram(scheduled[key]);
      await tab.click('[data-fill="0"]');
      await expectProgram(scheduled[key]); // USDC proportional
      await tab.click('[data-quote="0"]');
      await expectProgram(legacy[key]);    // SOL proportional
      await tab.click('[data-fill="1"]');
      await expectProgram(scheduled[key]); // SOL first come
      await tab.click('[data-quote="1"]');
      await tab.fill("#wWalletCap","1");
      await tab.waitForSelector("#wNoLimit");
    }
    await tab.click('[data-adjust="soft1"]');
    assert.equal(await tab.inputValue("#wSoft"),"3.2");
    await tab.click('[data-adjust="soft-1"]');
    assert.equal(await tab.inputValue("#wSoft"),"2.2");
    await fit("scheduledSale");
    await go("/"+capped.launch);
    assert.deepEqual(await tab.evaluate(()=>window.receiptScans),[]);
    await tab.click("#lMax");
    assert.equal(await tab.inputValue("#lAmount"),"2.500001");
    assert.match(await tab.innerText("#lEst"),/2\.500001 USDC/);
    assert.match(await tab.innerText(".you"),/Launch can start from/);
    assert(await tab.locator("#lContribute").isEnabled());
    assert.equal(await tab.locator("#lFinalize").count(),0);
    await tab.fill("#lAmount","2.500002");
    assert.match(await tab.innerText("#lEst"),/up to 2\.500001 USDC/);
    await fit("scheduledWalletLimit");
    await go("/"+almost.launch);
    assert.deepEqual(await tab.evaluate(()=>window.receiptScans),[scheduled.amm.program]);
    await tab.click("#lMax");
    assert.equal(await tab.inputValue("#lAmount"),"1");
    assert.match(await tab.innerText("#lEst"),/Only 0\.000001 USDC fits/);
    await fit("scheduledLastFill");
    await go("/"+ready.launch);
    assert.equal(await tab.locator("#lContribute").count(),0);
    assert(await tab.locator("#lFinalize").isEnabled());
    assert.match(await tab.innerText(".you"),/5% of the USDC/);
    await fit("scheduledFinalize");
    await tab.evaluate(p=>sessionStorage.setItem("unavailable",p),scheduled.capped.damm.program);
    await go("/");
    assert.match(await tab.innerText("#lResults"),/list may be incomplete/);
    assert.equal(await tab.locator(".lcard").count(),7);
    await tab.evaluate(()=>{sessionStorage.setItem("native","yes");sessionStorage.removeItem("unavailable");});
    const nativeDraft={...draft,v:4,venue:4,lp:0,qOnly:false};
    await go("/new#draft="+Buffer.from(JSON.stringify(nativeDraft)).toString("base64url"));
    await tab.click('[data-step="2"] button');
    assert.equal(await tab.locator('[data-venue="1"]').count(),0);
    assert.equal(await tab.getAttribute('[data-venue="4"]',"aria-pressed"),"true");
    assert.match(await tab.innerText("#wPanel"),/Lean AMM v2 can be upgraded/);
    assert.equal(await tab.locator('[data-lp="2"]').count(),0);
    await tab.click('[data-lp="1"]');
    assert.match(await tab.innerText(".wg-pool"),/can withdraw/);
    await fit("nativePool");
    assert.match(await tab.innerText(".nf-preview"),/0.75% LP · 0.25% protocol/);
    await tab.click("#nf-preview");
    await tab.click('[data-nf-rate="0.25"]');
    assert.match(await tab.innerText(".nf-preview"),/0.125% LP · 0.125% protocol/);
    assert.match(await tab.innerText("#wPanel"),/in preview/);
    await tab.click("#nf-reset");
    // The UI edits percentages. The program reads basis points only after conversion.
    assert(!await tab.isChecked("#wHand"));
    await tab.click("#pAdv summary");
    await tab.check("#wHand");
    assert.equal(await tab.inputValue("#wBps"),"90");
    assert.match(await tab.innerText(".wg-pool"),/90% of accepted USDC/);
    assert.match(await tab.innerText("#pAdv"),/5% fee, 90% to the pool and 5% to the protocol/);
    assert.doesNotMatch(await tab.innerText("#wProblems"),/pool's share of the raise/);
    if (width === 375) {
      await tab.fill("#wBps","9000");
      await tab.waitForFunction(()=>document.getElementById("wProblems").textContent.includes("pool's share of the raise"));
      assert.equal(await tab.inputValue("#wBps"),"9000");
      assert.doesNotMatch(await tab.innerText("#wPanel"),/9000(?:\.00)?%|-[0-9.]+%/);
      await tab.fill("#wBps","87.25");
      await tab.waitForFunction(()=>document.querySelector(".wg-pool").textContent.includes("87.25%"));
      assert.match(await tab.innerText("#pAdv"),/7\.75% to the protocol/);
      await tab.uncheck("#wHand");
      await tab.check("#wHand");
      assert.equal(await tab.inputValue("#wBps"),"87.25");
    }
    await tab.uncheck("#wHand");
    assert.match(await tab.innerText(".wg-pool"),/95% of accepted USDC/);
    await tab.click('[data-step="1"] button');
    await expectProgram(nativeCap);
    await tab.click("#wNoLimit");
    await tab.click('[data-fill="0"]');
    await tab.click('[data-quote="0"]');
    await expectProgram(nativePin);
    await go("/"+native.launch);
    assert.equal(await tab.locator("#lFinalize,#lPrep,#lAlt").count(),0);
    assert(await tab.locator("#lNative").isEnabled());
    assert.match(await tab.innerText(".you"),/lose the preparation rent/);
    assert.match(await tab.innerText("#launch"),/Lean AMM v2 can be upgraded/);
    await fit("nativeFinalize");
    await go("/"+pending.launch);
    assert.equal(await tab.locator("#lNative").count(),0);
    assert.match(await tab.innerText("#launch"),/Lean AMM v1/);
    const terms = encodeV2Fees({cliff:30000000n,schedule:1,periods:5n,reduction:5000000n,frequency:60n,byTime:true,
      mode:2,compound:2500,activationDelay:3600n,virtualA:1300000n,virtualB:1000000n,adjustable:true,
      dynamic:true,filter:30,decay:120,dynamicReduction:5000,maxVolatility:10000,control:50});
    const custom = {...nativeDraft,v:5,lp:1,customToken:true,mintMode:2,walletCapBps:200,ammV2Fees:Buffer.from(terms).toString("base64url"),
      tm:{...nativeDraft.tm,extensions:{permanentDelegate:creator,freezeAuthority:user,transferHook:nativePin.program,
        transferHookAuthority:capped.launch,transferFee:{authority:user,withdrawAuthority:ready.launch,bps:125,maxFee:"13000"}}}};
    delete custom.walletCap;
    const customLink = "/new#draft="+Buffer.from(JSON.stringify(custom)).toString("base64url");
    await go(customLink);
    assert(await tab.locator("#tGo").isDisabled());
    assert.equal(await tab.inputValue("#tc-rate"),"1.25");
    assert.equal(await tab.inputValue("#tc-permanentDelegate"),creator);
    for (const key of [creator,user,nativePin.program,capped.launch,ready.launch]) assert((await tab.innerText(".token-powers")).includes(key));
    await fit("creatorToken");
    await tab.click('[data-step="1"] button');
    assert.equal(await tab.inputValue("#wWalletPct"),"2");
    assert.match(await tab.innerText("#wWalletNote"),/0.044 USDC at open · 0.1 USDC/);
    await tab.click('[data-step="2"] button');
    assert.equal(await tab.inputValue("#nf-rate"),"3");
    assert.match(await tab.innerText(".nf-preview"),/3% → 0.5% linear/);
    assert.equal(await tab.inputValue("#nf-virtualA"),"1300000");
    await fit("creatorPool");
    await tab.click("#wSave");
    await go("/new");
    await tab.click("#wResume");
    assert.equal(await tab.inputValue("#tc-transferHookAuthority"),capped.launch);
    await tab.click('[data-step="2"] button');
    assert.equal(await tab.inputValue("#nf-compound"),"25");
    if (creatorBuilds.length) {
      await tab.evaluate(()=>sessionStorage.setItem("creator","yes"));
      await go("/new");
      await tab.click('[data-step="1"] button');
      assert.equal(await tab.inputValue("#wWalletPct"),"2");
      await expectProgram(creatorBuilds[1]);
      await tab.click('[data-wallet-mode="off"]');
      await expectProgram(creatorBuilds[0]);
      await tab.click('[data-wallet-mode="fixed"]');
      await tab.fill("#wWalletCap","1");
      await tab.waitForSelector("#wNoLimit");
      await expectProgram(creatorBuilds[1]);
      await go("/");
      await go(customLink);
      assert(await tab.locator("#tGo").isEnabled());
      await tab.click('[data-step="2"] button');
      assert.equal(await tab.locator("#nf-reset").count(),0);
      await tab.click('[data-nf-pick="schedule:2"]');
      assert.equal(await tab.inputValue("#nf-exponential"),"10");
      await tab.click('[data-step="3"] button');
      assert.match(await tab.textContent("#wPanel"),/exponential/);
      await fit("creatorReview");
    }
    assert.deepEqual(errors,[]);
    console.log(width+"px passed Fair Launch discovery, watch, alarm, duplicate mint, buyer forecast, creator history, draft resume, read-only proof links, launch economics, scheduled USDC limits, sellout and native AMM v2 settlement");
    await tab.close();
  }
} finally { await browser.close(); }
