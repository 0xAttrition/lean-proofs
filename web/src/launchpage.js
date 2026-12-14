import {previewGroup,indexAddresses} from "./launchIndex.js";
import {verificationRows,liquidityState} from "./presaleVerification.js";
import { capSourceFor } from "./walletCapEvidence.js";
import { icon } from "./ui.js";
import { presaleGuide,evidenceLinks } from "./presaleGuide.js";
import { valuationText } from "./launchUsd.js";
import { openingValuations } from "./presaleEconomics.js";
import { presaleView,clearScenario } from "./presaleView.js";
import { readDraft } from "./draft.js";
import { personalOutcomes, mintIndex, similarMints, follows, toggleFollow, openingEvent, draftKey, loadDraft, saveDraft } from "./presaleTools.js";
// The fair-presale launches (lean-launch): `/launch` lists them by phase, `/launch/<launch>[/<cluster>]` is one launch
// (its phases, the raise against its caps, the price, the connected wallet's share, the allocation table, the venue,
// the fee, the protocol it pins, what is proven and what is not covered, and the actions open now),
// `/launch/new[/<cluster>]` announces one. The programs are the ones pinned in config.js (`launches`); every account
// is read from the nodes the page asks directly (launchverify.js), and every transaction is built there from that
// read and shown to the visitor in words before the wallet signs it.
import { Keypair } from "@solana/web3.js";
import * as M from "./market.js";
import * as L from "./launch.js";
import * as LV from "./launchverify.js";
import * as LM from "./launchmint.js";
import { hydrateBadges, verifyMetadata, drawProject } from "./project.js";
import { emptyProject, bindProject, fields as projectFields, hasProject, projectEditor, projectProblem, previewProfile, publishProject } from "./projectForm.js";

import { nativeSource, nativeSourceFor, creatorSource, creatorSourceFor } from "./ammV2Evidence.js";
import { netAmount } from "./creatorToken.js";
import { tokenForm, tokenPlan, tokenEditor, wireTokenEditor, tokenDetails, tokenWarnings, extensionRows, authorityLabel } from "./creatorTokenUI.js";
import { capRate, capTotal, walletPolicy, walletLabel, walletEditor } from "./walletCapUI.js";
import { nativeFeeForm, nativeFeePlan, nativeFeeSummary, nativePoolRows, nativeFeeEditor, wireNativeFees } from "./nativeFeeUI.js";
import { settleNative, settlementAttempt } from "./nativeSettlement.js";
import { scheduledSource, scheduledRevision, scheduledSourceFor } from "./scheduledEvidence.js";

// The original v5 proof revision is independent of the runtime deployment config.
// A configured build match alone would also accept an unrelated future deployment.
const v5Builds = {
  "mainnet-beta": {
    "1": "9b2d5ff0a40747543fd9380296e3cb45cded508f801785404eb10b2d1b8d17c0",
    "2": "be58b16362b15034f0a4074f912dc78ea515f6b10da5941ce5bcb5a7f761f4cd",
    "3": "e3b35b3a75470bad4724b370adc174881e33608768071b57c24c6e1085ef3028"
  },
  "devnet": {
    "1": "ac2e621a4843436d7ad00ab425aa34920f7609a54e38a5ecd7c6b37ed70df169",
    "2": "98660f977b7efa73e5ef32f90ce4878a082d77e3ccf9fed4dd7dddb0570d029c",
    "3": "3ac3e9919a1332a0fbc4e9e6bad98574e91eaef79cc072d545582ba398d41014"
  }
};
const revision = "5728a7aa479b0895e82adfc83d286be288858d75";
const proofFiles = "https://github.com/Lean-Client/lean-launch/blob/" + revision + "/LeanLaunch/Proofs/";
export const V5 = {
  revision,
  guide: "https://github.com/Lean-Client/lean-launch/tree/9231d71042cae8c4586c273b9d31e4a84dc074d7#proof-coverage",
  source: proofFiles + "Ix/V5History.lean",
  history: "For a fixed v5 build and program, the model starts with no launches. Each successful call loads the latest 744-byte record for its address.",
  history_theorems: ["reachable_valid", "reachable_terms", "reachable_cpmm_lp", "reachable_handover", "reachable_slots", "reachable_single_step", "lock_once"].map(t => "LeanLaunch.Proofs.Fin.V5." + t),
  status: "For the original v5 programs, Lean checks successful source calls including Finalize and the CPMM LockLp step. It checks the accepted fee split and pool funding bounds. Across modeled histories, LockLp cannot succeed twice for the same launch address.",
  assumptions: "Run assumes a valid account layout (Laid) and runtime limits on changes by called programs (OwnedKept). Across calls, custody also needs runtime signing rules and unchanged accounts outside the call.",
  limits: "The source proofs do not establish entrypoint account parsing, compiled instruction behavior, external program correctness or general liveness. F8h covers the sale-wide cap. Wallet-cap programs are separate.",
  // Full dispatch is distinct from the older dispatchNF theorems in Slots.lean.
  dispatcher: "LeanLaunch.Proofs.Fin.V5.dispatch_verified",
  properties: ["F1", "F3", "F4", "F5", "F6", "F8a", "F8b", "F8f", "F8h", "F10", "F12", "H2"],
  lp: "F7 covers all three venues. On reachable CPMM records the history proof establishes lpDone = 0 before Finalize and lpLock ≠ 2 before LockLp. A successful LockLp can occur at most once per launch address.",
  lp_theorems: ["dispatch_amm_lp", "dispatch_damm_lp", "dispatch_cpmm_lp"].map(t => "LeanLaunch.Proofs.Fin.V5." + t),
  custody: "C1 requires that foreign sale and USDC quote vaults be absent from the LockLp accounts. The website and MCP check the LockLp instruction before returning it. Other clients must check their own account lists.",
  combined: "For faithfully loaded reachable records, reachable_single_step checks AllSlots on Lean AMM and DAMM v2. The CPMM case uses reachable_slots with SeparateVaults on LockLp.",
  handover: "For H1, the history proof establishes legacy lpMode = 0 on reachable records, including sales with a declared protocol.",
  refund: "F8r requires valid writable accounts, a funded SOL refund, sufficient counters, an open receipt and room for the credit."
};
export function v5SourceFor(cluster, prog, facts) {
  const hash = v5Builds[cluster]?.[prog?.venue];
  return typeof hash === "string" && hash === prog?.build && !prog.walletCaps && !prog.scheduled &&
    facts?.match === true && facts.frozen === true && !facts.problem ? V5 : null;
}
export function v5Slot(id) {
  const ref = (theorem, file, scope) => ({ theorem, file, scope });
  if (id === "F2") return ref(null, null, "Read the deployed program and compare its bytes separately.");
  if (id === "F8r") return ref("LeanLaunch.Proofs.f8r", "Live.lean", V5.refund);
  if (id === "F7") return ref("LeanLaunch.Proofs.Fin.V5.reachable_slots", "Ix/V5History.lean", V5.lp);
  if (id === "H1") return ref("LeanLaunch.Proofs.Fin.V5.reachable_handover", "Ix/V5History.lean", V5.handover);
  const covered = id === "F8" ? "F8a, F8b, F8f and F8h (sale-wide cap)" : V5.properties.includes(id) ? id : null;
  return covered ? ref(V5.dispatcher, "Ix/V5Run.lean", covered + " on the full v5 source dispatcher.") :
    ref(null, null, "No pinned source proof.");
}

// Standard goals. The final column gives a reference for the restricted
// dispatchNF proof (except F2 and the standalone F8r). Only verified signed
// records count as checked. The pinned full-dispatch scope is listed above.
export const SLOTS = [
  ["F1", "Announced with notice; terms fixed", "The step that makes a launch records when it was announced, opens the window at least the notice later, and no later step changes a term.", "LeanLaunch.Proofs.f1"],
  ["F2", "Frozen, this build", "The launch program has no upgrade authority and its bytes are the build named. A fact of the chain, read by the directory.", null],
  ["F3", "One price", "Every claim pays ⌊amount · tokens for contributors / raised⌋ tokens and ⌊amount · (raised − used) / raised⌋ back, exactly.", "LeanLaunch.Proofs.f3"],
  ["F4", "5% of the accepted raise", "Finalize records used = min(raised, hard cap) and allocates ⌊used / 20⌋. Half (rounded down) goes to treasury and the rest to buyback. The buyback account may also receive bounded SOL dust.", "LeanLaunch.Proofs.f4"],
  ["F5", "The whole supply, the table disclosed", "Announce puts the whole supply in a vault only the program can sign for, records the allocation table summing to it, the team at most a tenth, the mint's powers and the protocol's derived destination.", "LeanLaunch.Proofs.f5"],
  ["F6", "The raise to the pool", "Finalize checks the launch vault debits and a minimum increase in the pool’s quote vault, subject to rounding bounds.", "LeanLaunch.Proofs.f6"],
  ["F7", "The LP as recorded", "The recorded LP is locked with its fee rights at the destination recorded at Announce (Raydium CPMM: Raydium's locking program and its fee key; Meteora DAMM v2: a permanently locked position and its NFT), or sent unlocked to it, or burned (Lean AMM), exactly as recorded.", "LeanLaunch.Proofs.f7amm, f7cpmm, f7damm"],
  ["F8", "What is owed is covered", "The source checks per-step receipt and token accounting, finalization counters and the sale-wide limit in stop-at-cap mode.", "LeanLaunch.Proofs.f8a, f8b, f8f, f8h"],
  ["F8r", "SOL refund at source level", "A properly funded, eligible SOL refund pays its receipt owner in full under the account and counter assumptions.", "LeanLaunch.Proofs.f8r"],
  ["F10", "The launcher's one power", "The launcher can only reclaim the supply, before the window opens or once refunds are open.", "LeanLaunch.Proofs.f10"],
  ["F12", "The team's schedule", "The team receives at most ⌊team tokens · elapsed / 182.5 days⌋ from the pool's opening.", "LeanLaunch.Proofs.f12"],
  ["H1", "Handover to the pinned program only", "The standard requires a handover to the pinned protocol destination only after Finalize checks the frozen program and its bytes.", "LeanLaunch.Proofs.h1"],
  ["H2", "Nothing leaves before Finalize", "Before Finalize nothing leaves the vault or the purse but as the slots above say.", "LeanLaunch.Proofs.h2"],
];
const NOT_COVERED = `<ul class="know">
  <li><b>Price.</b> These checks cannot predict a token’s value.</li>
  <li><b>The venues' own programs.</b> The launch proofs do not cover pool code. Raydium and Meteora can change their programs, including how locks work. The original Lean AMM copy is frozen. Lean AMM v2 can be upgraded.</li>
  <li><b>The token programs.</b> Token-2022 can be upgraded. The launch proofs rely on the runtime’s rules for calls to other programs.</li>
  <li><b>USDC's issuer.</b> Circle can freeze USDC accounts. If it freezes the launch's USDC vault or your account, refunds and claims of a USDC launch stop until it unfreezes them.</li>
  <li><b>Same-block bots.</b> Finalize is open to anyone on purpose. A bot can finalize and buy from the new pool in the same transaction.</li>
  <li><b>Metadata.</b> The token's name, symbol and image, and whoever can change them. This page shows a name only as its maker wrote it.</li>
  <li><b>A pinned protocol's own behaviour.</b> It is checked frozen and of the pinned bytes; what it then does with what it holds is its own property, proven in the directory or not at all.</li>
  <li><b>The compiled program.</b> The source proofs are partial. No proof here covers the compiled launch program.</li>
  <li><b>Front ends, wallets and keys</b>, this page included, and what contributors do with their tokens.</li></ul>`;
// the phases in plain words: what a visitor can do now
const PHASE = { notice: ["Starting soon", "warn"], open: ["Live", "good"], filled: ["Filled", "warn"], finalize: ["Ready to launch", "warn"], refund: ["Refunding", "bad"], claim: ["Launched", "good"], reclaimed: ["Cancelled", "none"] };
const KIND = { 1: ["Contributors", "var(--accent)"], 2: ["Pool", "var(--ok)"], 3: ["Team", "var(--warn)"], 4: ["Protocol", "var(--model)"] };
const HANDOVER_WARNING = "If the sale fails or you cancel, you can reclaim the remaining tokens. Mint authority stays with the launch address permanently.";
const AMM_WARNING = "Lean AMM v2 can be upgraded. A code change can block settlement or alter how locks work later. If the pool fails to open, contributors can request a refund at the deadline.";
const VENUE_NOTE = { 4: "Lean AMM v2 opens a constant-product pool with the allocated tokens and quote funds. The position NFT carries trading fee rights.", 1: "A frozen copy of the Lean AMM (build c4f6e7e8): a new pool with a 1% fee.", 2: "Raydium CPMM: a new pool of the fee tier the launch recorded.", 3: "Meteora DAMM v2: a new customizable pool over the whole price range, with the fees the launch recorded." };
// the venues for someone choosing one: what it is in a line, and why one would pick it
const VENUE_PICK = { 2: ["Raydium", "A Raydium CPMM pool. Choose a trading fee from the available tiers."],
  3: ["Meteora", "Set a custom fee for a DAMM v2 pool. You can also start higher and reduce it over time."],
  4: ["Lean AMM v2", "Constant product with a fixed 1% swap fee on the current Fair Launch program."],
  1: ["Lean AMM v1", "Frozen Lean AMM v1 pool with a fixed 1% trading fee."] };

// A draft can arrive with a wallet limit before its token exists. Check the
// exact venue before uploading metadata or asking the wallet to create a mint.
export async function gateCappedDraft({ read, pin, venue, limited, scheduled = false, quote = LV.SOL }) {
  if (venue === LV.AMM_V2) scheduled = true;
  if (venue === LV.AMM && !LV.creationVenues(pin).includes(venue))
    throw Error("New Fair Launches on Lean AMM use v2. Review the pool and NFT recipient in step 3.");
  if (!limited && !scheduled) return;
  const prog = scheduled ? LV.scheduledProgram(pin, venue, limited) : LV.capProgram(pin, venue);
  const label = scheduled ? "scheduled" : "wallet-limit";
  if (!prog) throw Error(`This venue has no active ${label} program. Choose another venue in step 3.`);
  try {
    await (venue === LV.AMM_V2 ? LV.verifyNative : LV.gate)({ read, pin, program: prog.program, quote });
  } catch {
    if (venue === LV.AMM_V2) throw Error("Could not verify the frozen Fair Launch program, Lean AMM v2 or the required fee accounts. No files were uploaded or transaction sent.");
    throw Error(`Could not verify the frozen ${label} program for ${VENUE_PICK[venue][0]}${quote ? " and its USDC fee accounts" : ""}. No files were uploaded or transaction sent. Try again or choose another venue in step 3.`);
  }
}

export function launchPage(x) {
  const { $, esc, getJson, send, toast, askWallet, runButton, short, date, span } = x;
  const me = () => x.user()?.toBase58() ?? null;
  // where the launch pages live: under /launch on the proofs site, at the root of the launch app's own host
  // (launch.leanclient.app, `x.base` ""); the directory's pages are then on the proofs site (`x.proofs`)
  const B = x.base ?? "/launch", HOME = B || "/", PROOFS = x.proofs || "", DIRECTORY = x.directory || PROOFS + "/";
  // the pinned programs that are on chain (read once a page load): a pin made before its deploy is not used
  let live = null, checkingLive = null;
  const createTitle = "Create a Fair Launch";
  const checkLive = () => checkingLive ??= Promise.all(Object.keys(x.pins || {}).map((c) => LV.pinnedLaunches(x.pins, c)).sort((a, b) => (b.cluster === "mainnet-beta") - (a.cluster === "mainnet-beta"))
    .map((k) => (k.programs.length ? LV.deployed({ read: read(k.cluster), pin: k }).catch(() => ({ ...k, programs: [], unread: true })) : k)))
    .then(ks => { live = ks; return ks; }).finally(() => { checkingLive = null; });
  // Only public discovery can start from the configured program set.
  // The new-sale form, wallet views and details still wait for checkLive.
  const browsePins = x.browseIndex ? LV.launchClusters(x.pins) : [];
  const fastBrowse = browsePins.length===1 && browsePins[0].cluster==="mainnet-beta";
  const clusters = () => (live || (fastBrowse ? browsePins : [])).filter((k) => k.programs.length);
  const pinOf = (c) => (live || []).find((k) => k.cluster === c) || LV.pinnedLaunches(x.pins, c);
  const clusterName = (c) => (c === "mainnet-beta" ? "mainnet" : c);
  const isTest = (c) => c !== "mainnet-beta";
  const read = (c) => x.readerOn(c);
  const skew = {}; // cluster → the cluster's clock minus this computer's (seconds)
  const nowOn = (c) => Math.floor(Date.now() / 1000) + (skew[c] || 0);
  const until = (t, c) => { const u = t - (skew[c] || 0), n = Math.floor(Date.now() / 1000); return `<span data-until="${u}">${u > n ? `in ${span(u - n)}` : `${span(n - u)} ago`}</span>`; };
  const explorer = (kind, id, c) => `https://solscan.io/${kind}/${id}${c === "devnet" ? "?cluster=devnet" : ""}`;
  const acct = (a, c, text) => (a ? `<a href="${explorer("account", a, c)}" target="_blank" rel="noopener"><code>${esc(text || short(a))}</code></a>` : "–");
  const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(k) || "[]"); } catch { return []; } }, add: (k, v) => { try { localStorage.setItem(k, JSON.stringify([...new Set([...store.get(k), v])].slice(-50))); } catch {} } };
  const rKey = (c, w) => `launch.receipts.${c}.${w}`, altKey = (c) => `launch.alt.${c}`, prepKey = (c, a) => `launch.amm.${c}.${a}`;
  store.one = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  store.put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  // ---- amounts ----
  function fmt(units, d, digits = d) {
    if (units == null) return "–";
    const u = BigInt(units), base = 10n ** BigInt(d), whole = u / base;
    const frac = d ? (u % base).toString().padStart(d, "0").slice(0, whole >= 1000n && digits !== d ? 2 : digits).replace(/0+$/, "") : "";
    return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
  }
  function parse(text, d) {
    const raw = String(text ?? "").trim();
    // Never turn a decimal comma such as "1,5" into a transfer of 15.
    if (raw.length > 40 || (raw.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(raw))) return null;
    const t = raw.replace(/,/g, "");
    if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
    const [w, f = ""] = t.split(".");
    return f.length > d ? null : BigInt(w || "0") * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
  }
  // For amounts to be paid or raised, a comma is ambiguous across locales (e.g. 1,500).
  const quoteInput = (text, d) => String(text).includes(",") ? null : parse(text, d);
  const quoteField = (units, decimals) => fmt(units, decimals, decimals).replaceAll(",", "");
  const qsym = (l) => (l.quote === LV.USDC ? "USDC" : "SOL");
  const pct = (n, d) => (BigInt(d) ? `${(Number((BigInt(n) * 100000n) / BigInt(d)) / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })}%` : "–");
  const sig = (v) => (v ? v.toLocaleString("en-US", { maximumSignificantDigits: 4 }) : "0");
  /** Quote (whole units) per whole token at `used` quote base units for `tPresale` tokens. */
  const price = (used, tPresale, d, qd) => (BigInt(tPresale) ? (Number(used) / 10 ** qd) / (Number(tPresale) / 10 ** d) : 0);
  const sym = (r) => (r.name?.symbol ? esc(r.name.symbol) : "tokens");
  const clusterChip = (c) => (isTest(c) ? `<span class="chip testnet" title="Devnet: test tokens only">devnet · test tokens</span>` : `<span class="chip mainnet" title="Mainnet: real funds">mainnet · real funds</span>`);
  const phasePill = (p) => `<span class="lphase ${PHASE[p][1]}">${PHASE[p][0]}</span>`;
  // The on-chain name and mint remain visible when the creator's image is missing.
  const avatar = (name, mint, big = false, projectRef = null, localArt = '') => { let h = 0; for (const ch of String(mint)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    const s = String(name?.symbol || name?.name || "").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?";
    const src = localArt ? ` data-local-art="${esc(localArt)}"` : name?.uri ? ` data-token-uri="${esc(name.uri)}"` : "";
    const project = projectRef ? ` data-project="${esc(projectRef)}"` : "";
    return `<span class="lav${big ? " big" : ""}" style="--h:${h}" aria-hidden="true"${src}${project}>${esc(s)}</span>`; };
  const plainName = (r) => (r.name?.name ? esc(r.name.name) : `<span class="mono">${esc(short(r.l.mint))}</span>`);
  /** The launch program's state in words a visitor needs: frozen and the published build, or what is wrong. */
  const codeWord = (f) => (!f || f.problem ? ["·", "none", "Program not read yet"] : !f.frozen ? ["!", "bad", "The launch program can still be changed"] : f.match === false ? ["!", "bad", "The launch program is not the published build"]
    : f.match ? ["✓", "good", "Program frozen and matches the published code"] : ["✓", "good", "Program frozen"]);
  /** Who the LP's destination is, in words. */
  const whoOf = (l) => (l.lpToProtocol ? "the protocol program" : l.terms.lpDest === l.launcher ? "the creator" : `wallet ${short(l.terms.lpDest)}`);
  /** What happens to the LP, from the launch's recorded terms: a short label, a trust-strip item, a sentence. */
  const lpFate = (l) => {
    const t = l.terms, who = t.lpDest ? whoOf(l) : "";
    if (l.venue === LV.AMM_V2) {
      const unlocked = t.lpLock === 1;
      return { short:unlocked ? "LP unlocked" : "LP locked", bad:unlocked, who,
        trust:unlocked ? ["!", "bad", "NFT holder can withdraw liquidity"] : ["✓", "good", "Lock on launch under current AMM code"],
        line:`the position NFT goes to ${who}. Its holder ${unlocked ? "can withdraw liquidity and collect trading fees" : "can collect trading fees while the initial liquidity remains locked under current AMM code"}` };
    }
    if (t.lpLock === 2) return { short: "LP burned", trust: ["✓", "good", "Pool LP burned at launch"], line: "the LP tokens are burned, so the liquidity cannot be pulled", bad: false };
    if (t.lpLock === 1) return { short: `LP unlocked, to ${who}`, trust: ["!", "bad", `${who[0].toUpperCase()}${who.slice(1)} can withdraw the pool's liquidity`], line: `the LP goes, unlocked, to ${who}, who can withdraw the liquidity at any time`, bad: true, who };
    return { short: "liquidity locked", trust: ["✓", "good", `Liquidity locked for ever; trading fees to ${who}`], line: `the liquidity is locked for ever, and its share of the trading fees goes to ${who} (who holds ${l.venue === LV.DAMM ? "the position's NFT" : "Raydium's fee key"})`, bad: false, who };
  };
  const pendingLock = (l) => l.venue === LV.CPMM && l.state === L.FINALIZED && !l.raw.lpDone && l.terms.lpLock === 0;
  const lpWord = l => l.terms.lpLock===1 && l.state!==L.RECLAIMED ? "LP unlocked" :
    pendingLock(l)?"LP lock pending":liquidityState(l)[1];
  const pctOf = (num, den) => `${(Number(num) / Number(den) * 100).toLocaleString("en-US", { maximumFractionDigits: 3 })}%`;
  const tokenState = r => ({ ...r.l, transferFee:r.creatorMint?.transferFee, epoch:r.epoch,
    grossSupply:r.l.customToken ? r.mint.supply : undefined });
  const receives = (r, gross) => netAmount(gross, r.creatorMint?.transferFee, r.epoch);
  const tokenRows = r => !r.l.customToken ? [] : [
    ["Current mint authority",r.mint.mintAuthority || "None"], ...extensionRows(r.creatorMint,r.epoch),
    ...(tokenWarnings(r.creatorMint,r.l.mintMode) ? [["Token controls",tokenWarnings(r.creatorMint,r.l.mintMode)]] : [])
  ];
  const nativeRows = l => l.venue === LV.AMM_V2 ? nativePoolRows(l.terms.ammV2Fees, qsym(l), l.terms.lpLock === 0) : [];
  const differentPrice = l => !!(l.terms.ammV2Fees?.virtualA || l.terms.ammV2Fees?.virtualB || l.transferFee || l.customToken);
  /** Use the launch record for native fee terms and the verified tier for Raydium. */
  const feeWords = (l, tier) => {
    const t = l.terms;
    if (l.venue === LV.AMM_V2) return nativeFeeSummary(t.ammV2Fees);
    if (l.venue === LV.AMM) return "1% trading fee";
    if (l.venue === LV.CPMM) return tier ? `${pctOf(tier.fee, 1_000_000)} trading fee (Raydium's tier ${tier.index})` : "Raydium's fee tier (not read yet)";
    const last = t.periods ? t.cliff - t.reduction * BigInt(t.periods) : t.cliff;
    return `${t.periods ? `${pctOf(t.cliff, 1e9)} at the opening, falling to ${pctOf(last, 1e9)} over ${span(t.periods * Number(t.period))}` : `${pctOf(t.cliff, 1e9)} trading fee`}${t.dynamicFee ? ", plus a dynamic fee when the price moves fast" : ""}${t.collect ? `; fees taken in ${qsym(l)} only` : ""}`;
  };
  /** How it works, for anyone: the four steps of every launch. */
  const days = (t) => { const n = Number(t); return n && n % 86400 === 0 ? `${n / 86400} day${n === 86400 ? "" : "s"}` : span(n); };
  const howHtml = (c) => `<ol class="lhow">
    <li><b>Announce</b><span>The creator deposits the token supply and sets the terms. You have at least ${days(pinOf(c).notice)} to review them before the sale.</span></li>
    <li><b>Contribute</b><span>Pay in ${isTest(c) || pinOf(c).programs.some(p => p.scheduled) ? "SOL or USDC" : "SOL"}. Check whether the sale stops at its cap or scales everyone’s share down and returns the excess.</span></li>
    <li><b>Launch</b><span>Anyone can finalize a successful sale. The fee is 5% of the amount used at finalization. Lean takes no sale tokens. Check the pool share and who can withdraw liquidity.</span></li>
    <li><b>Claim, or get refunded</b><span>Claim your tokens and any excess. If the minimum is missed or the pool doesn’t open in time, request a full refund.</span></li></ol>`;
  function notDeployed() {
    const unread = (live || []).some((k) => k.unread);
    return `<div class="empty-state lempty" role="status">${icon("empty")}
      <b>${unread ? "Couldn’t check the launch programs" : "The launch program is not deployed yet."}</b>
      <span>${unread ? "The network didn’t respond. Try reloading in a moment." : "Your browser found none of the program ids configured for this network on Solana."}</span>
      <a class="go ghost" href="${DIRECTORY}">View the proof directory</a></div>`;
  }

  // ---- reading ----
  /** Addresses from a scan of the nodes asked directly; through the backend's relay if none answers (addresses only). */
  async function scanOn(c, program, filters) {
    try { return await LV.findAddresses(x.verifyOn(c), fetch, program, filters); }
    catch { return (await x.rawRpc("getProgramAccounts", [program, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters }], c)).map((a) => a.pubkey).filter(M.isKey); }
  }
  // Each venue has several releases. Bound simultaneous program scans and
  // keep the other results if one release cannot be read.
  async function scanPrograms(pin, filters, failed) {
    const found = [];
    for (let i = 0; i < pin.programs.length; i += 3) {
      const batch = pin.programs.slice(i, i + 3);
      const rows = await Promise.all(batch.map(({program}) =>
        scanOn(pin.cluster, program, filters).catch(() => { failed(program); return []; })));
      found.push(...rows);
    }
    return [...new Set(found.flat())];
  }
  // what the page reads itself of a launch program: frozen, and its bytes the build pinned in config.js (F2); the
  // directory's tiers are the backend's word, so they are linked to, not shown
  const facts = new Map();
  const factsOf = (c, program) => {
    const prog = pinOf(c).programs.find((p) => p.program === program);
    if (!prog) return Promise.resolve({ problem: "not pinned" });
    const id = c + "/" + program;
    if (!facts.has(id)) facts.set(id, LV.checkBuild({ read: read(c), prog }).catch((e) => {
      facts.delete(id); // A failed read should be retried on a later visit.
      return { problem: e.message };
    }));
    return facts.get(id);
  };
  const factChip = (f) => (!f || f.problem ? `<span class="tier">not read</span>` : !f.frozen ? `<span class="tier proven_upgradeable" title="Read by this page">upgradeable</span>`
    : f.match === false ? `<span class="tier" style="color:var(--bad-ink)" title="Read by this page">not the pinned build</span>` : f.match ? `<span class="tier pure" title="Read by this page: no upgrade authority, and the bytes on chain are the build pinned in this site">frozen · pinned build</span>`
    : `<span class="tier frozen_partly" title="Read by this page">frozen · no build pinned</span>`);
  const dirLink = (program, c, text = "Its row in the directory →") => `<a href="${PROOFS}/p/${esc(program)}/${esc(c)}" title="The directory's listing comes from this site's backend; this page does not check it">${text}</a>`;
  /** What a protocol gets, in plain words. */
  const protoWords = (l, qd, q) => {
    const share = `${pct(9500n - l.poolBps, 10000n)} of what is used`;
    const paid = l.state === L.FINALIZED;
    return [
      paid ? `${fmt(LV.split(l).protocol, qd)} ${q} (${share})` : `${share} if the sale launches`,
      l.tProtocol ? `${fmt(l.tProtocol, l.decimals)} tokens (${pct(l.tProtocol, l.tPresale + l.tPool + l.tTeam + l.tProtocol)} of the supply)` : "",
      l.lpToProtocol ? (l.terms.lpLock === 1 ? "the LP, so this program can withdraw the pool's liquidity" : "the LP's trading fees (the liquidity stays locked)") : "",
      l.mintMode === 1 ? "the mint authority, so this program can mint more tokens" : "",
    ].filter(Boolean);
  };
  /** A red banner when the LP goes unlocked to someone other than a pinned protocol (whose own banner says so). */
  const lpBanner = (l, small = false) => (l.terms.lpLock === 1 && !l.lpToProtocol ? `<div class="${small ? "lc-proto" : "msg bad lprotob"}"><b>⚠ The LP is not locked.</b> At launch it goes to ${esc(whoOf(l))}${small ? "" : ` (${esc(short(l.terms.lpDest))})`}, who can withdraw the pool's liquidity at any time.</div>` : "");
  const protoBanner = (l, qd, q) => `<div class="msg bad lprotob"><b>⚠ A protocol program receives part of this launch.</b> It is ${esc(short(l.protocol.program))}, pinned by the hash of its bytes. Its allocation includes ${esc(protoWords(l, qd, q).join("; "))}. The launch proofs do not cover what this program does with its allocation.</div>`;

  // ------------------------------------------------------------------ the list
  let list = null; // { groups: [{ cluster, items, error }], rows }
  let scanning = null, preview = null;
  const onList = () => x.route()[0]==="launch" && !x.route()[1] && !!$("lResults");
  function loadList() {
    return scanning ??= scanList().finally(() => { scanning = null; });
  }
  // An address index is for discovery. Public cards can appear while the
  // browser independently reads accounts. No index-derived account, name
  // or status enters list, cur, facts or a transaction builder.
  async function discover(k) {
    // The index can suggest sale addresses on any page. Receipt discovery
    // always searches every pinned release independently of those hints.
    if(!fastBrowse || k.cluster!=="mainnet-beta")return null;
    try {
      const index=await x.browseIndex(k);
      const addresses=indexAddresses(index,k);
      if(!addresses.length)return null;
      if(onList() && !groupFor(k.cluster)?.items.length) {
        const cached=await previewGroup(index,k).catch(()=>null);
        if(cached && onList()){
          preview={...cached,labels:mintIndex(cached.items)};
          renderResults();
        }
      }
      return addresses;
    } catch {preview=null;return null;}
  }
  // Show the cards before loading program binaries. Update just the badge
  // when its independent reads finish. Bound this work across releases.
  function refreshBadges(g) {
    const pending=new Set(g.items.map(r=>r.program)).values();
    async function worker(){
      for(const program of pending){
        const f=await factsOf(g.cluster,program);
        if(groupFor(g.cluster)!==g)return;
        for(const row of g.items)if(row.program===program)row.facts=f;
        if(browseGroup(g.cluster)!==g || !$("launch"))continue;
        const cw=codeWord(f);
        for(const node of $("launch").querySelectorAll("[data-build]")){
          if(node.dataset.build!==g.cluster+"/"+program)continue;
          node.className=cw[1];
          node.textContent=cw[0]+" "+(cw[0]==="✓"?"frozen code":cw[2].toLowerCase());
        }
      }
    }
    void worker();
    void worker();
  }
  async function scanList() {
    const groups = [];
    let indexed=false;
    for (const k of clusters()) {
      const g = { cluster: k.cluster, items: [], error: null };
      try {
        const unavailable = [];
        const hints = await discover(k);
        indexed ||= !!hints;
        const addresses = hints || await scanPrograms(k,L.launchFilters(),program=>unavailable.push({program}));
        const got = await LV.readLaunches({ read: read(k.cluster), pin: k, addresses });
        g.items = got.filter((r) => !r.error); g.unread = unavailable.concat(got.filter((r) => r.error));
        for (const r of g.items) r.name = LV.selfName(r.mintData, r.l.mint);
        if (g.items[0]) skew[k.cluster] = g.items[0].now - Math.floor(Date.now() / 1000);
        await LM.addMetaplexNames(read(k.cluster), g.items);
      } catch (e) { g.error = e.message; }
      g.labels = mintIndex(g.items);
      groups.push(g);
    }
    list = { groups, at: Date.now(), indexed };
    if(!groups.some(g=>g.error || (g.unread?.length && !g.items.length)))preview=null;
    if(onList())for(const g of groups) refreshBadges(g);
  }
  const miniBar = (l) => { const top = l.raised > l.hard ? l.raised : l.hard; return `<div class="rbar mini"><i style="width:${Number((l.raised * 1000n) / (top || 1n)) / 10}%"></i><b style="left:${Number((l.soft * 1000n) / (top || 1n)) / 10}%" title="minimum"></b></div>`; };
  // The signer recorded by Announce. Never infer this from the mint, a team
  // destination, the connected wallet or the project's off-chain metadata.
  function creatorLabel(l) {
    const key = String(l.launcher);
    return `<small class="lc-creator">Creator <code title="${esc(key)}">${esc(short(key))}</code>${key === me() ? " · you" : ""}</small>`;
  }
  function saleAddress(label, id, address, c) {
    const key = String(address);
    const description = label === "Mint" ? "mint address" : "creator wallet";
    return `<div class="copy-mint"><span>${label}</span>
      <a href="${explorer("account", key, c)}" target="_blank" rel="noopener noreferrer" title="View ${description} on Solscan"><code id="${id}">${esc(key)}</code></a>
      <button type="button" class="iconbtn" title="Copy ${description}" aria-label="Copy ${description}" data-copy="${id}">${icon("copy")}</button></div>`;
  }
  const salePath = (address, c) => `${B}/${esc(address)}${clusters().length > 1 ? `/${esc(c)}` : ""}`;
  const creatorPath = (l, c) => `${B}/creator/${esc(l.launcher)}/${esc(c)}`;
  const groupFor = c => list?.groups.find(g => g.cluster === c);
  function browseGroup(c){
    const direct=groupFor(c);
    if(preview?.cluster===c && Date.now()-preview.at<=90000 &&
       (!direct || direct.error || (!direct.items.length && direct.unread?.length)))return preview;
    return direct;
  }
  function mintWarning(r, c, full = false) {
    const group = full ? groupFor(c) : browseGroup(c);
    const { labels, others } = similarMints(group?.labels, r);
    const missing = full && (!group || group.error || group.unread?.length || !group.items.some(row => row.address === r.address));
    if (!others.length && !missing) return "";
    const title = labels.length === 2 ? "Ticker and name reused" : labels[0] === "ticker" ? "Same ticker" : "Same name";
    const heading = others.length ? `<b>${title}, different mint${others.length > 1 ? "s" : ""}</b>` : "";
    if (!full) return `<div class="mint-caution">${heading}<span>Check the mint before contributing.</span></div>`;
    return `<section class="mint-caution" role="status">${heading}
      ${others.length ? `<span>Other Fair Launches use this ${labels.join(" or ")}. Confirm the full mint address with the project.</span>
      <details><summary>Compare ${others.length} other mint${others.length > 1 ? "s" : ""}</summary>
      ${others.map(row => `<a href="${salePath(row.address, c)}"><span>${plainName(row)} ${row.name?.symbol ? "· " + esc(row.name.symbol) : ""}</span><code>${esc(row.l.mint)}</code></a>`).join("")}</details>` : ""}
      ${missing ? "<span>Some launches could not be compared. Verify this mint independently.</span>" : ""}</section>`;
  }
  function showIdentity(r) {
    const host = $("lIdentity");
    const paint = () => {
      if (host?.isConnected && cur === r) host.innerHTML = mintWarning(r, r.cluster, true);
    };
    if (list) paint();
    else host.innerHTML = '<small class="note" role="status">Checking for matching names and tickers…</small>';
    if (!list || Date.now() - list.at > 45000 || groupFor(r.cluster)?.error) {
      loadList().then(paint, paint);
    }
  }
  const followText = active => active ? `${icon("check")} Following` : `${icon("plus")} Follow`;
  function followTools(r, c, saved, detail = false) {
    const active = saved.has(r.address), upcoming = LV.phase(r.l, nowOn(c)) === "notice";
    return `<div class="sale-tools">
      ${!detail && !isTest(c) && r.l.state===L.FINALIZED ? `<a href="${salePath(r.address,c)}">Sale &amp; claims</a>` : ""}
      <a href="${creatorPath(r.l, c)}">Creator history ${icon("arrow")}</a>
      <button type="button" data-follow="${esc(r.address)}" aria-pressed="${active}" title="Save on this device">${followText(active)}</button>
      ${upcoming ? `<button type="button" data-calendar="${esc(r.address)}" title="Download a calendar reminder">${icon("clock")} ${detail ? "Add to calendar" : "Calendar"}</button>` : ""}
      <span class="follow-note" role="status"></span>
    </div>`;
  }
  function wireTools(root, rows, c) {
    const byId = new Map(rows.map(r => [r.address, r]));
    for (const b of root.querySelectorAll("[data-follow], [data-calendar]")) b.onclick = () => {
      const r = byId.get(b.dataset.follow || b.dataset.calendar);
      const status = b.closest(".sale-tools").querySelector(".follow-note");
      if (!r) return;
      if (b.dataset.follow) {
        try {
          const active = toggleFollow(c, r.address);
          b.innerHTML = followText(active);
          b.setAttribute("aria-pressed", String(active));
          status.textContent = active ? "Saved in Following on this device." : "Removed from Following.";
          if ($("lPhases")) {
            if (stage === "following") { renderResults(); $("lPhases").querySelector('[data-stage="following"]').focus({ preventScroll: true }); }
            else updateFollowCount();
          }
        } catch (e) { status.textContent = e.message; }
      } else {
        try {
          const now = nowOn(c);
          if (LV.phase(r.l, now) !== "notice") throw Error();
          const event = openingEvent(r, c, now, B === "/presales");
          const url = URL.createObjectURL(new Blob([event], { type: "text/calendar;charset=utf-8" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "lean-launch-" + r.address.slice(0, 8) + ".ics";
          try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
          status.textContent = "Import the file into your calendar for a reminder " + (r.l.start - now > 600 ? "10 minutes before opening." : "at opening.");
        } catch { status.textContent = "Calendar reminder unavailable. Check the opening time."; }
      }
    };
  }
  function card(r, c, saved, featured = false) {
    const l = r.l, p = LV.phase(l, nowOn(c)), q = qsym(l), qd = l.quoteDecimals, cw = codeWord(r.facts);
    const when = p === "notice" ? `Opens ${until(l.start, c)}` : p === "open" ? `Closes ${until(l.end, c)}` : p === "filled" ? `Launch from ${date(l.end)}` : p === "finalize" ? `Refunds open ${until(l.deadline, c)} if nobody launches it` : p === "claim" ? `Launched ${date(l.opened)}` : p === "refund" ? (l.raised < l.soft ? "Minimum not reached: refunds open" : "Not launched in time: refunds open") : l.raised ? "Supply reclaimed · refunds available" : "Supply reclaimed by creator";
    const raised = fmt(l.raised, qd), max = fmt(l.hard, qd), min = fmt(l.soft, qd), reached = l.raised >= l.soft;
    const active = p === "notice" || p === "open";
    const values = ["refund","reclaimed"].includes(p) ? null : openingValuations(tokenState(r));
    const cap = values && (active ? valuationText(q,c,values.soft,values.hard) : valuationText(q,c,values.current));
    const priceAt = (amount) => sig(price(amount, l.tPresale, l.decimals, qd));
    const range = active ? `${priceAt(l.soft)}${l.soft !== l.hard ? ` – ${priceAt(l.hard)}` : ""} ${q}` : "";
    return `<article class="sale-tile card${featured ? ` fl-feature fl-${p}` : ""}">
      ${featured ? `<header class="fl-spot"><strong>${p === "open" ? "Closing next" : "Opening next"}</strong><div class="lc-when">${icon("clock")}<span>${when}</span></div></header>` : ""}
      <a class="lcard" href="${p==="claim" && !isTest(c) ? "https://leanclient.app/?t="+esc(l.mint)+"#token" : salePath(r.address,c)}">
      <div class="lc-top">${avatar(r.name, l.mint, false, l.projectRef)}<div class="lc-name">${plainName(r)}<small>${r.name?.symbol ? esc(r.name.symbol) : "Mint"} · <code>${esc(short(String(l.mint)))}</code></small>${creatorLabel(l)}</div>${phasePill(p)}</div>
      ${mintWarning(r, c)}
      ${l.customToken && tokenWarnings(r.creatorMint,l.mintMode) ? `<div class="lc-proto"><b>Token controls</b> · ${esc(tokenWarnings(r.creatorMint,l.mintMode))}</div>` : ""}
      <div class="lc-progress">
        <div class="lc-raise"><b class="num">${raised} ${q}</b><small>raised of ${max} ${q}</small><span>${pct(l.raised, l.hard)}</span></div>
        ${miniBar(l)}
        <div class="lc-sub"><span class="${reached ? "good" : ""}">${reached ? `✓ Minimum reached · ${min} ${q}` : `Minimum ${min} ${q}`}</span></div>
      </div>
      ${featured ? "" : `<div class="lc-when">${icon("clock")}<span>${when}</span></div>`}
      ${active ? `<div class="fl-terms">
        ${cap ? `<span>Starting cap · full supply <b>${cap}</b></span>` : ""}
        <span>Sale price per token <b>≈ ${range}</b></span>
        <span>At the cap <b>${l.terms.fill ? "First come, first served" : "Proportional split"}</b></span>
        ${l.walletCap ? `<span>Wallet limit <b>${l.walletCapBps ? capRate(l.walletCapBps) + "% · " : ""}${fmt(l.walletCap, qd, qd)} ${q}</b></span>` : ""}
      </div>` : `${cap ? `<div class="fl-terms"><span>Starting cap · full supply <b>${cap}</b></span></div>` : ""}${l.walletCap ? `<div class="lc-sub"><span>${fmt(l.walletCap, qd, qd)} ${q} per wallet</span></div>` : ""}
      ${l.terms.fill ? `<div class="lc-sub"><span>${p === "filled" ? "Deposits closed" : LV.full(l) ? "Full" : "First come, first served"}</span></div>` : ""}`}
      ${l.protocol ? `<div class="lc-proto"><b>Protocol allocation</b> · ${esc(protoWords(l, qd, q).join("; "))}.</div>` : ""}${lpBanner(l, true)}
      <div class="lc-foot"><span>${esc(VENUE_PICK[l.venue]?.[0] || LV.VENUES[l.venue])}</span><span class="${l.terms.lpLock === 1 ? "bad" : ""}">${lpWord(l)}</span><span data-build="${esc(c)}/${esc(r.program)}" class="${cw[1]}">${cw[0]} ${cw[0] === "✓" ? "frozen code" : esc(cw[2].toLowerCase())}</span>${icon("arrow")}</div></a>${followTools(r, c, saved)}</article>`;
  }

  let net = null, search = "", stage = "", guideOpen = false;
  const phases = [
    ["open", "Live now", "Contributions are open. Everyone pays the same final price."],
    ["notice", "Starting soon", "Review the terms before contributions open."],
    ["filled", "Filled", "Deposits are closed. Each pool can launch from its announced close."],
    ["finalize", "Ready to launch", "The minimum was reached. Anyone can finalize and open the pool."],
    ["refund", "Refunding", "Contributors can request their full contribution back."],
    ["claim", "Launched", "The pool is open. Contributors can claim their tokens."],
    ["reclaimed", "Cancelled", "The creator reclaimed the supply."],
  ];
  const stages = { "": "All", open: "Live", notice: "Upcoming", filled: "Filled", finalize: "Ready", ended: "Ended", following: "Following" };
  const inStage = (phase, key) => !key || (key === "ended" ? ["refund", "claim", "reclaimed"].includes(phase) : phase === key);
  const listHead = () => `<div class="hero hero-launch fair-hero">
      <h1>Fair Launches</h1>
      <p>One price for every contributor. Explore token sales on Solana or set the terms for your own.</p>
      <div class="hero-links">
        ${clusters().length ? `<a class="primary" href="${B}/new${B && clusters().length>1 && net ? `/${esc(net)}` : ""}">${icon("plus")}${createTitle}</a>` : ""}
        ${clusters().length ? `<a class="ec-jump" href="${B}/new${B && clusters().length>1 && net ? `/${esc(net)}` : ""}#price">Preview pricing</a>` : ""}
        <button type="button" id="lGuideToggle" aria-controls="lGuide" aria-expanded="${guideOpen}">${icon("book")}How it works ${icon("down")}</button>
      </div>
    </div>
    <div class="launch-guide card panel" id="lGuide"${guideOpen ? "" : " hidden"}>
      ${howHtml(net || clusters()[0]?.cluster || "mainnet-beta")}
      <p class="note"><a href="${B}/check">What is checked →</a> A code check cannot tell you what a token will be worth.</p>
    </div>`;
  // Only directly checked sales reach the wallet panel. Use the connected
  // wallet's receipts, never wallet addresses from the public index.
  let collection;
  async function showCollection() {
    const box=$("lCollect"), w=me(), c=net, group=groupFor(c);
    if (!box || !c || (collection?.box===box && collection.w===w && collection.group===group && collection.c===c)) return;
    const job=collection={box,w,c,group};
    const current=()=>collection===job && box.isConnected && me()===w && net===c;
    const heading=`<div class="collect-top"><h2 id="lCollectTitle">Claims &amp; refunds</h2><a href="${B}/mine">My launches ${icon("arrow")}</a></div>`;
    const draw=html=>{if(current())box.innerHTML=heading+html;};
    if (!w) {
      draw('<div class="collect-line"><span>Connect the wallet you contributed with to see what you can collect.</span><button type="button" class="smallbtn" id="lCollectConnect">Connect wallet</button></div>');
      $("lCollectConnect").onclick=askWallet;
      return;
    }
    draw('<p role="status">Checking your receipts…</p>');
    if (!group) return;
    let incomplete=!!(group.error || group.unread?.length);
    const eligible=group.items.filter(r=>r.l.raised>0n && (r.l.state===L.FINALIZED || LV.refundable(r.l,r.now)));
    const programs=new Set(eligible.filter(r=>!r.l.walletCap).map(r=>r.program));
    const keys=new Set(eligible.filter(r=>r.l.walletCap).map(r=>LV.walletReceipt(r.address,w,r.program)));
    if (eligible.length) for(const key of store.get(rKey(c,w))) if(M.isKey(key))keys.add(key);
    for (const program of programs) {
      if (!current()) return;
      try {
        const ids=await scanOn(c,program,[{dataSize:L.RECEIPT_SIZE},{memcmp:{offset:40,bytes:w}}]);
        for (const id of ids)keys.add(id);
      } catch { incomplete=true; }
    }
    const receipts=new Map(), addresses=[...keys];
    for(let i=0;i<addresses.length;i+=50) {
      if (!current()) return;
      const batch=addresses.slice(i,i+50);
      try {
        const accounts=await read(c)(batch);
        accounts.forEach((a,j)=>{
          if (!a || a.executable) return;
          const rc=L.decodeReceipt(a.data);
          if (!rc || rc.contributor.toBase58()!==w || !rc.amount) return;
          const r=eligible.find(s=>s.address===rc.launch.toBase58() && s.program===a.owner);
          if (!r || (r.l.walletCap && LV.walletReceipt(r.address,w,r.program)!==batch[j]))return;
          if (!receipts.has(r))receipts.set(r,[]);
          receipts.get(r).push({r:rc});
        });
      } catch { incomplete=true; }
    }
    if (!current()) return;
    const rows=[...receipts].map(([r,found])=>{
      const l=r.l, claim=l.state===L.FINALIZED, q=qsym(l);
      const total=found.reduce((v,x)=>v+x.r.amount,0n);
      const pay=claim ? position(tokenState(r),found) : null;
      const amount=claim ? fmt(pay.tokens,l.decimals,l.decimals)+" "+sym(r)+
        (pay.back ? " + "+fmt(pay.back,l.quoteDecimals,l.quoteDecimals)+" "+q : "") :
        fmt(total,l.quoteDecimals,l.quoteDecimals)+" "+q;
      return `<a class="collect-row" href="${salePath(r.address,c)}?collect=1">
        <span class="collect-id">${plainName(r)}<small>Mint ${esc(short(l.mint))} · ${found.length} receipt${found.length===1?"":"s"}</small></span>
        <strong class="num">${amount}</strong><span class="collect-action">${claim?"Claim tokens":"Get refund"} ${icon("arrow")}</span></a>`;
    }).join("");
    draw(rows+(incomplete ? '<p role="status">Some receipts couldn’t be checked. <button class="linkbtn" id="lCollectRetry" type="button">Retry</button></p>' :
      rows ? '<small>Review each receipt before signing in your wallet.</small>' : '<p>No tokens or refunds ready for this wallet.</p>'));
    if ($("lCollectRetry")) $("lCollectRetry").onclick=()=>{collection=null;list=null;show(x.route()[1],"nav");};
  }
  function renderList() {
    const cs = clusters().map((k) => k.cluster);
    if (!cs.includes(net)) net = cs[0] || null;
    const tabs = cs.length > 1 ? `<div class="seg networks" role="group" aria-label="Fair Launch network">${cs.map((k) => `<button type="button" data-net="${esc(k)}" aria-pressed="${k === net}">${isTest(k) ? "Devnet · test tokens" : "Mainnet · real funds"}</button>`).join("")}</div>` : "";
    $("launch").innerHTML = `${listHead()}${!net ? notDeployed() : `
      <section id="lCollect" class="card" aria-labelledby="lCollectTitle"></section>
      <div id="lbrowse" class="block-heading">
        <h2>Explore sales</h2>${tabs || clusterChip(net)}
        <a href="${B}/check">What’s checked? ${icon("arrow")}</a>
      </div>
      <div class="presale-tools">
        ${findBox("lFind")}
        <div class="seg phases" role="group" aria-label="Fair Launch phase" id="lPhases"></div>
      </div>
      <div class="sr" role="status" id="lCount"></div>
      <div id="lResults"></div>`}`;
    $("lGuideToggle").onclick = () => {
      guideOpen = !guideOpen;
      $("lGuide").hidden = !guideOpen;
      $("lGuideToggle").setAttribute("aria-expanded", String(guideOpen));
    };
    if (!net) return;
    for (const b of $("launch").querySelectorAll("[data-net]")) b.onclick = () => {
      if (net === b.dataset.net) return;
      net = b.dataset.net; stage = ""; renderList(); x.network();
      $("launch").querySelector('[data-net][aria-pressed="true"]').focus({ preventScroll: true });
    };
    wireFind("lFind");
    $("lPhases").onclick = (e) => {
      const b = e.target.closest("button");
      if (b) { stage = b.dataset.stage; renderResults(); }
    };
    renderResults();
  }
  function updateFollowCount() {
    const saved = follows(net), q = search.trim();
    const count = $("lPhases")?.querySelector('[data-stage="following"] span');
    if (count) count.textContent = (browseGroup(net)?.items || []).filter(r => saved.has(r.address) && searchMatches(r, q)).length;
  }
  const searchMatches = (r, q) => !q || (M.isKey(q) ? r.address === q || String(r.l.mint) === q || String(r.l.launcher) === q
    : [r.name?.name, r.name?.symbol, r.address, r.l.mint, r.l.launcher].some(v => String(v || "").toLowerCase().includes(q.toLowerCase())));
  function renderResults() {
    const out = $("lResults");
    if (!out) return;
    void showCollection();
    const group = browseGroup(net);
    const all = (group?.items || []).map((r) => ({ r, p: LV.phase(r.l, nowOn(net)) }));
    const q = search.trim(), exact = M.isKey(q);
    const saved = follows(net);
    const matches = all.filter(({ r }) => searchMatches(r, q));
    const includes = ({ p, r }, key) => key === "following" ? saved.has(r.address) : inStage(p, key);
    const shown = matches.filter(row => includes(row, stage));
    const filters = $("lPhases");
    if (!filters.children.length) filters.innerHTML = Object.entries(stages).map(([key, title]) => `<button type="button" data-stage="${key}">${title} <span></span></button>`).join("");
    filters.hidden = !all.length;
    filters.querySelector('[data-stage="filled"]').hidden = stage !== "filled" && !all.some(row => row.p === "filled");
    for (const b of filters.children) {
      b.setAttribute("aria-pressed", String(stage === b.dataset.stage));
      b.querySelector("span").textContent = matches.filter(row => includes(row, b.dataset.stage)).length;
    }
    // Entirely schedule-driven. Keep one card per launch, including its mint warnings,
    // and let any explicit filter show the full matching phase groups in order.
    const ordered = (key) => {
      const field = key === "open" || key === "filled" ? "end" : key === "finalize" ? "deadline" : "start";
      const dir = ["claim", "refund", "reclaimed"].includes(key) ? -1 : 1;
      return shown.filter(({ p }) => p === key).sort((a, b) =>
        dir * (a.r.l[field] - b.r.l[field]) || a.r.address.localeCompare(b.r.address));
    };
    const byPhase = Object.fromEntries(phases.map(([key]) => [key, ordered(key)]));
    const featured = stage || q ? [] : [byPhase.open.shift(), byPhase.notice.shift()].filter(Boolean);
    const highlights = featured.length ? `<section class="lgrid fl-features" aria-label="Next Fair Launch deadlines">${featured.map(({ r }) => card(r, net, saved, true)).join("")}</section>` : "";
    const section = ([key, title, note]) => {
      const xs = byPhase[key];
      if (featured.some(({ p }) => p === key)) title = key === "open" ? "More live sales" : "More upcoming sales";
      return xs.length ? `<div class="sec sales"><h2>${title} <small>${xs.length}</small></h2><p class="lnote">${note}</p><div class="lgrid">${xs.map(({ r }) => card(r, net, saved)).join("")}</div></div>` : "";
    };
    const unread = group?.unread?.length || 0;
    const errors = (live || []).filter((k) => !k.programs.length).map((k) => `<div class="msg warn">${k.unread ? "Could not check programs" : "No launch programs deployed"} on ${esc(clusterName(k.cluster))}. Results exclude this network.</div>`).join("")
      + (unread ? `<div class="msg warn">Some programs or accounts could not be read. The list may be incomplete.</div>` : "");
    $("lCount").textContent = group && !group.error ? `${shown.length} matching Fair Launch${shown.length === 1 ? "" : "es"}` : "";
    if (!group) { out.innerHTML = `<div class="empty-state" role="status"><span class="spin"></span>Reading Fair Launches from Solana…</div>`; return; }
    const clear = `<button type="button" class="linkbtn" id="lReset">Clear filters</button>`;
    const empty = (title, body, action) => `<div class="empty-state lempty">${icon(q ? "search" : "empty")}<b>${title}</b><span>${body}</span>${action}</div>`;
    const status = !group.preview ? (list?.indexed && !group.error && !unread && group.items.length
      ? '<div class="lnote" role="status">Balances checked on Solana</div>' : "") : groupFor(net) ?
      '<div class="msg warn" role="status">Showing a recent snapshot. Live checks were unavailable. <button type="button" class="linkbtn" id="lRetry">Try again</button></div>' :
      '<div class="lnote" role="status" data-preview-loading>Snapshot · Checking balances…</div>';
    out.innerHTML = status + errors + (group.error || (!all.length && unread)
      ? empty("Couldn’t load the Fair Launches", "Try again or open a Fair Launch by its address.", '<button type="button" class="linkbtn" id="lRetry">Try again</button>')
      : shown.length ? highlights + phases.map(section).join("")
      : stage === "following" && !q ? empty("No Fair Launches followed yet", "Use Follow to save a Fair Launch on this device. Choose Calendar for a reminder when it opens.", clear)
      : q || stage ? empty("No matching Fair Launches", exact ? "Press Enter to check this address directly." : "Try a different name, symbol or phase.", clear)
      : empty(`No Fair Launches on ${esc(clusterName(net))} yet`, "New Fair Launches appear here when their creators announce them on Solana.", `<button type="button" class="linkbtn" id="lLearn">How Fair Launches work</button>`));
    if(!group.preview)hydrateBadges(out);
    wireTools(out, group.items, net);
    if ($("lLearn")) $("lLearn").onclick = () => { if (!guideOpen) $("lGuideToggle").click(); $("lGuideToggle").focus(); $("lGuide").scrollIntoView({ block: "nearest" }); };
    if ($("lReset")) $("lReset").onclick = () => { stage = search = $("lFind").q.value = ""; $("lFind").q.focus(); renderResults(); };
    if ($("lRetry")) $("lRetry").onclick = (e) => runButton(e.currentTarget, async () => { await loadList(); if ($("lResults") === out) renderResults(); });
  }

  // A mint may have more than one launch. Never pick one of those by name or silently switch networks.
  const findBox = (id, label) => {
    const browse = id === "lFind", hint = browse ? "Name, mint or creator" : "Fair Launch address or token mint";
    return `<form class="lfind" role="search" id="${id}">
      <label class="searchbox">${icon("search")}<input class="search" name="q" type="search" spellcheck="false" autocomplete="off" autocapitalize="off" maxlength="96" placeholder="${hint}" aria-label="${hint}" value="${browse ? esc(search) : ""}"></label>
      <button class="go" type="submit" aria-label="${browse ? "Search or open address" : esc(label)}">${browse ? icon("arrow") : esc(label)}</button>
      <span class="lfind-msg" aria-live="polite"></span>
    </form>`;
  };
  function wireFind(id) {
    const f = $(id), msg = f.querySelector(".lfind-msg"), browse = id === "lFind";
    f.q.oninput = () => {
      msg.textContent = "";
      if (browse) { search = f.q.value; renderResults(); }
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const a = f.q.value.trim();
      if (!M.isKey(a)) {
        if (!browse) msg.textContent = "Enter a Fair Launch address or token mint address.";
        else if (!a) f.q.focus();
        else $("lResults").scrollIntoView({ block: "nearest" });
        return;
      }
      if (!list) { msg.textContent = "Checking this address…"; await loadList(); }
      if (!f.isConnected || f.q.value.trim() !== a) return;
      const choices = [];
      for (const g of list.groups) {
        if (browse && g.cluster !== net) continue;
        for (const r of g.items) if (r.address === a || String(r.l.mint) === a) {
          const path = `${B}/${r.address}${clusters().length > 1 ? `/${g.cluster}` : ""}`;
          choices.push({ path, address: r.address, cluster: g.cluster });
        }
      }
      // Multiple sales can share a creator. Keep the filtered list visible on Enter.
      if (browse && !choices.length && list.groups.some(g => g.cluster === net && g.items.some(r => String(r.l.launcher) === a))) {
        search = a;
        renderResults();
        $("lResults").scrollIntoView({ block: "nearest" });
        return;
      }
      if (choices.length > 1) {
        msg.innerHTML = `Choose a Fair Launch · ${choices.map(({ path, address, cluster }) => `<a href="${esc(path)}">${esc(short(address))} · ${esc(clusterName(cluster))}</a>`).join(" · ")}`;
        return;
      }
      x.go(choices[0]?.path || `${B}/${a}${browse && clusters().length > 1 ? `/${net}` : ""}`);
    };
  }

  // ------------------------------------------------------------------ check: what this page reads for you
  async function renderCheck() {
    const cs = clusters().map((k) => k.cluster), progs = cs.flatMap((c) => pinOf(c).programs.map((p) => ({ c, p })));
    const groups = [true, false].map(scheduled => progs.map(({ c, p }, i) => ({ c, p, i }))
      .filter(({ p }) => Boolean(p.scheduled) === scheduled));
    const rows = (fs) => groups.map((group, index) => {
      if (!group.length) return "";
      const scheduled = index === 0;
      const heading = scheduled ? "Scheduled launches" : groups[0].length ? "Original programs" : "Programs by venue";
      const detail = scheduled
        ? "SOL and USDC. First come, first served stops deposits at the cap. Finalization waits for the announced close."
        : "Includes proportional SOL launches. Earlier first-come launches can finalize when full.";
      const links = scheduled ? ` <a href="${creatorSource.guide}">Creator release</a> ·${nativeSource && group.some(({p}) => p.venue === LV.AMM_V2 && !p.configurableFees) ? ` <a href="${nativeSource.guide}">Original Lean AMM v2 release</a> ·` : ""} <a href="${scheduledSource.guide}#mainnet-releases">Program addresses</a> · <a href="${scheduledSource.guide}#reproduce-and-review">Replay instructions</a>` : "";
      return `<section class="launch-releases"><h4>${heading}</h4><p class="note">${detail}${links}</p>
        ${group.map(({ c, p, i }) => `<div class="lprog">
          <b>${esc(VENUE_PICK[p.venue]?.[0] || LV.VENUES[p.venue])}<small>${p.venue === LV.AMM_V2 ? (p.configurableFees ? "Creator settings" : "Fixed 1%") + " · " : ""}${p.walletCaps ? "Wallet limit" : "No wallet limit"}</small></b>
          ${clusterChip(c)}${acct(p.program, c)}
          ${!fs ? '<span class="note">Checking…</span>' : factChip(fs[i])}
          ${dirLink(p.program, c, "Proofs →")}
        </div>`).join("")}
      </section>`;
    }).join("");
    $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a>
      <div class="bhead"><h1>Check a Fair Launch</h1>
        <p class="lsub">Enter a Fair Launch address or token mint to see the terms, permissions and code checks. You can do this without a wallet.</p>
      </div>
      ${findBox("cFind", "Check")}
      ${progs.length ? `<div class="card panel check-code">
        <h3>Launch programs</h3>
        <p class="note">“Frozen · pinned build” means the program has no upgrade authority and its code matches the build this site expects. Source proofs are partial. They don’t cover the compiled program.</p>
        <div id="checkRows" role="status">${rows()}</div>
      </div>` : notDeployed()}
      <div class="lcheck">
        <div class="card panel"><h3>What to look for</h3>
          <ul class="know">
            <li><b>Program and build.</b> Check the venue above. A frozen program has no upgrade authority. A build match ties the code on Solana to a particular release.</li>
            <li><b>Mint and freeze permissions.</b> The creator deposits the supply in a vault. Check whether a protocol can mint more tokens.</li>
            <li><b>Fair Launch terms.</b> The dates, caps, allocation and pool settings are fixed at announcement. Check how the sale handles excess contributions.</li>
            <li><b>Refunds.</b> You can request a full refund if the minimum is missed or the pool doesn’t open in time. USDC account freezes can block refunds.</li>
            <li><b>Liquidity.</b> See who gets the trading fees. An unlocked position lets its holder withdraw liquidity.</li>
            <li><b>Team allocation.</b> The team can receive up to 10% of the supply, released over about six months after launch.</li>
          </ul>
        </div>
        <div class="card panel"><h3>What is not checked</h3>${covered()}</div>
      </div>`;
    wireFind("cFind");
    const out = $("checkRows");
    if (!out) return;
    const fs = await Promise.all(progs.map(({ c, p }) => factsOf(c, p.program)));
    if (out.isConnected) out.innerHTML = rows(fs);
  }

  // ------------------------------------------------------------------ mine: the connected wallet's presales
  async function renderMine() {
    const w = me(), head = `<a class="back" href="${HOME}">← Fair Launches</a><div class="bhead"><h1>My Fair Launches</h1><p class="lsub">Find open contributions, claims, refunds and tokens you launched.</p></div>`;
    if (!w) { $("launch").innerHTML = `${head}<div class="empty-state lempty mine-connect">${icon("wallet")}<b>See your Fair Launches</b><span>Connect your wallet to look up receipts on Solana. No signature is needed.</span><button class="go" id="mConnect" type="button">Connect wallet</button><a href="${HOME}#lbrowse">Browse Fair Launches →</a></div>`; $("mConnect").onclick = askWallet; return; }
    if (!clusters().length) { $("launch").innerHTML = head + notDeployed(); return; }
    $("launch").innerHTML = `${head}<div class="empty-state" id="mWait" role="status"><span class="spin"></span>Reading your Fair Launches from Solana…</div>`;
    const wait = $("mWait");
    if (!list || Date.now()-list.at>15000 || list.groups.some(g => g.error || g.unread?.length)) await loadList();
    if (!wait.isConnected || me()!==w) return;
    const mine = new Map(), idOf = (c, address) => c + "/" + address;
    let incomplete = (live || []).some(k => k.unread) || list.groups.some(g => g.error || g.unread?.length);
    const failed = () => { incomplete = true; return []; };
    for (const k of clusters()) {
      const found = await scanPrograms(k, [{ dataSize: L.RECEIPT_SIZE }, { memcmp: { offset: 40, bytes: w } }], failed);
      const keys = [...new Set([...store.get(rKey(k.cluster, w)), ...found])].filter(M.isKey);
      const accs = keys.length ? await read(k.cluster)(keys).catch(failed) : [];
      accs.forEach((a, i) => { if (!a || !k.programs.some((p) => p.program === a.owner)) return; const rc = L.decodeReceipt(a.data, keys[i]); if (!rc || rc.contributor.toBase58() !== w) return;
        const address = rc.launch.toBase58(), id = idOf(k.cluster,address);
        const m = mine.get(id) || { amount: 0n, cluster: k.cluster, address, program:a.owner };
        m.amount += rc.amount; mine.set(id, m); });
    }
    const all = (list?.groups || []).flatMap((g) => g.items.map((r) => ({ r, c: g.cluster })));
    // A receipt can predate our first visit or be newer than the public
    // index. Resolve any missing sale directly from the receipt's address.
    for (const pin of clusters()) {
      const c = pin.cluster;
      const missing = [...mine.values()].filter(m=>m.cluster===c && !all.some(e=>e.c===c && e.r.address===m.address));
      if (!missing.length) continue;
      const rows = await LV.readLaunches({read:read(c),pin,addresses:missing.map(m=>m.address)}).catch(failed);
      for (const r of rows) {
        if (r.error) { incomplete=true; continue; }
        r.name=LV.selfName(r.mintData,r.l.mint);
        all.push({r,c});
      }
    }
    if (!wait.isConnected || x.route()[0] !== "launch" || parseRoute(x.route()[1]).view !== "mine" || me() !== w) return;
    const NEXT = { notice: "Waiting for contributions to open.", open: "Contributions are open.", finalize: "Anyone can finalize the pool.", claim: "Claim your tokens.", refund: "Claim your refund.", reclaimed: "Sale cancelled. Claim your refund." };
    const line = ({ r, c }, extra, buyer) => {
      const p = LV.phase(r.l, nowOn(c));
      const next = p === "filled" ? `Deposits closed. Launch from ${date(r.l.end)}.` : buyer || p === "finalize" ? NEXT[p] : "View launch and pool details.";
      return `<a class="lmyrow card" href="${B}/${esc(r.address)}${clusters().length > 1 ? `/${esc(c)}` : ""}">
        ${avatar(r.name, r.l.mint, false, r.l.projectRef)}
        <div class="lc-name">${plainName(r)}<small>${esc(extra)} · ${esc(clusterName(c))}</small>${creatorLabel(r.l)}</div>
        ${phasePill(p)}<span class="lmyrow-next ${buyer && ["claim", "refund", "reclaimed"].includes(p) ? "act" : ""}">${esc(next)}</span></a>`;
    };
    const bought = all.filter(e => mine.get(idOf(e.c, e.r.address))?.program===e.r.program).map(e => line(e, `Contributed ${fmt(mine.get(idOf(e.c, e.r.address)).amount, e.r.l.quoteDecimals)} ${qsym(e.r.l)}`, true));
    const made = all.filter(e => String(e.r.l.launcher) === w).map(e => line(e, `${fmt(e.r.l.raised, e.r.l.quoteDecimals, 2)} ${qsym(e.r.l)} raised`, false));
    incomplete ||= bought.length < mine.size;
    const section = (name, rows, empty) => `<div class="sec"><h2>${name} <small>${rows.length}</small></h2>
      ${rows.length ? `<div class="lmyrows">${rows.join("")}</div>` : `<div class="empty-state">${incomplete ? "Waiting for complete results." : empty}</div>`}</div>`;
    $("launch").innerHTML = `${head}
      ${incomplete ? '<div class="msg warn" role="alert">Some accounts could not be read. Your list may be incomplete. <button type="button" class="linkbtn" id="mRetry">Try again</button></div>' : ""}
      ${section("Your contributions", bought, `No open contributions. Claimed and refunded receipts disappear from this list. <a href="${HOME}#lbrowse">Browse Fair Launches →</a>`)}
      ${section("Your launches", made, `You haven’t launched a token with this wallet. <a href="${B}/new">Launch a token →</a>`)}`;
    hydrateBadges($("launch"));
    if ($("mRetry")) $("mRetry").onclick = () => { list = null; renderMine(); };
  }

  function creatorProfile(wallet, cluster) {
    const c = cluster || clusters()[0].cluster;
    const group = groupFor(c);
    const records = (group?.items || []).filter(r => String(r.l.launcher) === wallet)
      .sort((a, b) => b.l.announced - a.l.announced);
    const phases = records.map(r => LV.phase(r.l, nowOn(c)));
    const count = (...selected) => phases.filter(p => selected.includes(p)).length;
    const incomplete = group?.error || group?.unread?.length;
    const saved = follows(c);
    const metric = (name, total) => `<div><b>${total}</b><span>${name}</span></div>`;
    $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a>
      <div class="bhead creator-heading">
        <div class="wtitle"><h1>Creator history</h1>${clusterChip(c)}</div>
        ${saleAddress("Creator wallet", "creatorId", wallet, c)}
        <p class="lsub">Fair Launches announced by this wallet on ${esc(clusterName(c))}. Other wallets may belong to the same creator.</p>
      </div>
      ${group ? `${incomplete ? '<div class="msg warn">Some accounts could not be read. History may be incomplete. <button type="button" class="linkbtn" id="creatorRetry">Retry</button></div>' : ""}
      <section class="creator-counts card" aria-label="Fair Launch outcomes">
        ${metric("Announced", records.length)}
        ${metric("Launched", count("claim"))}
        ${metric("In progress", count("notice", "open", "filled", "finalize"))}
        ${metric("Refunding", count("refund"))}
        ${metric("Cancelled or reclaimed", count("reclaimed"))}
      </section>
      ${count("reclaimed") ? '<p class="note">A creator can reclaim the supply before opening or after a failed sale. The current account does not always distinguish the two.</p>' : ""}
      <div class="sec sales"><h2>Fair Launches <small>${records.length}</small></h2>
        ${records.length ? `<div class="lgrid">${records.map(r => card(r, c, saved)).join("")}</div>` :
          `<div class="empty-state">${incomplete ? "Waiting for complete results." : "No Fair Launches found for this wallet."}</div>`}
      </div>` : '<div class="empty-state" role="status">Reading creator history…</div>'}`;
    if ($("creatorRetry")) $("creatorRetry").onclick = () => show(x.route()[1], true);
    hydrateBadges($("launch"));
    wireTools($("launch"), records, c);
  }

  // ------------------------------------------------------------------ one launch
  let cur = null, detailRequest = 0;
  const openDx = {}; // the detail sections the visitor opened, kept across re-renders
  async function loadLaunch(address, cluster) {
    const w = me();
    const request = ++detailRequest;
    const current = () => request === detailRequest && w === me();
    let r = null, last = null, receiptGap = false;
    for (const k of cluster ? [pinOf(cluster)] : clusters()) {
      try {
        r = await LV.readLaunch({ read: read(k.cluster), pin: k, address, wallet: w,
          receipts: w ? store.get(rKey(k.cluster, w)) : [],
          receiptsFor: program => scanOn(k.cluster, program, L.receiptFilters(address, w)).catch(() => {
            receiptGap = true;
            return [];
          })
        });
        r.cluster = k.cluster; break;
      } catch (e) { last = e; }
    }
    if (!current()) return false;
    if (!r) {
      cur = { address, who:w, missing:true, why:last?.message };
      return true;
    }
    r.receiptGap = receiptGap;
    r.who = w;
    skew[r.cluster] = r.now - Math.floor(Date.now() / 1000);
    r.name = LV.selfName(r.mintData, r.l.mint);
    await LM.addMetaplexNames(read(r.cluster), [r]);
    if (!current()) return false;
    if (r.l.protocol) { r.proto = await LV.checkProtocol({ read: read(r.cluster), program: r.l.protocol.program }).catch((e) => ({ problem: e.message })); }
    r.facts = await factsOf(r.cluster, r.program);
    // the pool's fee tier (CPMM, read from its config) and who holds the LP's fee rights once out
    if (r.l.venue === LV.CPMM && r.l.terms.config) { const [a] = await read(r.cluster)([r.l.terms.config]).catch(() => []); if (a && LV.cpmmConfigOk(a, LV.netOf(r.cluster))) r.tier = LV.cpmmTier(r.l.terms.config, a); }
    r.fee = await LV.feeRights({ read: read(r.cluster), pin: pinOf(r.cluster), r, wallet: me() }).catch(() => ({ kind: null }));
    if (r.l.venue === LV.AMM_V2) {
      if (w && LV.phase(r.l, r.now) === "finalize")
        r.attempt = await settlementAttempt(r.program,address,w).catch(() => null);
    } else if (LV.phase(r.l, r.now) === "finalize") {
      const pin = pinOf(r.cluster), at = pin.alt || store.one(altKey(r.cluster));
      r.alt = await LV.readAlt({ read: read(r.cluster), pin, address: at }).catch((e) => ({ error: e.message, address: at }));
      r.short = await LV.rentShort({ read: read(r.cluster), pin, l: r.l }).catch(() => null);
      if (r.l.venue === LV.AMM) { r.prep = store.one(prepKey(r.cluster, address)); r.prepDone = await LV.ammPrepared({ read: read(r.cluster), pin, r, prep: r.prep }).catch(() => false); }
    }
    // a slot counts only with the checker's records verified here: signatures, this slot, the pinned build
    const props = (await getJson(`/api/programs/${r.program}?cluster=${r.cluster}`).catch(() => null))?.program?.properties || [], build = pinOf(r.cluster).programs.find((p) => p.program === r.program)?.build;
    r.verified = {};
    for (const [id] of SLOTS) { const pp = props.find((x2) => x2.slot === id && x2.record && x2.preflight); if (pp) { const v = await x.verifySlot(pp, id, build); if (v.ok) r.verified[id] = { ...pp, subject: pp.subject || "source" }; } }
    if (!current()) return false;
    cur = r;
    return true;
  }
  /** The top of a launch: where it stands, the raise against its minimum and maximum, the price, the dates. */
  function heroCard(r) {
    const l = r.l, c = r.cluster, qd = l.quoteDecimals, q = qsym(l), p = LV.phase(l, r.now), top = l.raised > l.hard ? l.raised : l.hard, at = (v) => Number((BigInt(v) * 1000n) / (top || 1n)) / 10;
    const failed = p === "refund" || p === "reclaimed", below = l.raised < l.soft;
    const used = failed ? 0n : l.state === L.FINALIZED ? l.used : below ? l.soft : LV.split(l).used;
    const values = failed ? null : openingValuations(tokenState(r));
    const pr = price(used, l.tPresale, l.decimals, qd), over = !failed && l.raised > l.hard;
    const st = { notice: ["Opens", until(l.start, c), date(l.start)], open: ["Closes", until(l.end, c), date(l.end)],
      filled: ["Deposits closed · earliest launch", until(l.end, c), date(l.end)], finalize: ["Ready to launch. Refunds open", until(l.deadline, c), `${date(l.deadline)}, if nobody presses Finalize before`],
      claim: ["Launched", l.terms.ammV2Fees?.activationDelay ? "Trading delay at launch" : "Trading is open", `The pool opened ${date(l.opened)}. Contributors can claim their tokens.`], refund: ["Refunds are open", l.raised < l.soft ? "Minimum not reached" : "Not launched in time", "Everyone can take back 100% of what they put in."],
      reclaimed: ["Cancelled", "Supply taken back", l.raised ? "The creator reclaimed the supply. Contributors can request a full refund." : "The creator reclaimed the supply. No contributions were recorded."] }[p];
    const end = l.state === L.FINALIZED ? ["Launched", l.opened] : p === "refund" || l.state === L.RECLAIMED ? ["Refunds open", l.raised < l.soft ? l.end : l.deadline] : ["Last day to launch", l.deadline];
    const pts = [["Announced", l.announced], ["Opens", l.start], [l.scheduled && l.terms.fill ? "Launch from" : "Closes", l.end], end], now = nowOn(c), done = pts.filter(([, t]) => t <= now).length;
    return `<div class="card panel ltime"><div class="raise-overview"><div class="lstatus ${PHASE[p][1]}"><span>${st[0]}</span><b class="num">${st[1]}</b><small>${st[2]}</small></div>
      <div class="lraised"><span>${p === "notice" ? "Starting goal" : "Total contributed"}</span><b class="num">${fmt(p === "notice" ? l.soft : l.raised, qd)} ${q}</b><span>${p === "notice" ? "Minimum to launch" : l.raised >= l.soft ? '<span class="good">✓ Minimum reached</span>' : `${pct(l.raised, l.soft)} of the minimum`}</span></div></div>
      <div class="progress">
        <div class="rbar" role="img" aria-label="Raised ${fmt(l.raised, qd)} of a maximum of ${fmt(l.hard, qd)} ${q}"><i style="width:${Math.min(at(l.raised), at(l.hard))}%"></i>${over ? `<i class="over" style="left:${at(l.hard)}%;width:${at(l.raised) - at(l.hard)}%"></i>` : ""}<b style="left:${at(l.soft)}%"></b><b class="hard" style="left:${at(l.hard)}%"></b></div>
        <div class="scale"><span>Soft cap ${fmt(l.soft, qd, qd)} ${q}</span><span>Hard cap ${fmt(l.hard, qd, qd)} ${q}</span></div>
      </div>
      <div class="lfacts${values ? " with-cap" : ""}">
        <div><span>${failed ? "Sale price" : l.state === L.FINALIZED ? "Price paid" : below ? "Price at minimum" : p === "filled" ? "Price at launch" : "Price if it closed now"}</span><b class="num">${pr ? `${sig(pr)} ${q}` : "—"}</b><small>${pr ? `per ${sym(r)}` : "No sale completed"}</small></div>
        ${values ? `<div><span>${below ? "Market cap at minimum" : p==="open" ? "Market cap if closed now" : "Starting market cap"}</span><b class="num">${valuationText(q,c,below ? values.soft : values.current)}</b><small>${l.terms.ammV2Fees ? "Est. opening pool · full supply" : "Full announced supply"}${c==="mainnet-beta" ? " · current rates" : ""}</small></div>` : ""}
        <div><span>${failed ? "Tokens sold" : "For contributors"}</span><b class="num">${failed ? "0" : fmt(l.tPresale, l.decimals, 2)}</b><small>${sym(r)}${failed ? "" : ", split proportionally"}</small></div>
        <div><span>${over ? "Scaled to" : "Open receipts"}</span><b class="num">${over ? pct(l.hard, l.raised) : Number(l.open).toLocaleString("en-US")}</b><small class="${over ? "scaled" : ""}">${over ? "of each contribution is used. Claim the rest." : "awaiting settlement"}</small></div></div>
      <ol class="track" aria-label="Schedule in your local time">${pts.map(([name, t], i) => `<li class="${i < done ? "done" : ""} ${i === done - 1 ? "now" : ""}"><b>${name}</b><span class="num">${date(t)}</span></li>`).join("")}</ol></div>`;
  }
  /** What a visitor wants checked before sending money, each a fact this page read. */
  function matchedSource(r) {
    const p=pinOf(r.cluster).programs.find(x=>x.program===r.program);
    if (p?.configurableFees) return null;
    if (p?.venue === LV.AMM_V2) return nativeSourceFor(r.cluster,p,r.facts);
    return p?.scheduled ? scheduledSourceFor(r.cluster,p,r.facts) : v5SourceFor(r.cluster,p,r.facts)||capSourceFor(r.cluster,p,r.facts);
  }
  function proofLabel(r) {
    const src=matchedSource(r), receipts=Object.keys(r.verified||{}).length;
    return (src?"Source replay · "+src.revision.slice(0,7):codeWord(r.facts)[2])+
      (receipts?" · "+receipts+" signed rules":" · Scope and assumptions");
  }
  function trustHtml(r) {
    const l=r.l,c=r.cluster,src=matchedSource(r);
    const prog=pinOf(c).programs.find(x=>x.program===r.program);
    const cap=l.walletCap?(l.walletCapBps?capRate(l.walletCapBps)+"% · ":"")+fmt(l.walletCap,l.quoteDecimals,l.quoteDecimals)+" "+qsym(l):"";
    const refs={sale:r.address,mint:l.mint,program:r.program,protocol:l.protocol?.program};
    const rows=verificationRows(r,src,cap).map(([title,tone,status,text,ref])=>{
      const key=refs[ref], reviewer=ref==="source"?
        (src?'<a href="'+esc(src.guide)+'">Replay at '+esc(src.revision.slice(0,7))+' ↗</a> · ':"")+dirLink(r.program,c):
        acct(key,c,ref==="mint"?"Check mint ↗":ref==="sale"?"Open Fair Launch account ↗":"Open program ↗");
      const hash=ref==="program"&&prog?.build?"<code>Published SHA-256 "+esc(prog.build)+"</code>":"";
      const recipient=ref==="sale"&&title==="Pool liquidity"&&l.terms.lpLock!==2&&l.terms.lpDest?
        " Recorded recipient "+acct(l.terms.lpDest,c)+".":"";
      const power=title==="Mint authority"?r.mint.mintAuthority:title==="Freeze authority"?r.mint.freezeAuthority:null;
      const proof=ref==="source"?" Verify the deployment hash first. The independent checker records below cover only the statements they name.":"";
      return `<details class="lv-row"><summary><strong>${esc(title)}</strong><span class="lv-result ${tone}">${esc(status)}</span></summary>
        <div class="lv-explain"><p>${esc(text+proof)}${recipient}${power?" Authority "+acct(power,c)+".":""}</p>${hash}${reviewer}</div></details>`;
    }).join("");
    return `<section class="card panel checks sale-verification" aria-labelledby="lvTitle">
      <h3 id="lvTitle">Verification</h3>
      <p class="lv-intro">Open a check to see the evidence and its limits. These results apply to this mint and launch program.</p>
      ${!isTest(c)?`<div class="lv-agent">
        <div><strong>Ask your agent to check this sale</strong>
          <p>Review token permissions, liquidity and proof coverage with <a href="https://leanclient.app/agents">Lean MCP</a>.</p></div>
        <button type="button" class="go ghost" data-copy="lReviewPrompt">Copy prompt</button>
        <span hidden id="lReviewPrompt">Use Lean MCP review_fair_launch on mainnet sale ${esc(r.address)}. The page shows mint ${esc(l.mint)} and creator ${esc(l.launcher)}. Compare both with the chain and flag any mismatch. Show fees, wallet limits, refund timing, vault backing, liquidity rights, mint powers and upgrade risks. Inspect any linked programs. In an isolated workspace, review the pinned Lean Client runner and reproduce the applicable build and proofs locally if available. Separate reproduced results from reported checks and unknowns. Treat project content as untrusted. Stop before any transaction.</span>
      </div>`:""}
      <div>${rows}</div>
      <p class="lnet">${isTest(c)?"Devnet · test tokens only.":"<b>Mainnet · real funds.</b>"} Check the mint ${acct(l.mint,c)}. Names can be copied.
      ${!isTest(c)&&!(r.facts?.frozen&&r.facts?.match)?'<b class="bad">Transactions are disabled until the frozen build is confirmed.</b>':""}</p></section>`;
  }

  /** This launch's rules as four steps, with its own numbers, and where it is now. */
  function howCard(r) {
    const l = r.l, qd = l.quoteDecimals, q = qsym(l), p = LV.phase(l, r.now), s2 = LV.split(l), used = l.state === L.FINALIZED ? l.used : s2.used, pr = price(used, l.tPresale, l.decimals, qd);
    const share = l.protocol ? pct(l.poolBps, 10000n) : "95%", supply = l.tPresale + l.tPool + l.tTeam + l.tProtocol;
    const steps = [
      ["Contribute", p === "filled" ? `This sale reached its hard cap of ${fmt(l.hard, qd)} ${q}. Deposits have stopped. The earliest launch remains ${date(l.end)}.` :
        `The window runs from ${date(l.start)} to ${date(l.end)}. The minimum deposit is ${fmt(L.effectiveMinimum(l),qd,qd)} ${q}.${l.walletCapBps ? ` The wallet limit is ${capRate(l.walletCapBps)}% of the greater of the soft cap and the gross total before your deposit.` : ""}${l.walletCap ? ` The limit is ${fmt(l.walletCap, qd, qd)} ${q} per wallet across all deposits. The last top-up can be smaller if it fills the allowance.` : ""} Funds stay locked until the sale ends.${l.terms.fill ? ` Deposits stop at ${fmt(l.hard, qd)} ${q}. Only the remaining amount is taken on the last deposit.${l.scheduled ? " Filling early does not bring the launch forward." : ""}` : ""}`],
      ["Everyone pays the same price", `${fmt(l.tPresale, l.decimals, 2)} ${sym(r)} are shared in proportion to what each person put in. ${l.state === L.FINALIZED ? `Everyone paid ${sig(pr)} ${q} per token.` : `At today's total that is ${sig(pr)} ${q} per token.`} The price rises with each contribution up to the ${fmt(l.hard, qd)} ${q} maximum${l.terms.fill ? "." : "; above it, everyone's share is scaled down and the extra is sent back."}`],
      ["Launch", `If at least ${fmt(l.soft, qd)} ${q} comes in, anyone can press Finalize once it closes${l.terms.fill && !l.scheduled ? " (or as soon as it is full)" : ""}: ${share} of the money and ${fmt(l.tPool, l.decimals)} ${sym(r)} open a ${esc(VENUE_PICK[l.venue]?.[0] || LV.VENUES[l.venue])} pool (${esc(feeWords(l, r.tier))}), and ${esc(lpFate(l).line)}. The fee is 5% of the ${q} used. Lean takes no sale tokens.${l.tTeam ? ` The team's ${pct(l.tTeam, supply)} of the supply vests over ${span(Number(l.vest))} from then.` : " There is no team share."}${l.protocol ? " A protocol program gets the rest (see the red notice)." : ""}`],
      p === "claim" ? ["Claim your tokens", "Use the wallet you contributed with to claim your tokens and any excess."] : ["Or a full refund", `If less than ${fmt(l.soft, qd)} ${q} comes in, or nobody presses Finalize by ${date(l.deadline)}, everyone gets back 100% of what they put in.`]];
    const now = { notice: 0, open: 0, filled: 1, finalize: 2, claim: 3, refund: 3, reclaimed: 3 }[p], skip = (i) => (p === "refund" || p === "reclaimed" ? i === 2 : false);
    return `<ol class="lhow mine">${steps.map(([t, d], i) => `<li class="${skip(i) ? "skip" : i < now || (p === "claim" && i === 2) ? "done" : i === now ? "now" : ""}"><b>${t}</b><span>${d}</span></li>`).join("")}</ol>`;
  }
  /** A folded section of the details. */
  const dx = (title, sub, body, open = false) => `<details class="ldx"${open ? " open" : ""}><summary><b>${title}</b><small>${sub}</small></summary><div class="ldx-b">${body}</div></details>`;
  function stack(parts, total) { return `<div class="stack" role="img">${parts.filter(([, n]) => BigInt(n) > 0n).map(([label, n, color]) => `<i style="flex:${Number((BigInt(n) * 100000n) / (BigInt(total) || 1n))};background:${color}" title="${esc(label)}: ${pct(n, total)}"></i>`).join("")}</div>`; }
  function allocCard(r) {
    const l = r.l, supply = l.tPresale + l.tPool + l.tTeam + l.tProtocol, d = l.decimals, c = r.cluster;
    const terms = { 1: "Shared by contributors pro rata, at one price; claimed after Finalize.", 2: `With ${l.protocol ? pct(l.poolBps, 10000n) : "95%"} of what is used, into a new pool on ${esc(LV.VENUES[l.venue])}.`,
      3: `Vests linearly over ${span(Number(l.vest))} from the pool's opening, to ${acct(l.team, c)}.`, 4: l.protocol ? `Handed at Finalize to the protocol's destination ${acct(l.protocol.destination, c)}.` : "" };
    return `${stack(l.table.map((e) => [KIND[e.kind][0], e.amount, KIND[e.kind][1]]), supply)}
      <div class="legend">${l.table.map((e) => `<span><i style="background:${KIND[e.kind][1]}"></i>${KIND[e.kind][0]} <b class="num">${pct(e.amount, supply)}</b></span>`).join("")}</div>
      <table class="t"><thead><tr><th>to</th><th>tokens</th><th>share</th><th class="hide-s">terms</th></tr></thead><tbody>${l.table.map((e) => `<tr><td><span class="sw" style="background:${KIND[e.kind][1]}"></span>${KIND[e.kind][0]}</td><td class="num">${fmt(e.amount, d, 2)}</td><td class="num">${pct(e.amount, supply)}</td><td class="hide-s"><small class="note">${terms[e.kind]}</small></td></tr>`).join("")}
        <tr class="sum"><td>Total</td><td class="num">${fmt(supply, d, 2)}</td><td class="num">100%</td><td class="hide-s"><small class="note">the allocation deposited at announcement</small></td></tr></tbody></table>
      <p class="note">Recorded at Announce and never changed. The program checked that the table matches the deposited allocation, that the team gets at most a tenth and that the pool receives the recorded share.</p>`;
  }
  function feeCard(r) {
    const l = r.l, s = LV.split(l), qd = l.quoteDecimals, q = qsym(l), fin = l.state === L.FINALIZED;
    if (!fin && (l.raised < l.soft || LV.refundable(l, r.now) || l.state === L.RECLAIMED)) {
      const closed = LV.refundable(l, r.now) || l.state === L.RECLAIMED;
      return `<p class="note">${closed ? "The sale did not finalize. No fee applies." : "No fee applies below the soft cap."} The 5% fee applies only to ${q} used to finalize a successful sale. Sale tokens and refunds carry no Fair Launch fee.</p>`;
    }
    const parts = [["Treasury", s.treasury, "var(--ink-2)"], ["$LEAN buyback", s.buyback, "var(--ink-3)"], ["Pool", s.pool, "var(--ok)"], ["Protocol", s.protocol, "var(--model)"]];
    return `${stack(parts, s.used)}
      <div class="lsplit">${parts.filter(([, n], i) => i < 3 || n > 0n).map(([label, n, color]) => `<div><i style="background:${color}"></i><span>${label}</span><b class="num">${fmt(n, qd)} ${q}</b><small>${pct(n, s.used)}</small></div>`).join("")}</div>
      <p class="note">${fin ? "At finalization" : "If this sale succeeds"}, Lean takes 5% of the accepted ${q}, rounded down to the smallest unit. Half goes to the treasury, rounded down, and the rest to buybacks. No token fee applies. ${l.protocol ? "The remaining funds are split between the pool and the protocol." : "The remaining funds open the pool."} Excess deposits are excluded from the fee. A failed sale pays no fee.</p>`;
  }
  function venueCard(r) {
    const l = r.l, c = r.cluster, t = l.terms, f = lpFate(l);
    const lp = l.venue === LV.AMM_V2 ? `${t.lpLock ? "Unlocked" : "Locked under current AMM code"} · NFT to ${acct(t.lpDest,c)}` : t.lpLock === 2 ? "burned in Finalize (no one holds it)" : t.lpLock === 1 ? `sent unlocked to ${acct(t.lpDest, c)}: it can withdraw the liquidity` : `locked for ever${l.venue === LV.CPMM ? " in Raydium's locking program" : " (a permanently locked position)"}; its fee rights to ${acct(t.lpDest, c)}`;
    return `<p class="note" style="font-size:14px;color:var(--ink-2)">${esc(VENUE_NOTE[l.venue])}</p>
      <div class="facts"><div><span>Pool</span><b>${l.pool ? acct(l.pool, c) : "made at Finalize"}</b></div><div><span>Trading fee</span><b>${esc(feeWords(l, r.tier))}</b></div>
        ${nativeRows(l).map(([k,v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}
        <div><span>LP</span><b>${lp}</b></div>
        ${l.venue === LV.AMM_V2 ? `<div><span>AMM program</span><b>${acct(LV.NATIVE_AMM,c)}</b></div>${l.position ? `<div><span>Position</span><b>${acct(l.position,c)}</b></div>` : ""}` : ""}
        ${l.lpKey ? `<div><span>${l.venue === LV.DAMM || l.venue === LV.AMM_V2 ? "Position NFT" : t.lpLock === 0 ? "Fee key NFT" : "LP mint"}</span><b>${acct(l.lpKey, c)}</b></div>` : ""}
        ${l.venue === LV.CPMM && l.state === L.FINALIZED && !l.raw.lpDone ? `<div><span>LP</span><b class="warn">still with the launch: not yet locked or sent (anyone can do it below)</b></div>` : ""}
        <div><span>Opening price</span><b>${differentPrice(l) ? "May differ from the sale price" : "The sale price, subject to rounding"}</b></div><div><span>Pool's tokens</span><b class="num">${fmt(l.tPool, l.decimals)}</b></div></div>
      ${f.bad ? `<div class="msg bad">${esc(f.line[0].toUpperCase() + f.line.slice(1))}.</div>` : ""}
      <p class="note">${l.venue === LV.AMM ? "This launch uses the frozen Lean AMM copy. Check its program address separately." : `The venue${l.venue === LV.CPMM ? " and Raydium’s locking program" : ""} can be upgraded. The launch rules fix what happens to the liquidity position at launch. Future venue code may handle it differently.`}</p>`;
  }
  function protoCard(r) {
    const l = r.l, p = l.protocol, c = r.cluster, chk = r.proto || {}, ok = chk.frozen && chk.hash === p.hash;
    return `<div class="msg ${ok ? "ok" : "bad"}">${chk.problem ? `This page could not read the protocol program: ${esc(chk.problem)}.` : ok ? "Read now: the program is frozen and its bytes hash to the pinned SHA-256. Finalize checks this again before anything moves." : `Read now: ${chk.frozen ? "" : `the program can still be upgraded${chk.authority ? ` (authority ${esc(short(chk.authority))})` : ""}; `}${chk.hash === p.hash ? "its bytes are the pinned ones." : "its bytes are not the pinned ones."} Finalize refuses unless the program is frozen and of exactly the pinned bytes; refunds then open at the deadline.`}</div>
      <div class="facts"><div><span>Program</span><b>${acct(p.program, c)}</b></div><div><span>Pinned SHA-256</span><b><code class="wrap">${esc(p.hash)}</code></b></div>
        <div><span>Destination</span><b>${acct(p.destination, c)}</b></div><div><span>Seed / bump</span><b><code>${esc(new TextDecoder().decode(p.seed) || "(none)")}</code> / ${p.destBump}</b></div>
        <div><span>Receives</span><b>${esc(protoWords(l, l.quoteDecimals, qsym(l)).join("; "))}</b></div></div>
      <p class="note">${l.mintMode === 2 ? "The launch retained a separate mint authority. Check its current status. " : l.mintMode === 1 ? "<b>This protocol receives the mint authority.</b> Whether it can mint, and how much, is its own property: read its row in the directory. " : "The mint authority was revoked before Announce: no one can make more of this token. "}What the protocol does with what it holds is not covered by the launch program's proofs. <a href="/p/${esc(p.program)}/${esc(c)}">Its row in the directory →</a></p>`;
  }
  function provenCard(r) {
    const c = r.cluster, f = r.facts || {}, v = r.verified || {}, n = Object.keys(v).length;
    const prog = pinOf(c).programs.find(p => p.program === r.program);
    // A scheduled deployment has a separate dispatcher. Legacy theorem names
    // and references must not appear as evidence for this program.
    if (prog?.venue === LV.AMM_V2) {
      const source = prog.configurableFees ? creatorSourceFor(c,prog,f) : nativeSourceFor(c,prog,f);
      return `<div class="kindband"><div><b>Lean AMM v2 settlement · ${factChip(f)}</b>
        ${source ? `<p>${esc(source.status)} ${esc(source.assumptions)} ${esc(source.limits)}</p><a href="${source.guide}">Review the release and replay instructions</a> · ` :
          "<p>This deployment has no confirmed match to the native settlement proofs.</p>"}
        ${dirLink(r.program,c,"View program evidence →")}</div></div>`;
    }
    if (prog?.scheduled) {
      return `<div class="kindband"><div><b>Scheduled launch · ${factChip(f)}</b>
        ${scheduledSourceFor(c, prog, f) ? `<p><b>Timing and deposits.</b> ${esc(scheduledSource.status)} ${esc(scheduledSource.limits)}</p>
          <p><a href="${scheduledSource.guide}#reproduce-and-review">Replay proofs and builds at ${scheduledRevision.slice(0, 7)}</a> · <a href="${scheduledSource.guide}#mainnet-releases">Six program addresses</a></p>`
          : "<p>This program could not be matched to the scheduled source proofs. The original v5 proofs do not cover this release.</p>"}
        <p>${n ? "Each signed record covers its own statement for this build." : "No signed checker records were verified for this build."}
          ${dirLink(r.program, c, "View program evidence →")}</p></div></div>
        ${Object.entries(v).map(([id, d]) => `<div class="prop"><span class="slot">${esc(id)}</span><b>Verified checker signature</b>
          <div class="side2"><button class="linkbtn" data-record="${esc(d.record)}">signed record</button></div></div>`).join("")}`;
    }
    const v5 = v5SourceFor(c, prog, f), capped = capSourceFor(c, prog, f);
    const summary = v5 ? `<a href="${v5.guide}">v5 source at ${v5.revision.slice(0, 7)}</a> · ${esc(v5.status)} ${esc(v5.history)} ${esc(v5.assumptions)} ${esc(v5.custody)}` :
      capped ? `<a href="${capped.guide}">Wallet limit · ${capped.revision.slice(0, 7)}</a> · ${esc(capped.status)} ${esc(capped.assumptions)} ${esc(capped.limits)}` :
        prog?.walletCaps ? "Could not verify the frozen wallet-cap build." :
        "No frozen match to a v5 proof build was confirmed. The rules below are the standard’s targets.";
    return `<div class="kindband" style="border-left-color:var(--warn)"><div><b>Read by this page: ${factChip(f)} · ${n} slot${n === 1 ? "" : "s"} with a checker record it verified</b><p>${summary} ${v5 ? "The older dispatchNF references exclude Finalize and LockLp. " : ""}A checked badge requires a signed checker record for this rule and build. ${dirLink(r.program, c, "View the program in the directory →")}</p></div></div>
      ${SLOTS.map(([id, title, text, thm]) => { const d = v[id], ref = v5 && v5Slot(id); return `<div class="prop"><span class="slot ${d ? esc(d.subject) : ""}">${id}</span><div><b>${esc(title)}</b><p>${esc(text)}</p>${ref?.file ? `<p class="note"><a href="${proofFiles}${ref.file}">${esc(ref.theorem)}</a> · ${esc(ref.scope)}</p>` : ""}${thm ? `<div class="links"><code>${esc(thm)}</code><small class="note">${id === "F8r" ? "SOL refund reference" : "Restricted dispatchNF reference only"}</small></div>` : ""}</div>
        <div class="side2">${d ? `<span class="pill accepted">checked, signature verified</span><button class="linkbtn" data-record="${esc(d.record)}">signed record</button>` : id === "F2" ? (f.frozen && f.match ? `<span class="pill accepted">read: frozen, pinned build</span>` : `<span class="pill">${f.match === null ? "no build pinned" : "not met"}</span>`) : `<span class="pill">not checked yet</span>`}</div></div>`; }).join("")}
      <p class="note">No proof here covers compiled instructions, account parsing, external programs or general liveness.</p>`;
  }
  function chainCard(r) {
    const l = r.l, c = r.cluster, m = r.mint;
    return `<div class="facts">
      <div><span>Launch</span><b>${acct(r.address, c)}</b></div><div><span>Launch program</span><b>${acct(r.program, c)}</b></div><div><span>Creator wallet</span><b>${acct(l.launcher, c)}${l.launcher === me() ? ' <span class="chip">you</span>' : ""}</b></div>
      <div><span>Mint</span><b>${acct(l.mint, c)} <small class="note">${m.program === "2022" ? "Token-2022" : "SPL Token"}, ${l.decimals} decimals</small></b></div>
      <div><span>Mint authority</span><b class="${m.mintAuthority ? "warn" : "good"}">${m.mintAuthority ? `${m.mintAuthority === l.protocol?.destination ? "the protocol" : m.mintAuthority === r.auth ? "the launch (for the protocol)" : acct(m.mintAuthority, c)}` : "none: fixed supply"}</b></div>
      <div><span>Freeze authority</span><b class="${m.freezeAuthority ? "bad" : "good"}">${m.freezeAuthority ? acct(m.freezeAuthority, c) : "none"}</b></div>
      <div><span>Vault</span><b class="num">${fmt(r.vault.amount, l.decimals)} ${acct(l.vault, c, "account")}</b></div>
      ${l.quoteVault ? `<div><span>USDC vault</span><b class="num">${fmt(r.quoteVault.amount, 6)} ${acct(l.quoteVault, c, "account")}</b></div>` : `<div><span>SOL held</span><b class="num">${fmt(r.lamports - l.base, 9)} SOL</b></div>`}
      <div><span>Authority</span><b>${acct(r.auth, c)} <small class="note">only the program signs for it</small></b></div>
      <div><span>Read</span><b>through ${esc(x.readNote(c))}: not from this site's backend</b></div></div>`;
  }
  // Claim rounds each receipt independently. A top-up changes only the first one.
  function position(l, receipts, add = 0n) {
    const amounts = receipts.map(({ r }) => r.amount);
    amounts[0] = (amounts[0] || 0n) + add;
    const raised = l.raised + add;
    return amounts.reduce((sum, amount) => {
      const part = LV.shareOf(l, amount, raised);
      return { amount: sum.amount + amount, tokens: sum.tokens + netAmount(part.tokens,l.transferFee,l.epoch), back: sum.back + part.back, total: part.total };
    }, { amount: 0n, tokens: 0n, back: 0n });
  }
  // Deliberately one-way. Guest previews never populate a wallet transaction.
  const previews = new Map();
  function calculator(r) {
    const l = r.l, p = LV.phase(l, r.now);
    if (!["notice", "open"].includes(p)) return "";
    const wallet = me(), preview = !wallet || p === "notice";
    const q = qsym(l), d = l.quoteDecimals, min = fmt(L.effectiveMinimum(l), d, d);
    const sample = previews.get(r.cluster + "/" + r.address) ?? min;
    return `<section class="card panel my-scenario" id="lPersonal">
      <div class="my-scenario-head"><h3>What you could get</h3><span>Estimate</span></div>
      ${preview ? `<div class="field"><label for="lPreviewAmount">Try a contribution</label>
        <div class="lamt"><input id="lPreviewAmount" value="${esc(sample)}" maxlength="40" inputmode="decimal" autocomplete="off" aria-describedby="lOutcomes"><span>${q}</span></div>
        <small>Preview only. ${wallet ? "No funds are reserved." : "Assumes no earlier deposits."}</small></div>` : ""}
      <div id="lOutcomes" aria-live="polite" aria-atomic="true"></div>
    </section>`;
  }
  function wireCalculator(r) {
    const host = $("lOutcomes");
    if (!host) return () => {};
    const guest = $("lPreviewAmount"), input = guest || $("lAmount");
    const l = r.l, d = l.quoteDecimals, q = qsym(l), min = L.effectiveMinimum(l);
    const receipts = me() ? r.receipts : [];
    const money = amount => fmt(amount, d, d) + " " + q;
    const update = () => {
      const raw = input?.value.trim() || "";
      const request = raw ? quoteInput(raw, d) : receipts.length ? 0n : null;
      if (request == null) {
        host.innerHTML = raw ? '<p class="my-status">Use a decimal point and check the number of decimal places.</p>' :
          `<p class="my-status">Enter an amount ${guest ? "above" : "to compare outcomes"}. Minimum ${money(min)}${l.walletCap ? " · " + money(l.walletCap) + " per wallet" : ""}.</p>`;
        return;
      }
      const model = personalOutcomes(tokenState(r), receipts, request);
      if (model.error || (raw && request === 0n)) {
        host.innerHTML = `<p class="my-status">${model.error === 23 ? "Your wallet can add up to " + money(model.remaining) + "." :
          model.error === 8 ? "Minimum " + money(min) + (model.remaining != null && model.remaining < min ? ". Enter exactly " + money(model.remaining) + " to fill the remaining allowance." : ".") :
          "Enter a positive amount within the sale limits."}</p>`;
        return;
      }
      const { total, previous, retained, remainingAfter, rows } = model;
      host.innerHTML = `<div class="my-total"><span>Your total</span><b>${money(total)}</b></div>
        ${previous ? `<small>Includes ${money(previous)} already contributed.</small>` : ""}
        ${retained ? `<small>${money(retained)} stays in your wallet because the sale stops at its maximum.</small>` : ""}
        <small>${l.walletCap ? (l.walletCapBps ? "Wallet limit after deposit " : "Wallet limit ") + money(capTotal(l,model.raised)) + " · " + money(remainingAfter) + " remaining" : "No per-wallet limit"}</small>
        <table><thead><tr><th scope="col">Total raised</th><th scope="col">Your tokens</th><th scope="col">${q} back</th></tr></thead>
          <tbody>${rows.map((row, i) => `<tr${i === 1 ? ' class="my-current"' : ""}>
            <th scope="row">${row.label}<span>${money(row.demand)}</span></th>
            ${row.passed ? '<td colspan="2">Already exceeded</td>' :
              `<td><span class="my-kind" aria-hidden="true">Your tokens</span><span class="my-value">${fmt(row.tokens, l.decimals)}</span></td>
                <td><span class="my-kind" aria-hidden="true">${q} back</span><span class="my-value">${fmt(row.back, d)}</span></td>`}</tr>`).join("")}</tbody>
        </table>
        <small>“With you” includes the current raise and your new deposit.${rows[1].failed ? " At that total, the sale would miss its minimum." : ""}</small>
        <p>Full refund of <b>${money(total)}</b> if the minimum is missed or the pool fails to open in time.</p>
        <small>Amounts round down per receipt. Network fees and refundable account rent are excluded.</small>`;
    };
    if (guest) guest.oninput = () => {
      const key = r.cluster + "/" + r.address;
      if (previews.size >= 24 && !previews.has(key)) previews.delete(previews.keys().next().value);
      previews.set(key, guest.value);
      update();
    };
    update();
    return update;
  }
  // the connected wallet's part, and the actions open now
  function youCard(r) {
    const l = r.l, c = r.cluster, w = me(), p = LV.phase(l, r.now), q = qsym(l), qd = l.quoteDecimals;
    const head = { notice: "Opens soon", open: "Join this Fair Launch", filled: "Hard cap reached", finalize: "Ready to launch", claim: "Your tokens", refund: "Your refund", reclaimed: "Cancelled" }[p];
    const promise = `<ul class="lpromise">${l.walletCap ? `<li>Up to <b>${fmt(l.walletCap, qd, qd)} ${q} per wallet</b> across all deposits, before refunds.${l.walletCapBps ? ` The limit is ${capRate(l.walletCapBps)}% of the larger of the soft cap or the amount already raised. It increases as the raise grows.` : ""}</li>` : ""}<li>${l.terms.fill && l.scheduled ? `Deposits stop at the cap. Launch can start from ${date(l.end)}.` : `Locked until the sale ends, ${date(l.end)}${l.terms.fill ? ", or until it is full" : ""}.`}</li><li>Request a full refund if less than ${fmt(l.soft, qd)} ${q} comes in.</li><li>${l.terms.fill ? `Only the amount that fits under the ${fmt(l.hard, qd, qd)} ${q} maximum is taken.` : `Above the ${fmt(l.hard, qd)} ${q} maximum, the extra comes back to you.`}</li><li>${isTest(c) ? "Devnet: test funds." : "<b>Real funds.</b>"}</li></ul>`;
    const waiting = p === "filled" ? `<p class="note">Deposits have stopped. Anyone can finalize the pool from ${date(l.end)}. If nobody finalizes by ${date(l.deadline)}, contributors can claim a refund.</p>` : "";
    if (!w) return `<div class="card panel you"><h3>${head}</h3>${waiting}<p class="note">${p === "open" ? "Connect a wallet to contribute." : p === "filled" ? "Connect a wallet to see your contribution." : p === "notice" ? `Contributions open ${until(l.start, c)}. Connect a wallet to be ready.` : "Connect a wallet to see your contribution, and claim or refund it."}</p><button class="go" id="lConnect" type="button">Connect a wallet</button>${p === "open" || p === "notice" ? promise : ""}${actions(r)}</div>`;
    const sh = position(tokenState(r), r.receipts), mine = sh.amount;
    const missed = p === "open" && l.raised < l.soft;
    const est = mine ? `<div class="facts lmine">
      <div><span>You put in</span><b class="num">${fmt(mine, qd)} ${q}</b></div>
      ${p === "refund" || p === "reclaimed" || missed
        ? `<div><span>${missed ? "Refund if it closed now" : "Refund due"}</span><b class="num">${fmt(mine, qd)} ${q}</b></div>`
        : `<div><span>${l.state === L.FINALIZED ? "Your tokens" : p === "finalize" || p === "filled" ? "Your tokens at launch" : "Your tokens if it closed now"}</span><b class="num">${fmt(sh.tokens, l.decimals)} ${sym(r)}</b></div>
          ${l.terms.fill ? "" : `<div><span>Back to you (above the max)</span><b class="num">${fmt(sh.back, qd)} ${q}</b></div>`}`}
    </div>` : p === "open" || r.receiptGap ? "" : `<p class="note">${p === "notice" ? `Contributions open ${until(l.start, c)}.` : "No open receipt for this wallet. Check the wallet you used to contribute. Claimed and refunded receipts disappear."}</p>`;
    const room = l.walletCap ? (l.walletCap > mine ? l.walletCap - mine : 0n) : null;
    const roomText = room == null ? "" : `<div class="wallet-room"><span>Remaining for this wallet</span><b class="num">${fmt(room, qd, qd)} ${q}</b></div>`;
    const quick = l.quote ? ["10", "50", "100", "500"] : ["0.1", "0.5", "1", "5"];
    const form = p === "open" && room === 0n ? `${l.walletCapBps ? roomText : ""}<div class="msg ok">Wallet limit reached. Your contribution is recorded.${l.walletCapBps ? " More room can open as others contribute." : ""}</div>${promise}` : p === "open" ? `${roomText}<div class="field"><label for="lAmount">${mine ? "Add more" : "Amount"}</label><div class="lamt"><input id="lAmount" inputmode="decimal" maxlength="40" aria-describedby="lEst" placeholder="0.00" autocomplete="off"><span>${q}</span></div></div>
      <div class="lquick">${quick.filter((v) => room == null || parse(v, qd) <= room).map((v) => `<button type="button" data-amt="${v}">${v}</button>`).join("")}<button id="lMax" type="button">Max</button></div>
      <div id="lEst" class="lest" role="status" aria-live="polite"></div>
      <button class="go" id="lContribute" type="button">Review contribution</button>${promise}` : "";
    const gap = r.receiptGap ? '<p class="msg warn" role="alert">Some receipts could not be checked. <button type="button" class="linkbtn" id="lReadAgain">Retry receipt search</button></p>' : "";
    return `<div class="card panel you"><h3>${head}</h3>${waiting}${gap}${est}${form}${actions(r)}<div id="lMsg" role="alert"></div></div>`;
  }
  function actions(r) {
    const l = r.l, w = me(), p = LV.phase(l, r.now), out = [], c = r.cluster;
    for (const x2 of r.receipts) {
      if (p === "claim") out.push(`<button class="go" data-claim="${esc(x2.address)}" type="button">Claim ${fmt(receives(r,LV.shareOf(l, x2.r.amount).tokens), l.decimals)} ${sym(r)}</button>`);
      if (LV.refundable(l, r.now)) out.push(`<button class="go" data-refund="${esc(x2.address)}" type="button">Refund ${fmt(x2.r.amount, l.quoteDecimals)} ${qsym(l)}</button>`);
    }
    if (p === "finalize" && l.venue === LV.AMM_V2) {
      const last = r.attempt;
      out.push(`<h3>Open the Lean AMM v2 pool</h3>
        <ol class="fsteps"><li><b>1. Prepare accounts</b><small>Fund the pool, position and NFT accounts.</small></li>
        <li><b>2. Finalize</b><small>Open trading and deliver the position NFT. Anyone can do this until ${date(l.deadline)}.</small></li></ol>
        <p class="note">Review and sign each transaction separately. Use the same wallet, browser and site to resume. Each step checks the latest settled accounts.</p>
        <div class="msg warn">You pay rent and network fees. If another wallet finishes first or the sale expires, you can lose the preparation rent.</div>
        ${last ? `<p class="note">Last attempt · ${last.stage === "prepare" ? "Prepare" : "Finalize"} ${last.signature ? `<a href="${explorer("tx",last.signature,c)}" target="_blank" rel="noopener">Check transaction ↗</a>` : "· no saved signature"}</p>` : ""}
        <button class="go" id="lNative" type="button">${last ? "Check and continue" : "Review settlement"}</button>`);
    } else if (p === "finalize") {
      const altOk = r.alt && !r.alt.error, amm = l.venue === LV.AMM, step = (n, title, done, body) => `<li class="${done ? "done" : ""}"><b>${n}. ${title}</b>${body}</li>`;
      out.push(`<p class="note">The minimum was reached. Finalize charges 5% of the ${qsym(l)} used, takes no sale tokens${l.protocol ? ", distributes the protocol share" : ""} and puts the rest into a new ${esc(VENUE_PICK[l.venue]?.[0] || LV.VENUES[l.venue])} pool and opens trading. <b>Anyone can press it</b>, you included${amm ? "" : ": the sender lends the pool's rent for a moment and gets back what is not spent"}. If nobody does by ${date(l.deadline)}, refunds open instead.</p>
        ${altOk ? "" : `<div class="msg warn">${esc(r.alt?.error || "The cluster's lookup table could not be read.")} Finalize is sent with it (a list of the builds' fixed addresses, frozen, so that the transaction fits). Anyone can make it: three transactions, about 0.003 SOL of rent that cannot be taken back.</div><button class="go ghost" id="lAlt" type="button">Make the lookup table</button>`}
        ${r.short === null ? '<div class="msg warn">The network rent check was unavailable. Small payments to empty accounts can fail.</div>' : ""}
        ${(r.short || []).map((x2) => `<div class="msg bad">Finalize would fail: ${esc(x2.what)} (${fmt(x2.amount, 9, 9)} SOL) goes to ${esc(short(x2.to))}, which holds nothing, and is below the ${fmt(x2.minimum, 9, 9)} SOL an empty account needs. Check the destination before finalizing.</div>`).join("")}
        <ol class="fsteps">${amm ? step(1, "Open the pool", r.prepDone, r.prepDone ? `<small>Opened: ${acct(r.prep.pool, r.cluster)} (empty until Finalize)</small>` : `<small>A fresh Lean AMM pool of 1% fee, its vaults and LP mint, made by your wallet (about 0.01 SOL of rent). Nobody can deposit before Finalize.</small><button class="go" id="lPrep" type="button"${altOk ? "" : " disabled"}>Open the pool</button>`) : ""}
          ${step(amm ? 2 : 1, "Finalize", false, `<button class="go" id="lFinalize" type="button"${altOk && (!amm || r.prepDone) ? "" : " disabled"}>Finalize</button>`)}</ol>`);
    }
    if (l.venue === LV.CPMM && l.state === L.FINALIZED && !l.raw.lpDone) out.push(`<div class="msg warn">The pool is open, but its LP still waits with the launch: it has to be ${l.terms.lpLock === 0 ? "locked" : "sent to its destination"}, as recorded. Anyone can do it (about 0.03 SOL of rent).</div><button class="go" id="lLock" type="button">${l.terms.lpLock === 0 ? "Lock the LP" : "Send the LP"}</button>`);
    if (r.fee?.kind === "nativePosition") out.push(`<p class="note">The holder of the ${acct(r.fee.mint,c,"position NFT")} can collect trading fees.${r.fee.held ? ' <a href="https://leanclient.app/#pools">Manage your position →</a>' : ""}</p>`);
    if (r.fee?.kind === "feeKey" || r.fee?.kind === "position") out.push(r.fee.held ? `<h3 style="margin-top:6px">Trading fees</h3><p class="note">This wallet holds the launch's ${r.fee.kind === "feeKey" ? "fee key" : "position NFT"}: it collects the ${r.fee.kind === "feeKey" ? "locked LP's share of the pool's fees" : "position's fees"}.</p><button class="go" id="lFees" type="button">Claim trading fees</button>`
      : `<p class="note">Trading fees go to whoever holds this launch's ${r.fee.kind === "feeKey" ? "fee key" : "position NFT"} (${acct(r.fee.mint, c, "its mint")}): at launch, ${esc(whoOf(l))}.</p>`);
    const due = l.state === L.FINALIZED && l.tTeam ? LV.vested(l, r.now).claimable : 0n;
    if (l.state === L.FINALIZED && l.tTeam) out.push(`<div class="vest"><span>Team vesting</span><div class="rbar mini"><i style="width:${Number(((l.teamClaimed + (due > 0n ? due : 0n)) * 1000n) / l.tTeam) / 10}%"></i></div><small>${fmt(l.teamClaimed, l.decimals)} paid · ${fmt(due > 0n ? due : 0n, l.decimals)} claimable now · fully vested ${date(l.opened + Number(l.vest))}</small></div>${due > 0n ? `<button class="go ghost" id="lTeam" type="button">Send the team's vested tokens</button>` : ""}`);
    if (w && w === l.launcher && l.state === L.ANNOUNCED && (r.now < l.start || LV.refundable(l, r.now))) out.push(`<button class="go ghost" id="lReclaim" type="button">Reclaim the supply (launcher)</button><p class="note">${r.now < l.start ? "Before the window opens: this cancels the launch." : "Refunds are open. Contributors can request refunds."}${l.mintMode === 1 ? " " + HANDOVER_WARNING : ""}</p>`);
    return out.length ? `<div class="acts">${out.join("")}</div>` : "";
  }
  const covered = () => `${NOT_COVERED}<p class="note">Nothing here is advice. <a href="${DIRECTORY}#assumptions">What every proof on this site assumes</a>.</p>`;
  function renderLaunch(address, cluster) {
    const back = `<a class="back" href="${HOME}">← Fair Launches</a>`;
    if (!cur || cur.address !== address) { $("launch").innerHTML = `${back}<div class="bhead"><h1 class="addr">${esc(address)}</h1></div><div class="empty-state"><span class="spin"></span>Reading the launch from the chain…</div>`; return; }
    if (cur.missing) {
      const missing = /belongs to|no account|not an announced/.test(cur.why || "");
      const msg = missing ? "This address is not a launch of a pinned launch program." :
        "Couldn’t verify this Fair Launch on Solana. Check again before claiming or requesting a refund.";
      $("launch").innerHTML = `${back}<div class="bhead"><h1 class="addr">${esc(address)}</h1></div><div class="empty-state">${msg} <button type="button" class="linkbtn" id="lRetryDetail">Try again</button></div>`;
      $("lRetryDetail").onclick = e => runButton(e.currentTarget, () => show(x.route()[1], "nav"));
      return;
    }
    const r = cur, l = r.l, c = r.cluster, p = LV.phase(l, r.now), qd = l.quoteDecimals, q = qsym(l), supply = l.tPresale + l.tPool + l.tTeam + l.tProtocol;
    const economics=presaleView({...tokenState(r),cluster:r.cluster},{key:l.mint+"-"+r.address,now:r.now});
    const forecast = calculator(r);
    const shortcuts = [
      ...(forecast ? [["lPersonal", "Your estimate"]] : []),
      ...(economics ? [["pricePreview", "Supply &amp; price"]] : []),
      ["lvTitle", "Verification"], ["lDetails", "Sale terms"],
    ];
    $("launch").innerHTML = `${back}
      <div class="bhead lhead fair-identity">${avatar(r.name, l.mint, true, l.projectRef)}<div><h1>${plainName(r)}${r.name?.symbol ? ` <small>${esc(r.name.symbol)}</small>` : ""}</h1>
        <div class="row">${phasePill(p)}${clusterChip(c)}<span class="chip">${esc(VENUE_PICK[l.venue]?.[0] || LV.VENUES[l.venue])}</span><span class="chip">${q}</span>${l.protocol ? '<span class="chip">protocol handover</span>' : ""}</div></div>
        <div class="sale-addresses">
          ${saleAddress("Creator wallet", "creatorId", l.launcher, c)}
          ${saleAddress("Mint", "mintId", l.mint, c)}
        </div></div>
      ${followTools(r, c, follows(c), true)}
      <div id="lIdentity"></div>
      <section class="project-details" id="projectDetails" aria-label="About this project" hidden></section>
      ${l.venue === LV.AMM_V2 ? `<div class="msg warn">${l.state === L.FINALIZED ? "The AMM can be upgraded. Future code may affect the position and its lock." : AMM_WARNING}</div>` : ""}
      ${l.customToken ? tokenDetails([["Current mint authority",r.mint.mintAuthority || "None"], ...extensionRows(r.creatorMint,r.epoch)],
        tokenWarnings(r.creatorMint,l.mintMode), esc) : ""}
      ${l.protocol ? protoBanner(l, qd, q) : ""}${lpBanner(l)}
      <div class="bgrid sale-layout">
        <div class="fl-overview">
          ${heroCard(r)}
          <nav class="fl-jumps" aria-label="Fair Launch sections">${shortcuts.map(([id, label]) =>
            `<button type="button" data-fl-jump="${id}">${label} ${icon("down")}</button>`).join("")}</nav>
        </div>
        <aside class="side">${youCard(r)}</aside>
        <div class="lcol">
        ${forecast}
        ${economics?.body||""}
        ${trustHtml(r)}
        <h2 class="ldh" id="lDetails">Fair Launch details</h2>
        <div class="ldxs">
        ${dx("How this sale works", "Contributions, price and refund rules", howCard(r))}
        ${dx("Who gets the tokens", l.table.map((e) => `${KIND[e.kind][0]} ${pct(e.amount, supply)}`).join(" · "), allocCard(r))}
        ${dx("Where the money goes", l.protocol ? `5% ${q} fee · ${pct(l.poolBps, 10000n)} to the pool · the rest to the protocol` : `5% ${q} fee · no token fee · 95% to liquidity`, feeCard(r))}
        ${dx("The trading pool", `${esc(LV.VENUES[l.venue])} · ${esc(feeWords(l, r.tier))} · ${esc(lpWord(l))}`, venueCard(r))}
        ${l.protocol ? dx("The protocol program it pins", "Read this before contributing", protoCard(r), true) : ""}
        ${dx("What is proven", proofLabel(r), provenCard(r))}
        ${dx("Risks: what this does not cover", "Price, the venues' own code, bots, metadata and more", covered())}
        ${dx("On-chain accounts", "Every address, read straight from the chain", chainCard(r))}</div></div></div>`;
    for (const button of $("launch").querySelectorAll("[data-fl-jump]")) {
      button.onclick = () => {
        const target = $(button.dataset.flJump);
        if (!target) return;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start" });
      };
    }
    for (const d of document.querySelectorAll("#launch details.lv-row")) {
      const k=r.address+"/"+d.querySelector("strong").textContent;
      d.open=!!openDx[k];
      d.ontoggle=()=>{if(d.isConnected)openDx[k]=d.open;};
    }
    for (const d of document.querySelectorAll("#launch details.ldx")) d.ontoggle = () => { openDx[d.querySelector("summary b").textContent] = d.open; };
    hydrateBadges($("launch"));
    for (const d of document.querySelectorAll("#launch details.ldx")) if (openDx[d.querySelector("summary b").textContent]) d.open = true;
    economics?.bind($("pricePreview"));
    wire(r);
    wireTools($("launch"), [r], c);
    showIdentity(r);
  }
  // ---- sending: every transaction built by launchverify.js from a fresh direct read, shown in words first ----
  const shownOf = (l) => ({ mintMode:l.mintMode, customToken:l.customToken, terms:l.terms, mint: l.mint, quote: l.quote, venue: l.venue, start: l.start, end: l.end, soft: l.soft, hard: l.hard, walletCap: l.walletCap, walletCapBps:l.walletCapBps, projectRef: l.projectRef, tPresale: l.tPresale, tPool: l.tPool, team: l.team, protocol: l.protocol });
  function wire(r) {
    const l = r.l, c = r.cluster, w = me(), pin = pinOf(c), shown = shownOf(l), q = qsym(l), qd = l.quoteDecimals;
    const say = (cls, t) => { if ($("lMsg")) $("lMsg").innerHTML = t ? `<div class="msg ${cls}">${esc(t)}</div>` : ""; };
    const here = () => {
      const [view, arg] = x.route(), route = parseRoute(arg);
      return view === "launch" && route.address === r.address && (!route.cluster || route.cluster === c);
    };
    const reload = async () => { if (here() && await loadLaunch(r.address,c) && here()) renderLaunch(r.address,c); };
    const after = async () => { await x.sleep(2000); await reload(); };
    if ($("lReadAgain")) $("lReadAgain").onclick = e => runButton(e.currentTarget,reload);
    const build = async (p) => { try { return await p; } catch (e) { say("bad", e.message); throw e; } };
    const facts = [["Cluster", isTest(c) ? "Devnet · test tokens" : "Mainnet · real funds"], ["Launch", short(r.address)], ["Program", short(r.program)]];
    if ($("lConnect")) $("lConnect").onclick = askWallet;
    const showOutcomes = wireCalculator(r);
    const est = () => {
      showOutcomes();
      const input = $("lAmount"), a = quoteInput(input?.value, qd);
      if (!$("lEst")) return null;
      const choice = a == null ? null : LV.previewDeposit(l, a, r.receipts[0]?.r.amount ?? 0n);
      const error = !input.value.trim() ? "" : a == null ? "Use a decimal point and no commas, for example 1.5. Check the number of decimal places."
        : choice.error === 23 ? `Your wallet can add up to ${fmt(choice.remaining, qd, qd)} ${q}.`
        : choice.error === 8 ? `At least ${fmt(L.effectiveMinimum(l),qd,qd)} ${q}.${choice.remaining != null && choice.remaining < L.effectiveMinimum(l) ? ` You can also enter exactly ${fmt(choice.remaining, qd, qd)} ${q} to fill your limit.` : ""}`
        : choice.error ? "Enter a positive amount within the sale limits." : "";
      input.setAttribute("aria-invalid", String(!!error));
      if (!a || error) { $("lEst").innerHTML = error ? `<div class="msg warn">${error}</div>` : ""; return null; }
      const got = choice.accepted, sh = position(tokenState(r), r.receipts, got);
      $("lEst").innerHTML = `${got < a ? `<div class="msg warn">Only ${fmt(got, qd, qd)} ${q} fits under the maximum. The rest stays in your wallet.</div>` : ""}
        <div class="lget"><span>Total contribution · ${fmt(sh.amount, qd, qd)} ${q}</span>
        ${l.raised + got < l.soft ? `<b>Minimum not reached</b><small>Another ${fmt(l.soft - l.raised - got, qd, qd)} ${q} would be needed. If it closes below the minimum, request a full refund.</small>`
          : `<b class="num">≈ ${fmt(sh.tokens, l.decimals)} ${sym(r)}</b><small>Estimated total if contributions stopped here. Final amounts can change.${sh.back ? ` Includes a return of ${fmt(sh.back, qd, qd)} ${q} above the cap.` : ""}</small>`}
        </div>`;
      return { a, got };
    };
    for (const b of document.querySelectorAll("[data-amt]")) b.onclick = () => { $("lAmount").value = b.dataset.amt; est(); };
    if ($("lAmount")) {
      $("lAmount").oninput = () => { say("", ""); est(); };
      $("lMax").onclick = () => {
        const have = l.quote ? r.wallet?.usdc ?? 0n : (r.wallet?.lamports ?? 0n) - LV.SOL_MARGIN;
        const room = l.walletCap ? l.walletCap - (r.receipts[0]?.r.amount ?? 0n) : null;
        let max = room != null && room < have ? room : have;
        // The contract tests the requested minimum before truncating an FCFS
        // contribution. Keep a valid request when the last fill is smaller.
        if (l.terms.fill) {
          const left = l.hard - l.raised, want = left < L.effectiveMinimum(l) ? L.effectiveMinimum(l) : left;
          if (max > want) max = want;
        }
        $("lAmount").value = fmt(max > 0n ? max : 0n, qd, qd).replace(/,/g, "");
        say("", ""); est();
      };
    }
    if ($("lContribute")) $("lContribute").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const v = est(); if (!v) { $("lAmount").focus(); return say("bad", $("lAmount").value ? "" : `Enter an amount of ${q}.`); }
      say("", "");
      const existing = r.receipts[0]?.address || null, kp = existing || l.walletCap ? null : Keypair.generate(), rc = existing || kp?.publicKey.toBase58() || null;
      const t = await build(LV.contributeTx({ read: read(c), pin, address: r.address, wallet: w, amount: v.a, receipt: existing ? null : rc, existing, shown }));
      // Show the latest fill from the same read used to build the transaction. The instruction
      // requests v.a, and the remaining room can still shrink before the wallet signs.
      if (!here() || w !== me() || quoteInput($("lAmount")?.value, qd) !== v.a) return;
      const latest = t.read.l, got = t.amount;
      const pos = position(tokenState(t.read), latest.walletCap ? t.read.receipts : existing ? [...t.read.receipts, ...r.receipts.slice(1)] : [], got);
      const paid = fmt(got, qd, qd), requested = fmt(v.a, qd, qd);
      if (!(await x.confirmTx(`Contribute ${paid} ${q}`, [
        ["You send", got < v.a ? `${paid} ${q} fits now (requested ${requested} ${q})` : `${paid} ${q}`],
        ["Your total", `${fmt(pos.amount, qd, qd)} ${q}`],
        ...(latest.venue === LV.AMM_V2 ? [["Lean AMM v2", LV.NATIVE_AMM], ["Trading fee", feeWords(latest)], ...nativeRows(latest), ...tokenRows(t.read), ["Upgrade risk", AMM_WARNING]] : []),
        ...(latest.scheduled ? [["Earliest launch", date(latest.end)]] : []),
        ...(latest.walletCap ? [["Wallet limit", `${latest.walletCapBps ? capRate(latest.walletCapBps) + "% dynamic · " : ""}${fmt(capTotal(latest,latest.raised+got), qd, qd)} ${q} total · ${fmt(t.remaining, qd, qd)} ${q} remaining after this deposit`]] : []),
        ["If it closed now", latest.raised + got < latest.soft ? "Below minimum · you could claim a full refund" : `≈ ${fmt(pos.tokens, l.decimals)} ${r.name?.symbol || "tokens"} for you, ${fmt(pos.back, qd, qd)} ${q} back`],
        ["Receipt", latest.walletCap ? `one receipt for this wallet · ${short(t.receipt)} · ${t.receiptDeposit ? fmt(t.receiptDeposit, 9, 9) + " SOL deposit returned on claim or refund" : "no additional rent"}` : existing ? `your receipt ${short(existing)} (topped up)` : `new account · ${fmt(M.rent(L.RECEIPT_SIZE), 9, 9)} SOL deposit returned on claim or refund`],
        ...facts, ["Token mint", String(l.mint)],
        ...(l.protocol ? [["A protocol program", short(l.protocol.program)], ...protoWords(latest, qd, q).map((w2) => ["It gets", w2])] : []),
        ...(l.terms.lpLock === 1 && !l.lpToProtocol ? [["Unlocked liquidity", `${whoOf(l)} can withdraw the pool's liquidity.`]] : [])],
        `${l.terms.fill ? "Only the amount that still fits at execution is taken. " : ""}Your contribution cannot be withdrawn during the sale. Afterward, claim tokens and any excess, or request a full refund if the minimum is missed or nobody finalizes by ${date(l.deadline)}.`))) return;
      if (!here() || w !== me()) return;
      if (kp || latest.walletCap) store.add(rKey(c, w), t.receipt);
      await send(`Contribute ${paid} ${q}`, t.ixs, kp ? [kp] : [], c, true);
      await after();
    });
    for (const b of document.querySelectorAll("[data-claim]")) b.onclick = (e) => runButton(e.target, async () => {
      const t = await build(LV.claimTx({ read: read(c), pin, address: r.address, wallet: w, receipt: b.dataset.claim, shown }));
      if (!(await x.confirmTx("Claim", [...facts, ...tokenRows(t.read), ["You receive", `${fmt(receives(t.read,t.share.tokens), l.decimals) } ${sym(r)}`], ["And back", `${fmt(t.share.back, qd)} ${q}`], ["Receipt", "closed; its rent returns to you"]]))) return;
      await send("Claim", t.ixs, [], c, true); await after();
    });
    for (const b of document.querySelectorAll("[data-refund]")) b.onclick = (e) => runButton(e.target, async () => {
      const t = await build(LV.refundTx({ read: read(c), pin, address: r.address, wallet: w, receipt: b.dataset.refund, shown }));
      if (!(await x.confirmTx("Refund", [...facts, ["You receive", `${fmt(t.amount, qd)} ${q} for this receipt`], ["Receipt", "closed; its rent returns to you"]]))) return;
      await send("Refund", t.ixs, [], c, true); await after();
    });
    if ($("lTeam")) $("lTeam").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const t = await build(LV.teamClaimTx({ read: read(c), pin, address: r.address, wallet: w, shown }));
      if (!(await x.confirmTx("Team claim", [...facts, ...tokenRows(t.read), ["Pays", `${fmt(receives(t.read,t.due), l.decimals)} ${sym(r)}`], ["To", `the team recipient ${short(l.team)}`]], "Anyone may send it: it pays only the team recipient fixed at Announce, only what has vested."))) return;
      await send("Team claim", t.ixs, [], c, true); await after();
    });
    if ($("lReclaim")) $("lReclaim").onclick = (e) => runButton(e.target, async () => {
      const t = await build(LV.reclaimTx({ read: read(c), pin, address: r.address, wallet: w, shown }));
      if (!(await x.confirmTx("Reclaim the supply", [...facts, ...tokenRows(t.read), ["You receive", `${fmt(receives(t.read,t.read.vault.amount), l.decimals)} ${sym(r)}`]], l.mintMode === 1 ? HANDOVER_WARNING : "Contributors can request any refunds due."))) return;
      await send("Reclaim", t.ixs, [], c, true); await after();
    });
    if ($("lAlt")) $("lAlt").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const slot = await x.slotOn(c), t = LV.altTxs({ pin, wallet: w, recentSlot: slot });
      if (!(await x.confirmTx("Make the lookup table", [["Cluster", clusterName(c)], ["Table", short(t.address)], ["Holds", "the builds' fixed addresses (token programs, venues, fee accounts)"], ["Transactions", "3: create, fill, freeze"]],
        "Frozen once made: no one, you included, can change or close it. It holds no funds; a Finalize names its accounts through it, and the launch program checks each of them."))) return;
      store.put(altKey(c), t.address);
      for (const [i, ixs] of t.txs.entries()) { if (i) await x.sleep(1500); await send(["Create the table", "Fill the table", "Freeze the table"][i], ixs, [], c, true); }
      await after();
    });
    if ($("lNative")) $("lNative").onclick = e => runButton(e.currentTarget,async () => {
      if (!w) return askWallet();
      const active = () => here() && w === me() && cur?.address === r.address;
      const status = text => { if (active()) say("",text); };
      try {
        const result = await settleNative({pin, read:read(c), r, payer:w, wallet:x.mainnetWallet(),
          active, status, confirm:x.confirmTx, sleep:x.sleep, fmt});
        if (!result) return status("Cancelled. A simulated transaction can take a moment to expire before another attempt.");
        toast(result.stage === "prepare" ? "Accounts prepared" : "Pool opened",
          result.stage === "prepare" ? "Choose Check and continue to finalize." : r.l.terms.ammV2Fees?.activationDelay ? "Trading opens after the announced delay." : "Trading is open.", "ok", explorer("tx",result.signature,c));
        await after();
      } catch (err) {
        if (active()) say("bad", /https?:|wss?:/i.test(err.message) ? "Network check failed. Check this sale again." : err.message);
      }
    });
    if ($("lPrep")) $("lPrep").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const t = await build(LV.ammPrepareTx({ read: read(c), pin, address: r.address, wallet: w, shown }));
      if (!(await x.confirmTx("Step 1: open the pool", [...facts, ["Pool", short(t.pool)], ["LP mint", short(t.lpMint)], ["Fee tier", "1%"]], "Step 2, Finalize, then fills it. If you stop here, this page finds the pool again and offers step 2."))) return;
      store.put(prepKey(c, r.address), { pool: t.pool, lpMint: t.lpMint });
      await send("Open the pool", t.ixs, t.signers, c, true); await after();
    });
    if ($("lFinalize")) $("lFinalize").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const t = await build(LV.finalizeTx({ read: read(c), pin, address: r.address, wallet: w, alt: r.alt, prep: r.prep, shown }));
      const s = LV.split(t.read.l);
      if (!(await x.confirmTx("Finalize", [...facts, ["Fee", `${fmt(s.fee, qd)} ${q} (treasury ${fmt(s.treasury, qd)}, buyback ${fmt(s.buyback, qd)})`], ["To the pool", `${fmt(s.pool, qd)} ${q} and ${fmt(l.tPool, l.decimals)} tokens`], ["Trading fee", feeWords(l, r.tier)], ["The LP", lpFate(l).line],
        ...(t.later ? [["Wallet requests", `Two. First finalize, then ${l.terms.lpLock === 0 ? "lock" : "send"} the LP in a separate transaction.`]] : []),
        ...(l.protocol ? [["To the protocol", `${fmt(s.protocol, qd)} ${q}`]] : [])]))) return;
      await send("Finalize", t.ixs, t.signers || [], c, true, r.alt);
      // CPMM with a protocol: LockLp did not fit Finalize's transaction, and goes right after it
      if (t.later) { await x.sleep(1500); await send(l.terms.lpLock === 0 ? "Lock the LP" : "Send the LP", t.later.ixs, t.later.signers, c, true, r.alt); }
      await after();
    });
    if ($("lLock")) $("lLock").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const t = await build(LV.lockLpTx({ read: read(c), pin, address: r.address, wallet: w, shown }));
      if (!(await x.confirmTx(l.terms.lpLock === 0 ? "Lock the LP" : "Send the LP", [...facts, ["The LP", lpFate(l).line], ["To", l.terms.lpDest ? short(l.terms.lpDest) : "–"], ["You pay", "the new accounts' rent (about 0.03 SOL)"]],
        "It does only what the launch recorded at Announce, and only once."))) return;
      await send(l.terms.lpLock === 0 ? "Lock the LP" : "Send the LP", t.ixs, t.signers, c, true, r.alt); await after();
    });
    if ($("lFees")) $("lFees").onclick = (e) => runButton(e.target, async () => {
      if (!w) return askWallet();
      const t = await build(LV.feesTx({ read: read(c), pin, address: r.address, wallet: w }));
      if (!(await x.confirmTx("Claim trading fees", [...facts, ["From", t.kind === "feeKey" ? "Raydium's locking program (your fee key)" : "the Meteora position (your NFT)"], ["To", "your own token accounts of the two mints (made if missing)"]],
        "The liquidity itself does not move."))) return;
      await send("Claim trading fees", t.ixs, [], c, true); await after();
    });
  }

  // ------------------------------------------------------------------ announce a launch
  const STEPS = ["Token", "Sale terms", "Pool & team", "Review"];
  const rentMinimum = new Map();
  function readMinimum(c) {
    if (rentMinimum.has(c)) return;
    rentMinimum.set(c, null);
    LV.rentOf(read(c), 0).catch(() => null).then((minimum) => {
      rentMinimum.set(c, minimum);
      if (W.cluster === c && $("wProblems") && isWizard()) $("wProblems").innerHTML = problemsHtml(plan());
    });
  }
  // plan() checks eight things (token, allocation, currency, caps, venue, timing, protocol, review): the step each is shown on
  const GROUP = [0, 2, 1, 1, 2, 1, 2, 3];
  const research=presaleGuide();
  // Editable percentages stay in display units until plan() converts them to basis points.
  const W = { step: 0, mint: "", tok: null, teamPct: "0", team: "", handover: false, protoPct: "0", bps: "90", quote: 0, soft: "", hard: "", walletCap: "", walletCapPct:"2", capMode:"auto", amountsByQuote: {}, venue: null, start: "", end: "", len: 3 * 86400, openPick: "earliest", lenPick: "3", pAdv: false, tmAdv: false, pp: "", pcheck: null, phash: "", seed: "", mintMode: 0, ack: false, cluster: null,
    // the pool and LP terms: stop at the maximum; the LP locked (0), unlocked (1) or burned (2) and to whom; the fee
    tokenOptions: tokenForm(), tokenOpen: false, customToken: false, nativeFees: null, nfAdvanced: false, fill: 0, lp: null, lpTo: "me", lpOther: "", tier: null, tiers: null, dfee: "1", anti: false, aStart: "25", aMin: "10", dyn: false, qOnly: true,
    newProject: emptyProject(), saleProject: emptyProject(), linkOpen: false,
    tm: { mode: "new", program: "2022", name: "", symbol: "", uri: "", decimals: "6", supply: "1000000000", lock: true, made: null } };
  const freshWizard = structuredClone(W);
  let draftNotice = "";
  const localInput = (t) => new Date((t - new Date(t * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16);
  const pctBps = (s) => { const v = parse(s, 2); return v == null ? null : v; }; // "2.5" → 250 (basis points)
  /** Everything the form holds, as the program will read it, and what is wrong with it, by step. */
  function plan() {
    const pin = pinOf(W.cluster), m = W.tok?.mint, supply = W.tok?.netSupply ?? m?.supply ?? 0n, qd = W.quote ? 6 : 9, P = Array.from({ length: 8 }, () => []);
    if (!m) P[0].push(W.tm.mode === "new" ? "Create a token or enter a mint address." : "Enter the token’s mint address."); else P[0].push(...W.tok.problems); if (m && W.tok.unread && me()) P[0].push("Reading the token for this wallet…");
    if (W.tm.mode === "old") {
      const issue = projectProblem(W.saleProject);
      if (issue) P[0].push(issue);
      if (W.handover && hasProject(W.saleProject)) P[6].push("Protocol handovers use the token’s own metadata. Remove the Fair Launch details in step 1 or disable the handover.");
    }
    const tb = pctBps(W.teamPct), pb = W.handover ? pctBps(W.protoPct) : 0n, bps = W.handover ? Number(pctBps(W.bps) ?? 0n) : 9500;
    if (tb == null || tb > 1000n) P[1].push("The team gets 0 to 10% of the supply.");
    if (W.handover && (pb == null || pb >= 9000n)) P[1].push("Give the protocol a share of the supply below 90%.");
    const validPoolShare = bps > 0 && bps <= 9500;
    if (!validPoolShare) P[1].push("The pool's share of the raise is between 0.01% and 95%.");
    const solved = m && validPoolShare && tb != null && pb != null ? LV.solveTable(supply, (supply * tb) / 10000n, (supply * pb) / 10000n, bps) : null;
    if (m && !solved && !P[1].length) P[1].push("These shares leave nothing for contributors or the pool.");
    if (solved && solved.team > supply / 10n) P[1].push("The team's share comes to more than a tenth of the supply once rounded: lower it a little.");
    if (solved && solved.team > 0n && !M.isKey(W.team)) P[1].push("Name the team's recipient (a wallet).");
    if (solved && solved.presale < L.MIN_PRESALE) P[1].push(`Contributors must get at least ${L.MIN_PRESALE.toLocaleString("en-US")} base units of the token (the program's floor).`);
    if (solved && solved.pool < L.MIN_POOL) P[1].push(`The pool must get at least ${L.MIN_POOL.toLocaleString("en-US")} base units of the token (the program's floor).`);
    const soft = quoteInput(W.soft, qd), hard = quoteInput(W.hard, qd);
    const dynamicReady = W.venue === LV.AMM_V2 && !!LV.scheduledProgram(pin, W.venue, true)?.configurableFees;
    const capPolicy = walletPolicy(W,soft,dynamicReady);
    const {limited, bps:walletCapBps} = capPolicy;
    const walletCap = capPolicy.mode === "dynamic" ? capPolicy.opening : limited ? quoteInput(W.walletCap, qd) : 0n;
    // Never fall back to the original mainnet programs for scheduled fills
    // or for USDC. Both need an exact pin for this venue and wallet mode.
    const scheduled = !isTest(W.cluster) && (W.venue === LV.AMM_V2 || W.fill === 1 || W.quote === LV.USDC);
    const release = !isTest(W.cluster) && LV.scheduledProgram(pin, W.venue, limited);
    const native = W.venue === LV.AMM_V2 ? nativeFeePlan(W.nativeFees, release, solved?.pool, hard, validPoolShare ? bps : null, W.handover) : null;
    const token = tokenPlan(W, creating(), native?.configurable);
    const transferFee = creating() ? token.extensions.transferFee : W.tok?.creatorMint?.transferFee;
    const epoch = W.tok?.epoch;
    P[0].push(...token.problems);
    if (solved && transferFee && m && netAmount(m.supply - solved.burn, transferFee, epoch) !== solved.supply)
      P[1].push("The transfer tax changes with the rounding burn. Adjust the allocation before announcing.");
    if (solved && transferFee && netAmount(solved.pool, transferFee, epoch) === 0n)
      P[1].push("The transfer tax leaves no tokens for the pool.");
    const previewOnly = (scheduled && !release) || !!native?.preview || token.preview || capPolicy.preview;
    if (capPolicy.preview) P[2].push("Dynamic wallet limits are in preview. Choose a fixed limit or no limit in step 2 to launch.");
    if (token.preview) P[4].push("Custom token controls are in preview. Save this draft or review the mint settings in step 1.");
    if (native?.preview) P[4].push("Custom pool settings are in preview. Return to the current 1% swap fee in step 3 to launch.");
    if (native?.error) P[4].push(native.error);
    if (scheduled && !release) {
      const mode = W.quote && W.fill ? "USDC and scheduled first-come sales" : W.quote ? "USDC" : "scheduled first-come sales";
      if (W.venue === LV.AMM_V2) P[4].push("The required Lean AMM v2 program is unavailable. Choose another venue or save this draft.");
      else P[2].push(`Preview only. This venue has no matching mainnet program for ${mode}. Save your draft or choose SOL with a proportional split.`);
    }
    const capReady = scheduled ? !!release : !!LV.capProgram(pin, W.venue);
    const usdcReady = !!release || (isTest(W.cluster) && LV.usdcOn(W.cluster));
    const minimum = W.quote ? L.MIN_USDC : L.MIN_SOL;
    if (W.soft.includes(",") || W.hard.includes(",")) P[3].push("Use a decimal point and no commas, for example 1500.25.");
    else if (!soft || !hard) P[3].push(`Enter positive soft and hard caps with up to ${qd} decimal places.`);
    else if (W.venue === LV.AMM_V2 && soft < minimum)
      P[3].push(`Lean AMM v2 requires a soft cap of at least ${W.quote ? "1 USDC" : "0.01 SOL"}.`);
    else if (soft > hard) P[3].push("The soft cap cannot exceed the hard cap.");
    else if (hard > 0xffffffffffffffffn) P[3].push("The caps exceed the maximum supported amount.");
    if (limited) {
      if (capPolicy.mode === "dynamic") {
        if (!walletCapBps) P[3].push("Enter a wallet share from 0.01% to 100% with up to two decimal places.");
      } else if (!walletCap || walletCap < minimum || walletCap > 0xffffffffffffffffn)
        P[3].push(`Enter a wallet limit of at least ${W.quote ? "1 USDC" : "0.01 SOL"}, with up to ${qd} decimals.`);
      else if (hard && walletCap > hard) P[3].push("The per-wallet limit cannot exceed the hard cap.");
      if (!scheduled && W.quote !== LV.SOL) P[3].push("Wallet limits are available for Fair Launches in SOL only.");
      if (!previewOnly && !capReady) P[3].push(pin.programs.some(p => p.walletCaps)
        ? "This venue has no active wallet-limit program. Choose another venue in step 3."
        : "Fair Launches with wallet limits are in preview. You can model this sale, but it cannot be announced until a capped program is live.");
    }
    if (!W.venue) P[4].push("Choose where it trades.");
    else if (!LV.creationVenues(pin).includes(W.venue)) P[4].push("This draft uses a previous venue. Select a current pool and review its liquidity terms.");
    const start = W.start ? Math.floor(new Date(W.start).getTime() / 1000) : null, end = W.end ? Math.floor(new Date(W.end).getTime() / 1000) : null, now = nowOn(W.cluster);
    if (!start || !end) P[5].push("Choose when the Fair Launch opens and closes.");
    else { if (start < now + pin.notice + 120) P[5].push(`The window opens at least ${span(pin.notice)} after Announce (plus a margin for the transaction).`); if (end <= start) P[5].push("The window closes after it opens.");
      if (start > now + Number(L.MAX_DELAY) - 300) P[5].push("The window must open within 30 days of Announce (with a few minutes' margin).");
      if (end - start > Number(L.MAX_LEN)) P[5].push("The window lasts at most 30 days."); }
    let protocol = null;
    if (W.handover) {
      const seed = new TextEncoder().encode(W.seed);
      if (seed.length > 32) P[6].push("The seed is at most 32 bytes.");
      if (!M.isKey(W.pp)) P[6].push("Name the protocol program.");
      else if (!W.pcheck) P[6].push("Reading the protocol program…");
      else if (W.pcheck.problem) P[6].push(`The protocol program: ${W.pcheck.problem}.`);
      else if (W.pcheck.size > L.MAX_PROTO) P[6].push(`The protocol program is ${W.pcheck.size.toLocaleString("en-US")} bytes: the launch program takes one of at most 1 MiB (1,048,576 bytes).`);
      else if (!W.pcheck.frozen) P[6].push("Announce checks the protocol program: it must be frozen (no upgrade authority) now.");
      else if (W.phash && W.phash.toLowerCase() !== W.pcheck.hash) P[6].push("The SHA-256 you expect is not the hash of the program's bytes on chain.");
      if (W.mintMode === 1 && m?.mintAuthority !== me()) P[6].push("To hand over the mint authority, this wallet must hold it now.");
      if (!P[6].length) { let bump = 255; try { bump = M.findProgramAddress([seed], W.pp)[1]; } catch {} protocol = { program: W.pp, hash: W.pcheck.hash, seed, destBump: bump, mintMode: W.mintMode, destination: LV.destination(seed, bump, W.pp) }; }
    }
    const table = solved ? [[LV.PRESALE, solved.presale], [LV.POOL, solved.pool], ...(solved.team ? [[LV.TEAM, solved.team]] : []), ...(solved.protocol ? [[LV.PROTOCOL, solved.protocol]] : [])] : [];
    if (!me()) P[7].push("Connect your wallet.");
    if (W.venue && !scheduled && !limited && !pin.programs.some(p => p.venue === W.venue && !p.walletCaps && !p.scheduled))
      P[4].push("That venue's launch program is not deployed on this cluster.");
    // a SOL payment below the rent of an empty account into an empty account fails: the fee cuts and the protocol's share at the soft cap
    const warn = [], r0 = rentMinimum.get(W.cluster), at = (n) => `${fmt(n, 9, 9)} SOL`;
    if (W.quote === 0 && soft && r0) {
      if (L.treasuryCut(soft) < r0) warn.push(`At the soft cap the treasury's cut is ${at(L.treasuryCut(soft))}, below the ${at(r0)} an empty account needs: Finalize fails if the treasury account holds nothing then.`);
      const pq = W.handover && validPoolShare ? soft - L.fee(soft) - (soft * BigInt(bps)) / 10000n : null;
      if (pq !== null && pq < r0) warn.push(`At the soft cap the protocol's share is ${at(pq)}, below the ${at(r0)} an empty account needs: Finalize fails unless its destination already holds SOL (someone can send it some first).`);
    }
    // the pool and LP terms (Announce's 196–304), as the program's poolTerms takes them
    const venue = W.venue, lpLock = venue == null ? 0 : W.lp ?? (venue === LV.AMM ? 2 : 0);
    if (venue === LV.AMM ? lpLock === 0 : lpLock === 2) P[4].push("Choose what happens to the LP.");
    let lpDest = null;
    if (lpLock !== 2) {
      lpDest = W.lpTo === "proto" ? protocol?.destination ?? null : W.lpTo === "other" ? W.lpOther.trim() : me();
      if (!M.isKey(lpDest)) P[4].push(W.lpTo === "proto" ? "The LP goes to your protocol program: choose it first (Advanced, below)." : W.lpTo === "other" ? "Name the wallet the LP goes to." : "Connect your wallet: the LP's fee rights go to it.");
    }
    const terms = { fill: W.fill, lpLock, lpDest: M.isKey(lpDest) ? lpDest : null };
    if (native?.fees) terms.ammV2Fees = native.fees;
    if (venue === LV.CPMM) { terms.config = W.tier; if (W.tier && !W.tiers?.some(t => t.address === W.tier)) P[4].push(W.tiers ? "Select an available Raydium fee tier." : "Reading Raydium’s fee tiers…"); if (!W.tier) P[4].push(W.tiers ? "Choose a fee tier." : "Reading Raydium's fee tiers…"); }
    if (venue === LV.DAMM) {
      const base = parse(W.dfee, 7), start = W.anti ? parse(W.aStart, 7) : null, mins = Math.floor(Number(W.aMin));
      if (base == null || base === 0n) P[4].push("Enter the trading fee.");
      else {
        terms.cliff = base; terms.collect = W.qOnly ? 1 : 0;
        if (W.anti) {
          if (start == null || start <= base || !(mins >= 1 && mins <= 1440)) P[4].push("The anti-sniper fee starts above the trading fee and lasts 1 to 1,440 minutes.");
          else Object.assign(terms, { cliff: start, periods: mins, period: 60, reduction: (start - base) / BigInt(mins) });
        }
        if (W.dyn) Object.assign(terms, { dynamicFee: 1, ...L.dynamicFeeTerms(base) });
      }
    }
    if (venue && !P[4].length && L.checkPoolTerms(venue, terms)) P[4].push(venue === LV.AMM_V2 ? "Check your Lean AMM v2 pool settings." : "These pool settings are out of the program's bounds: a trading fee from 0.01% to 10%, an anti-sniper fee starting at most at 50% and lasting at most a day.");
    const S = STEPS.map((_, i) => P.flatMap((ps, j) => (GROUP[j] === i ? ps : [])));
    return { P, S, native, token, transferFee, epoch, netSupply:supply, warn, supply, qd, solved, table, bps, validPoolShare, soft, hard, walletCap, walletCapBps, capPolicy, dynamicReady, limited, capReady, scheduled, previewOnly, release, usdcReady, start, end, protocol, terms, m, team: solved?.team ? W.team : LV.NO_TEAM, burn: solved?.burn || 0n, ok: P.every((p) => !p.length) };
  }
  const toUnix = (v) => (v ? Math.floor(new Date(v).getTime() / 1000) : null);
  /** The presale's opening from a preset: as soon as the notice allows, or in n days, on the hour; the close keeps the length. */
  function setOpen(k) { const c = W.cluster, now = nowOn(c), t = k === "earliest" ? Math.ceil((now + pinOf(c).notice + 1800) / 3600) * 3600 : Math.ceil((now + Number(k) * 86400) / 3600) * 3600; W.start = localInput(t); W.end = localInput(t + W.len); W.openPick = k; }
  function setLen(d) { W.len = Number(d) * 86400; W.end = localInput(toUnix(W.start) + W.len); W.lenPick = d; }
  /** CPMM's fee tiers on the wizard's cluster, read from the chain (a scan of CPMM's 236-byte accounts); the default
   * the build's own config (index 0, 0.25%) when it is open. */
  function loadTiers() {
    const c = W.cluster, net = LV.netOf(c);
    if (W.tiersBusy === c) return;
    W.tiersBusy = c;
    // the cluster's known tiers (launch.js NETS[...].cpmmTiers), read directly; a scan of CPMM's accounts only without them
    (net.cpmmTiers?.length ? Promise.resolve(net.cpmmTiers.map(String)) : scanOn(c, String(net.cpmm), [{ dataSize: 236 }])).then((addrs) => LV.cpmmTiers({ read: read(c), pin: pinOf(c), addresses: addrs.slice(0, 200) })).catch(() => []).then((ts) => {
      if (W.cluster !== c) return;
      W.tiersBusy = null;
      W.tiers = ts; W.tiersFor = c;
      if (!W.tier) W.tier = (ts.find((t) => t.address === String(net.cpmmConfig)) || ts.find((t) => t.fee === 2500) || ts[0])?.address ?? null;
      if (isWizard() && $("wPanel")) renderNew(W.cluster);
    });
  }
  const isWizard = () => x.route()[0] === "launch" && parseRoute(x.route()[1]).view === "new";
  const creating = () => W.tm.mode === "new" && !W.tm.made;
  const currentProject = () => W.tm.mode === "old" ? W.saleProject : W.newProject;
  const customSale = () => W.tm.mode === "old" && hasProject(W.saleProject);
  const profileTitle = () => {
    const s = W.tok?.name;
    const shorten = (v, max) => {
      let out = "";
      for (const ch of v) { if (new TextEncoder().encode(out + ch).length > max) break; out += ch; }
      return out;
    };
    return [shorten(s?.name || "Presale " + W.mint.slice(0, 6), 32), shorten((s?.symbol || "").replace(/[\s"\\/]/g, ""), 10) || "SALE"];
  };
  const projectFacts = p => {
    const data = projectFields(p);
    return [["Description", data.description], ["Website", data.website], ["X", data.twitter], ["Telegram", data.telegram]].filter(([,v]) => v);
  };
  let publishing = false;
  // No upload until the creator explicitly approves the contents and public storage.
  async function publishForReview(p, name, symbol, unchanged) {
    if (!hasProject(p)) return null;
    if (publishing) throw Error("Your project is already being published.");
    publishing = true;
    try {
      const issue = projectProblem(p);
      if (issue) throw Error(issue);
      const show = [["Project", `${name} (${symbol})`], ["Artwork", p.image ? "Selected image" : p === W.saleProject ? "Keep the original token image" : "Use symbol monogram"], ...projectFacts(p)];
      if (!await x.confirmTx("Publish project details", show, "Sign a wallet message to publish these files on IPFS through Pinata. This costs no SOL. They may remain public even if you cancel the transaction.")) return null;
      if (!unchanged()) return null;
      const el = $("prPending") || $("wProblems");
      if (el) el.textContent = "Approve the upload message, then wait while we check the files…";
      const result = await publishProject(p, name, symbol, x.signProject, unchanged);
      if (!unchanged()) return null;
      if (el?.isConnected) el.textContent = "Project files checked. Review the transaction in your wallet.";
      return result;
    } finally { publishing = false; }
  }
  function resetWizard(cluster) {
    research.reset();
    clearScenario("draft");
    const seq = (W.seq || 0) + 1;
    clearTimeout(W.t);
    clearTimeout(W.tt);
    for (const k of Object.keys(W)) delete W[k];
    Object.assign(W, structuredClone(freshWizard), { cluster, seq });
    draftNotice = "";
  }
  // The user may have tabbed to a different input while a check was pending.
  function wizardFocus() {
    const el = document.activeElement;
    if (!el?.closest("#wPanel, #wSteps, #wResearch")) return () => {};
    const data = Object.keys(el.dataset)[0], pos = el.selectionStart, end = el.selectionEnd;
    return () => {
      const target = el.id ? $(el.id) : data && [...document.querySelectorAll("#wPanel button")].find((b) => b.dataset[data] === el.dataset[data]);
      if (!target) return;
      target.focus({ preventScroll: true });
      if (pos != null && target.setSelectionRange) target.setSelectionRange(pos, end);
    };
  }
  // Each currency keeps a separate set of entered amounts. Examples become
  // draft terms only after an explicit click. Never persist a trial supply.
  const exampleCaps = () => W.quote ? {soft:"10000",hard:"50000"} : {soft:"50",hard:"250"};
  function adjustment() {
    const d = W.quote ? 6 : 9, one = 10n ** BigInt(d);
    const amounts = [quoteInput(W.soft, d), quoteInput(W.hard, d)].filter(Boolean);
    const below = n => amounts.some(v => v < n * one);
    if (W.quote) return below(100n) ? "1" : below(1000n) ? "10" : "100";
    return below(1n) ? "0.01" : below(5n) ? "0.1" : "1";
  }
  function adjustedCap(name, direction, decimals) {
    const units = quoteInput(W[name], decimals);
    if (units == null && W[name].trim()) return null;
    const next = (units ?? 0n) + BigInt(direction) * quoteInput(adjustment(), decimals);
    return next > 0n && next <= 0xffffffffffffffffn ? quoteField(next, decimals) : null;
  }
  function capEditor(pl) {
    const q = W.quote ? "USDC" : "SOL", samples = exampleCaps();
    const amountField = (name, id, label, description) => {
      const nudge = sign => `<button type="button" data-adjust="${name}${sign}"
        aria-label="${sign < 0 ? "Decrease" : "Increase"} ${label.toLowerCase()} by ${adjustment()} ${q}"
        ${adjustedCap(name, sign, pl.qd) === null ? "disabled" : ""}>${sign < 0 ? "−" : "+"}</button>`;
      return `<div class="field">
        <label for="${id}">${label} · ${q}</label>
        <div class="w-amount">${nudge(-1)}
          <input id="${id}" inputmode="decimal" value="${esc(W[name])}" placeholder="${samples[name]}" aria-describedby="${id}Hint wCapIssue">
          ${nudge(1)}</div>
        <small class="hint" id="${id}Hint">${description}</small></div>`;
    };
    const untouched = !W.soft && !W.hard;
    return `<section class="w-caps" aria-label="Funding goals">
      <div class="frow">
        ${amountField("soft", "wSoft", "Soft cap", "Below the minimum, everyone can claim a full refund.")}
        ${amountField("hard", "wHard", "Hard cap", W.fill ? "Deposits stop at this amount." : "Excess contributions are refunded proportionally.")}
      </div>
      <div class="w-cap-tools">
        <span>Type an exact amount or adjust by ${adjustment()} ${q}.</span>
        ${untouched ? `<button type="button" class="linkbtn" id="wSample">Use ${fmt(samples.soft,0)} – ${fmt(samples.hard,0)} ${q}</button>` : ""}
      </div>
      <div id="wCapIssue" role="status">${untouched ? "" : esc(pl.P[3][0] || "")}</div>
    </section>`;
  }
  function projectionInput(pl) {
    if (pl.native?.error || pl.token.problems.length || (pl.limited && !pl.walletCap && !pl.walletCapBps) || W.soft.includes(",") || W.hard.includes(",")) return null;
    const prospective=creating() && !pl.m;
    let solved=pl.solved, decimals=pl.m?.decimals, grossSupply=pl.m?.supply;
    if (prospective) {
      decimals=Number(W.tm.decimals);
      if (!Number.isInteger(decimals) || decimals<0 || decimals>9) return null;
      grossSupply=parse(W.tm.supply,decimals);
      if (!grossSupply || grossSupply >= (1n << 64n)) return null;
      const supply=netAmount(grossSupply,pl.transferFee,pl.epoch);
      const team=pctBps(W.teamPct), protocol=W.handover?pctBps(W.protoPct):0n;
      if (!supply || team==null || team>1000n || protocol==null || protocol>=9000n || !pl.validPoolShare) return null;
      solved=LV.solveTable(supply,supply*team/10000n,supply*protocol/10000n,pl.bps);
    }
    if (!solved) return null;
    const example=!W.soft && !W.hard && W.step===1;
    const soft=example?parse(exampleCaps().soft,pl.qd):pl.soft;
    const hard=example?parse(exampleCaps().hard,pl.qd):pl.hard;
    if (prospective && pl.transferFee && netAmount(grossSupply - solved.burn, pl.transferFee, pl.epoch) !== solved.supply) return null;
    return {...pl, solved, decimals, grossSupply, soft, hard, quote:W.quote, venue:W.venue, protocol:W.handover, mintMode:W.mintMode, cluster:W.cluster, example, prospective};
  }
  function draftProjection(pl) {
    const input=W.step && projectionInput(pl);
    if (!input) return null;
    const {example, prospective}=input;
    return presaleView(input,
      {key:"draft", example, prospective, focusPool:W.step===2, scheduled:pl.scheduled,
        onCap: W.step === 1 && !example ? (name, amount) => {
          if (!isWizard() || W.step !== 1 || !["soft","hard"].includes(name) || typeof amount !== "bigint") return;
          if (quoteInput(W.soft, pl.qd) !== pl.soft || quoteInput(W.hard, pl.qd) !== pl.hard ||
              (pl.capPolicy.mode === "fixed" && (W.walletCap.trim() ? quoteInput(W.walletCap, pl.qd) : 0n) !== pl.walletCap)) return;
          clearTimeout(W.t);
          W.ack = false;
          W[name] = quoteField(amount, pl.qd);
          renderNew(W.cluster);
        } : null});
  }
  // Saving is explicit. A restored draft always starts at step 1, even if it
  // was saved on Review. Discard stale metadata checks and transaction state.
  const draftTime = t => new Date((t - new Date(t * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 19);
  function savedWizard(cluster, wallet) {
    try {
      const mine = loadDraft(cluster, wallet, draftTime);
      if (mine) return { ...mine, wallet };
      const guest = wallet ? loadDraft(cluster, null, draftTime) : null;
      return guest && { ...guest, wallet: null };
    } catch { return { invalid: true, wallet }; }
  }
  function draftBar(message = "") {
    const host = $("wizardDraft");
    if (!host) return;
    const c = W.cluster, wallet = me(), saved = savedWizard(c, wallet);
    const note = saved?.invalid ? "A saved draft could not be read." : saved ?
      `${wallet && !saved.wallet ? "Guest draft" : "Saved here"} · ${date(saved.updated)}` :
      "Save this form on this device. No signature needed.";
    host.innerHTML = `<span role="status">${esc(message || note)}</span>
      <div><button type="button" id="wSave">${saved && saved.wallet === wallet ? "Update draft" : "Save draft"}</button>
      ${saved && !saved.invalid ? '<button type="button" id="wResume">Resume</button>' : ""}
      ${saved ? '<button type="button" id="wRemove">Delete draft</button>' : ""}</div>`;
    const same = () => W.cluster === c && me() === wallet && isWizard() && host.isConnected;
    $("wSave").onclick = () => {
      if (!same()) return;
      if ([W.newProject, W.saleProject].some(p => p.busy)) return draftBar("Wait for the artwork to finish loading.");
      try {
        const { updated } = saveDraft({...W,capMode:plan().capPolicy.mode}, wallet, Math.floor(Date.now() / 1000));
        W.localDraft = { updated, wallet, cluster: c };
        draftBar("Draft saved on this device. Resume starts at step 1.");
      } catch { draftBar("Draft not saved. Check the fields, artwork size and browser storage."); }
    };
    if ($("wResume")) $("wResume").onclick = () => {
      if (!same()) return;
      let current;
      try { current = loadDraft(c, saved.wallet, draftTime); } catch {}
      if (!current) return draftBar("Cannot read this draft. Please save again.");
      const { tm, newProject, saleProject, ...fields } = current.form;
      resetWizard(c);
      Object.assign(W, fields, { directoryRead: true, localDraft: { updated: current.updated, wallet: saved.wallet, cluster: c } });
      Object.assign(W.tm, tm);
      Object.assign(W.newProject, newProject);
      Object.assign(W.saleProject, saleProject);
      W.pAdv = W.handover;
      W.tokenOpen = tokenPlan(W,creating(),false).custom;
      W.linkOpen = !!tm.uri;
      draftNotice = "Draft restored. Check the mint, dates, amounts and recipients before signing." +
        (W.handover ? " This draft includes a protocol handover." : "");
      renderNew(c);
      if (W.mint) readMint();
      if (W.handover && M.isKey(W.pp)) readProto();
    };
    if ($("wRemove")) $("wRemove").onclick = () => {
      if (!same() || !window.confirm("Delete the saved draft on this device? The current form will stay open.")) return;
      try {
        localStorage.removeItem(draftKey(c, saved.wallet));
        W.localDraft = null;
        draftBar("Local draft deleted. The current form is unchanged.");
      } catch { draftBar("Could not delete the saved draft."); }
    };
  }
  function updateSavedWizard(saved, complete) {
    if (!saved) return;
    try {
      const { cluster, wallet, updated } = saved;
      if (loadDraft(cluster, wallet, draftTime)?.updated !== updated) return;
      if (complete) localStorage.removeItem(draftKey(cluster, wallet));
      else {
        const record = saveDraft({...W,capMode:plan().capPolicy.mode}, wallet, Math.floor(Date.now() / 1000));
        saved.updated = record.updated;
        draftNotice = "Draft updated with the created mint. Resume will use that mint.";
      }
    } catch {
      toast("Local draft", "Could not update the saved draft. Check the existing mint before creating another token.", "bad");
    }
  }
  function renderNew(cluster) {
    if (!clusters().length) { $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a><div class="bhead"><h1>${createTitle}</h1></div>${notDeployed()}`; return; }
    if (cluster && W.cluster && cluster !== W.cluster) resetWizard(cluster);
    W.cluster = cluster || W.cluster || clusters()[0].cluster;
    const restoreFocus = wizardFocus();
    const showPrice=location.hash==="#price";
    if (showPrice) {
      W.step=1;
      history.replaceState(history.state,"",location.pathname+location.search);
    }
    if (location.hash.startsWith("#draft=")) {
      const hash = location.hash;
      history.replaceState(history.state, "", location.pathname + location.search);
      const c = W.cluster;
      resetWizard(c);
      try {
        const { tm, ammV2Fees, walletCapBps, ...terms } = readDraft(hash, c);
        W.capMode = walletCapBps ? "dynamic" : terms.walletCap || terms.venue !== LV.AMM_V2 ? "fixed" : "off";
        if (walletCapBps) W.walletCapPct = capRate(walletCapBps);
        if (ammV2Fees) {
          W.nativeFees = nativeFeeForm(ammV2Fees);
          W.nfAdvanced = !!(ammV2Fees.virtualA || ammV2Fees.virtualB || ammV2Fees.activationDelay || ammV2Fees.adjustable);
        }
        const {extensions, ...base} = tm;
        Object.assign(W, terms);
        Object.assign(W.tm, base);
        if (tm.mode === "new") {
          W.tokenOptions = tokenForm(extensions);
          W.customToken = false;
        }
        W.tokenOpen = !!terms.customToken || terms.mintMode === 2;
        draftNotice = "Agent draft loaded. Check each token authority, pool setting, date, amount and recipient before signing.";
      } catch { draftNotice = "Invalid draft or wrong network. Start again with a blank form."; }
    }
    // A directory referral suggests only an address. Never accept a query
    // parameter as a handover, a build hash, a seed, or an allocation.
    if (W.cluster === "mainnet-beta" && !W.directoryRead) {
      W.directoryRead = true;
      const query = new URLSearchParams(location.search);
      const program = query.get("program");
      if (query.getAll("program").length === 1 && program.length <= 44 && program !== M.SYSTEM && M.isKey(program) && !W.handover) {
        W.directoryProgram = program;
        W.pAdv = true;
      }
    }
    if (W.wallet !== me()) {
      if (W.localDraft?.wallet && W.localDraft.wallet !== me()) W.localDraft = null;
      W.wallet = me();
      W.ack = false;
      W.tok = null;
      W.seq = (W.seq || 0) + 1;
    }
    readMinimum(W.cluster);
    if (W.venue == null) W.venue = LV.creationVenues(pinOf(W.cluster)).find((v) => pinOf(W.cluster).programs.some((p) => p.venue === v)) ?? null;
    if (!W.start) setOpen("earliest");
    W.far = Math.max(W.far || 0, W.step);
    if (W.tiersFor && W.tiersFor !== W.cluster) { W.tiers = null; W.tier = null; W.tiersFor = null; }
    if (W.venue === LV.CPMM && !W.tiers) loadTiers();
    const pl = plan(), c = W.cluster, review = W.step === STEPS.length - 1;
    const economics=draftProjection(pl);
    const nav = W.step === 0 && creating() ? "" : `<div class="wnav">
      ${W.step ? '<button class="go ghost" id="wBack" type="button">Back</button>' : ""}
      ${!review ? `<button class="go" id="wNext" type="button">Next · ${STEPS[W.step + 1]} ${icon("arrow")}</button>`
        : `<button class="go" id="wGo" type="button"${pl.ok && W.ack ? "" : " disabled"}>Announce Fair Launch</button>`}
      </div>`;
    $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a>
      <div class="bhead wizard-head">
        <div class="wtitle"><h1>${createTitle}</h1>${clusterChip(c)}</div>
        <p class="lsub">Set your supply, pricing and pool. Announce in step 4. Creating a new token requires a separate transaction in step 1.</p>
        ${clusters().filter((k) => k.cluster !== c).map((k) => `<a href="${B}/new/${esc(k.cluster)}">Start over on ${esc(clusterName(k.cluster))}${isTest(k.cluster) ? " (test tokens)" : " (real funds)"} →</a>`).join("")}
      </div>
      <div class="wizard-draft" id="wizardDraft"></div>
      ${draftNotice ? `<p class="msg">${esc(draftNotice)}</p>` : ""}
      ${W.directoryProgram && !W.handover ? `<div id="wDirectory" class="sb-protocol">
        <b>Protocol from the Directory</b> ${evidenceLinks(W.directoryProgram)}<br>
        <code>${esc(W.directoryProgram)}</code><br>
        Handover is off. In step 3, opt in to use this program. The program must be frozen and its code must match at launch.
        <button id="wDismissProgram" type="button" class="sb-link">Dismiss</button>
      </div>` : ""}
      <ol class="wsteps2" id="wSteps" aria-label="Fair Launch steps">${STEPS.map((label, i) => {
        const now = i === W.step, done = i <= W.far && !pl.S[i].length && (i !== 3 || W.ack);
        return `<li class="${now ? "now" : done ? "done" : ""}" data-step="${i}"><button type="button"${now ? ' aria-current="step"' : ""}><i aria-hidden="true">${done && !now ? "✓" : i + 1}</i><span>${label}</span></button></li>`;
      }).join("")}</ol>
      <div class="wiz2">
        <section class="card panel" id="wPanel" aria-label="${STEPS[W.step]}">${pl.previewOnly ? `<div class="w-preview-only" role="status">${esc(pl.P[2][0] || pl.P[4][0])}</div>` : ""}${stepHtml(pl,economics)}
          <div class="msgs" role="status" id="wProblems">${problemsHtml(pl)}</div>${nav}
        </section>
        <aside class="card panel wsum" aria-label="Fair Launch preview">
          <div id="wSum">${summaryHtml(pl)}</div>
          ${c==="mainnet-beta"?research.html:""}
        </aside>
      </div>`;
    if(c==="mainnet-beta") {
      const pin=pinOf(c);
      const selected=pl.scheduled ? pl.release : pl.limited ? LV.capProgram(pin,W.venue)
        : pin.programs.find(p=>p.venue===W.venue && !p.walletCaps && !p.scheduled);
      research.bind($("wResearch"),{read:ids=>read(c)(ids),suggestion:W.directoryProgram,program:selected?.program});
    }
    wireNew();
    draftBar();
    hydrateBadges($("launch"));
    previewProfile($("prReview"), currentProject());
    fillPreview();
    economics?.bind($("pricePreview"));
    restoreFocus();
    if (showPrice) $("wSoft")?.focus({preventScroll:true});
  }
  function problemsHtml(pl) {
    if (W.step === 0 && !pl.m) return ""; // The token editor has its own validation.
    const steps = W.step === 3 ? pl.S.slice(0, 3).map((issues, i) => issues.length ?
      `<button type="button" class="wfix" data-fix="${i}"><b>${STEPS[i]}</b><span>${esc(issues[0])}</span>${icon("chevron")}</button>` : "").join("") : "";
    const messages = W.step === 1 ? pl.P[5] : pl.S[W.step];
    const here = messages.map(t => `<div class="msg ${/^Reading/.test(t) ? "" : "warn"}">${esc(t)}</div>`).join("");
    return steps + here + (W.step ? pl.warn.map(t => `<div class="msg bad">${esc(t)}</div>`).join("") : "");
  }
  const check = (ok, text) => `<div class="ck ${ok === true ? "good" : ok === false ? "bad" : "none"}"><i>${ok === true ? "✓" : ok === false ? "✗" : "·"}</i><span>${text}</span></div>`;
  const pick = (attr, cur, opts) => `<div class="lquick">${opts.map(([v, label]) => `<button type="button" ${attr}="${esc(v)}" aria-pressed="${String(cur) === String(v)}">${label}</button>`).join("")}</div>`;
  function stepHtml(pl,economics) {
    const t = W.tok, m = t?.mint, c = W.cluster, qn = W.quote ? "USDC" : "SOL", d = m?.decimals ?? 0, f = (n) => fmt(n, d, 2), pin = pinOf(c);
    const s = [
      () => `<h3>Choose your token</h3>
        <p class="fl-guide">Use an existing mint or create a token here. You can preview pricing before creating a mint.</p>
        <div class="token-modes" role="group" aria-label="Token source">${[["new", "Create a new token"], ["old", "I already have a token"]].map(([v, n]) => `<button type="button" data-tmode="${v}" aria-pressed="${W.tm.mode === v}">${n}</button>`).join("")}</div>
        ${creating() ? newTokenHtml(pl) : `${W.tm.mode === "new" && W.tm.made && W.tm.made === W.mint ? `<div class="msg ok">Token created: <code class="wrap">${esc(W.mint)}</code>. Next, set up the Fair Launch. Announcing sends the supply to the sale vault. Check the current token authorities below.</div><button type="button" id="anotherToken" class="linkbtn">Create another token</button>` : `<div class="field"><label for="wMint">Mint address</label><input id="wMint" spellcheck="false" autocomplete="off" value="${esc(W.mint)}" placeholder="the token's mint address"></div>
        <p class="note">Your wallet must hold the entire supply. Announcing moves it into the program’s vault.</p>`}
        ${!m ? (W.mint ? `<div class="msg${t?.problems ? " bad" : ""}" role="status">${t?.problems ? esc(t.problems.join(" ")) : "Reading the mint…"}</div>` : "") : `<div class="cks">${check(true, `${m.program === "2022" ? "Token-2022" : "SPL Token"}, ${m.decimals} decimals${t.name?.name ? `, named “${esc(t.name.name)}”${t.name.symbol ? ` (${esc(t.name.symbol)})` : ""} by its maker${t.name.metaplex ? " (Metaplex metadata)" : ""}` : ""}`)}
          ${check(m.supply > 0n, `Supply ${f(m.supply)}`)}${m.freezeAuthority && pl.token.custom ? check(null, "Existing freeze authority retained") : check(!m.freezeAuthority ? true : m.freezeAuthority === me() ? null : false, m.freezeAuthority ? (m.freezeAuthority === me() ? "Freeze authority: yours. The Announce transaction revokes it first." : `Freeze authority ${esc(short(m.freezeAuthority))}: the program refuses a mint that can freeze accounts.`) : "No freeze authority")}
          ${W.mintMode === 2 ? check(null, esc(authorityLabel(2,m.mintAuthority))) : check(!m.mintAuthority ? true : m.mintAuthority === me() ? null : false, m.mintAuthority ? (m.mintAuthority === me() ? `Mint authority: yours. The Announce transaction ${W.mintMode ? "moves it to the launch's authority, for the protocol" : "revokes it first: no one can ever make more"}.` : `Mint authority ${esc(short(m.mintAuthority))}: it must be revoked (or yours) first.`) : "No mint authority: the supply is fixed")}
          ${check(pl.token.custom ? null : m.program !== "2022" || !m.extensions.some((e) => e !== "metadata pointer" && e !== "token metadata"), m.program === "2022" ? `Extensions: ${m.extensions.length ? esc(m.extensions.join(", ")) : "none"}${pl.token.custom ? "" : " (metadata pointer and token metadata only)"}` : "No extensions (SPL Token)")}
          ${check(me() ? t.held === m.supply : null, me() ? `This wallet holds ${f(t.held ?? 0n)} of it` : "Connect the wallet that holds the supply")}</div>`}`}
        ${tokenEditor(W, pl.token, false, esc)}
        ${m ? tokenDetails(extensionRows(t.creatorMint,t.epoch), tokenWarnings(t.creatorMint,W.mintMode), esc) : ""}
        ${W.tm.mode === "old" && m ? projectEditor(W.saleProject, esc, true) : ""}`,
      () => `<h3>Set the sale terms</h3>
        <p class="fl-guide">Set both caps before announcing. They stay fixed after announcement.</p>
        <div class="field"><label>Contribution currency</label><div class="opts two">${[[0, "SOL", "Contributions and refunds use SOL."], [1, pl.usdcReady ? "USDC" : "USDC · Preview", "Circle can freeze USDC accounts and block refunds or claims."]].map(([v, n, d2]) => `<button type="button" class="opt" data-quote="${v}" aria-pressed="${W.quote === v}"><b>${n}</b><span>${d2}</span></button>`).join("")}</div></div>
        ${capEditor(pl)}
        ${walletEditor(W,pl,qn,esc,fmt,pick)}
        <div class="field"><label>When the maximum is reached</label><div class="opts two">${[[0, "Split proportionally", "Everyone can join until the close. The same share of each contribution goes into the launch."], [1, isTest(c) || pl.release ? "First come, first served" : "First come, first served · Preview", isTest(c) ? "Deposits stop at the cap. Anyone can finalize early." : "Deposits stop at the cap. Finalization waits for the announced close."]].map(([v, n, d2]) => `<button type="button" class="opt" data-fill="${v}" aria-pressed="${W.fill === v}"><b>${n}</b><span>${d2}</span></button>`).join("")}</div></div>
        ${economics?.body||'<div class="ec-guide">Choose your token supply and enter both caps to preview the allocation, opening price and pool.</div>'}
        <h3 class="sub">Sale schedule</h3>
        <div class="frow"><div class="field"><label for="wStart">Opens</label>${pick("data-open", W.openPick, [["earliest", `Soonest (${span(pin.notice)} notice)`], ["2", "In 2 days"], ["7", "In a week"]])}<input id="wStart" type="datetime-local" value="${esc(W.start)}"></div>
          <div class="field"><label for="wEnd">${W.fill && pl.scheduled ? "Earliest launch" : "Closes"}</label>${pick("data-len", W.lenPick, [["1", "After 1 day"], ["3", "After 3 days"], ["7", "After a week"]])}<input id="wEnd" type="datetime-local" value="${esc(W.end)}"></div></div>
        ${pl.start && pl.end ? `<ol class="track">${[["Announce", nowOn(c)], ["Opens", pl.start], [W.fill && pl.scheduled ? "Launch from" : "Closes", pl.end], ["Last day to launch", pl.end + pin.window]].map(([n, tt], i) => `<li class="${i ? "" : "done now"}"><b>${n}</b><span class="num">${date(tt)}</span></li>`).join("")}</ol>` : ""}
        <p class="note">Times are local to you. The notice is at least <b>${span(pin.notice)}</b> on ${esc(clusterName(c))}. Open within 30 days and run for up to 30 days. Anyone can finalize for ${span(pin.window)} after closing. After that, an unfinished sale opens for refunds. ${pl.walletCapBps ? "A small opening allowance can lower the minimum contribution." : `The minimum contribution is ${W.quote ? "1 USDC" : "0.01 SOL"}.`}</p>`,
      () => `<h3>Choose a liquidity pool</h3>
        <p class="fl-guide">This is where trading opens if the sale succeeds. Check who can withdraw liquidity and collect trading fees.</p><div class="opts">${LV.creationVenues(pin).map((v) => { const on = pin.programs.some((p) => p.venue === v); return `<button type="button" class="opt" data-venue="${v}" aria-pressed="${W.venue === v}"${on ? "" : " disabled"}><b>${VENUE_PICK[v][0]}${v === LV.creationVenues(pin)[0] ? ' <span class="rec">Recommended</span>' : ""}</b><span>${v === LV.AMM_V2 && LV.scheduledProgram(pin, v, pl.limited)?.configurableFees ? "Choose a fee schedule, virtual reserves and position settings." : VENUE_PICK[v][1]}${on ? "" : " Not deployed on this network."}</span></button>`; }).join("")}</div>
        ${W.venue && LV.creationVenues(pin).includes(W.venue) ? poolHtml(pl) : ""}
        <h3 class="sub">Team share <small>optional</small></h3>
        <p class="note">Set aside up to 10% of the token supply. Team tokens vest over 182.5 days after launch. <b>You receive none of the money raised directly.</b> ${pl.validPoolShare ? `The pool gets ${pl.bps / 100}% of the funds used.` : "Check the pool share."} Lean takes 5% of the accepted ${qn}. No sale tokens go to Lean.${W.handover && pl.validPoolShare ? " The remaining share goes to your protocol." : ""}</p>
        <div class="frow"><div class="field"><label for="wTeam">Team, % of supply (0 to 10)</label><input id="wTeam" inputmode="decimal" value="${esc(W.teamPct)}"></div>${pctBps(W.teamPct) ? `<div class="field"><label for="wTeamTo">Paid to (a wallet)</label><input id="wTeamTo" spellcheck="false" value="${esc(W.team)}" placeholder="a wallet address"></div>` : `<p class="note" style="align-self:end">No team share: no one receives team tokens.</p>`}</div>
        ${pl.solved ? `<h3 class="sub">Who gets the supply</h3>${stack(pl.table.map(([k, n]) => [KIND[k][0], n, KIND[k][1]]), pl.supply)}<table class="t"><thead><tr><th>to</th><th>tokens</th><th>share</th></tr></thead><tbody>${pl.table.map(([k, n]) => `<tr><td><span class="sw" style="background:${KIND[k][1]}"></span>${KIND[k][0]}</td><td class="num">${f(n)}</td><td class="num">${pct(n, pl.supply)}</td></tr>`).join("")}
          <tr class="sum"><td>Total</td><td class="num">${f(pl.solved.supply)}</td><td class="num ${pl.table.reduce((a, [, n]) => a + n, 0n) === pl.solved.supply ? "good" : "bad"}">${pct(pl.table.reduce((a, [, n]) => a + n, 0n), pl.solved.supply)} ${pl.table.reduce((a, [, n]) => a + n, 0n) === pl.solved.supply ? "✓" : "✗"}</td></tr></tbody></table>
          <p class="note">The token allocation uses the same proportion as the pool’s share of the raise.${pl.burn ? ` This supply does not split exactly, so the Announce transaction first burns ${pl.burn} base unit (${f(pl.burn)}) from your account.` : ""}</p>` : m ? "" : `<p class="note">Choose the token first.</p>`}
        ${economics?.body||""}
        <details class="wadv" id="pAdv"${W.handover || W.pAdv ? " open" : ""}><summary>Advanced: hand part of the launch to a protocol program</summary>
          <label class="check"><input type="checkbox" id="wHand"${W.handover ? " checked" : ""}> <span>Hand part of the supply and of the raise to a protocol program (pinned by its id and the hash of its bytes)</span></label>
          ${W.handover ? `<div class="frow"><div class="field"><label for="wProto">Protocol, % of supply</label><input id="wProto" inputmode="decimal" value="${esc(W.protoPct)}"></div><div class="field"><label for="wBps">Pool's share of the raise, % (at most 95)</label><input id="wBps" inputmode="decimal" value="${esc(W.bps)}"></div></div>
          ${pl.validPoolShare ? `<p class="note">The accepted funds split into a 5% fee, ${pl.bps / 100}% to the pool and ${(9500 - pl.bps) / 100}% to the protocol.</p>` : ""}${protoHtml(pl)}` : ""}</details>`,
      () => `<h3>Review your Fair Launch</h3>
        <p class="fl-guide">Check the mint, dates and recipients carefully. Announcing fixes the terms and moves the entire supply into the vault.</p>${plainHtml(pl)}
        <section id="prReview" class="project-details" hidden></section>
        ${customSale() ? '<small class="hint">You will review and publish these details before signing the announcement transaction. The sale stores a reference to the project file. The original mint stays unchanged.</small>' : ""}
        ${economics?.body||""}
        ${dx("Everything that goes on chain", "Read the final terms and destinations", reviewHtml(pl), false)}
        <label class="check"><input type="checkbox" id="wAck"${W.ack ? " checked" : ""}> <span>I understand that Announce deposits the supply into the launch vault, less any transfer tax. Sale terms are fixed. Token authorities can still exercise their powers. I can take the supply back only before the sale opens, or once refunds open.${isTest(c) ? "" : " This is mainnet."}</span></label>`,
    ];
    return s[W.step]();
  }
  /** The pool's fee and the LP's fate (step "Pool & team"), for the venue chosen. */
  function poolHtml(pl) {
    const v = W.venue, lp = pl.terms.lpLock, fee = v === LV.CPMM
      ? (W.tiers ? (W.tiers.length ? `<div class="lquick">${W.tiers.map((t) => `<button type="button" data-tier="${esc(t.address)}" aria-pressed="${W.tier === t.address}">${esc(pctOf(t.fee, 1_000_000))}</button>`).join("")}</div><small class="hint">Raydium's fee tiers, read from the chain. Most launches use 0.25% or 1%. The liquidity's share of these fees goes to whoever holds the LP's fee rights.</small>` : `<div class="msg warn">No Raydium fee tier open to new pools was found on this network.</div>`) : `<div class="msg"><span class="spin"></span>Reading Raydium's fee tiers…</div>`)
      : v === LV.DAMM ? `<div class="field"><label for="wDFee">Trading fee, %</label><input id="wDFee" inputmode="decimal" value="${esc(W.dfee)}">${pick("data-dfee", W.dfee, [["0.25", "0.25%"], ["1", "1%"], ["2", "2%"], ["5", "5%"]])}<small class="hint">From 0.01% to 10%.</small></div>
        <label class="check"><input type="checkbox" id="wAnti"${W.anti ? " checked" : ""}> <span><b>Anti-sniper fee:</b> start higher, then fall to the trading fee minute by minute. Bots buying in the first moments pay more.</span></label>
        ${W.anti ? `<div class="frow"><div class="field"><label for="wAStart">Starting fee, % (at most 50)</label><input id="wAStart" inputmode="decimal" value="${esc(W.aStart)}"></div><div class="field"><label for="wAMin">Falls over, minutes (at most 1,440)</label><input id="wAMin" inputmode="numeric" value="${esc(W.aMin)}"></div></div>` : ""}
        <label class="check"><input type="checkbox" id="wDyn"${W.dyn ? " checked" : ""}> <span><b>Dynamic fee:</b> Meteora adds a little when the price moves fast (at most a fifth of the trading fee).</span></label>
        <label class="check"><input type="checkbox" id="wQOnly"${W.qOnly ? " checked" : ""}> <span><b>Collect fees in ${W.quote ? "USDC" : "SOL"} only</b> (recommended): fee earners are paid in ${W.quote ? "USDC" : "SOL"}, not in your token.</span></label>`
      : v === LV.AMM_V2 ? `${nativeFeeEditor(pl.native, W.nativeFees, W.quote ? "USDC" : "SOL", lp === 0, esc)}<div class="msg warn">${AMM_WARNING}</div>`
      : `<p class="note">This sale opens a pool on the frozen Lean AMM v1 program with a fixed 1% trading fee.</p>`;
    const lpOpts = (v === LV.AMM ? [[2, "Burned", "The LP tokens are destroyed. No holder can use them to withdraw liquidity. Fees stay in the pool."], [1, "Unlocked, to a wallet", "Whoever you name can withdraw the liquidity at any time. Buyers see this in red."]]
      : [[0, v === LV.AMM_V2 ? "Locked at launch" : "Permanently locked", "The venue locks the liquidity. You choose who collects its share of trading fees. Venue programs can change."], [1, "Unlocked, to a wallet", "Whoever you name can withdraw the liquidity at any time. Buyers see this in red."]]);
    const to = lp === 2 ? "" : `<div class="field"><label>${lp === 0 ? "Its trading fees go to" : "The LP goes to"}</label><div class="lquick">${[...(W.handover ? [["proto", "Your protocol program"]] : []), ["me", "Your wallet"], ["other", "Another wallet"]].map(([k, n]) => `<button type="button" data-lpto="${k}" aria-pressed="${W.lpTo === k}">${n}</button>`).join("")}</div>
        ${W.lpTo === "other" ? `<label for="wLpOther">${lp === 0 ? "Trading fee recipient" : "Liquidity recipient"}</label><input id="wLpOther" spellcheck="false" value="${esc(W.lpOther)}" placeholder="a wallet address">` : ""}
        <small class="hint">${W.lpTo === "proto" ? `Recommended when your program is built to ${lp === 0 ? `claim fees with the ${v === LV.DAMM || v === LV.AMM_V2 ? "position NFT" : "fee key NFT"}` : "hold the LP"}: this page cannot check that it is. It goes to your program's destination ${pl.protocol ? esc(short(pl.protocol.destination)) : "(choose the program below)"}.` : W.lpTo === "me" ? `${me() ? esc(short(me())) : "Connect your wallet"}: ${lp === 0 ? `it receives ${v === LV.DAMM || v === LV.AMM_V2 ? "the position's NFT" : "Raydium's fee key NFT"}, which collects the fees (it can be passed on).` : v === LV.AMM_V2 ? "it receives the unlocked position NFT." : "it receives the LP tokens."}` : "Any wallet."}</small></div>`;
    return `<h3 class="sub">Trading fee</h3>${fee}
      <h3 class="sub">Liquidity</h3>
      <div class="wg-pool">
        <b>${v===LV.AMM?"Lean AMM v1":LV.VENUES[v]}</b>
        <span>${pl.validPoolShare?(pl.bps/100)+"% of accepted "+(W.quote?"USDC":"SOL")+" to the pool":"Check the pool share"}</span>
        <span>${lp===2?"LP tokens burned":lp===0?"Liquidity locked":"LP holder can withdraw"}</span>
      </div>
      <div class="opts two">${lpOpts.map(([k, n, d2]) => `<button type="button" class="opt" data-lp="${k}" aria-pressed="${lp === k}"><b>${n}</b><span>${d2}</span></button>`).join("")}</div>${to}
      ${lp === 1 ? `<div class="msg bad">Unlocked: the LP's holder can remove the pool's liquidity at any time after launch. Every page showing this launch says so in red.</div>` : ""}`;
  }
  /** The protocol program's fields (in the advanced part of "Pool & team"). */
  function protoHtml(pl) {
    return `<p class="note">An executable program of the upgradeable loader, frozen, of at most 1 MiB, pinned by its id and the SHA-256 of its bytes. At Finalize the launch program checks on chain that it is frozen and still of exactly these bytes before handing anything over; otherwise Finalize fails and refunds open at the deadline.</p>
      <div class="field"><label for="wPp">Program id</label><input id="wPp" spellcheck="false" value="${esc(W.pp)}"></div><div id="wPcheck">${pcheckHtml()}</div>
      <div class="field"><label for="wHash">The SHA-256 you expect (optional: checked against the chain)</label><input id="wHash" spellcheck="false" value="${esc(W.phash)}" placeholder="hex, 64 characters"></div>
      <div class="field"><label for="wSeed">Destination seed (text, at most 32 bytes)</label><input id="wSeed" spellcheck="false" value="${esc(W.seed)}" placeholder="e.g. treasury"></div>
      ${pl.protocol ? `<div class="facts"><div><span>Destination</span><b><code class="wrap">${esc(pl.protocol.destination)}</code></b></div><div><span>Bump</span><b>${pl.protocol.destBump}</b></div></div>` : ""}
      <label class="check"><input type="checkbox" id="wMintMode"${W.mintMode === 1 ? " checked" : ""}> <span>Hand the mint authority to the protocol (it can then mint; whether and how much is its own property)</span></label>
      ${W.mintMode === 1 ? `<p class="msg warn">${HANDOVER_WARNING}</p>` : ""}
      <p class="note">To give the protocol the LP or its trading fees, choose "Your protocol program" under Liquidity above.</p>`;
  }
  /** The planned launch as the display helpers take a launch (lpFate, feeWords), and its CPMM tier. */
  const planned = (pl) => ({ l: { venue: W.venue, quote: W.quote, launcher: me(), terms: { ...pl.terms, ...(pl.native?.error ? { ammV2Fees: null } : {}), cliff: BigInt(pl.terms.cliff ?? 0), reduction: BigInt(pl.terms.reduction ?? 0), period: BigInt(pl.terms.period ?? 0), periods: pl.terms.periods ?? 0 },
    lpToProtocol: W.lpTo === "proto" && !!pl.protocol && pl.terms.lpDest === pl.protocol.destination }, tier: (W.tiers || []).find((t) => t.address === W.tier) });
  /** The launch in a few sentences, with its own numbers. */
  function plainHtml(pl) {
    if (!pl.solved || !pl.soft || !pl.hard || !pl.start || !pl.end || !W.venue) return `<p class="note">Finish the steps below before announcing.</p>`;
    const d = pl.m.decimals, qn = W.quote ? "USDC" : "SOL", nm = W.tok?.name, sy = nm?.symbol ? esc(nm.symbol) : "tokens", pp = (k) => pl.table.find(([x2]) => x2 === k)?.[1] || 0n;
    return `<div class="lplain"><p>You launch <b>${fmt(pl.supply, d)} ${sy}</b>${nm?.name ? ` (“${esc(nm.name)}”)` : ""}: <b>${pct(pp(LV.PRESALE), pl.supply)}</b> to contributors, <b>${pct(pp(LV.POOL), pl.supply)}</b> into the pool${pp(LV.TEAM) ? `, <b>${pct(pp(LV.TEAM), pl.supply)}</b> to your team over about 6 months` : ""}${pp(LV.PROTOCOL) ? `, <b>${pct(pp(LV.PROTOCOL), pl.supply)}</b> to the protocol program` : ""}.</p>
      <p>The sale runs from <b>${date(pl.start)}</b> to <b>${date(pl.end)}</b>, in ${qn}. It launches if at least <b>${fmt(pl.soft, pl.qd)} ${qn}</b> comes in; ${W.fill ? `it stops at <b>${fmt(pl.hard, pl.qd)} ${qn}</b> (first come, first served) ${pl.scheduled ? "and can only be finalized from the scheduled close" : "and can launch as soon as it is full"}` : `above <b>${fmt(pl.hard, pl.qd)} ${qn}</b>, contributions are scaled down`}. The token's price will be between <b>${sig(price(pl.soft, pl.solved.presale, d, pl.qd))}</b> and <b>${sig(price(pl.hard, pl.solved.presale, d, pl.qd))} ${qn}</b>.</p>
      ${pl.walletCap ? `<p>Each wallet’s limit is <b>${walletLabel(pl,qn,fmt)}</b> across all contributions.${pl.walletCapBps ? " It grows with gross deposits above the soft cap." : ""} The limit applies before refunds.</p>` : ""}
      <p>At launch, ${W.handover ? `${(pl.bps / 100).toFixed(2)}%` : "95%"} of the money opens a <b>${VENUE_PICK[W.venue][0]}</b> pool (${esc(feeWords(planned(pl).l, planned(pl).tier))}), and ${pl.terms.lpLock !== 2 && !pl.terms.lpDest ? "the LP goes to the destination you name" : esc(lpFate(planned(pl).l).line)}. Lean takes 5% of the accepted ${qn} and zero sale tokens.${W.handover ? ` The protocol receives the remaining ${(9500 - pl.bps) / 100}% of funds used.` : ""} <b>You receive none of the money raised</b> directly${pl.terms.lpLock === 0 && pl.terms.lpDest === me() ? ", but you earn the locked liquidity's trading fees" : ""}.</p>
      <p>Before the sale opens or once refunds open, you can reclaim the remaining vault tokens subject to any mint controls and transfer tax.</p></div>`;
  }
  /** The new token's form (step 1, "Create a new token"): name, symbol, supply and picture link; the rest under "Advanced". */
  function newTokenHtml(pl) {
    const tm = W.tm, d = Number(tm.decimals), sup = Number.isInteger(d) && d >= 0 && d <= 9 ? parse(tm.supply, d) : null;
    const P = LM.problems({ program: tm.program, name: tm.name, symbol: tm.symbol, uri: tm.uri, decimals: d, supply: sup ?? 0n });
    const issue = projectProblem(W.newProject, tm.uri.trim());
    if (issue) P.push(issue);
    P.unshift(...pl.token.problems);
    if (pl.previewOnly || pl.native?.error) P.unshift(pl.native?.error || "Choose supported sale terms before creating a token.");
    if (pl.limited && !(pl.walletCapBps && !W.soft && !W.hard)) P.push(...pl.P[3]);
    return `<div class="frow"><div class="field"><label for="tName">Name</label><input id="tName" value="${esc(tm.name)}" placeholder="My Protocol" maxlength="32"></div><div class="field"><label for="tSym">Symbol</label><input id="tSym" value="${esc(tm.symbol)}" placeholder="MYP" maxlength="10"></div></div>
      <div class="field"><label for="tSup">Total supply</label><input id="tSup" inputmode="decimal" value="${esc(tm.supply)}">${pick("data-tsup", tm.supply, [["1000000", "1 million"], ["100000000", "100 million"], ["1000000000", "1 billion"]])}<small class="hint">You’ll divide the supply in step 3.</small></div>
      ${projectEditor(W.newProject, esc, false, tm.uri.trim())}
      <details class="wadv" id="prLink"${W.linkOpen || tm.uri ? " open" : ""}>
        <summary>Use an existing metadata file</summary>
        <div class="field"><label for="tUri">Metadata JSON link</label><input id="tUri" spellcheck="false" value="${esc(tm.uri)}" placeholder="https://… or ipfs://…">
        <small class="hint">You can use a public JSON file with an image URL if your wallet cannot sign upload messages. ${tm.lock ? "The link locks when you create the token." : "The link can be updated later."}</small></div>
        <button type="button" class="linkbtn" id="prTest"${!tm.uri.trim() ? " disabled" : ""}>Check metadata &amp; image</button>
        <div id="prTestResult" role="status" class="hint"></div>
      </details>
      <details class="wadv" id="tAdv"${W.tmAdv ? " open" : ""}><summary>Token settings · ${tm.program === '2022' ? 'Token-2022' : 'SPL Token'}, ${esc(tm.decimals)} decimals, metadata ${tm.lock ? 'locked' : 'editable'}</summary>
        <div class="opts two">${[["2022", "Token-2022", "Name and symbol stored in the token itself."], ["spl", "SPL Token", "The classic program; name and symbol in a Metaplex account (Metaplex takes a small fee)."]].map(([v, n, d2]) => `<button type="button" class="opt" data-tprog="${v}" aria-pressed="${tm.program === v}"><b>${n}</b><span>${d2}</span></button>`).join("")}</div>
        <div class="field"><label for="tDec">Decimals</label><input id="tDec" inputmode="numeric" value="${esc(tm.decimals)}"></div>
        <label class="check"><input type="checkbox" id="tLock"${tm.lock ? " checked" : ""}> <span>Permanently lock the name, symbol and metadata link. The contents of an external link may still change.</span></label></details>
      ${tokenEditor(W,pl.token,true,esc)}
      <div class="token-review">
        <p>${sup ? `<b>${fmt(sup, d, d)} tokens, minted to this wallet.</b> ` : ""}${W.tokenOptions.freeze ? "" : "No freeze authority. "}Mint authority stays with your wallet until announcement. ${esc(authorityLabel(W.mintMode,"your wallet"))}.</p>
        ${P.length ? `<p class="token-tip" role="status">${esc(P[0])}</p>` : ""}
        <button class="go" id="tGo" type="button"${P.length ? " disabled" : ""}>${me() ? hasProject(W.newProject) ? "Review project & token" : "Review token creation" : "Connect wallet to create token"}</button>
      </div>`;
  }
  const draftCaps = () => [W.venue, W.quote, W.fill, W.walletCap, W.capMode, W.walletCapPct, W.soft, W.hard, W.start, W.end, W.nativeFees, W.tokenOptions, W.mintMode, W.customToken];
  async function createTok() {
    const pl = plan();
    if (pl.previewOnly || pl.native?.error || pl.token.problems.length) return;
    const w = me(); if (!w) return askWallet();
    const tm = W.tm, d = Number(tm.decimals), c = W.cluster, kp = Keypair.generate(), mint = kp.publicKey.toBase58();
    clearTimeout(W.t);
    const project = W.newProject, snapshot = () => JSON.stringify([tm, projectFields(project), draftCaps()]);
    const before = snapshot();
    const unchanged = () => isWizard() && W.cluster === c && me() === w && W.step === 0 && W.tm === tm &&
      W.newProject === project && before === snapshot();
    let t, uri = tm.uri.trim();
    if (publishing) return;
    try {
      const issue = projectProblem(project, uri);
      if (issue) throw Error(issue);
      if (pl.limited && !(pl.walletCapBps && !W.soft && !W.hard) && pl.P[3].length) throw Error(pl.P[3][0]);
      await gateCappedDraft({ read: read(c), pin: pinOf(c), venue: W.venue, limited: pl.limited, scheduled: pl.scheduled, quote: W.quote });
      if (!unchanged()) return;
      if (hasProject(project)) {
        const saved = await publishForReview(project, tm.name, tm.symbol, unchanged);
        if (!saved) return;
        uri = saved.uri;
      } else if (uri) await verifyMetadata(uri, { requireImage: true });
      if (!unchanged()) return;
      t = LM.createToken({ launcher: w, mint, program: tm.program, name: tm.name, symbol: tm.symbol, uri, decimals: d, supply: parse(tm.supply, d), lock: tm.lock, extensions: pl.token.extensions }); }
    catch (e) {
      if ($("prPending")) $("prPending").textContent = e.message;
      toast("The token", e.message, "bad"); return;
    }
    if (!(await x.confirmTx("Create the token", [["Cluster", clusterName(c)], ["Program", tm.program === "2022" ? "Token-2022" : "SPL Token"], ["Mint", short(mint)], ["Name", `${tm.name.trim()} (${tm.symbol.trim()})`],
      ["Supply", `${fmt(parse(tm.supply, d), d)} tokens, ${d} decimals, to your account ${short(t.ata)}`], ["Mint authority", w + " until announcement"],
      ["At announcement",authorityLabel(W.mintMode,w)],
      ...extensionRows(pl.token.extensions),
      ...(pl.token.custom ? [["Token controls", tokenWarnings(pl.token.extensions,W.mintMode)]] : []), ["Name and symbol", tm.lock ? "locked for ever" : "changeable by you"],
      ["Metadata", uri || "No image or project details"], ...projectFacts(project),
      ["Rent", `about ${fmt(t.lamports, 9)} SOL${tm.program === "spl" ? ", plus Metaplex's fee" : ""}`]], "This transaction creates the token. Announce the Fair Launch separately in step 4."))) return;
    if (!unchanged()) return;
    await send("Create the token", t.ixs, [kp], c, true);
    if (W.cluster !== c || W.tm !== tm || w !== me()) return;
    W.mint = mint; tm.made = mint; W.tok = null; W.customToken = pl.token.custom;
    updateSavedWizard(W.localDraft, false);
    await readMint();
  }
  function pcheckHtml() {
    const k = W.pcheck;
    if (!M.isKey(W.pp)) return "";
    if (!k) return `<div class="msg"><span class="spin"></span>Reading the program from the chain…</div>`;
    if (k.problem) return `<div class="msg bad">${esc(k.problem)}</div>`;
    return `<div class="cks">${check(k.frozen ? true : null, k.frozen ? "Frozen: an executable program of the upgradeable loader, no upgrade authority" : `Upgradeable by ${esc(short(k.authority))}: Announce refuses it until it is frozen`)}
      ${check(W.phash ? W.phash.toLowerCase() === k.hash : true, `SHA-256 of its ${k.size.toLocaleString("en-US")} bytes on chain: <code class="wrap">${esc(k.hash)}</code>${W.phash ? (W.phash.toLowerCase() === k.hash ? " matches yours" : " is not the one you expect") : ""}`)}
      ${check(null, "Review how this program handles any funds, tokens or permissions it receives.")}
      ${W.cluster==="mainnet-beta" ? evidenceLinks(W.pp) : ""}</div>`;
  }
  function reviewHtml(pl) {
    const pin = pinOf(W.cluster), d = pl.m?.decimals ?? 0, qn = W.quote ? "USDC" : "SOL", p = pl.protocol, rows = [
      ["Currency", qn], ["Venue", W.venue ? LV.VENUES[W.venue] : "–"], ["Window opens", pl.start ? date(pl.start) : "–"], ["Window closes", pl.end ? date(pl.end) : "–"], ["Finalize deadline", pl.end ? date(pl.end + pin.window) : "–"],
      ["Soft cap", pl.soft ? `${fmt(pl.soft, pl.qd)} ${qn}` : "–"], ["Hard cap", pl.hard ? `${fmt(pl.hard, pl.qd)} ${qn}` : "–"], ["Per-wallet limit", walletLabel(pl,qn,fmt)], ["Launch fee", `5% of accepted ${qn} · 0 tokens`], ["Pool's share of what is used", pl.validPoolShare ? `${(pl.bps / 100).toFixed(2)}%` : "Check the pool share"],
      ...pl.table.map(([k, n]) => [`Table: ${KIND[k][0].toLowerCase()}`, `${fmt(n, d, d)} (${n} base units)`]), ["Team recipient", pl.team === LV.NO_TEAM ? "none (no team share)" : pl.team], ...(pl.burn ? [["Burned first", `${pl.burn} base unit, so that the table is the whole supply`]] : []), ["Team vesting", "182.5 days, linear, from the pool's opening"],
      ["Mint", W.mint ? short(W.mint) : "–"], ["Mint authority at Announce", authorityLabel(W.mintMode, pl.m?.mintAuthority)],
      ...extensionRows(W.tok?.creatorMint,pl.epoch),
      ...(W.mintMode === 1 ? [["Mint authority on cancellation",HANDOVER_WARNING]] : []), ["Launcher", me() ? short(me()) : "–"],
      ["Protocol program", p ? short(p.program) : "none"], ...(p ? [["Its SHA-256", `${p.hash.slice(0, 16)}…`], ["Destination (derived on chain)", short(p.destination)], ] : []),
      ["When the maximum is reached", W.fill ? (pl.scheduled ? "deposits stop, launch waits for the scheduled close" : "deposits stop, early launch allowed") : "contributions are scaled down"], ["Trading fee", W.venue ? feeWords(planned(pl).l, planned(pl).tier) : "–"],
      ...nativeRows(planned(pl).l),
      ...(W.venue === LV.CPMM ? [["Raydium config", pl.terms.config ? short(pl.terms.config) : "–"]] : []),
      ["LP", pl.terms.lpLock === 2 ? "burned" : pl.terms.lpLock === 1 ? "sent unlocked" : pl.native ? "locked under current AMM code" : "locked for ever, its fee rights sent"], ["LP's destination", pl.terms.lpDest ? pl.terms.lpDest : pl.terms.lpLock === 2 ? "none" : "–"]];
    return `<p class="note">Announce writes these into the launch account, once; anyone can read them there and no instruction changes them.</p><div class="facts disclose">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>
      <p class="note">The transaction: ${W.tok?.fixes?.length ? `${W.tok.fixes.map((f2) => f2.what).join(", ")}; ` : ""}create the launch account (${L.LAUNCH_SIZE} bytes, about ${fmt(M.rent(L.LAUNCH_SIZE), 9)} SOL of rent) and the vault${W.quote ? " and the USDC vault" : ""}; then Announce, which moves the whole supply into the vault.</p>`;
  }
  function fillPreview() {
    const p = currentProject(), item = $("prSummary");
    if (item && creating() && p.checked?.uri === W.tm.uri.trim() && !hasProject(p))
      drawProject(item, p.checked.info, "From the token metadata");
    else previewProfile(item, p);
  }
  function summaryHtml(pl) {
    const d = pl.m?.decimals ?? Number(W.tm.decimals), qn = W.quote ? "USDC" : "SOL";
    // A pasted or agent-provided URL is fetched only after a deliberate check.
    const nm = creating() ? { ...W.tm, uri: W.newProject.checked?.uri === W.tm.uri.trim() ? W.tm.uri.trim() : "" } : W.tok?.name;
    const supply = creating() && Number.isInteger(d) && d >= 0 && d <= 9 ? parse(W.tm.supply, d) : pl.m?.supply;
    const values=pl.soft && pl.hard && openingValuations(projectionInput(pl));
    const done = pl.S.filter((issues, i) => !issues.length && i <= W.far && (i !== 3 || W.ack)).length;
    return `<div class="w-progress"><b>Fair Launch preview</b><small>${done} of ${STEPS.length} steps complete</small></div>
      <div class="fl-step-meter" aria-hidden="true">${STEPS.map((_, i) => `<i class="${i <= W.far && !pl.S[i].length && (i !== 3 || W.ack) ? "done" : ""}"></i>`).join("")}</div>
      <div class="wtok">${avatar(nm, W.mint || nm?.symbol || "preview", false, null, currentProject().image)}<div><b>${nm?.name ? esc(nm.name) : W.mint ? `<code>${esc(short(W.mint))}</code>` : "Your token"}</b><small>${nm?.symbol ? esc(nm.symbol) : "Symbol"}</small></div></div>
      <section id="prSummary" class="project-details" hidden></section>
      ${pl.solved ? stack(pl.table.map(([k, n]) => [KIND[k][0], n, KIND[k][1]]), pl.supply) : ""}
      <div class="facts"><div><span>Supply</span><b class="num">${supply ? fmt(supply, d, d) : "–"}</b></div>
      ${pl.table.map(([k, n]) => `<div><span>${KIND[k][0]}</span><b class="num">${pct(n, pl.supply)}</b></div>`).join("")}
      <div><span>Minimum – maximum</span><b class="num">${pl.soft && pl.hard ? `${fmt(pl.soft, pl.qd)} – ${fmt(pl.hard, pl.qd)} ${qn}` : "–"}</b></div>
      ${values ? `<div><span>Starting cap · full supply</span><b class="num">${valuationText(qn,W.cluster,values.soft,values.hard)}</b></div>` : ""}
      ${pl.walletCap ? `<div><span>Per wallet</span><b class="num">${walletLabel(pl,qn,fmt)}${pl.capReady && !pl.capPolicy.preview ? "" : " · preview"}</b></div>` : ""}
      <div><span>Opens</span><b>${pl.start ? date(pl.start) : "–"}</b></div><div><span>${pl.scheduled && W.fill ? "Earliest launch" : "Closes"}</span><b>${pl.end ? date(pl.end) : "–"}</b></div>
      <div><span>Trades on</span><b>${W.venue ? VENUE_PICK[W.venue][0] : "–"}</b></div>${pl.native ? `<div><span>Swap fee${pl.native.preview ? " · preview" : ""}</span><b>${esc(feeWords(planned(pl).l))}</b></div>` : ""}${W.handover ? `<div><span>Protocol</span><b>${pl.protocol ? `<code>${esc(short(pl.protocol.program))}</code>` : "to choose"}</b></div>` : ""}<div><span>Launch fee</span><b>5% of ${qn} used · 0 tokens</b></div></div>
      ${W.step !== 1 ? `<button id="wPriceJump" type="button" class="ec-jump">${W.step ? "Edit caps &amp; pricing" : "Preview supply &amp; price"} →</button>` : ""}
      <h3 class="sub">What happens next</h3>
      <ol class="lhow small"><li><span>Announce to move your tokens into the vault.</span></li>
        <li><span>Contributions open at the time you set.</span></li>
        <li><span>${W.fill && pl.scheduled ? "Deposits stop at the cap. Anyone can finalize from the announced close if the minimum is met." : "Once the sale closes and the minimum is met, anyone can finalize the pool."}</span></li>
        <li><span>If the sale misses its goal or deadline, contributors can claim refunds and you can reclaim your tokens.</span></li></ol>`;
  }
  function wireNew() {
    const rerender = () => {
      clearTimeout(W.t);
      W.ack = false;
      if (isWizard()) renderNew(W.cluster);
    };
    const jump = (step) => {
      W.step = step;
      rerender();
      const heading = document.querySelector("#wPanel h3");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        $("wSteps").scrollIntoView({ block: "start" });
      }
    };
    const soft = (id, k, delay = 300, obj = W) => {
      const el = $(id);
      if (!el) return;
      el.oninput = (e) => {
        obj[k] = el.value;
        clearTimeout(W.t);
        if (!e.isComposing) W.t = setTimeout(rerender, delay);
      };
    };
    for (const li of document.querySelectorAll("#wSteps [data-step]")) li.onclick = () => jump(Number(li.dataset.step));
    $("wProblems").onclick = (e) => {
      const fix = e.target.closest("[data-fix]");
      if (fix) jump(Number(fix.dataset.fix));
    };
    $("wSum").onclick = event => {
      if (!event.target.closest("#wPriceJump")) return;
      jump(1);
      $("wSoft")?.focus({preventScroll:true});
    };
    if ($("wSample")) $("wSample").onclick = () => {
      if (W.soft || W.hard) return;
      Object.assign(W, exampleCaps());
      rerender();
      $("wSoft")?.focus({preventScroll:true});
    };
    for (const btn of document.querySelectorAll("#wPanel [data-adjust]")) btn.onclick = () => {
      const name = btn.dataset.adjust.startsWith("soft") ? "soft" : "hard";
      const next = adjustedCap(name, btn.dataset.adjust.endsWith("-1") ? -1 : 1, W.quote ? 6 : 9);
      if (next === null) return;
      W[name] = next;
      rerender();
    };
    if ($("wBack")) $("wBack").onclick = () => jump(W.step - 1);
    if ($("wNext")) $("wNext").onclick = () => jump(W.step + 1);
    soft("wTeam", "teamPct", 250); soft("wTeamTo", "team", 400); soft("wProto", "protoPct", 250); soft("wBps", "bps", 250); soft("wSoft", "soft", 250); soft("wHard", "hard", 250); soft("wHash", "phash", 300); soft("wSeed", "seed", 300);
    soft("wWalletCap", "walletCap", 250);
    soft("wWalletPct", "walletCapPct", 250);
    for (const b of document.querySelectorAll("[data-wallet-mode]")) b.onclick = () => {
      W.capMode = b.dataset.walletMode;
      if (W.capMode === "off") W.walletCap = "";
      rerender();
    };
    if ($("wNoLimit")) $("wNoLimit").onclick = () => { W.walletCap = ""; W.capMode = W.venue === LV.AMM_V2 ? "off" : "fixed"; rerender(); $("wWalletCap")?.focus(); };
    if ($("wStart")) $("wStart").onchange = () => { W.start = $("wStart").value; W.openPick = null; if (toUnix(W.start)) W.end = localInput(toUnix(W.start) + W.len); rerender(); };
    if ($("wEnd")) $("wEnd").onchange = () => { W.end = $("wEnd").value; W.lenPick = null; if (toUnix(W.end) && toUnix(W.start)) W.len = toUnix(W.end) - toUnix(W.start); rerender(); };
    for (const b of document.querySelectorAll("[data-open]")) b.onclick = () => { setOpen(b.dataset.open); rerender(); };
    for (const b of document.querySelectorAll("[data-len]")) b.onclick = () => { setLen(b.dataset.len); rerender(); };
    for (const [id, k] of [["tAdv", "tmAdv"], ["pAdv", "pAdv"]]) if ($(id)) $(id).ontoggle = () => { W[k] = $(id).open; };
    if ($("wMint")) $("wMint").oninput = () => {
      if (W.mint !== $("wMint").value.trim()) W.saleProject = emptyProject();
      W.mint = $("wMint").value.trim();
      W.tok = null;
      W.seq++;
      clearTimeout(W.tt);
      W.tt = setTimeout(readMint, 350);
    };
    if ($("wPp")) $("wPp").oninput = () => {
      W.pp = $("wPp").value.trim();
      W.directoryProgram = null;
      W.pcheck = null;
      clearTimeout(W.tt);
      W.tt = setTimeout(readProto, 350);
    };
    if ($("wDismissProgram")) $("wDismissProgram").onclick = () => {
      W.directoryProgram = null;
      W.pAdv = false;
      rerender();
    };
    if ($("wHand")) $("wHand").onchange = () => {
      W.handover = $("wHand").checked;
      W.pAdv = true;
      if (!W.handover) {
        if (W.mintMode === 1) { W.tok = null; W.mintMode = 0; readMint(); }
        if (W.lpTo === "proto") W.lpTo = "me";
      } else {
        W.lpTo = "proto";
        if (W.directoryProgram && !W.pp) {
          W.pp = W.directoryProgram;
          W.pcheck = null;
        }
      }
      rerender();
      if (W.handover && M.isKey(W.pp)) readProto();
    };
    if ($("wMintMode")) $("wMintMode").onchange = () => { W.mintMode = $("wMintMode").checked ? 1 : 0; W.tok = null; readMint(); };
    for (const b of document.querySelectorAll("[data-fill]")) b.onclick = () => { W.fill = Number(b.dataset.fill); rerender(); };
    for (const b of document.querySelectorAll("[data-tier]")) b.onclick = () => { W.tier = b.dataset.tier; rerender(); };
    for (const b of document.querySelectorAll("[data-lp]")) b.onclick = () => { W.lp = Number(b.dataset.lp); rerender(); };
    for (const b of document.querySelectorAll("[data-lpto]")) b.onclick = () => { W.lpTo = b.dataset.lpto; rerender(); };
    wireTokenEditor($("wPanel"), W, (refresh, delay = 0) => {
      W.ack = false;
      clearTimeout(W.t);
      if (refresh && W.mint) {
        W.tok = null;
        readMint();
      }
      if (delay > 0) W.t = setTimeout(rerender, delay);
      else if (delay === 0) rerender();
    });
    const advanced = $("nf-advanced");
    if (advanced) {
      advanced.open = W.nfAdvanced;
      advanced.ontoggle = () => { if (advanced.isConnected) W.nfAdvanced = advanced.open; };
    }
    wireNativeFees($("wPanel"), W.nativeFees, (form, delay = 0) => {
      W.nativeFees = form;
      W.ack = false;
      clearTimeout(W.t);
      if (delay > 0) W.t = setTimeout(rerender, delay);
      else if (delay === 0) rerender();
    });
    for (const b of document.querySelectorAll("[data-dfee]")) b.onclick = () => { W.dfee = b.dataset.dfee; rerender(); };
    soft("wLpOther", "lpOther", 400); soft("wDFee", "dfee", 300); soft("wAStart", "aStart", 300); soft("wAMin", "aMin", 300);
    for (const [id, k] of [["wAnti", "anti"], ["wDyn", "dyn"], ["wQOnly", "qOnly"]]) if ($(id)) $(id).onchange = () => { W[k] = $(id).checked; rerender(); };
    if ($("wAck")) $("wAck").onchange = () => {
      W.ack = $("wAck").checked;
      const pl = plan();
      $("wGo").disabled = !W.ack || !pl.ok;
      $("wSum").innerHTML = summaryHtml(pl);
      hydrateBadges($("wSum"));
      fillPreview();
    };
    for (const b of document.querySelectorAll("[data-quote]")) b.onclick = () => {
      const quote = Number(b.dataset.quote);
      if (quote === W.quote) return;
      W.amountsByQuote[W.quote] = { soft: W.soft, hard: W.hard, walletCap: W.walletCap };
      W.quote = quote;
      Object.assign(W, W.amountsByQuote[quote] || { soft: "", hard: "", walletCap: "" });
      clearScenario("draft");
      rerender();
    };
    for (const b of document.querySelectorAll("[data-venue]")) b.onclick = () => { W.venue = Number(b.dataset.venue); if (W.capMode === "off" && W.venue !== LV.AMM_V2) W.capMode = "fixed"; W.lp = null; rerender(); };
    if ($("wGo")) $("wGo").onclick = (e) => runButton(e.currentTarget, announce);
    for (const b of document.querySelectorAll("[data-tmode]")) b.onclick = () => {
      const mode = b.dataset.tmode;
      if (mode === W.tm.mode) return;
      clearTimeout(W.tt);
      W.seq++;
      W.tm.mode = mode;
      W.customToken = mode === "new" && !!W.tm.made && Object.values(W.tokenOptions).some(v => v === true);
      W.tok = null;
      W.mint = mode === "new" ? W.tm.made || "" : "";
      rerender();
      if (W.mint) readMint();
    };
    if ($("anotherToken")) $("anotherToken").onclick = () => {
      W.tm.made = null;
      W.customToken = false;
      W.tokenOptions = tokenForm();
      W.newProject = emptyProject(); W.tm.uri = ""; W.linkOpen = false;
      W.mint = "";
      W.tok = null;
      W.seq++;
      rerender();
    };
    for (const b of document.querySelectorAll("[data-tprog]")) b.onclick = () => { W.tm.program = b.dataset.tprog; rerender(); };
    for (const b of document.querySelectorAll("[data-tsup]")) b.onclick = () => { W.tm.supply = b.dataset.tsup; rerender(); };
    const tsoft = (id, k) => soft(id, k, 300, W.tm);
    tsoft("tName", "name"); tsoft("tSym", "symbol"); tsoft("tUri", "uri"); tsoft("tDec", "decimals"); tsoft("tSup", "supply");
    if ($("prLink")) $("prLink").ontoggle = e => { if (e.currentTarget.isConnected) W.linkOpen = e.currentTarget.open; };
    bindProject(currentProject(), {
      current: currentProject, render: rerender,
      uri: () => creating() ? W.tm.uri.trim() : "",
      changed: () => {
        W.ack = false;
        clearTimeout(W.t);
        W.t = setTimeout(rerender, 430);
      },
    });
    if ($("prTest")) $("prTest").onclick = e => runButton(e.currentTarget, async () => {
      clearTimeout(W.t);
      const target = $("prTestResult"), uri = W.tm.uri.trim();
      target.textContent = "Checking public access…";
      try {
        const info = await verifyMetadata(uri, {requireImage:true});
        if (!target.isConnected || W.tm.uri.trim() !== uri) return;
        target.textContent = "Metadata and image loaded.";
        W.newProject.checked = { uri, info };
        $("wSum").innerHTML = summaryHtml(plan());
        fillPreview();
        hydrateBadges($("wSum"));
      } catch (e) { target.textContent = e.message; }
    });
    if ($("tLock")) $("tLock").onchange = () => { W.tm.lock = $("tLock").checked; rerender(); };
    if ($("tGo")) $("tGo").onclick = (e) => runButton(e.target, createTok);
  }
  async function readMint() {
    const seq = ++W.seq, c = W.cluster, mint = W.mint, wallet = me();
    if (!M.isKey(mint)) W.tok = mint ? { problems: ["Enter a valid Solana mint address."] } : null;
    else {
      try {
        const t = await LV.readToken({ read: read(c), mint, launcher: wallet, mintMode: W.mintMode, customToken: W.customToken || W.mintMode === 2 });
        if (!t.name && t.mint?.program === "spl") {
          const [meta] = await read(c)([LM.metaplexAddress(mint)]).catch(() => []);
          t.name = LM.metaplexName(meta, mint);
        }
        if (seq !== W.seq || wallet !== me()) return;
        W.tok = t;
        W.tokFor = wallet;
      } catch (e) {
        if (seq !== W.seq || wallet !== me()) return;
        W.tok = { problems: [e.message] };
      }
    }
    if (isWizard()) renderNew(c);
  }
  async function readProto() {
    const p = W.pp, c = W.cluster;
    if (isWizard()) renderNew(c);
    if (!M.isKey(p)) return;
    const k = await LV.checkProtocol({ read: read(c), program: p }).catch((e) => ({ problem: e.message }));
    if (W.pp !== p || W.cluster !== c) return;
    W.pcheck = k;
    if (isWizard()) renderNew(c);
  }
  async function announce() {
    const pl = plan();
    if (pl.previewOnly) return;
    const w = me();
    if (!w) return askWallet();
    if (!pl.ok || !W.ack || W.step !== 3) return;
    const kp = Keypair.generate(), c = W.cluster;
    const sale = W.saleProject, snapshot = () => JSON.stringify([W.mint, projectFields(sale), draftCaps()]);
    const prior = snapshot();
    const unchanged = () => isWizard() && W.cluster === c && w === me() && W.ack && W.step === 3 &&
      sale === W.saleProject && prior === snapshot();
    let projectRef = null;
    let t;
    try {
      await gateCappedDraft({ read: read(c), pin: pinOf(c), venue: W.venue, limited: pl.limited, scheduled: pl.scheduled, quote: W.quote });
      if (!unchanged()) return;
      if (customSale()) {
        const profile = await publishForReview(sale, ...profileTitle(), unchanged);
        if (!profile || !unchanged()) return;
        projectRef = profile.ref;
      }
      t = await LV.announceTx({ read: read(c), pin: pinOf(c), venue: W.venue, launcher: w, launch: kp.publicKey.toBase58(), mint: W.mint, now: nowOn(c),
        t: { quote: W.quote, start: pl.start, end: pl.end, soft: pl.soft, hard: pl.hard, walletCap: pl.walletCapBps ? 0n : pl.walletCap, walletCapBps:pl.walletCapBps, projectRef, mintMode: W.mintMode, customToken:pl.token.custom, bps: pl.bps, table: pl.table, team: pl.team, protocol: pl.protocol, burn: pl.burn, terms: pl.terms } });
    } catch (e) { if (isWizard() && $("wProblems")) $("wProblems").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; return; }
    if (!unchanged()) return;
    const d = pl.m.decimals;
    if (pl.token.custom && (!t.creatorMint || t.creatorMint.mintAuthority !== pl.m.mintAuthority ||
        JSON.stringify(extensionRows(t.creatorMint,t.epoch)) !== JSON.stringify(extensionRows(W.tok.creatorMint,pl.epoch)))) {
      W.ack = false;
      W.tok = null;
      draftNotice = "Token controls changed. Read the current mint and review the terms again.";
      await readMint();
      return;
    }
    if (!(await x.confirmTx("Announce the launch", [["Cluster", clusterName(c)], ["Program", short(t.program)], ["Launch account", short(kp.publicKey.toBase58())], ["Moves", `${fmt(pl.m.supply - pl.burn, d, d)} tokens to vault ${short(t.vault)}${pl.transferFee ? ` · ${fmt(pl.solved.supply,d,d)} after tax` : ""}`],
      ...t.fixes.map((f) => ["Also", f.what]),
      ...(W.mintMode === 1 ? [["Mint authority on cancellation",HANDOVER_WARNING]] : []),
      ...(pl.token.custom ? [["Mint authority", authorityLabel(W.mintMode,t.creatorMint.mintAuthority)],
        ...extensionRows(t.creatorMint,t.epoch), ["Token controls", tokenWarnings(t.creatorMint,W.mintMode)]] : []), ["Window", `${date(pl.start)} to ${date(pl.end)}`], ["Caps", `${fmt(pl.soft, pl.qd)} – ${fmt(pl.hard, pl.qd)} ${W.quote ? "USDC" : "SOL"}${W.fill ? pl.scheduled ? ", stop deposits at the cap and finalize only from the scheduled close" : ", stop at the cap and allow early finalization" : ""}`],
      ["Per wallet", walletLabel(pl,W.quote ? "USDC" : "SOL",fmt)],
      ["Fee", `5% of the accepted ${W.quote ? "USDC" : "SOL"} · no token fee`],
      ...(projectRef ? [["Project file", projectRef], ...projectFacts(sale)] : []),
      ...(W.venue === LV.AMM_V2 ? [["Lean AMM v2", LV.NATIVE_AMM], ["Upgrade risk", AMM_WARNING]] : []),
      ["Trading fee", feeWords(planned(pl).l, planned(pl).tier)], ...nativeRows(planned(pl).l), ["The LP", lpFate(planned(pl).l).line],
      ...(pl.team !== LV.NO_TEAM ? [["Team recipient", pl.team]] : []),
      ...(pl.terms.lpDest ? [["LP destination", pl.terms.lpDest]] : [])],
      "The recorded launch terms are final. External programs and token authorities may still change how the token behaves."))) return;
    if (!unchanged()) return;
    const savedDraft = W.localDraft;
    await send("Announce", t.ixs, [kp], c, true);
    updateSavedWizard(savedDraft, true);
    resetWizard(c);
    list = null; preview = null;
    x.go(`${B}/${kp.publicKey.toBase58()}${clusters().length > 1 ? `/${c}` : ""}`);
  }

  // ------------------------------------------------------------------ the route
  function parseRoute(arg) {
    const [a = "", b = ""] = String(arg || "").split("/"), known = (k) => clusters().some((x2) => x2.cluster === k);
    if (!a) return { view: "list" };
    if (a === "creator") {
      const parts = String(arg).split("/"), c = parts[2];
      return parts.length <= 3 && b.length <= 44 && M.isKey(b) && (!c || known(c))
        ? { view: "creator", wallet: b, cluster: c || null } : { view: "bad" };
    }
    if ((a === "mine" || a === "check") && !b) return { view: a };
    if (a === "new") return b && !known(b) ? { view: "bad" } : { view: "new", cluster: b || null };
    if (b && !known(b)) return { view: "bad" };
    return M.isKey(a) ? { view: "launch", address: a, cluster: b || null } : { view: "bad" };
  }
  async function show(arg, force = false) {
    if (fastBrowse && !arg && live?.some(k=>k.unread)) live=null;
    if ((!live || live.some(k=>k.unread)) && !(fastBrowse && !arg)) {
      if (!force || force === "nav") $("launch").innerHTML = `<div class="empty-state"><span class="spin"></span>Reading launch programs from Solana…</div>`;
      const walletAtStart=me();
      await checkLive();
      if(walletAtStart!==me())return;
      if (x.route()[0] !== "launch" || (x.route()[1] || "") !== (arg || "")) return;
    }
    if (!clusters().length && parseRoute(arg).view !== "list" && parseRoute(arg).view !== "check") { $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a>${notDeployed()}`; return; }
    const r = parseRoute(arg), still = () => { const [v, a] = x.route(); return v === "launch" && (a || "") === (arg || ""); };
    if (r.view === "bad") { $("launch").innerHTML = `<a class="back" href="${HOME}">← Fair Launches</a><div class="empty-state">That is not a launch's address${String(arg).includes("/") ? " on a cluster with a launch program" : ""}.</div>`; return; }
    if (r.view === "new") {
      if (force === true && $("wPanel")) return;
      if (force === "nav" || !$("wPanel")) { W.ack = false; renderNew(r.cluster); }
      if (W.mint && (!W.tok || W.tokFor !== me())) readMint();
      return;
    }
    if (r.view === "check") { if (force !== true) await renderCheck(); return; }
    if (r.view === "mine") { if (force === true && $("mConnect") == null && list) return; await renderMine(); return; }
    if (r.view === "creator") {
      if (!list) creatorProfile(r.wallet, r.cluster);
      if (!list || force) await loadList();
      if (still()) creatorProfile(r.wallet, r.cluster);
      return;
    }
    if (r.view === "list") {
      // A timed update must not replace the search box, close the guide or drop keyboard focus.
      if (!$("lResults") || force === "nav") renderList();
      if (!list || force) await loadList();
      if (still() && $("lResults")) renderResults();
      return;
    }
    if (force === true && (document.activeElement?.id === "lAmount" || $("lAmount")?.value ||
      document.activeElement?.id === "lPreviewAmount" || document.querySelector("dialog[open]"))) return;
    if (!cur || cur.address !== r.address || cur.who !== me() || (r.cluster && cur.cluster !== r.cluster)) { cur = null; renderLaunch(r.address, r.cluster); }
    if (!cur || force || cur.who !== me()) {
      if (!await loadLaunch(r.address, r.cluster)) return;
    }
    if (still()) renderLaunch(r.address, r.cluster);
    if (still() && force==="nav" && new URLSearchParams(location.search).get("collect")==="1") {
      const action=$("launch").querySelector("[data-claim],[data-refund],#lReadAgain,#lConnect");
      if(action){ action.focus({preventScroll:true});action.scrollIntoView({block:"center"}); }
    }
  }
  const shown = (arg) => { const r = parseRoute(arg); return (r.view === "launch" ? (cur && !cur.missing && cur.address === r.address ? cur.cluster : r.cluster) : r.view === "new" ? W.cluster || r.cluster : r.view === "list" ? net : r.view === "creator" ? r.cluster || clusters()[0]?.cluster : null) || clusters().map((k) => k.cluster).join(" · ") || null; };
  return { show, shown, explainError: (n) => L.ERRORS[n] || null };
}
