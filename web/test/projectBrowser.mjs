// Offline launch workflow. Run npm run build first, then node test/projectBrowser.mjs.
// The only servers reached are the demo on loopback and its two fixture ledgers.
// The wallet records unsigned bytes for assertions, declines every request and has no key.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { addr } from "../../server/test/world.mjs";
import { b58decode } from "../src/market.js";
import { METAPLEX, metaplexAddress } from "../src/launchmint.js";
import { resolve } from "./site.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");

const port = Number(process.env.PORT || 18734);
const base = "http://127.0.0.1:" + (port + 1), launch = "http://launch.localhost:" + (port + 1);
const ports = new Set([port, port + 1]), wallet = addr("prover-a"), lumenMint = addr("launch:lumen:mint");
const demo = spawn(process.execPath, [fileURLToPath(new URL("../../server/test/demo.mjs", import.meta.url))],
  { env: { PATH:process.env.PATH, HOME:process.env.HOME, PORT:String(port) }, stdio:["ignore","pipe","pipe"] });
// Always stop only our own child, including if a route assertion fails.
const stopDemo = () => { if (demo.exitCode === null && !demo.killed) demo.kill("SIGTERM"); };
process.once("exit", stopDemo);
let startupCode = "";
demo.stderr.on("data", chunk => { startupCode ||= /\bE[A-Z_]+\b/.exec(String(chunk))?.[0] || ""; });
const metadata = "https://gateway.pinata.cloud/ipfs/bafybei" + "a".repeat(52);
const fallbackAddress = metaplexAddress(lumenMint);
const profileId = "b" + "c".repeat(58), profileUri = "https://gateway.pinata.cloud/ipfs/" + profileId;
const artwork = "https://gateway.pinata.cloud/ipfs/bafkrei" + "b".repeat(52);
const about = ("Our presale <em>test</em> & community.\n" + "A project for everyone. ".repeat(23)).slice(0, 500).trimEnd();
const links = { website:"https://example.org", twitter:"https://x.com/lumen_test", telegram:"https://t.me/lumen_test" };
const headers = { "access-control-allow-origin":"*", "cache-control":"no-store" };

function withUri(account) {
  // namedMint() in launchworld.mjs puts an empty URI and an empty list at
  // the end of its Token-2022 metadata TLV. Replace only the URI in transit.
  const d = Buffer.from(account.data[0], "base64"), tag = 166 + 4 + 64;
  assert.equal(d.readUInt16LE(tag), 19);
  assert.equal(d.readBigUInt64LE(d.length - 8), 0n);
  const bytes = Buffer.from(metadata), before = d.subarray(0, d.length - 4);
  before.writeUInt16LE(d.readUInt16LE(tag+2) + bytes.length, tag+2);
  before.writeUInt32LE(bytes.length, before.length - 4);
  account.data[0] = Buffer.concat([before, bytes, Buffer.alloc(4)]).toString("base64");
}

function fallbackAccount() {
  // Metaplex pads its Borsh strings with NUL bytes.
  const padded = (s,n) => {
    const bytes = Buffer.alloc(4+n);
    bytes.writeUInt32LE(n);
    bytes.write(s,4);
    return bytes;
  };
  const data = Buffer.concat([Buffer.of(4), Buffer.alloc(32), Buffer.from(b58decode(lumenMint)),
    padded("Lumen Metaplex",32), padded("LUMEN",10), padded(metadata,200), Buffer.alloc(12)]);
  return { owner:METAPLEX, data:[data.toString("base64"),"base64"], lamports:5000000, executable:false };
}

function withProfile(account) {
  // A text-only creator profile should keep the mint's own image.
  const data=Buffer.from(account.data[0],"base64");
  const ref=Buffer.alloc(64);
  ref.write("LLD1:"+profileId);
  ref.copy(data,504,0,32);
  ref.copy(data,568,32);
  account.data[0]=data.toString("base64");
}

const fit = async p => assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Page must fit its viewport");
const count = p => p.evaluate(() => window.walletCalls.length);
const loaded = (p, selector) => p.waitForFunction(sel => document.querySelector(sel)?.naturalWidth > 0, selector);
const setTestWallet = ctx => ctx.addInitScript(({ address, bytes }) => {
  localStorage.setItem("lpm.wallet","Preview wallet");
  window.walletCalls = [];
  const chains = ["solana:devnet","solana:mainnet"];
  const account = { address, publicKey: Uint8Array.from(bytes), chains, features: ["solana:signTransaction","solana:signMessage"] };
  const preview = {
    name:"Preview wallet", version:"1.0.0", icon:"data:image/svg+xml,<svg></svg>", chains, accounts:[account], features:{
      "standard:connect": { version:"1.0.0", connect:async () => ({ accounts:[account] }) },
      "standard:events": { version:"1.0.0", on:() => () => {} },
      "solana:signMessage": {version:"1.0.0", signMessage:async ({message}) =>
        [{signedMessage:message,signature:new Uint8Array(64)}] },
      "solana:signTransaction": { version:"1.0.0", supportedTransactionVersions:["legacy",0], signTransaction:async (...inputs) => {
        for (const {transaction} of inputs) window.walletCalls.push(Array.from(transaction));
        throw new Error("Declined by the preview wallet");
      } },
    }
  };
  const registerWallet = ({register}) => register(preview);
  addEventListener("wallet-standard:app-ready", event => registerWallet(event.detail));
  dispatchEvent(new CustomEvent("wallet-standard:register-wallet",{ detail:registerWallet }));
}, { address:wallet, bytes:Array.from(b58decode(wallet)) });

let browser;
try {
  const launches = await new Promise((ok,fail) => {
    let buf = "";
    const timeout = setTimeout(() => fail(Error("Demo startup timed out")), 15000);
    demo.stdout.on("data",data => {
      buf += data;
      const m = /launches (\{.*\})/.exec(buf);
      if (m) { clearTimeout(timeout); ok(JSON.parse(m[1])); }
    });
    demo.once("exit",() => { clearTimeout(timeout); fail(Error("Demo exited before startup " + startupCode)); });
  });
  const fixture = await (await fetch(base + "/config.js",{redirect:"error"})).text();
  for (const m of fixture.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)) ports.add(Number(m[1]));
  browser = await chromium.launch({args:["--disable-dev-shm-usage"]});
  for (const width of [1360,390]) {
    const ctx = await browser.newContext({ viewport:{width,height:880}, isMobile:width<600, hasTouch:width<600,
      serviceWorkers:"block", reducedMotion:"reduce", locale:"en-US" });
    ctx.setDefaultTimeout(11000);
    await setTestWallet(ctx);
    const events = [], errors = [], posts = [];
    let badArt = true, mismatch = false, imageBytes, project, inject = "";
    await ctx.route("**/*",async route => {
      const req=route.request(), u=new URL(req.url());
      if (u.origin === "https://launch.leanclient.app" && u.pathname === "/project") {
        if (req.method()==="OPTIONS") return route.fulfill({status:204,headers:{...headers,
          "access-control-allow-methods":"POST","access-control-allow-headers":"*"}});
        assert.ok(req.headers()["x-project-signature"]);
        assert.equal(req.method(),"POST");
        const { image,...fields } = req.postDataJSON();
        posts.push(fields);
        assert.match(image, /^data:image\/(png|webp);base64,/);
        imageBytes = Buffer.from(image.split(",")[1],"base64");
        project = { ...fields, image:artwork };
        events.push("publish");
        return route.fulfill({headers,json:{ uri:metadata, image:artwork }});
      }
      if (u.href === metadata) {
        events.push("json");
        return route.fulfill({json:mismatch ? {...project,website:"https://changed.example.org"} : project,headers});
      }
      if (u.href === profileUri) {
        return route.fulfill({json:{description:"Presale-specific description",extensions:links},headers});
      }
      if (u.href === artwork) {
        events.push(badArt ? "broken" : "image");
        return route.fulfill({headers,contentType:"image/png",body:badArt ? Buffer.from("broken image") : imageBytes});
      }
      if (u.origin === launch) {
        const entry = req.isNavigationRequest() ? resolve("launch.leanclient.app",u.pathname)?.file?.split("/").pop() : "";
        assert.equal(req.method(),"GET");
        const response = await route.fetch({url:base + (entry==="index.html" ? "/" : u.pathname),maxRedirects:0});
        return route.fulfill({ response });
      }
      if (u.hostname !== "127.0.0.1" || !ports.has(Number(u.port))) return route.abort();
      const body = req.method()==="POST" ? req.postDataJSON() : null;
      if (body && !/^get[A-Z]/.test(body.method)) {
        errors.push("Unexpected ledger write");
        return route.abort();
      }
      const response = await route.fetch({maxRedirects:0});
      if (inject && body?.method==="getMultipleAccounts") {
        const keys = body.params[0], data = await response.json();
        if (keys.includes(lumenMint)) {
          const mint = data.result.value[keys.indexOf(lumenMint)];
          if (inject === "metaplex") {
            // The mint has no in-mint name. Exercise the separate Metaplex lookup.
            mint.data[0] = Buffer.from(mint.data[0],"base64").subarray(0,166+4+64).toString("base64");
          } else withUri(mint);
        }
        if (inject === "metaplex" && keys.includes(fallbackAddress))
          data.result.value[keys.indexOf(fallbackAddress)] = fallbackAccount();
        if (inject === "profile" && keys.includes(launches.lumen))
          withProfile(data.result.value[keys.indexOf(launches.lumen)]);
        return route.fulfill({response,json:data});
      }
      return route.fulfill({response});
    });
    const p = await ctx.newPage();
    p.on("pageerror",e => errors.push(e.name));
    const wizard = async () => {
      await p.goto(launch + "/new");
      await p.waitForSelector("#tName");
      await p.locator("#tName").fill("Lumen Lab");
      await p.locator("#tSym").fill("LUMEN");
      await p.locator("#tSup").fill("1000000");
      await p.waitForSelector("#tGo:enabled");
      await p.waitForFunction(() => !document.getElementById("tGo").textContent.includes("Connect wallet"));
    };
    const confirm = async title => {
      await p.waitForSelector("#txDialog[open]");
      assert.equal((await p.locator("#txTitle").textContent()).trim(),title);
      await fit(p);
      return p.locator("#txBody").innerText();
    };
    const fill = async (field, text) => {
      const el = p.locator(field);
      await el.fill(text);
      await p.waitForFunction(([sel,expected]) => document.querySelector(sel)?.value===expected,[field,text]);
    };
    await wizard();
    await p.locator("#prFile").setInputFiles({name:"bad.png",mimeType:"image/png",buffer:Buffer.from("unreadable")});
    await p.waitForSelector("#prError:not([hidden])");
    assert(await p.locator("#tGo").isDisabled());
    assert.equal(posts.length,0);
    await p.click("#prRemove");
    const png = await p.evaluate(() => {
      const c=document.createElement("canvas");c.width=60;c.height=40;
      const draw = c.getContext("2d");draw.fillStyle="#244aff";draw.fillRect(0,0,c.width,c.height);
      return c.toDataURL("image/png").split(",")[1];
    });
    await p.locator("#prFile").setInputFiles({name:"lumen.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
    await loaded(p,".pr-thumb img");
    await fill("#prDescription",about);
    await p.click("#prSocials summary");
    await fill("#pr_website","example.org");
    await fill("#pr_twitter","@lumen_test");
    await fill("#pr_telegram","@lumen_test");
    await p.waitForSelector("#prSummary .pr-links a");
    assert.equal(about.length,500);
    assert.equal(await p.locator("#prDescription").getAttribute("maxlength"),"500");
    assert.equal(await p.locator("#prChars").textContent(),about.length+"/500");
    assert.equal(await p.locator("#prSummary p").textContent(),about);
    assert.equal(await p.locator("#prSummary em").count(),0,"description must remain plain text");
    const checkLinks = async selector => {
      const anchors = p.locator(selector+" .pr-links a");
      assert.deepEqual(await anchors.evaluateAll(as=>as.map(a=>a.href)),Object.values(links).map(u=>new URL(u).href));
      assert(await anchors.evaluateAll(as=>as.every(a=>a.target==="_blank"&&a.relList.contains("noopener")&&a.referrerPolicy==="no-referrer")));
    };
    await checkLinks("#prSummary");
    await fit(p);
    await fill("#pr_twitter","https://example.org/lumen");
    await p.waitForSelector("#prError:not([hidden])");
    await p.waitForSelector("#tGo:disabled");
    await fill("#pr_twitter","@lumen_test");
    await p.waitForSelector("#tGo:enabled");
    await p.click("#tGo");
    const first = await confirm("Publish project details");
    assert.match(first,/Lumen Lab/);
    assert.match(first,/example\.org/);
    assert.equal(posts.length,0,"nothing published before consent");
    assert.equal(await count(p),0);
    await p.keyboard.press("Escape");
    await p.waitForSelector("#txDialog[open]",{state:"detached"});
    assert.equal(events.length,0,"cancelling publication never posts an image");
    const publish = async () => {
      await p.click("#tGo");
      await confirm("Publish project details");
      await p.click("#txGo");
    };
    await publish();
    await p.waitForFunction(()=>document.getElementById("prPending").textContent.includes("image could not be opened"));
    assert.deepEqual(events,["publish","json","broken"]);
    assert.equal(posts.length,1);
    assert.deepEqual(posts[0],{name:"Lumen Lab",symbol:"LUMEN",description:about,...links});
    assert.equal(await count(p),0,"unreadable artwork must block the wallet");
    assert.equal(await p.locator("#txDialog[open]").count(),0);
    badArt=false;
    mismatch=true;
    await publish();
    await p.waitForFunction(()=>document.getElementById("prPending").textContent.includes("do not match"));
    assert.equal(await count(p),0,"mismatched published links must block the wallet");
    assert.equal(await p.locator("#txDialog[open]").count(),0);
    assert.deepEqual(events.slice(-2),["json","image"]);
    const reads = events.filter(e=>e==="json").length;
    mismatch=false;
    await p.click("#tGo");
    await p.waitForSelector("#txDialog[open]");
    if ((await p.locator("#txTitle").textContent()).trim()==="Publish project details") {
      await p.click("#txGo");
      await p.waitForFunction(()=>document.getElementById("txTitle").textContent.includes("Create the token"));
    }
    const review=await confirm("Create the token");
    assert(review.includes(metadata));
    assert.match(review,/Token-2022/);
    assert.equal(events.filter(e=>e==="json").length,reads+1,"recheck the published JSON before review");
    assert.equal(posts.length,1,"retry did not republish");
    assert.equal(await count(p),0);
    await p.click("#txGo");
    await p.waitForFunction(()=>window.walletCalls.length===1);
    const asked = Buffer.from(await p.evaluate(()=>window.walletCalls[0]));
    assert(asked.includes(Buffer.from(metadata)),"unsigned mint must carry the reviewed metadata URI");
    assert(!asked.includes(Buffer.from(about)),"description is off chain");
    console.log("ok",width,"preview, validation, cancellation, broken image, changed links, retry and unsigned mint");
    await wizard();
    await p.click("#tAdv summary");
    await p.click('[data-tprog="spl"]');
    await p.click("#prLink summary");
    await fill("#tUri","https://art.example.org/onchain.png");
    await p.waitForSelector("#prTest:enabled");
    await p.click("#prTest");
    await p.waitForFunction(()=>document.getElementById("prTestResult").textContent.includes("image link"));
    await p.click("#tGo");
    await p.waitForFunction(()=>document.getElementById("prPending").textContent.includes("image link"));
    assert.equal(await count(p),0,"an image is not a metadata document");
    assert.equal(await p.locator("#txDialog[open]").count(),0);
    await fill("#tUri",metadata);
    await p.waitForSelector("#prTest:enabled");
    await p.click("#prTest");
    await p.waitForFunction(()=>document.getElementById("prTestResult").textContent.includes("loaded"));
    await checkLinks("#prSummary");
    await p.click("#tGo");
    const spl = await confirm("Create the token");
    assert(spl.includes(metadata));
    assert.match(spl,/SPL Token/);
    assert.equal(posts.length,1);
    assert.equal(await count(p),0);
    await p.click("#txGo");
    await p.waitForFunction(()=>window.walletCalls.length===1);
    const splBytes=Buffer.from(await p.evaluate(()=>window.walletCalls[0]));
    assert(splBytes.includes(Buffer.from(metadata)));
    assert(splBytes.includes(Buffer.from(b58decode(METAPLEX))));
    console.log("ok",width,"existing metadata URI validated and placed in the unsigned SPL Metaplex request");
    inject="token";
    await p.goto(launch);
    await p.waitForSelector(".lcard");
    await p.locator(".lcard").first().scrollIntoViewIfNeeded();
    await loaded(p,".lcard .lav img");
    await p.goto(launch + "/" + launches.lumen);
    await loaded(p,".lav.big img");
    await p.waitForSelector("#projectDetails:not([hidden])");
    assert.equal(await p.locator("#projectDetails p").textContent(),about);
    assert.equal(await p.locator("#projectDetails em").count(),0);
    await checkLinks("#projectDetails");
    await fit(p);
    assert.equal(await count(p),0);
    assert.deepEqual(errors,[]);
    console.log("ok",width,"Token-2022 card, detail art, long unformatted description and links");
    inject="metaplex";
    await p.goto(launch);
    await p.waitForSelector(".lcard");
    await p.locator(".lcard").first().scrollIntoViewIfNeeded();
    await loaded(p,".lcard .lav img");
    assert((await p.locator(".lcard").first().innerText()).includes("Lumen Metaplex"));
    await p.goto(launch + "/" + launches.lumen);
    await loaded(p,".lav.big img");
    assert.equal(await p.locator("#projectDetails p").textContent(),about);
    await checkLinks("#projectDetails");
    await fit(p);
    inject="profile";
    await p.reload();
    await loaded(p,".lav.big img");
    assert.equal(await p.locator("#projectDetails p").textContent(),"Presale-specific description");
    assert.equal(await p.locator(".lav.big img").getAttribute("src"),artwork);
    await checkLinks("#projectDetails");
    await fit(p);
    assert.equal(await count(p),0);
    assert.deepEqual(errors,[]);
    console.log("ok",width,"Metaplex fallback and presale-specific description with original artwork");
    await ctx.close();
  }
} finally {
  if (browser) await browser.close();
  stopDemo();
  process.removeListener("exit",stopDemo);
}
