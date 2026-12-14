// The live site's mainnet pages, read only (DESIGN.md §9.14): node web/test/mainnet-readonly.mjs [OUT_DIR]
//   SITE (default https://proofs.leanclient.app)
// No wallet is registered and nothing is signed or sent: any `sendTransaction` the page tried would be refused
// here and counted as a failure. Checked at 1440 and 390 px: the banner; `/farms` (mainnet's section first, with a
// plain message when no farm is open or when the public node refuses the scan); the mainnet open form with the two
// real mints (lSOL staked, $LEAN as reward: names, decimals, lSOL's mint authority, $LEAN's two extensions, the
// budget and the times, the "real funds" wording and what the program does not protect from); a real Token-2022
// mint with extensions the program does not take (PYUSD) refused as stake and as reward; the program's page.
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "/home/ubuntu/site-reorg/tools/node_modules/playwright-core/index.mjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || path.join(here, "shots-mainnet");
mkdirSync(out, { recursive: true });
const SITE = process.env.SITE || "https://proofs.leanclient.app";
const PROGRAM = JSON.parse(readFileSync(path.join(here, "../../devnet.json"), "utf8")).mainnet.lean_farms;
const LEAN = "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111", LSOL = "LSoLDHpfdqaM4DSe76EX5Yj72ZT14UgLQFb7964QCib", PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
let failed = 0;
const check = (what, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? ` (${detail})` : ""}`); };
const FORBIDDEN = /\baudited\b|risk[ -]free|\bguaranteed?\b|\bsafe\b|\bsecure\b/i, clean = (s) => s.replace(/Farm Safety Standard v1(\.\d)?/g, "").replace(/not an audit/gi, "");
const browser = await chromium.launch();
const problems = [], sends = [];
for (const [width, theme] of [[1440, "blue"], [390, "blue"], [390, "night"]]) {
  const tag = `${width} px${theme === "night" ? ", night" : ""}`;
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 1, reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC", isMobile: width < 500, hasTouch: width < 500 });
  await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} addEventListener("securitypolicyviolation", (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`)); }, theme);
  // nothing is sent: a sendTransaction would be stopped here
  await ctx.route(/\/api\/rpc/, (r) => { const b = r.request().postData() || ""; if (/"sendTransaction"/.test(b)) { sends.push(b.slice(0, 80)); return r.abort(); } return r.continue(); });
  const tab = await ctx.newPage();
  tab.on("pageerror", (e) => problems.push(`${tag} page error: ${e.message}`));
  tab.on("console", (m) => { if (m.type() === "error") problems.push(`${tag} console: ${m.text().slice(0, 200)}`); });
  const go = async (hash) => { await tab.goto(`${SITE}${hash}`); await tab.waitForTimeout(400); };
  const view = (id) => tab.evaluate((i) => document.getElementById(i).innerText, id);
  const wide = (id) => tab.evaluate((i) => [...document.querySelectorAll(`#${i} *`)].filter((e) => e.offsetParent && !e.closest("details:not([open])") && e.getBoundingClientRect().right > innerWidth + 1).map((e) => `${e.tagName}.${e.className}`).slice(0, 4), id);
  const shot = async (name) => { await tab.evaluate(() => document.fonts.ready); await tab.waitForTimeout(300); await tab.screenshot({ path: path.join(out, `${name}-${width}${theme === "night" ? "-night" : ""}.png`), fullPage: true }); };
  const fine = async (id, name) => { const w = await wide(id), t = clean(await view(id)); check(`${tag}: ${name}: nothing past the screen's edge, none of the words the page must not use`, w.length === 0 && !FORBIDDEN.test(t), w.join(" ") || (FORBIDDEN.exec(t) || [""])[0]); };

  // ---- the banner and the farms list ----
  await go("/farms");
  await tab.waitForFunction(() => /MAINNET · REAL FUNDS/.test(document.getElementById("farm")?.innerText || "") && !/Reading the chain/.test(document.getElementById("farm").innerText), null, { timeout: 60000 });
  let t = await view("view-farm");
  const banner = await tab.evaluate(() => document.querySelector(".beta").innerText);
  check(`${tag}: the banner no longer says mainnet is only read: the reference farm's mainnet page moves real funds`, /moves real funds/.test(banner) && /proof bounties run on devnet/.test(banner), banner);
  const mainCard = await tab.evaluate(() => [...document.querySelectorAll("#farm .card")].find((c) => /MAINNET · REAL FUNDS/.test(c.innerText))?.innerText || "");
  console.log(`      mainnet section: ${mainCard.replace(/\s+/g, " ").slice(0, 330)}`);
  check(`${tag}: /farms has the mainnet section first (real funds), then devnet's (test); with no farm open on mainnet it says so, or says that the node refused the scan and how to open a farm by its address`,
    t.indexOf("MAINNET · REAL FUNDS") >= 0 && t.indexOf("MAINNET · REAL FUNDS") < t.indexOf("DEVNET BETA · TEST TOKENS ONLY") && (/No farm is open on this program yet/.test(mainCard) || (/did not answer/.test(mainCard) && /by its address/.test(mainCard)))
    && /Real funds\. This program is frozen and under review/.test(t) && (await tab.locator('#farm a[href="/farms/open/mainnet-beta"]').count()) === 1 && (await tab.locator(`#farm a[href="/p/${PROGRAM}/mainnet-beta"]`).count()) === 1);
  await fine("view-farm", "the farms list");
  await shot("farms");

  // ---- the open form on mainnet, with the real mints ----
  await go("/farms/open/mainnet-beta");
  await tab.waitForSelector("#oGo", { timeout: 30000 });
  await tab.fill("#oStake", LSOL); await tab.fill("#oReward", LEAN); await tab.fill("#oTotal", "1000");
  await tab.waitForFunction(() => /Budget to deposit now/.test(document.getElementById("oSum")?.innerText || "") && /lSOL/.test(document.getElementById("oStakeMsg")?.innerText || ""), null, { timeout: 60000 });
  await tab.waitForTimeout(1500);
  const sMsg = await tab.textContent("#oStakeMsg"), rMsg = await tab.textContent("#oRewardMsg"), sum = (await tab.textContent("#oSum")).replace(/\s+/g, " ");
  t = await view("view-farm");
  console.log(`      stake: ${sMsg.replace(/\s+/g, " ").slice(0, 200)}\n      reward: ${rMsg.replace(/\s+/g, " ").slice(0, 200)}\n      summary: ${sum.slice(0, 260)}`);
  check(`${tag}: open on mainnet reads both real mints: lSOL (SPL Token, 9 decimals, no freeze authority, its mint authority named and flagged), $LEAN (Token-2022, 6 decimals, metadata pointer and token metadata only, no freeze and no mint authority)`,
    /lSOL\. 9 decimals\. No freeze authority\. Mint authority \w{4}…\w{4}: it can make more of this token\./.test(sMsg) && /\$LEAN\. 6 decimals\. No freeze authority\. No mint authority: the supply is fixed\. Token-2022, extensions: metadata pointer, token metadata\./.test(rMsg));
  check(`${tag}: the form shows the budget in $LEAN, the rate, and the start and end as times with their slots; with no wallet connected it shows no balance and has sent nothing`,
    /Budget to deposit now ?(9\d\d\.\d+|1,000) \$LEAN/.test(sum) && /Rate ?[\d.]+ a slot/.test(sum) && /Starts ?about \d+ \w+ \d{4}, \d\d:\d\d slot [\d,]+/.test(sum) && /Ends ?about/.test(sum) && !/In your wallet/.test(sum) && sends.length === 0, sum.slice(0, 200));
  check(`${tag}: the form says "real funds", that the program is frozen and under review with the proof of the deployed bytes in progress, links what is covered, lists what the program does not protect from, and has no devnet or test wording`,
    /Mainnet: real funds/.test(t) && /Real funds\. This program is frozen and under review/.test(t) && /proof of the deployed bytes is in progress/.test(t) && (await tab.locator('#farm a[href="/#assumptions"]').count()) >= 1
    && /What the program does not protect from/.test(t) && /A freeze authority/.test(t) && /The stake token's mint authority/.test(t) && /A change of the Token-2022 program/.test(t) && /The compiled program/.test(t) && /can never be withdrawn by anyone, including you/.test(t)
    && !/devnet/i.test(t) && !/test token/i.test(t) && !/faucet/i.test(t));
  await fine("view-farm", "the open form");
  await shot("open-lsol-lean");
  // a real Token-2022 mint with extensions the program does not take
  for (const [field, msg, label] of [["#oStake", "#oStakeMsg", "stake"], ["#oReward", "#oRewardMsg", "reward"]]) {
    await tab.fill(field, PYUSD);
    await tab.waitForFunction((m) => /refuses this mint|Not a token mint/.test(document.getElementById(m.slice(1))?.innerText || ""), msg, { timeout: 60000 });
    await tab.waitForTimeout(1200);
    const m = (await tab.textContent(msg)).replace(/\s+/g, " ");
    if (label === "stake") console.log(`      PYUSD: ${m.slice(0, 330)}`);
    check(`${tag}: PYUSD (a real Token-2022 mint with a transfer fee, a hook, a permanent delegate…) as the ${label} token is refused by the form, with its extensions named; no budget is offered`,
      /The farm program refuses this mint/.test(m) && /transfer fee|transfer hook|permanent delegate/.test(m) && /metadata and group extensions only/.test(m) && !/Budget to deposit now/.test(await tab.textContent("#oSum")), m.slice(0, 200));
    await tab.fill(field, field === "#oStake" ? LSOL : LEAN);
    await tab.waitForFunction(() => /Budget to deposit now/.test(document.getElementById("oSum")?.innerText || ""), null, { timeout: 60000 });
  }
  check(`${tag}: pressing "Open the farm" without a wallet opens the wallet dialog and sends nothing`, await (async () => { await tab.click("#oGo"); await tab.waitForTimeout(800); const open = await tab.evaluate(() => document.getElementById("walletDialog").open); await tab.keyboard.press("Escape"); return open && sends.length === 0; })());

  // ---- the program's page ----
  await go(`/p/${PROGRAM}/mainnet-beta`);
  await tab.waitForSelector("#program .fgrid", { timeout: 30000 });
  await tab.waitForTimeout(800);
  t = await view("program");
  const api = await (await fetch(`${process.env.API || "https://leanclient.app"}/api/programs/${PROGRAM}?cluster=mainnet-beta`)).json();
  if (width === 1440) console.log(`      api: tier ${api.program.tier}, ${api.program.facts.frozen}, build ${api.program.build_match}, slots ${JSON.stringify(Object.fromEntries(Object.entries(api.program.slots).map(([k, v]) => [k, v?.level ?? null])))}`);
  check(`${tag}: the mainnet program's page: Frozen with no upgrade authority, "On mainnet: real funds", under review, a link to its farms, no devnet wording in its header; the tier is the one the directory computed and is not Pure`,
    /Frozen/.test(t) && /Upgrade authority\s*none/i.test(t) && /On mainnet: real funds/.test(t) && /under review/i.test(t) && (await tab.locator('#program a[href="/farms"]').count()) === 1 && !/Devnet beta/.test(await tab.evaluate(() => document.querySelector("#program .bhead").innerText))
    && api.program.tier !== "pure" && api.program.facts.frozen === "frozen");
  check(`${tag}: the two mints named for the program show their authorities: $LEAN (Token-2022) no freeze and no mint authority; lSOL no freeze authority, a mint authority that can make more`,
    /No freeze authority\.[\s\S]*No mint authority: the supply is fixed\./.test(t) && /Mint authority [\s\S]{0,40}: it can make more of this token\./.test(t) && !/it can freeze any account/.test(t) && /Token-2022/.test(t));
  await fine("program", "the program's page");
  await shot("program");
  // ---- links posted before the pages had paths, on this address and on the old one (the live hosts only) ----
  if (width === 1440 && SITE === "https://proofs.leanclient.app") {
    const wrong = [];
    for (const [from, to] of [[`${SITE}/#farm`, "/farms"], [`${SITE}/#farm/open/mainnet-beta`, "/farms/open/mainnet-beta"], [`${SITE}/#p/${PROGRAM}/mainnet-beta`, `/p/${PROGRAM}/mainnet-beta`], [`${SITE}/#bounties`, "/bounties"], [`${SITE}/#checker`, "/checker"],
      ["https://farms.leanclient.app/", "/"], ["https://farms.leanclient.app/#farm", "/farms"], ["https://farms.leanclient.app/#farm/open/mainnet-beta", "/farms/open/mainnet-beta"], [`https://farms.leanclient.app/#p/${PROGRAM}/mainnet-beta`, `/p/${PROGRAM}/mainnet-beta`],
      ["https://farms.leanclient.app/#bounties", "/bounties"], ["https://farms.leanclient.app/#post", "/bounties/post"], ["https://farms.leanclient.app/farms", "/farms"], [`https://farms.leanclient.app/p/${PROGRAM}/mainnet-beta`, `/p/${PROGRAM}/mainnet-beta`]]) {
      await tab.goto("about:blank"); await tab.goto(from);
      await tab.waitForFunction((u) => location.href === u && document.querySelector(".view:not([hidden])"), `${SITE}${to}`, { timeout: 20000 }).catch(() => {});
      if (tab.url() !== `${SITE}${to}`) wrong.push(`${from} → ${tab.url()}`);
    }
    check("links with the old hash routes, to this address and to farms.leanclient.app, open the page at its path of proofs.leanclient.app", wrong.length === 0, wrong.join("; "));
    check("the page is Lean Proofs: its title, its header, its tabs", /^Lean Proofs|· Lean Proofs$/.test(await tab.title()) && (await tab.locator(".brand").getAttribute("aria-label")) === "Lean Proofs" && (await tab.locator(".tabs a").allTextContents()).slice(0, 4).join() === "Directory,Farms,Launch,Bounties");
  }
  await ctx.close();
}
await browser.close();
check("nothing was signed or sent to any chain", sends.length === 0, sends.join(" | "));
check("no console error, no page error, nothing blocked by the content security policy", problems.length === 0, problems.slice(0, 4).join(" || "));
console.log(failed ? `${failed} FAILED` : "the mainnet pages read as they should");
process.exit(failed ? 1 : 0);
