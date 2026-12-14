// Local, read-only browser regression checks for the two hosts.
// Build web first. Run with node test/ux.mjs. Only the fixture servers on loopback can answer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "./site.mjs";
import { addr } from "../../server/test/world.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const PORT = Number(process.env.PORT || 18548), base = `http://127.0.0.1:${PORT + 1}`, launch = `http://launch.localhost:${PORT + 1}`;
const proofs = "http://proofs.localhost:" + (PORT + 1);
const demo = spawn(process.execPath, [fileURLToPath(new URL("../../server/test/demo.mjs", import.meta.url))],
  { env: { ...process.env, PORT }, stdio: ["ignore", "pipe", "inherit"] });
let browser, scans = "normal", directoryDown = false;
const errors = [], ports = new Set([PORT, PORT + 1]);
const fit = async (page) => {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    `Page overflows at ${page.viewportSize().width} on ${new URL(page.url()).pathname}`);
};
async function localOnly(route) {
  const req = route.request(), u = new URL(req.url());
  if (u.origin === launch || u.origin === proofs) {
    const path = req.isNavigationRequest() ? resolve(u.origin === launch ? "launch.leanclient.app" : "proofs.leanclient.app", u.pathname)?.file?.split("/").pop() : null;
    const page = path === "index.html" ? "/" : path === "proof-agents.html" ? "/" + path : u.pathname;
    const response = await route.fetch({ url: base + page, maxRedirects: 0 });
    return route.fulfill({ response });
  }
  if (u.hostname !== "127.0.0.1" || !ports.has(Number(u.port))) return route.abort();
  // The demo API permits the loopback page. Give the simulated proofs host
  // the same access while keeping all requests on the fixture ports.
  if (req.headers().origin === proofs && req.method() === "GET" && u.pathname.startsWith("/api/")) {
    const response = await route.fetch({headers:{...req.headers(),origin:base},maxRedirects:0});
    return route.fulfill({response,headers:{...response.headers(),"access-control-allow-origin":proofs}});
  }
  if (directoryDown && u.pathname === "/api/programs") return route.abort();
  if (req.method() === "POST") {
    if (scans !== "normal" && req.postDataJSON()?.method === "getProgramAccounts") {
      const body = scans === "empty" ? { result: [] } : { error: { message: "Unavailable" } };
      return route.fulfill({ json: { id: 1, jsonrpc: "2.0", ...body }, headers: { "access-control-allow-origin": "*" } });
    }
    return route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) });
  }
  return route.continue();
}
try {
  const launches = await new Promise((ok, fail) => {
    let buf = "";
    demo.stdout.on("data", c => {
      buf += c;
      const m = /launches (\{.*\})/.exec(buf);
      if (m) ok(JSON.parse(m[1]));
    });
    demo.once("exit", () => fail(Error("Local demo did not start")));
  });
  // The demo allocates a random loopback port for each of its two fake networks.
  const fixture = await (await fetch(base + "/config.js", { redirect: "error" })).text();
  for (const m of fixture.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)) ports.add(Number(m[1]));
  browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
  for (const width of [1440, 390, 320]) {
    const ctx = await browser.newContext({
      viewport: { width, height: 844 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: "reduce",
      locale: "en-US", timezoneId: "America/New_York", serviceWorkers: "block",
    });
    ctx.setDefaultTimeout(12000);
    await ctx.route("**/*", localOnly);
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async t => { window.copiedText = t; } } });
      localStorage.setItem("theme", localStorage.getItem("theme") || "blue");
    });
    const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.name + ": " + e.message.slice(0, 80)));
    const visible = selector => p.locator(selector).first().waitFor();
    const focused = id => p.evaluate(id => document.activeElement?.id === id, id);
    if (width === 1440) {
      // Reverse the legacy order and inject a source check alongside the bytecode checks.
      await p.route("**/api/programs", async r => {
        if (new URL(r.request().url()).origin !== "http://127.0.0.1:" + PORT) return r.fallback();
        const response = await r.fetch(), data = await response.json();
        const counts = data.programs.find(x => x.address === addr("farm-program")).counts;
        counts.source = (counts.source || 0) + 1;
        data.programs.find(x => x.address === addr("amm-program")).counts.model = 1;
        const direct = data.programs.find(x => x.address === addr("mainnet-amm"));
        direct.free_count = 1;
        direct.free_proofs = [{statement_hash:"same"},{statement_hash:"same"}];
        data.programs.reverse();
        for (const p of data.programs) p.tier = "listed";
        return r.fulfill({ response, json: data });
      });
    }
    await p.goto(base, { waitUntil: "domcontentloaded" });
    await visible("#dlist .drow[href]");
    await fit(p);
    if (width === 1440) {
      assert.match(await p.locator("#dlist .d-proof").first().innerText(), /bytecode · 1 Lean source/);
      assert.equal(await p.textContent("#dsProven"), "3");
      assert.doesNotMatch(await p.textContent("#view-dir"), /\bP[1-7]\b|standard properties|\btier\b|\bpure\b|\brank(ed|ing)?\b/i);
      await p.selectOption("#dEvidence", "source");
      assert.equal(await p.locator("#dlist a.drow").count(), 1);
      assert.match(await p.innerText("#dlist"), /Reference farm/);
      await p.selectOption("#dEvidence", "model");
      assert.match(await p.innerText("#dlist"), /Lean AMM/);
      assert.equal(await p.locator("#dlist a.drow").count(), 2);
      await p.selectOption("#dEvidence", "direct");
      assert.equal(await p.locator("#dlist a.drow").count(), 1);
      assert.match(await p.innerText("#dlist .d-proof"), /1 model[\s\S]*1 without a bounty/);
      await p.selectOption("#dEvidence", "");
      // Force a slow request to finish after the visitor has opened another program.
      const address = addr("farm-program");
      const incoming = p.waitForRequest(req => new URL(req.url()).pathname === "/api/programs/" + address);
      let release, finished;
      const held = new Promise(done => { release = done; });
      const done = new Promise(resolve => { finished = resolve; });
      await p.route("**/api/programs/" + address + "**", async r => {
        if (new URL(r.request().url()).origin !== "http://127.0.0.1:" + PORT) return r.fallback();
        const response = await r.fetch();
        await held;
        await r.fulfill({ response });
        finished();
      }, { times: 1 });
      await p.locator("#dlist a.drow").first().click();
      await incoming;
      await p.click('.tabs [data-view="dir"]');
      await p.locator("#dlist a.drow").nth(1).click();
      await visible("#programId");
      const current = await p.innerText("#programId");
      release(); await done;
      await p.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
      assert.notEqual(current, address);
      assert.equal(await p.innerText("#programId"), current);
      await p.click('.tabs [data-view="dir"]');
      await p.click('a[href="/#read"]');
      assert(await focused("read"));
      console.log("ok    mixed proof counts, program request ordering and guide focus");
    }
    await p.locator(".more-nav summary").click();
    await visible('.more-nav [href="/checker"]');
    await p.keyboard.press("Escape");
    assert.equal(await p.locator(".more-nav[open]").count(), 0);
    await p.click("#theme");
    assert.equal(await p.getAttribute("html", "data-theme"), "night");
    await p.selectOption("#dEvidence", "bytecode");
    assert.match(await p.innerText("#dClear"), /Bytecode proofs/);
    await p.click('#dCluster [data-v="mainnet-beta"]');
    await fit(p);
    await p.click("#dClear");
    assert.equal(await p.inputValue("#dEvidence"), "");
    await p.fill("#dq", "xxx_no_matching_program");
    await p.click("#dReset");
    assert(await focused("dq"));
    assert.equal(await p.inputValue("#dq"), "");
    assert.equal(await p.locator('.tabs [href="https://amm.leanclient.app/"]').isVisible(), true);
    assert.equal(await p.locator('#view-farm, a[href^="/farms"]').count(), 0);
    await p.fill("#dq", addr("farm-program"));
    assert.equal(await p.locator(".drow[href]:visible").count(), 1);
    await p.click("#dlist a.drow");
    await visible("#programId");
    await p.click('[data-copy="programId"]');
    assert.equal(await p.evaluate(() => window.copiedText), addr("farm-program"));
    assert.equal(await p.locator("#program .prop").count(), 7);
    assert.equal(await p.locator("#program .prop [data-record]").count(), 14);
    assert.equal(await p.locator("#program .tier, #program .slot").count(), 0);
    assert.match(await p.innerText("#program"), /Adapter hash/);
    assert.match(await p.innerText("#program"), /Freeze authority/);
    await p.locator("#program .prop [data-record]").first().click();
    await visible("#recordDialog[open]");
    assert.match(await p.innerText("#recBody"), /"result": "accepted"/);
    await p.keyboard.press("Escape");
    await fit(p);
    await p.goto(base + "/#assumptions");
    await visible("#assumptions[open]");
    await p.click('a.add-program');
    await visible("#list[open] #lpAddr");
    await fit(p);
    console.log(`ok    ${width}: directory, theme, filters, addresses, menu and direct links`);

    await p.goto(launch);
    assert.equal(await p.locator('.tabs [href="/new"]').innerText(), "Launch");
    assert.equal(await p.locator('.tabs [href="https://amm.leanclient.app/"]').isVisible(), true);
    assert.equal(await p.locator('#cluster').count(), 0);
    await visible(".lcard");
    assert.equal(await p.locator(".lcard").count(), 1);
    assert.equal(await p.locator("[data-net=devnet]").count(), 0);
    await p.click("#lGuideToggle");
    await visible("#lGuide");
    await fit(p);
    await p.click('[data-stage="open"]');
    await visible("#lReset");
    await p.click("#lReset");
    await p.fill("#lFind input", "lumEN");
    await visible(".lcard");
    const creator = await p.locator(".lcard .lc-creator code").getAttribute("title");
    assert.match(creator, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    await p.fill("#lFind input", creator);
    await p.press("#lFind input", "Enter");
    await visible(".lcard .lc-creator");
    assert.equal(new URL(p.url()).pathname, "/");
    await p.fill("#lFind input", launches.lumen);
    await p.press("#lFind input", "Enter");
    await visible("#mintId");
    const mint = await p.innerText("#mintId");
    assert.notEqual(creator, mint);
    assert.equal(await p.innerText("#creatorId"), creator);
    assert.equal(await p.getAttribute("a:has(#creatorId)", "href"), "https://solscan.io/account/" + creator);
    await p.getByRole("button", {name:"Copy creator wallet"}).click();
    await p.waitForFunction(value => window.copiedText === value, creator);
    await visible("#pricePreview");
    assert.match(await p.innerText("#pricePreview"), /tokens\s+for sale/);
    await p.click(".ec-cap[data-ec-choose=hard]");
    assert.match(await p.innerText("#ecValues"), /Tokens sold/);
    await fit(p);
    await p.click('.tabs [href="/check"]');
    await p.fill("#cFind input", "bad address");
    await p.press("#cFind input", "Enter");
    await visible("#cFind .lfind-msg");
    await visible("#checkRows .tier");
    assert.equal(await p.inputValue("#cFind input"), "bad address");
    await fit(p);
    await p.fill("#cFind input", mint);
    await p.press("#cFind input", "Enter");
    await visible("#mintId");
    assert.equal(new URL(p.url()).pathname, "/" + launches.lumen);
    await p.click('.tabs [href="/mine"]');
    await visible("#mConnect");
    await fit(p);
    console.log(`ok    ${width}: presales, mint lookup, address lookup and disconnected wallet`);

    await p.click('.tabs [href="/new"]');
    await p.fill("#tName", "Example");
    await p.focus("#tSym");
    await p.waitForFunction(() => document.getElementById("wSum").textContent.includes("Example"));
    assert(await focused("tSym"), "A delayed update moved the cursor");
    await p.fill("#tSym", "EX");
    await visible("#tGo:enabled");
    await fit(p);
    await p.click('[data-step="3"] button');
    await visible("[data-fix]");
    assert(await p.isDisabled("#wGo"));
    await p.click('[data-fix="1"]');
    await visible("#wSoft");
    assert(await p.isEnabled('[data-quote="1"]'));
    const usdcPreview = /Preview/i.test(await p.innerText('[data-quote="1"]'));
    await p.click('[data-quote="1"]');
    assert.equal(await p.locator(".w-preview-only").count(),Number(usdcPreview));
    if (usdcPreview) assert.match(await p.innerText(".w-preview-only"),/USDC/);
    else assert.match(await p.innerText('[data-fill="1"]'),/announced close/);
    await p.click('[data-quote="0"]');
    await fit(p);
    await p.click('[data-step="2"] button');
    await p.click('[data-lpto="other"]');
    await visible('label[for="wLpOther"]');
    await fit(p);
    await p.click('[data-step="0"] button');
    await p.click('[data-tmode="old"]');
    await p.fill("#wMint", mint);
    await p.click('.tabs [href="/"]');
    await visible(".lcard");
    await p.waitForTimeout(600); // The mint lookup debounce must have expired.
    assert.equal(await p.locator("#wSteps").count(), 0);
    await p.click('footer [href="/agents"]');
    await visible("#endpoint");
    await p.click("#launchClaude summary");
    await p.click('[data-copy="claudeCommand"]');
    assert.equal(await p.evaluate(() => window.copiedText), "claude mcp add --transport http lean-launch https://launch.leanclient.app/mcp");
    await fit(p);
    await p.click('[data-copy="example"]');
    assert.match(await p.evaluate(() => window.copiedText), /review_fair_launch.*check_presale.*reproduce.*Stop before any transaction/);
    await fit(p);
    console.log(`ok    ${width}: wizard focus, incomplete review, late responses and agent prompt`);
    await p.goto(launch);
    await p.click('a[href="/new#price"]');
    await visible("#pricePreview");
    assert.match(await p.innerText("#pricePreview"),/Example caps/);
    assert.equal(await p.inputValue("#wSoft"),"");
    assert.equal(await p.inputValue("#wHard"),"");
    await p.fill("#wSoft","25");
    await p.fill("#wHard","100");
    await p.waitForFunction(()=>document.getElementById("ecRaise")?.textContent==="25 SOL");
    const values=()=>p.locator("#ecValues strong").allTextContents();
    const soft=await values();
    await p.click(".ec-cap[data-ec-choose=hard]");
    const hard=await values();
    assert.equal(soft[0],hard[0]);
    assert.notEqual(soft[1],hard[1]);
    assert.equal(hard[2],"95 SOL");
    assert.equal(hard[4],"5 SOL");
    await p.press("#ecRange","Home");
    assert.match(await p.innerText("#ecStatus"), /full refund/);
    assert.equal((await values())[0],"0");
    await p.press("#ecRange","End");
    assert.equal((await values())[5],"25 SOL");
    await p.click(".ec-cap[data-ec-choose=soft]");
    await p.click("#ecAfter summary");
    await visible("#ecPoolSimulator");
    const opening=await p.innerText("#ecQuote");
    await p.press("#ecBuy","End");
    assert.notEqual(await p.innerText("#ecQuote"),opening);
    await fit(p);
    if (process.env.SCREEN_DIR) await p.locator("#pricePreview").screenshot({style:"#nav{visibility:hidden}",path:process.env.SCREEN_DIR+"/sale-"+width+".png"});
    await p.click('[data-fill="1"]');
    await p.press("#ecRange","End");
    assert.equal(await p.innerText("#ecRaise"),"100 SOL");
    assert.equal((await values())[5],"0 SOL");
    await p.click('[data-step="2"] button');
    await visible("#ecAfter");
    await p.click('[data-step="3"] button');
    assert(await p.isDisabled("#wGo"));
    await p.click('[data-step="1"] button');
    await p.fill("#wHard","24");
    await p.locator("#pricePreview").waitFor({state:"detached"});
    await fit(p);
    console.log(`ok    ${width}: no-wallet caps, allocation, excess, pool and invalid input`);
    if (width === 390) {
      scans = "empty";
      await p.goto(launch);
      await visible("#lLearn");
      await p.click("#lLearn");
      await visible("#lGuide");
      scans = "failed";
      await p.reload();
      await visible("#lRetry");
      scans = "normal";
      await p.click("#lRetry");
      await visible(".lcard");
      directoryDown = true;
      await p.goto(base);
      await visible("#dStatus");
      directoryDown = false;
      await p.click("#dStatus button");
      await visible("#dlist a.drow");
      await p.goto(base + "/launch/new/devnet");
      await p.fill("#tName", "Devnet token");
      await p.click('.wizard-head a[href$="/mainnet-beta"]');
      await visible(".wizard-head .mainnet");
      assert.equal(await p.inputValue("#tName"), "");
      console.log("ok    empty and failed reads, recovery, separate drafts on each network");
    }
    await p.goto(proofs + "/bounties");
    await visible("#paidVault .vp-panel");
    await fit(p);
    assert.equal(await p.locator("#cluster").textContent(), "Mainnet");
    assert.equal(await p.locator('[data-view="post"]').count(), 0);
    assert.equal(await p.locator("#proofHistory, #blist, #bToolbar, #bStats").evaluateAll(els => els.every(e => e.hidden)), true);
    assert.doesNotMatch(await p.innerText("body"), /devnet|practice|test tokens/i);
    await p.click("#paidVault a[href^='/bounties/']");
    await visible("#bounty h1");
    await fit(p);
    await p.goto(proofs + "/bounties/invalid");
    await visible("#bounty .empty-state");
    assert.match(await p.innerText("#bounty"), /incomplete or invalid/);
    assert.doesNotMatch(await p.innerText("body"), /devnet/i);
    await p.goto(proofs + "/bounties/post?program="+addr("farm-program"));
    await visible("#sbProgram");
    assert.equal(await p.inputValue("#sbProgram"),addr("farm-program"));
    assert.equal(await p.textContent("#sbNet"),"0.95 SOL");
    assert.equal(await p.textContent("#sbFee"),"0.05 SOL");
    assert.equal(await p.textContent("#sbTotal"),"1.00412032 SOL");
    await p.fill("#sbAmount","0.09");
    assert.equal(await p.textContent("#sbNet"),"–");
    await p.fill("#sbAmount","0.100000001");
    assert.equal(await p.textContent("#sbNet"),"0.095000001 SOL");
    await p.click("#sbPrompt");
    assert((await p.evaluate(() => window.copiedText)).includes(addr("farm-program")));
    await fit(p);
    await p.click("#sbUpload");
    await p.click("#sbFiles details:has(#sbManifest) summary");
    assert.equal(JSON.parse(await p.textContent("#sbManifest")).cluster,"mainnet-beta");
    await fit(p);
    await p.click("#sbWrite");
    await p.click("#view-post .back");
    await visible("#sbOpen");
    await p.goto(launch + "/new?program="+addr("farm-program")+"&handover=1&seed=malicious");
    await visible("#wDirectory");
    assert.match(await p.innerText("#wDirectory"),/Handover is off/);
    await fit(p);
    await p.locator('[data-step="2"] button').click();
    assert.equal(await p.isChecked("#wHand"),false);
    await p.check("#wHand");
    assert.equal(await p.inputValue("#wPp"),addr("farm-program"));
    assert.equal(await p.inputValue("#wSeed"),"");
    await fit(p);
    await p.goto(proofs + "/bounties");
    await visible("#paidVault .vp-panel");
    await p.click('#view-browse .vhead [href="/agents"]');
    await visible("#paTitle");
    assert.equal(await p.getAttribute("#publish a", "href"), "/directory/submit");
    assert.match(await p.innerText("#publish"), /two wallet messages/);
    assert.equal((await p.locator("#endpoint").textContent()).trim(), "https://proofs.leanclient.app/mcp");
    await fit(p);
    await p.click('[aria-controls="paClaude"]');
    await p.click('[data-copy="paClaudeCommand"]');
    assert.equal(await p.evaluate(() => window.copiedText), "claude mcp add --transport http lean-proofs https://proofs.leanclient.app/mcp");
    await fit(p);
    assert.doesNotMatch(await p.innerText("body"), /devnet/i);
    console.log("ok   ", width, "mainnet-only bounties, unknown links and client commands");
    await ctx.close();
    assert.deepEqual(errors, []);
  }
} finally {
  await browser?.close();
  demo.kill("SIGTERM");
}
