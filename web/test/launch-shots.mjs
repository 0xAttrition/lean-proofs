// The launch pages (web/src/launchpage.js) at 1440 and 390 px against the local demo's fixture launches
// (server/test/demo.mjs: a live, an upcoming, an oversubscribed USDC one awaiting Finalize, a finalized one with a
// protocol, a refunding one, and an upcoming mainnet one), with the test wallet of shots.mjs; and the flows: contribute,
// claim, refund, the wizard to Announce. What the wallet is asked to sign is decoded and checked.
//   node web/test/launch-shots.mjs OUT_DIR      (needs web/dist: cd web && npm run build)
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as LV from "../src/launchverify.js";
import * as M from "../src/market.js";

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "/home/ubuntu/site-reorg/tools/node_modules/playwright-core/index.mjs");
const { Transaction, VersionedTransaction, PublicKey } = (await import("../node_modules/@solana/web3.js/lib/index.cjs.js")).default;
const here = path.dirname(fileURLToPath(import.meta.url)), out = process.argv[2] || path.join(here, "shots");
mkdirSync(out, { recursive: true });
const PORT = Number(process.env.PORT || 18540), page0 = `http://127.0.0.1:${PORT + 1}`;
const { addr } = await import("../../server/test/world.mjs");
const demo = spawn(process.execPath, [path.join(here, "../../server/test/demo.mjs")], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
const LA = await new Promise((r) => { let buf = ""; demo.stdout.on("data", (c) => { buf += c; const m = /launches (\{.*\})/.exec(buf); if (m) r(JSON.parse(m[1])); }); });
process.on("exit", () => demo.kill()); // (also when a step throws: no demo is left behind)
const wallet = addr("prover-a");
let failed = 0;
const check = (what, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? ` (${detail})` : ""}`); };
const FORBIDDEN = /\baudited\b|risk[ -]free|\bguaranteed?\b|\bsafe\b|\bsecure\b|\btrustless\b/i;

const browser = await chromium.launch();
async function open(vp, theme = "blue", withWallet = true) {
  const ctx = await browser.newContext({ viewport: vp === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 }, deviceScaleFactor: 1, reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC", isMobile: vp === "mobile", hasTouch: vp === "mobile" });
  await ctx.route((u) => !["127.0.0.1", "localhost", "fonts.googleapis.com", "fonts.gstatic.com"].includes(u.hostname), (r) => r.abort());
  await ctx.addInitScript(([t, addr58, w]) => {
    try { localStorage.setItem("theme", t); if (w) localStorage.setItem("lpm.wallet", "Test wallet"); } catch {}
    if (!w) return;
    const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = 0n; for (const c of addr58) n = n * 58n + BigInt(B58.indexOf(c));
    const pk = new Uint8Array(32); for (let i = 31; i >= 0; i--) { pk[i] = Number(n & 255n); n >>= 8n; }
    const account = { address: addr58, publicKey: pk, chains: ["solana:devnet", "solana:mainnet"], features: ["solana:signTransaction"] };
    const wallet = { version: "1.0.0", name: "Test wallet", icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiPjxyZWN0IHdpZHRoPSIxIiBoZWlnaHQ9IjEiIGZpbGw9IiMwMDAyZmQiLz48L3N2Zz4=",
      chains: ["solana:devnet", "solana:mainnet"], accounts: [account], features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => inputs.map((i) => ((window.__signed ||= []).push(Array.from(i.transaction)), { signedTransaction: i.transaction })) } } };
    const cb = ({ register }) => register(wallet);
    addEventListener("wallet-standard:app-ready", (e) => cb(e.detail));
    dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: cb }));
  }, [theme, wallet, withWallet]);
  const tab = await ctx.newPage(), errors = [];
  tab.on("pageerror", (e) => errors.push(e.message)); tab.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::/.test(m.text())) errors.push(m.text()); });
  return { ctx, tab, errors };
}
const shot = async (tab, name, full = true) => { await tab.evaluate(() => document.fonts.ready); await tab.waitForTimeout(300); await tab.screenshot({ path: path.join(out, `${name}.png`), fullPage: full }); console.log(`${name}.png`); };
// the page's text with every folded section opened (the details are folded for visitors, not hidden from them)
const text = (tab) => tab.evaluate(() => { for (const d of document.querySelectorAll("#view-launch details")) d.open = true; return document.getElementById("view-launch").innerText; });
const wide = (tab) => tab.evaluate(() => [...document.querySelectorAll("#view-launch *")].filter((e) => e.offsetParent && !e.closest("pre, .wsteps") && e.getBoundingClientRect().right > innerWidth + 1).map((e) => `${e.tagName}.${e.className}`).slice(0, 4));
const fact = (tab, label) => tab.evaluate((l) => { for (const d of document.querySelectorAll("#launch .facts > div")) if (d.firstElementChild?.textContent.trim() === l) return d.lastElementChild.textContent.trim(); return null; }, label);
const signed = async (tab, before) => { await tab.waitForFunction((n) => (window.__signed || []).length > n, before, { timeout: 20000 }); return Transaction.from(Buffer.from(await tab.evaluate(() => window.__signed.at(-1)))); };
const signedV0 = async (tab, before) => { await tab.waitForFunction((n) => (window.__signed || []).length > n, before, { timeout: 20000 }); return VersionedTransaction.deserialize(Uint8Array.from(await tab.evaluate(() => window.__signed.at(-1)))); };
const nSigned = (tab) => tab.evaluate(() => (window.__signed || []).length);
async function goLaunch(tab, a, c = "devnet") { await tab.goto(`${page0}/launch/${a}/${c}`); await tab.waitForSelector("#launch .ltime", { timeout: 20000 }); await tab.waitForTimeout(500); }
/** The phrases of `res` missing from `t` (none: ok). */
const missing = (t, ...res) => res.filter((r) => !r.test(t)).map(String).join(" ");
const clean = (t) => t.replace(/Farm Safety Standard v1(\.\d)?/g, "");

for (const [vp, theme] of [["desktop", "blue"], ["mobile", "blue"], ["desktop", "night"]]) {
  const tag = `${vp}${theme === "night" ? "-night" : ""}`, { ctx, tab, errors } = await open(vp, theme);
  // the list
  await tab.goto(`${page0}/launch`); await tab.waitForSelector("#launch .lcard", { timeout: 20000 }); await tab.waitForTimeout(800);
  await tab.click("#lGuideToggle");
  let t = await text(tab);
  const heads = await tab.locator("#launch .sec > h2").allTextContents();
  check(`${tag}: the list explains how a launch works in four steps, offers to launch one, and shows one network at a time (devnet and mainnet tabs)`, !missing(t, /Launch a token\. Fairly\./, /How it works/, /Announce/, /Contribute/, /Claim, or get refunded/, /Launch your token/) && (await tab.locator("#launch [data-net]").count()) === 2);
  await tab.click("#lGuideToggle");
  await tab.click('#launch [data-net="devnet"]'); await tab.waitForTimeout(300); t = await text(tab);
  const heads2 = await tab.locator("#launch .sec > h2").allTextContents();
  check(`${tag}: on devnet the list groups the launches by phase in plain words (live now, starting soon, ready to launch, refunding, launched), each with its venue, currency and when`,
    heads2.map((h) => h.replace(/\s+\d+$/, "")).join() === "Live now,Starting soon,Ready to launch,Refunding,Launched" && (await tab.locator("#launch .lcard").count()) === 10
    && !missing(t, /Raydium/, /Meteora/, /USDC/, /Opens\s*in/, /Minimum not reached/), `${heads2.join()} ${await tab.locator("#launch .lcard").count()} ${missing(t, /Raydium/, /Meteora/, /USDC/, /Opens\s*in/, /Minimum not reached/)}`);
  check(`${tag}: the list: nothing past the screen's edge, no forbidden word, no console error`, (await wide(tab)).length === 0 && !FORBIDDEN.test(clean(t)) && errors.length === 0, `${await wide(tab)} ${FORBIDDEN.exec(clean(t))} ${errors.slice(0, 2)}`);
  check(`${tag}: the list: a launch that pins a protocol carries a red notice saying what the protocol gets (3 of them); the LP line says where the LP goes; programs carry what the page read (frozen, pinned build), not the backend's tier`,
    (await tab.locator("#launch .lcard .lc-proto").count()) === 3 && /can withdraw the pool's liquidity/.test(t) && /can mint more tokens/.test(t) && /LP unlocked, to the protocol program/i.test(t) && /LP burned/i.test(t) && /liquidity locked/i.test(t) && /Stops at its maximum: first come, first served/.test(t) && /✓ frozen code/i.test(t) && !/Listed, unproven/i.test(t));
  await shot(tab, `launch-list-${tag}`);
  await tab.click('#launch [data-net="mainnet-beta"]'); await tab.waitForTimeout(300);
  check(`${tag}: the mainnet tab lists the mainnet launch only`, (await tab.locator("#launch .lcard").count()) === 1 && /Lumen/.test(await text(tab)));
  // a live launch: the raise, the price, the wallet's share and a contribution
  await goLaunch(tab, LA.orbit); t = await text(tab);
  const tP = 1_000_000_000n * 1_000_000n - 0n; // (the fixture's supply; the contributors' share is read back below)
  { const m = missing(t, /Live/, /Closes\s*in/, /132\.5 SOL/, /minimum reached/, /Price if it closed now/i, /How this presale works/, /Who gets the tokens/, /100%/, /Where the money goes/, /Raydium CPMM/i, /LeanLaunch\.Proofs\.f3/, /what this does not cover/, /Same-block bots/, /USDC's issuer/, /Metadata/);
    check(`${tag}: a live launch shows its phase and countdown, the raise against both caps, the price, the allocation table summing to 100%, the fee split, the venue, what is proven and what is not covered`, !m, m); }
  check(`${tag}: the launch program's facts are the page's own read: frozen and of the build pinned in this site (F2)`, /Program frozen and matches the published code/.test(t) && /read: frozen, pinned build/i.test(t));
  check(`${tag}: the wallet's receipt is found on chain: 2.5 SOL in, its tokens if it closed now`, (await fact(tab, "You put in")) === "2.5 SOL" && /ORB$/.test(await fact(tab, "Your tokens if it closed now")));
  check(`${tag}: a live launch: nothing past the edge, no forbidden word, no console error`, (await wide(tab)).length === 0 && !FORBIDDEN.test(clean(t)) && errors.length === 0, `${await wide(tab)} ${FORBIDDEN.exec(clean(t))} ${errors.slice(0, 2)}`);
  for (const input of ["1,5", "1,500"]) {
    await tab.fill("#lAmount", input);
    await tab.click("#lContribute");
    check(`${tag}: ambiguous comma input ${input} cannot request a larger amount`, /decimal point/.test(await tab.innerText("#lEst")) && !(await tab.locator("#txDialog").isVisible()));
  }
  await tab.fill("#lAmount", "1.5"); await tab.waitForTimeout(200);
  await shot(tab, `launch-live-${tag}`);
  if (theme === "blue") {
    const n = await nSigned(tab);
    await tab.click("#lContribute"); await tab.waitForSelector("#txDialog[open]", { timeout: 20000 });
    const sum = await tab.locator("#txBody").innerText();
    check(`${tag}: contribute shows the transaction in words before the wallet: the amount, the receipt topped up, the estimate, when it can come back`, /1\.5 SOL/.test(sum) && /topped up/.test(sum) && /cannot be withdrawn/.test(sum), sum.slice(0, 300));
    await shot(tab, `launch-contribute-summary-${tag}`, false);
    await tab.click("#txGo");
    const tx = await signed(tab, n), i = tx.instructions.at(-1);
    check(`${tag}: the wallet signs one ContributeSol of the pinned program for this launch: 1.5 SOL into the wallet's own receipt`, tx.instructions.length === 1 && i.programId.toBase58() === LA.cpmm && i.data[0] === 2 && i.data.readBigUInt64LE(1) === 1_500_000_000n
      && i.keys[0].pubkey.toBase58() === LA.orbit && i.keys[2].pubkey.toBase58() === wallet && i.keys[2].isSigner, tx.instructions.map((x) => x.programId.toBase58()).join());
    await tab.waitForTimeout(2500);
  }
  // a live launch pinning a protocol that gets the LP and the mint authority: the red notice, and the contribution's summary says so in plain words
  await goLaunch(tab, LA.mosaic); t = await text(tab);
  check(`${tag}: below the minimum an existing contributor sees a refund if the sale closed now`, await fact(tab, "Refund if it closed now") === "1 SOL" && !t.includes("Your tokens if it closed now"));
  check(`${tag}: a launch pinning a protocol says in red what it gets: its share of the raise and of the tokens, that it can withdraw the pool's liquidity and mint more tokens`, (await tab.locator("#launch .lprotob").count()) === 1 && /A protocol program receives part of this launch/.test(t) && /can withdraw the pool's liquidity/.test(t) && /can mint more tokens/.test(t) && /of the supply/.test(t));
  if (theme === "blue") {
    await tab.fill("#lAmount", "1"); await tab.click("#lContribute"); await tab.waitForSelector("#txDialog[open]", { timeout: 20000 });
    const sum = await tab.locator("#txBody").innerText();
    check(`${tag}: contributing to it, the summary names the protocol, its share of what is used and of the tokens, the LP and the mint authority, in plain words`, /A protocol program/.test(sum) && /It gets/.test(sum) && /20% of what is used if the sale launches/.test(sum) && !/2\.4 SOL/.test(sum) && /of the supply/.test(sum) && /can withdraw the pool's liquidity/.test(sum) && /can mint more tokens/.test(sum), sum.slice(0, 400));
    await shot(tab, `launch-protocol-summary-${tag}`, false);
    await tab.keyboard.press("Escape");
  }
  await shot(tab, `launch-protocol-${tag}`);
  // awaiting finalize with fee cuts below the rent of an empty account: a warning before Finalize
  await goLaunch(tab, LA.pebble); t = await text(tab);
  check(`${tag}: a Finalize whose SOL fee cut goes below the rent of an empty account into an empty one is flagged before it is sent`, /Finalize would fail: the treasury cut/.test(t) && /an empty account needs/.test(t));
  // awaiting finalize, oversubscribed, USDC
  await goLaunch(tab, LA.kelp); t = await text(tab);
  { const m = missing(t, /Ready to launch/i, /140,000 USDC/, /71\.43%/, /Back to you/, /Refunds open\s*in/) + ((await tab.locator("#lFinalize").count()) === 1 ? "" : " no Finalize button");
    check(`${tag}: an oversubscribed USDC launch awaiting Finalize: 140,000 of a 100,000 hard cap, scaled to 71.43%, the part back estimated, Finalize offered to anyone`, !m.trim(), m); }
  await shot(tab, `launch-finalize-${tag}`);
  if (theme === "blue") {
    const n = await nSigned(tab);
    await tab.click("#lFinalize"); await tab.waitForSelector("#txDialog[open]"); await tab.click("#txGo");
    const vt = await signedV0(tab, n), m = vt.message, keys = m.staticAccountKeys.map((k) => k.toBase58()), fin = m.compiledInstructions.at(-1);
    check(`${tag}: Finalize on DAMM v2 is a v0 transaction with the cluster's lookup table: its last instruction the pinned program's Finalize (tag 4, 34 bytes)`, m.version === 0 && m.addressTableLookups.length === 1 && m.addressTableLookups[0].accountKey.toBase58() === LA.alt
      && keys[fin.programIdIndex] === LA.damm && fin.data[0] === 4 && fin.data.length === 34, `${m.version} ${keys[fin.programIdIndex]}`);
    await tab.waitForTimeout(2500);
    // the Lean AMM: step 1 opens the pool; a pool already opened is found again and step 2 offered
    await goLaunch(tab, LA.reef); t = await text(tab);
    check(`${tag}: a Lean AMM launch awaiting Finalize shows two steps, Finalize waiting for the pool`, /1\. Open the pool/.test(t) && /2\. Finalize/.test(t) && await tab.locator("#lFinalize").isDisabled() && !(await tab.locator("#lPrep").isDisabled()));
    await shot(tab, `launch-amm-step1-${tag}`);
    const n1 = await nSigned(tab);
    await tab.click("#lPrep"); await tab.waitForSelector("#txDialog[open]"); await tab.click("#txGo");
    const pt = await signed(tab, n1);
    check(`${tag}: step 1 is one transaction making a pool of the frozen Lean AMM, signed by the pool's and the LP mint's new keypairs`, pt.instructions.some((i) => i.programId.toBase58() === "HahrVLi2i6VpjhdfxMPhgbMTrfZqcosMGmov3YQ5qTLQ") && pt.signatures.length === 3);
    await tab.waitForTimeout(2500);
    await tab.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [`launch.amm.devnet.${LA.reef}`, { pool: LA.reefPool, lpMint: LA.reefLp }]);
    await goLaunch(tab, LA.reef); t = await text(tab);
    check(`${tag}: with step 1 on chain the page resumes: the pool is shown opened and Finalize is offered`, /Opened:/.test(t) && !(await tab.locator("#lFinalize").isDisabled()));
    await shot(tab, `launch-amm-step2-${tag}`);
    const n2 = await nSigned(tab);
    await tab.click("#lFinalize"); await tab.waitForSelector("#txDialog[open]"); await tab.click("#txGo");
    const v2 = (await signedV0(tab, n2)).message, k2 = v2.staticAccountKeys.map((k) => k.toBase58()), f2 = v2.compiledInstructions.at(-1);
    check(`${tag}: step 2, Finalize of the pinned Lean AMM build, v0 with the table, naming the opened pool`, v2.version === 0 && k2[f2.programIdIndex] === LA.amm && f2.data[0] === 4 && k2.includes(LA.reefPool));
    await tab.waitForTimeout(2500);
  }
  // finalized, with a protocol
  await goLaunch(tab, LA.ember); t = await text(tab);
  check(`${tag}: a finalized launch with a protocol: frozen and of the pinned bytes (read now), its share, the mint authority and the LP handed over, the team's vesting, the wallet's claim`,
    /Launched/.test(t) && /frozen and its bytes hash to the pinned SHA-256/.test(t) && /the mint authority/.test(t) && /Team vesting/.test(t) && (await tab.locator("[data-claim]").count()) === 1 && /sent unlocked to/.test(t) && /LP mint/.test(t));
  await shot(tab, `launch-finalized-${tag}`);
  if (theme === "blue") {
    const n = await nSigned(tab);
    await tab.click("[data-claim]"); await tab.waitForSelector("#txDialog[open]"); await tab.click("#txGo");
    const tx = await signed(tab, n), progs = tx.instructions.map((x) => x.programId.toBase58());
    check(`${tag}: Claim: the wallet's own token account (made first) and one ClaimSol of the pinned program, paying the wallet`, progs.join() === [M.ATA, LA.cpmm].join() && tx.instructions[1].data[0] === 5 && tx.instructions[1].keys[2].pubkey.toBase58() === wallet, progs.join());
    await tab.waitForTimeout(2500);
  }
  // refunding
  await goLaunch(tab, LA.drift); t = await text(tab);
  check(`${tag}: a launch that missed its soft cap: refunding, the wallet's full refund offered`, /Refunding/.test(t) && /Minimum not reached/.test(t) && (await tab.locator("[data-refund]").count()) === 1 && /Refund 1\.2 SOL/.test(t));
  if (theme === "blue") {
    const n = await nSigned(tab);
    await tab.click("[data-refund]"); await tab.waitForSelector("#txDialog[open]"); await tab.click("#txGo");
    const tx = await signed(tab, n);
    check(`${tag}: Refund: one RefundSol of the pinned program for the wallet's receipt`, tx.instructions.length === 1 && tx.instructions[0].programId.toBase58() === LA.amm && tx.instructions[0].data[0] === 7);
    await tab.waitForTimeout(2500);
  }
  await shot(tab, `launch-refund-${tag}`);
  // upcoming, pinning an upgradeable protocol of other bytes
  await goLaunch(tab, LA.tide); t = await text(tab);
  { const m = missing(t, /Starting soon/i, /Opens\s*in/, /can still be upgraded/, /not the pinned ones/);
    check(`${tag}: an upcoming launch says when it opens, and that its pinned protocol can still be upgraded and is not of the pinned bytes (Finalize would refuse)`, !m, m); }
  await shot(tab, `launch-upcoming-${tag}`);
  // v5: a launch that stops at its maximum, with an anti-sniper fee; a launched one whose fee key this wallet holds
  await goLaunch(tab, LA.comet); t = await text(tab);
  { const m = missing(t, /Stops at its maximum: first come, first served/, /It stops at 40 SOL/, /25% at the opening, falling to 1% over 10 min, plus a dynamic fee when the price moves fast; fees taken in SOL only/,
      /Lock at launch/, /only what fits under the maximum is taken/);
    check(`${tag}: a launch that stops at its maximum, with an anti-sniper fee and the dynamic fee: said in words, its LP lock described as a future term`, !m, m); }
  await tab.fill("#lAmount", "10"); await tab.waitForTimeout(300);
  check(`${tag}: contributing past the maximum: only what fits (7 SOL) is said to be taken`, /Only 7 SOL fits under the maximum/.test(await text(tab)));
  await shot(tab, `launch-stopmax-${tag}`);
  {
    const n = await nSigned(tab);
    await tab.click("#lContribute");
    await tab.waitForSelector("#txDialog[open]", { timeout: 20000 });
    check(`${tag}: contribution review shows both what fits now and what the instruction requests`, (await tab.innerText("#txTitle")) === "Contribute 7 SOL" && /requested 10 SOL/.test(await tab.innerText("#txBody")));
    await tab.keyboard.press("Escape");
    check(`${tag}: dismissing review sends nothing`, await nSigned(tab) === n && !await tab.locator("#txDialog").isVisible());
  }
  await goLaunch(tab, LA.spark); t = await text(tab);
  check(`${tag}: a launched CPMM launch whose fee key this wallet holds: its fee key shown, and Claim trading fees offered`, /Fee key NFT/.test(t) && /This wallet holds the launch's fee key/.test(t) && (await tab.locator("#lFees").count()) === 1);
  if (theme === "blue") {
    const n = await nSigned(tab);
    await tab.click("#lFees"); await tab.waitForSelector("#txDialog[open]", { timeout: 20000 }); await tab.click("#txGo");
    const tx = await signed(tab, n), i = tx.instructions.at(-1);
    check(`${tag}: claiming builds Raydium's locking program's collect_cp_fees, signed by the fee key's holder, into its own accounts (made first)`,
      i.programId.toBase58() === LA.lock && i.keys[1].pubkey.toBase58() === wallet && i.keys[1].isSigner && tx.instructions.filter((x) => x.programId.toBase58() === M.ATA).length === 2);
    await tab.waitForTimeout(2500);
  }
  await shot(tab, `launch-fees-${tag}`);
  // mainnet
  await goLaunch(tab, LA.lumen, "mainnet-beta"); t = await text(tab);
  check(`${tag}: a mainnet launch says real funds and links to mainnet's explorer`, /Mainnet: real funds/.test(t) && !/test tokens/.test(t) && (await tab.locator('#launch a[href*="solscan.io/account"]').evaluateAll((as) => as.every((a) => !/cluster=/.test(a.href)))));
  await shot(tab, `launch-mainnet-${tag}`);
  check(`${tag}: no console error on the launch pages`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}

// the wizard
for (const vp of ["desktop", "mobile"]) {
  const { ctx, tab, errors } = await open(vp);
  await tab.goto(`${page0}/launch/new/devnet`); await tab.waitForSelector("#tName", { timeout: 20000 });
  // "Create a new token" (the default): the form, its rules, what the wallet is asked to sign, for each token program
  check(`${vp}: wizard, new token: the form is first, with Token-2022 chosen, and asks for a name and a symbol`, /Create a new token/.test(await text(tab)) && (await tab.locator('[data-tprog="2022"][aria-pressed="true"]').count()) === 1 && /Give the token a name/.test(await text(tab)) && await tab.locator("#tGo").isDisabled());
  await tab.fill("#tName", "Lumen Test"); await tab.fill("#tSym", "LUMT"); await tab.fill("#tSup", "1000000"); await tab.waitForTimeout(700);
  check(`${vp}: wizard, new token: filled in, it can be created; no freeze authority, the mint authority revoked at Announce`, !(await tab.locator("#tGo").isDisabled()) && /No freeze authority/.test(await text(tab)) && /1,000,000 tokens, minted to this wallet/.test(await text(tab)));
  await shot(tab, `wizard-newtoken-${vp}`);
  await tab.fill("#tSup", "1000000.000001");
  await tab.waitForFunction(() => document.getElementById("wSum").textContent.includes("1,000,000.000001"));
  await tab.click("#tGo");
  await tab.waitForSelector("#txDialog[open]");
  check(`${vp}: the wallet prompt includes the last token base unit`, (await tab.innerText("#txBody")).includes("1,000,000.000001 tokens"));
  await tab.keyboard.press("Escape");
  await tab.fill("#tSup", "1000000"); await tab.waitForTimeout(400);
  for (const prog of ["2022", "spl"]) {
    await tab.evaluate(() => { document.getElementById("tAdv").open = true; }); await tab.waitForTimeout(100);
    await tab.click(`[data-tprog="${prog}"]`); await tab.waitForTimeout(300);
    const n = await nSigned(tab);
    await tab.click("#tGo"); await tab.waitForSelector("#txDialog[open]", { timeout: 20000 });
    const sum = await tab.locator("#txBody").innerText();
    check(`${vp}: wizard, new token (${prog}): the summary before the wallet: the program, the supply, no freeze authority, the name locked`, new RegExp(prog === "spl" ? "SPL Token" : "Token-2022").test(sum) && /1,000,000 tokens, 6 decimals/.test(sum) && /Freeze authority\s*none/.test(sum) && /locked for ever/.test(sum), sum.slice(0, 300));
    await tab.click("#txGo");
    const tx = await signed(tab, n), progs = tx.instructions.map((x) => x.programId.toBase58());
    const tp = prog === "spl" ? "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" : "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", mint = tx.instructions[0].keys[1].pubkey.toBase58();
    const mintTo = tx.instructions.at(-1), init = tx.instructions.find((x) => x.programId.toBase58() === tp && x.data[0] === 20);
    check(`${vp}: wizard, new token (${prog}): the wallet signs one transaction: the mint made by ${prog === "spl" ? "SPL Token, Metaplex's metadata" : "Token-2022 with its metadata pointer and metadata, its update authority removed"}, InitializeMint2 with no freeze authority and the wallet as mint authority, the whole supply minted to the wallet's account`,
      progs[0] === "11111111111111111111111111111111" && tx.instructions[0].keys[1].isSigner && (prog === "spl" ? progs.includes("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s") : progs.filter((x) => x === tp).length === 5)
      && init && init.data[1] === 6 && init.data.slice(2, 34).equals(new PublicKey(wallet).toBuffer()) && init.data[34] === 0
      && mintTo.programId.toBase58() === tp && mintTo.data[0] === 7 && mintTo.data.readBigUInt64LE(1) === 1_000_000_000_000n && mintTo.keys[0].pubkey.toBase58() === mint && mintTo.keys[2].pubkey.toBase58() === wallet, progs.join());
    await tab.waitForTimeout(2500);
    if (await tab.locator("#anotherToken").count()) await tab.click("#anotherToken");
    await tab.waitForTimeout(300);
  }
  await tab.click('[data-tmode="old"]'); await tab.waitForSelector("#wMint", { timeout: 20000 });
  await tab.fill("#wMint", LA.nova); await tab.waitForSelector(".cks", { timeout: 20000 }); await tab.waitForTimeout(400);
  let t = await text(tab);
  check(`${vp}: wizard, token: the mint is read (Token-2022, its maker's name, the supply), its mint authority is the wallet's and will be revoked in the same transaction, the wallet holds the whole supply`,
    /Token-2022, 6 decimals, named “Nova”/.test(t) && /revokes it first/.test(t) && /holds 500,000,000/.test(t));
  await shot(tab, `wizard-token-${vp}`);
  // step 2, the presale: currency, minimum and maximum, timing
  await tab.click("#wNext"); await tab.click('[data-quote="0"]');
  await tab.fill("#wSoft", "0.01"); await tab.fill("#wHard", "200"); await tab.waitForTimeout(700);
  check(`${vp}: wizard: a soft cap whose SOL fee cut is below the rent of an empty account is warned about`, /below the 0\.0003296 SOL an empty account needs/.test(await text(tab)));
  await tab.fill("#wSoft", "50"); await tab.waitForTimeout(700);
  check(`${vp}: proportional allocation is the default and the cap option explains timing`,
    await tab.locator('[data-fill="0"][aria-pressed="true"]').count() === 1 && /Deposits stop at the cap/.test(await tab.innerText('[data-fill="1"]')));
  check(`${vp}: wizard, presale: the token's price at the minimum and the maximum`, /Token price at the minimum/.test(await text(tab)) && /Token price at the maximum/.test(await text(tab)));
  check(`${vp}: wizard, timing: presets, the notice, the last day to launch`, /The notice is at least/.test(await text(tab)) && /Last day to launch/.test(await text(tab)) && (await tab.locator('[data-open="earliest"][aria-pressed="true"]').count()) === 1 && (await tab.locator('[data-len="3"][aria-pressed="true"]').count()) === 1);
  { const s0 = await tab.inputValue("#wStart"), e0 = await tab.inputValue("#wEnd");
    await tab.click('[data-len="7"]'); await tab.waitForTimeout(300);
    check(`${vp}: wizard, timing: "after a week" closes the presale seven days after it opens`, Date.parse(`${await tab.inputValue("#wEnd")}:00Z`) - Date.parse(`${s0}:00Z`) === 7 * 86400000);
    await tab.click('[data-len="3"]'); await tab.waitForTimeout(300);
    check(`${vp}: wizard, timing: back to three days`, (await tab.inputValue("#wEnd")) === e0); }
  await shot(tab, `wizard-timing-${vp}`);
  { const end0 = await tab.inputValue("#wEnd"), d = new Date(Date.parse(`${await tab.inputValue("#wStart")}:00Z`) + 31 * 86400000).toISOString().slice(0, 16);
    await tab.fill("#wEnd", d); await tab.dispatchEvent("#wEnd", "change"); await tab.waitForTimeout(400);
    check(`${vp}: wizard: a window longer than 30 days is refused, in words (the program's bound)`, /lasts at most 30 days\./.test(await text(tab)));
    await tab.fill("#wEnd", end0); await tab.dispatchEvent("#wEnd", "change"); await tab.waitForTimeout(400); }
  // step 3, pool and team
  await tab.click("#wNext"); await tab.waitForTimeout(200);
  check(`${vp}: wizard, pool: Raydium is chosen by default and marked recommended`, (await tab.locator(`[data-venue="${LV.CPMM}"][aria-pressed="true"]`).count()) === 1 && /Recommended/i.test(await tab.locator(`[data-venue="${LV.CPMM}"]`).innerText()));
  await tab.click(`[data-venue="${LV.CPMM}"]`);
  await tab.waitForSelector("[data-tier]", { timeout: 20000 });
  check(`${vp}: wizard, pool: Raydium's fee tiers read from the chain (the cluster's known ones), 0.25% chosen; the LP locked for ever by default, its fees to the wallet`,
    (await tab.locator("[data-tier]").allTextContents()).join() === "0.25%" && (await tab.locator('[data-tier][aria-pressed="true"]').innerText()) === "0.25%"
    && (await tab.locator('[data-lp="0"][aria-pressed="true"]').count()) === 1 && (await tab.locator('[data-lpto="me"][aria-pressed="true"]').count()) === 1 && /Raydium's fee key NFT, which collects the fees/.test(await text(tab)));
  await tab.click('[data-lp="1"]'); await tab.waitForTimeout(300);
  check(`${vp}: wizard, pool: an unlocked LP is said in red`, (await tab.locator("#wPanel .msg.bad").filter({ hasText: "can remove the pool's liquidity" }).count()) === 1);
  await tab.click('[data-lp="0"]'); await tab.waitForTimeout(200);
  await tab.click(`[data-venue="${LV.DAMM}"]`); await tab.waitForTimeout(300);
  await tab.locator("#ecAfter").evaluate(el=>{el.open=true;});
  check(`${vp}: no constant product illustration for the bounded DAMM`, /Meteora/.test(await tab.innerText("#ecPoolOpen")) && !(await tab.isVisible("#ecPoolSimulator")));
  await tab.check("#wAnti"); await tab.waitForTimeout(300);
  check(`${vp}: wizard, Meteora: the trading fee, an anti-sniper fee (start and minutes), the dynamic fee, fees in SOL only`, (await tab.locator("#wDFee").count()) === 1 && (await tab.locator("#wAStart").count()) === 1 && (await tab.locator("#wQOnly").isChecked()));
  await tab.uncheck("#wAnti"); await tab.waitForTimeout(200);
  await tab.click(`[data-venue="${LV.CPMM}"]`); await tab.waitForSelector("[data-tier]", { timeout: 20000 });
  await tab.fill("#wTeam", "5"); await tab.waitForTimeout(700);
  check(`${vp}: wizard: a team share needs a recipient other than the announcing wallet`, /Name the team's recipient/.test(await text(tab)));
  await tab.fill("#wTeamTo", wallet); await tab.waitForTimeout(700);
  check(`${vp}: wizard: the announcing wallet may be the team recipient (the program takes it)`, !/team's recipient/.test(await text(tab)));
  t = await text(tab);
  check(`${vp}: wizard, allocation: the table sums to 100% of the supply, the pool following the contributors' share`, /Total\s*500,000,000\s*100% ✓/.test(t) && /Contributors/.test(t) && /Pool/.test(t) && /Team/.test(t), t.slice(t.indexOf("Total"), t.indexOf("Total") + 60));
  await shot(tab, `wizard-allocation-${vp}`);
  await tab.fill("#wTeam", "0"); await tab.waitForTimeout(700);
  check(`${vp}: wizard: no team share, no recipient asked and none recorded; any unit the split cannot divide is burned, not given to the team`, /No team share: no one receives team tokens/.test(await text(tab)) && !(await text(tab)).includes("goes to the team") && (await tab.locator("#wTeamTo").count()) === 0);
  // step 4, check and launch
  await tab.click("#wNext"); await tab.check("#wAck"); await tab.waitForTimeout(300);
  t = await text(tab);
  check(`${vp}: wizard, review: the launch in plain sentences (none of the money to the creator), and what will be disclosed on chain (currency, venue, caps, window, the table, the LP burned); every step complete`, /You receive none of the money raised/.test(t) && /Everything that goes on chain/.test(t) && /Table: contributors/.test(t) && /locked for ever, its fee rights sent/.test(t) && /you earn the locked liquidity's trading fees/.test(t) && /0\.25% trading fee/.test(t) && /4 of 4 steps complete/.test(t) && !FORBIDDEN.test(clean(t)));
  check(`${vp}: wizard: nothing past the screen's edge`, (await wide(tab)).length === 0, String(await wide(tab)));
  await shot(tab, `wizard-review-${vp}`);
  await tab.click("#wBack");
  await tab.click("#wNext");
  check(`${vp}: the changed review needs fresh confirmation`, !await tab.isChecked("#wAck") && await tab.isDisabled("#wGo"));
  await tab.check("#wAck");
  const n = await nSigned(tab);
  await tab.click("#wGo"); await tab.waitForSelector("#txDialog[open]", { timeout: 20000 });
  await shot(tab, `wizard-summary-${vp}`, false);
  check(`${vp}: the longest review starts at the top with Cancel and Review in wallet visible`, await tab.evaluate(() => {
    const d = document.getElementById("txDialog"), bounds = d.getBoundingClientRect();
    return document.getElementById("txBody").scrollTop === 0 &&
      [...d.querySelectorAll("button")].every(b => {
        const rect = b.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom && rect.left >= bounds.left && rect.right <= bounds.right;
      });
  }));
  await tab.click("#txGo");
  const tx = await signed(tab, n), progs = tx.instructions.map((x) => x.programId.toBase58()), a = tx.instructions.at(-1);
  const sup = 500_000_000n * 1_000_000n, tb = LV.solveTable(sup, 0n, 0n, 9500), ann = progs.length - 1;
  const entry = (i) => [a.data[46 + 9 * i], a.data.readBigUInt64LE(47 + 9 * i)];
  check(`${vp}: Announce: ${tb.burn ? "burn one base unit, " : ""}revoke the mint authority, make the launch account and the vault, then one Announce of the pinned CPMM build: 304 bytes, its LP locked with the fee key to the wallet at the 0.25% tier, the caps, the table the supply, no team share and the System program as its recipient`,
    progs.join() === [...(tb.burn ? [M.TOKEN_2022] : []), M.TOKEN_2022, M.SYSTEM, M.ATA, LA.cpmm].join() && a.data.length === 304 && a.data[197] === 0 && new PublicKey(a.data.slice(240, 272)).toBase58() === wallet && new PublicKey(a.data.slice(272, 304)).toBase58() === LA.tier0 && a.data[0] === 0 && a.data.readBigUInt64LE(18) === 50_000_000_000n && a.data.readBigUInt64LE(26) === 200_000_000_000n
    && a.data.readBigUInt64LE(34) === 9500n && entry(0).join() === `1,${tb.presale}` && entry(1).join() === `2,${tb.pool}` && entry(2)[0] === 0 && tb.presale + tb.pool === sup - tb.burn && a.keys[7].pubkey.toBase58() === M.SYSTEM, progs.join());
  check(`${vp}: no console error in the wizard`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}

// a backend that claims slots are proven: nothing shows as checked unless the page verified the checker's signed records
{
  const { ctx, tab } = await open("desktop", "blue", false);
  const recs = (await (await fetch(`http://127.0.0.1:${PORT}/api/verdicts?limit=20`)).json()).records, chk = recs.find((r) => r.kind === "check"), pre = recs.find((r) => r.kind === "preflight");
  await ctx.route(`**/api/programs/${LA.cpmm}**`, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ program: { address: LA.cpmm, tier: "pure", properties: ["F1", "F3", "F4"].map((slot, i) => ({ slot, counts: true, subject: "bytecode", record: i ? chk.hash : "00".repeat(32), preflight: pre.hash })) } }) }));
  await goLaunch(tab, LA.orbit); await tab.waitForTimeout(1500);
  const t = await text(tab);
  check("a backend claiming F1, F3 and F4 proven (with real signed records of other statements, and a made-up one): none shows as checked, and no backend tier is shown", !/checked, signature verified/.test(t) && (t.match(/not checked yet/gi) || []).length >= 11 && !/\bPure\b/.test(t));
  await ctx.close();
}

// pinned programs that are not on chain: the pages say "not deployed yet"
{
  const { ctx, tab } = await open("desktop", "blue", false);
  await ctx.route("**/config.js", async (r) => { const body = await (await r.fetch()).text(); r.fulfill({ status: 200, contentType: "text/javascript", body: body.replace(/launches: .*?, verify:/, `launches: { devnet: { cpmm: { program: "${addr("not-on-chain")}" } } }, verify:`) }); });
  await tab.goto(`${page0}/launch`); await tab.waitForSelector('#launch .lempty[role="status"]', { timeout: 20000 });
  check("program ids pinned but not on chain: the launch list says not deployed yet, read from the chain", /not deployed yet/.test(await text(tab)) && /found none of the program ids/.test(await text(tab)));
  await shot(tab, "launch-not-deployed-desktop");
  await ctx.close();
}

// A draft may prefill fields but cannot advance the wizard or approve a transaction.
{
  const { ctx, tab } = await open("desktop", "blue", true);
  const draft = { v:1, cluster:"mainnet-beta", ack:true, step:3, tm:{mode:"new",name:"Example",symbol:"EX",uri:"",supply:"1000000000",decimals:"6"},
    teamPct:"0",team:"",soft:"6",hard:"12",venue:1,start:1900000010,end:1900086410,fill:1,lp:2,lpTo:"me",lpOther:"",tier:null,
    dfee:"1",anti:false,aStart:"25",aMin:"10",dyn:false,qOnly:true };
  await tab.goto(`${page0}/launch/new/mainnet-beta#draft=${Buffer.from(JSON.stringify(draft)).toString("base64url")}`);
  await tab.waitForSelector("#tName",{timeout:15000});
  check("An agent link that supplies a step or acknowledgement is rejected in full", !tab.url().includes("#") && await tab.inputValue("#tName")==="" && !await tab.locator("#wGo").count());
  delete draft.ack;
  delete draft.step;
  await tab.goto(`${page0}/launch/new/mainnet-beta#draft=${Buffer.from(JSON.stringify(draft)).toString("base64url")}`);
  await tab.waitForFunction(() => !location.hash && document.querySelector("#tName")?.value === "Example");
  check("Agent draft opens on token step and removes the fragment", !tab.url().includes("#") && await tab.inputValue("#tName")==="Example" && !await tab.locator("#wGo").count());
  await tab.click('#wSteps [data-step="1"] button');
  check("Agent draft preserves the caps",await tab.inputValue("#wSoft")==="6" && await tab.inputValue("#wHard")==="12" && await tab.inputValue("#wWalletCap")==="");
  await tab.goto(`${page0}/launch/new/mainnet-beta#draft=${Buffer.from(JSON.stringify({...draft,v:2,walletCap:"0.25"})).toString("base64url")}`);
  await tab.waitForFunction(() => !location.hash && document.querySelector("#tName")?.value === "Example");
  const mintBlocked = await tab.isDisabled("#tGo");
  await tab.click('#wSteps [data-step="1"] button');
  const capPreview = /preview/i.test(await tab.innerText("#wWalletNote"));
  check("A capped draft keeps its limit and blocks minting without a scheduled build",
    await tab.inputValue("#wWalletCap")==="0.25" && (!capPreview || mintBlocked) &&
    await tab.locator(".w-preview-only").count() === Number(capPreview));
  await ctx.close();
}

// Mainnet USDC drafts can only be announced against a pinned scheduled release.
{
  const { ctx, tab } = await open("desktop", "blue", true);
  await tab.goto(`${page0}/launch/new/mainnet-beta`); await tab.waitForSelector("#wSteps", { timeout: 20000 });
  await tab.click('#wSteps [data-step="1"] button'); await tab.waitForSelector('[data-quote="1"]');
  const usdcPreview = /Preview/i.test(await tab.innerText('[data-quote="1"]'));
  check("Mainnet USDC is selectable", await tab.locator('[data-quote="1"]').isEnabled() && await tab.locator('[data-quote="0"]').isEnabled());
  await tab.click('[data-quote="1"]');
  check("USDC requires a scheduled program", await tab.locator(".w-preview-only").count() === Number(usdcPreview) &&
    (!usdcPreview || /USDC/.test(await tab.innerText(".w-preview-only"))));
  check("First come, first served respects the announced close", /announced close/.test(await tab.innerText('[data-fill="1"]')));
  await shot(tab, "wizard-currency-mainnet-desktop", false);
  await ctx.close();
}

// the directory and the nav
{
  const { ctx, tab } = await open("desktop", "blue", false);
  await tab.goto(`${page0}/`); await tab.waitForSelector("#dlist a.drow, #dlistUnproven a.drow", { timeout: 20000 });
  check("the directory callout and navigation both open the Launch site", (await tab.locator('a.callout[href="https://launch.leanclient.app/"]').count()) === 1 && (await tab.locator('.tabs a[href="https://launch.leanclient.app/"]').count()) === 1);
  check("the directory labels the launch program's rows", /launch program · Raydium CPMM/i.test(await tab.locator("#view-dir").textContent()));
  await tab.goto(`${page0}/p/${LA.cpmm}/devnet`); await tab.waitForSelector("#program .fgrid", { timeout: 20000 });
  check("the launch program's page says what it is and links to its launches", (await tab.locator('#program a[href="https://launch.leanclient.app/"]').count()) === 1 && /The Lean Proofs launch program/.test(await tab.locator("#program").innerText()));
  await shot(tab, "launch-program-row-desktop");
  await ctx.close();
}
await browser.close();
demo.kill();
console.log(failed ? `${failed} FAILED` : "all launch flows ok");
process.exit(failed ? 1 : 0);
