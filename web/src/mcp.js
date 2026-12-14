import {buildLaunchIndex} from "./launchIndex.js";
import {reviewSchema,validAddresses,incomplete,reviewSnapshot,report} from "./fairLaunchReview.js";
import { CAP_SOURCE, capBuildMatches, capSourceFor } from "./walletCapEvidence.js";
import { scheduledSource, scheduledBuildFor, scheduledSourceFor } from "./scheduledEvidence.js";
import { nativeSource, nativeBuildFor, nativeSourceFor, creatorSource, creatorSourceFor, creatorBuildFor } from "./ammV2Evidence.js";
import { reviewVenue4 } from "./venue4Client.js";
// Lean Launch for agents: the tools of the MCP server (mcp/stdio.mjs locally, web/api/mcp.js at
// https://launch.leanclient.app/mcp). An agent reads and checks the presales, gets the commands that replay their
// proofs, plans a Fair Launch for someone, and gets UNSIGNED transactions for a wallet it names: to buy into a Fair Launch,
// claim, refund, finalize, claim trading fees, create a token, announce a Fair Launch. The same builders as the site
// (launchverify.js, launchmint.js), over the same reads.
//
// Hard rules: this server holds no wallet key, never signs with one and never sends. The only signatures it adds are
// of fresh keypairs it made for that one transaction (a new account's address: a receipt, a mint, a launch, a
// temporary wSOL account, an NFT mint), which have no power once the transaction lands and are forgotten. The agent
// signs as the wallet, after its own checks (CHECKLIST), with its own node.
import { Buffer } from "buffer";
import { poolSchema, extensionsSchema, protocolSchema, parsePool, parseExtensions, describePool, poolWarnings, tokenWarnings } from "./creatorMcp.js";
import { encodeV2Fees, validateV2Reserves } from "./ammV2Fees.js";
import { netAmount } from "./creatorToken.js";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import * as M from "./market.js";
import * as L from "./launch.js";
import * as LV from "./launchverify.js";
import { quoteValuations, quotePoolValuations } from "./presaleEconomics.js";
import * as LM from "./launchmint.js";
import { rpcReader } from "./verify.js";
import { SLOTS, V5, v5Slot, v5SourceFor } from "./launchpage.js";
import { CAP_PATTERN, quoteUnits, walletCapLamports, walletCapUsdc } from "./draft.js";

export const SITE = "https://leanclient.app/presales", PROOFS = "https://proofs.leanclient.app";
const VENUE = { raydium: LV.CPMM, meteora: LV.DAMM, lean_amm: LV.AMM, lean_amm_v2: LV.AMM_V2 };
const VENUE_NAME = { 1: "lean_amm", 2: "raydium", 3: "meteora", 4: "lean_amm_v2" };
const defaultVenue = pin => pin.custom ? "lean_amm_v2" : "raydium";
const tokenProgram = {type:"string",enum:["token-2022","spl"],description:"Default token-2022 with on-mint metadata. SPL Token uses Metaplex."};
const lockMetadata = {type:"boolean",description:"Default true locks the name, symbol and metadata URI at token creation. False leaves them editable by the creator."};
const v2Risk = "Lean AMM v2 is upgradeable. Finalize checks its pinned executable. A change can block settlement or affect a position after launch.";
const v2Settlement = "Finalize on the Fair Launch page in two steps. Prepare funds new accounts with SOL. Keep the signers for Finalize. A failed or competing settlement can strand rent.";
const v2Pool = (lock, destination) => {
  const recipient = destination || "the launcher";
  return lock === 0 ? `Initial liquidity locks permanently under the current AMM code. The SPL position NFT goes to ${recipient} and carries fee rights.`
    : `The SPL position NFT goes to ${recipient} UNLOCKED. Its holder can collect fees and withdraw liquidity.`;
};
const PHASES = ["notice", "open", "filled", "finalize", "claim", "refund", "reclaimed"];
const sol = (n) => Number(n) / 1e9;
function units(v, d) {
  if (!Number.isInteger(d) || d < 0 || d > 9) throw Error("Expected 0 to 9 decimals");
  const text = String(v);
  if (text.length > 32 || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) throw Error("Invalid amount");
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > d) throw Error("Too many decimal places");
  const n = BigInt((whole || "0") + fraction.padEnd(d, "0"));
  if (n >= (1n << 64n)) throw Error("Amount exceeds u64");
  return n;
}
const tok = (n, d) => { const s = BigInt(n).toString().padStart(d + 1, "0"); return `${s.slice(0, -d || undefined)}${d ? `.${s.slice(-d)}`.replace(/\.?0+$/, "") : ""}`; };
const iso = (t) => (t ? new Date(Number(t) * 1000).toISOString() : null);
const clean = (s) => String(s?.message ?? s).replace(/https?:\/\/[^\s)"']+/g, "<node>"); // never a node's URL (some carry keys)
const toIx = (i) => (i instanceof TransactionInstruction ? i : new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })), data: Buffer.from(i.data) }));
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const key = (v, what) => { need(M.isKey(v), `${what}: not a Solana address`); return v; };
const capUnavailable = "V5 cannot enforce wallet caps. This venue has no cap-enabled program on this network. Capped drafts are preview only.";
const variableCapRule = "The wallet limit is a percentage of the greater of the soft cap and total deposits before this contribution, rounded down to base units. It can grow with the raise. Each wallet's previous deposits count toward the limit.";
const capRule = "The limit applies to total deposits by one wallet in one Fair Launch before any refunds. After any sale-wide clipping, a deposit above the remaining allowance is rejected. An exact final top-up can be below the usual minimum. A person can use several wallets.";
const feeRule = "On successful finalization the fee is 5% of the SOL accepted up to the hard cap, rounded down to whole lamports. The launch charges zero tokens. Refunded SOL carries no fee.";
const usdcFee = "The fee is 5% of accepted USDC on success, rounded down to whole base units. There is no token fee or fee on refunds.";
const usdcPreview = "USDC is preview only for these terms. No matching USDC program is active on this venue.";
const scheduledPreview = "Scheduled first-come sales are preview only for these terms. Older mainnet programs allow early finalization when full.";

// Enforce the advertised schema on direct calls too. In particular an agent
// must never receive a valid uncapped plan after misspelling a cap argument.
function validateArgs(schema, value) {
  need(value && typeof value === "object" && !Array.isArray(value), "Expected an object of tool arguments.");
  need(Object.keys(value).every(k => Object.hasOwn(schema.properties, k)), "Unknown argument. Use only the fields in tools/list.");
  for (const k of schema.required || []) need(Object.hasOwn(value, k), "Missing argument " + k + ".");
  for (const [k, v] of Object.entries(value)) {
    const rule = schema.properties[k], types = Array.isArray(rule.type) ? rule.type : [rule.type];
    if (rule.type === "integer") {
      need(Number.isSafeInteger(v) && v >= rule.minimum && v <= rule.maximum, "Invalid integer for " + k + ".");
      continue;
    }
    need(types.includes(typeof v) && (typeof v !== "number" || Number.isFinite(v)), "Invalid type for " + k + ".");
    if (rule.enum) need(rule.enum.includes(v), "Invalid value for " + k + ".");
    if (rule.type === "object") validateArgs(rule, v);
  }
}

function capStatus(pin, venue) {
  const available = !!LV.capProgram(pin, venue);
  return { wallet_cap_available: available, wallet_cap_reason: available ? null : capUnavailable };
}
function walletLimit(l, deposited) {
  const cap = l.walletCap || 0n;
  const currency = l.quote === LV.USDC ? "usdc" : "sol";
  return { ["wallet_cap_" + currency]: cap ? tok(cap, l.quoteDecimals) : null, wallet_cap_enforced: cap > 0n,
    ...(l.walletCapBps ? { wallet_cap_bps:l.walletCapBps, wallet_cap_pct:tok(l.walletCapBps,2),
      ["opening_wallet_cap_" + currency]:tok(L.openingCap(l.soft,l.walletCapBps),l.quoteDecimals),
      ["minimum_deposit_" + currency]:tok(L.effectiveMinimum(l),l.quoteDecimals) } : {}),
    ...(deposited === undefined ? {} : { ["wallet_remaining_" + currency]: cap ? tok(cap > deposited ? cap - deposited : 0n, l.quoteDecimals) : null }) };
}
function quoteSplit(used, usdc, protocol, bps) {
  const fee = L.fee(used), unit = usdc ? "usdc" : "sol", fmt = n => tok(n, usdc ? 6 : 9);
  const terms = { protocol, poolBps:BigInt(bps) };
  return { ["accepted_" + unit]: fmt(used), ["fee_" + unit]: fmt(fee), ["treasury_" + unit]: fmt(L.treasuryCut(used)),
    ["buyback_" + unit]: fmt(L.buybackCut(used)), ["pool_offer_" + unit]: fmt(L.poolQuote(terms,used)),
    ...(protocol ? {["protocol_offer_" + unit]:fmt(L.protocolQuote(terms,used))} : {}) };
}

async function verifiedProtocol(read,p,mintMode) {
  const program=key(p.program,"protocol.program");
  need(/^[0-9a-f]{64}$/.test(p.program_data_sha256),"Provide the reviewed lowercase protocol.program_data_sha256.");
  need(/^(?:[0-9a-fA-F]{2}){0,32}$/.test(p.seed_hex),"protocol.seed_hex must be 0 to 32 bytes in hex.");
  const seed=Uint8Array.from(Buffer.from(p.seed_hex,"hex"));
  const [destination,destBump]=M.findProgramAddress([seed],program);
  need(destination===p.destination,"The reviewed protocol destination differs from the canonical PDA for this program and seed.");
  const live=await LV.checkProtocol({read,program});
  need(live.frozen && live.hash===p.program_data_sha256 && live.size>0 && live.size<=L.MAX_PROTO &&
    live.programData===String(L.programData(program)),"Expected a frozen protocol with the reviewed ProgramData hash and at most 1 MiB of code.");
  return {program,hash:live.hash,seed,destBump,mintMode,destination};
}

/** What an agent checks itself before it signs anything this server built: it does not have to trust this server. */
export const CHECKLIST = [
  "Decode the transaction yourself. The fee payer and the only signer you add is the wallet you named. Every other signature already on it is a fresh account key made for this transaction.",
  "Verify all programs and writable accounts. Expect System, ComputeBudget, SPL Token, Token-2022, Associated Token, the launch and venue programs and, for named SPL tokens, Metaplex. Check any transfer hook separately, including the accounts it uses.",
  "Simulate with your own node. Check the requested debit in the sale currency, the USDC mint if applicable, and the SOL cost of fees, rent and any temporary finalization loan.",
  "Read the Fair Launch account and compare its frozen program with the published build in check_programs. Inspect the mint and freeze authorities directly.",
  "Compare token authorities, permanent delegates, hooks and transfer taxes with your plan. Verify the announced swap fee, schedule, virtual reserves, activation and LP rights.",
  "For a handover, verify the frozen protocol bytes including padding, PDA, allocations, mint and LP rights. Review what the destination program can do.",
  "Check the recorded caps, total deposited and whether the deployed program allows early settlement. Verify any supply rounding burn separately from the fee on accepted funds.",
  "Check the deployed build before choosing a replay_proofs family. Use creator for creator_evidence, amm-v2 for an original native Lean AMM v2 match and scheduled for a scheduled_evidence match.",
  "Know what is not covered: price, the venues' own upgradeable programs, Token-2022 upgrades, the token's metadata, same-block bots at Finalize.",
];
export const NOT_COVERED = ["Price: nothing here says what a token is worth.", "The venues' own programs (Raydium CPMM and its locking program, Meteora DAMM v2 and Lean AMM v2) can be upgraded by their teams.",
  "Token-2022 can be upgraded by its maintainers. External transfer hooks, mint powers, token taxes and permanent delegates can change balances or block transfers.", "Metadata: the token's name, symbol and image are what its maker wrote.", "Same-block bots: Finalize is open to anyone; a bot can finalize and buy in one transaction.",
  V5.limits, "A pinned protocol program's own behaviour, when a Fair Launch hands part of itself to one."];

/** The tools. `pins`: config.js `launches`; `verify`: config.js `verify` (node URLs by cluster); `fetchFn`. */
export function launchTools({ pins, verify, fetchFn = fetch, allowCustomRpc = true }) {
  const pinOf = (c) => LV.pinnedLaunches(pins, c);
  const nodes = (c, rpc) => {
    if (rpc) { need(allowCustomRpc, "this server does not take a node URL"); const u = new URL(rpc); need(u.protocol === "https:" && !/^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\]|.*\.internal|.*\.local)$/i.test(u.hostname), "rpc: an https URL of a public node"); return [rpc]; }
    return (verify?.[c] || []).filter((u) => /^https:\/\//.test(u));
  };
  const readerOf = (c, rpc) => rpcReader(nodes(c, rpc), fetchFn, { min: 1 });
  const cl = (a) => { const c = a?.cluster === "devnet" ? "devnet" : "mainnet-beta"; need(pinOf(c).programs.length, `no launch program is pinned on ${c}`); return c; };
  async function rpcCall(c, rpc, method, params) {
    let last;
    for (const u of nodes(c, rpc)) {
      try { const r = await fetchFn(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; }
      catch (e) { last = e; }
    }
    throw new Error(`no node answered ${method} (${clean(last)})`);
  }

  // ---- presales as plain facts
  const tierCache = new Map();
  async function tierOf(c, read, l) { if (l.venue !== LV.CPMM || !l.terms.config) return null; const [a] = await read([l.terms.config]).catch(() => []); return a && LV.cpmmConfigOk(a, LV.netOf(c)) ? LV.cpmmTier(l.terms.config, a) : null; }
  function facts(r, c, extra = {}) {
    const l = r.l, now = r.now, ph = LV.phase(l, now), d = l.decimals ?? r.mint.decimals, s = LV.split(l), q = l.quote === LV.USDC ? "USDC" : "SOL", qd = l.quoteDecimals;
    const supply = l.tPresale + l.tPool + l.tTeam + l.tProtocol, used = l.state === L.FINALIZED ? l.used : s.used;
    const finalized = l.state === L.FINALIZED, eligible = finalized || (l.raised >= l.soft && (ph === "open" || ph === "finalize"));
    const native = l.venue === LV.AMM_V2;
    const econ = { ...l, transferFee:r.creatorMint?.transferFee, epoch:r.epoch, grossSupply:r.mint.supply };
    const lp = native ? v2Pool(l.terms.lpLock, l.terms.lpDest) : l.terms.lpLock === 2 ? "burned at launch" : l.terms.lpLock === 0 ? `locked for ever at launch; its trading fees go to ${l.terms.lpDest}${l.lpToProtocol ? " (the pinned protocol program)" : ""}` : `sent UNLOCKED to ${l.terms.lpDest}, who can withdraw the pool's liquidity at any time`;
    const flags = [];
    const swap = native ? describePool(l.terms.ammV2Fees) : null;
    const controls = l.customToken ? r.creatorMint : null;
    if (native) flags.push(v2Risk,...poolWarnings(l.terms.ammV2Fees,l.terms.lpLock),...tokenWarnings(controls));
    if (l.quote === LV.USDC) flags.push("A USDC account freeze can block transfers, including refunds.");
    if (l.terms.lpLock === 1) flags.push(`The LP is not locked: ${l.terms.lpDest} can pull the pool's liquidity.`);
    if (l.protocol) flags.push(`A protocol program (${l.protocol.program}) receives part of this launch${l.mintMode === 1 ? ", including the mint authority: it can mint more tokens" : ""}. What it does is its own code's, not covered by the launch program's proofs.`);
    if (l.tTeam) flags.push(`The team gets ${tok(l.tTeam, d)} tokens (${(Number(l.tTeam * 10000n / supply) / 100)}% of the supply), vested over 182.5 days from the pool's opening, to ${l.team}.`);
    if (r.mint.mintAuthority && !(l.mintMode === 1 && r.mint.mintAuthority === r.auth)) flags.push(`The mint has a mint authority: ${r.mint.mintAuthority}.`);
    if (r.mint.freezeAuthority) flags.push(`The mint has a freeze authority: ${r.mint.freezeAuthority}.`);
    return {
      presale: r.address, cluster: c, page: `${c === "devnet" ? PROOFS + "/launch" : SITE}/${r.address}${c === "devnet" ? "/devnet" : ""}`,
      token: { mint: l.mint, name: r.name?.name || null, symbol: r.name?.symbol || null, name_note: "as its maker wrote it", decimals: d, supply: tok(r.mint.supply ?? supply, d),
        ...(native ? { mint_mode:["revoke","protocol","retain"][l.mintMode ?? 0], custom_token:!!l.customToken,
          announced_allocation:tok(supply,d), controls } : {}), token_program: r.mint.tokenProgram === M.TOKEN_2022 ? "Token-2022" : "SPL Token", mint_authority: r.mint.mintAuthority || null, freeze_authority: r.mint.freezeAuthority || null },
      phase: ph, what_now: { notice: "Not open yet.", open: "Open: anyone can buy in.", filled: "Full. Deposits have stopped. Finalization opens at the scheduled close.", finalize: "Closed with its minimum reached: anyone can finalize to open the pool.", claim: "Launched: buyers claim their tokens.", refund: "Refunds open: every buyer can take back 100%.", reclaimed: "Cancelled by its creator: buyers take their money back." }[ph],
      program: r.program, venue: VENUE_NAME[l.venue], launcher: l.launcher,
      ...(l.protocol ? {protocol:{
        program:l.protocol.program, destination:l.protocol.destination, program_data_sha256:l.protocol.hash,
        seed_hex:Buffer.from(l.protocol.seed).toString("hex"), bump:l.protocol.destBump, pool_bps:Number(l.poolBps),
        mint_authority:l.mintMode===1, lp_rights:l.lpToProtocol, tokens:tok(l.tProtocol,d),
        ["quote_if_finalized_"+q.toLowerCase()]:tok(s.protocol,qd) }} : {}),
      window: { announced: iso(l.announced), opens: iso(l.start), closes: iso(l.end), refunds_from_if_not_finalized: iso(l.deadline), now: iso(now) },
      raise: { currency: q, raised: tok(l.raised, qd), minimum: tok(l.soft, qd), maximum: tok(l.hard, qd), ...walletLimit(l),
        ...(l.walletCap ? { wallet_cap_rule: l.walletCapBps ? variableCapRule : capRule } : {}), early_finalization: !!l.terms.fill && !l.scheduled,
        at_maximum: !l.terms.fill ? "Deposits continue and excess contributions are returned proportionally." :
          l.scheduled ? "First come, first served. Deposits stop when full. Finalization waits for the scheduled close." :
            "First come, first served. Deposits stop when full and anyone can finalize early.",
        full: l.terms.fill ? LV.full(l) : false },
      starting_fdv: ["refund","reclaimed"].includes(ph) ? null : quoteValuations(econ),
      opening_pool_fdv: ["refund","reclaimed"].includes(ph) ? null : quotePoolValuations(econ),
      starting_fdv_basis: "Sale price times current token supply in whole units of the raise currency. Includes pool and reserved tokens. Current is null below the minimum. Circulating value can differ.",
      price_if_closed_now: used > 0n ? `${(Number(used) / 10 ** qd) / (Number(l.tPresale) / 10 ** d)} ${q} per token` : null,
      split: { tokens_to_buyers: tok(l.tPresale, d), tokens_to_pool: tok(l.tPool, d), tokens_to_team: tok(l.tTeam, d), tokens_to_protocol: tok(l.tProtocol, d),
        raise_to_pool_pct: Number(l.poolBps) / 100, token_fee: "0", fee_pct: 5, fee_currency: q,
        fee_charged: tok(finalized ? s.fee : 0n, qd), accepted_at_finalize: finalized ? tok(used, qd) : null,
        fee_if_finalized_now: eligible && !finalized ? tok(s.fee, qd) : null,
        fee_split: "The treasury receives half rounded down. The buyback address receives the remainder. Pool tokens provide liquidity.",
        ...(l.quote === LV.SOL ? native ? { fee_basis: feeRule } : { fee_basis: feeRule, venue_rounding: "The buyback address may also receive up to 16 lamports left by the venue." } :
          { fee_basis: usdcFee }) },
      pool: { venue: VENUE_NAME[l.venue],
        ...(native ? { program:LV.NATIVE_AMM, swap_fee:swap, curve:"constant product", settlement:v2Settlement,
          trade_fee_ppb:Number(l.terms.ammV2Fees?.cliff ?? 10_000_000n),
          variable_fee:!!(l.terms.ammV2Fees?.dynamic || l.terms.ammV2Fees?.schedule),
          virtual_curve:!!(l.terms.ammV2Fees?.virtualA || l.terms.ammV2Fees?.virtualB), adjustable:!!l.terms.ammV2Fees?.adjustable,
          address:finalized ? l.pool : null, position:finalized ? l.position : null,
          position_nft_mint:finalized ? l.lpKey : null, original_recipient:l.terms.lpDest } : {}),
        trading_fee: native ? swap.label : l.venue === LV.AMM ? "1%" : l.venue === LV.CPMM ? (extra.tier ? `${extra.tier.fee / 10000}% (Raydium config ${l.terms.config})` : `Raydium config ${l.terms.config}`) : `${Number(l.terms.cliff) / 1e7}%${l.terms.periods ? ` at the open, falling to ${Number(BigInt(l.terms.cliff) - BigInt(l.terms.reduction) * BigInt(l.terms.periods)) / 1e7}% over ${l.terms.periods * Number(l.terms.period) / 60} minutes` : ""}${l.terms.dynamicFee ? ", plus Meteora's dynamic fee" : ""}${l.terms.collect ? `, fees collected in ${q} only` : ""}`, lp, opened: l.state === L.FINALIZED ? iso(l.opened) : null },
      flags, not_covered: NOT_COVERED,
    };
  }
  async function readOne(c, a, wallet = null, receipts = []) {
    const read = readerOf(c, a.rpc), pin = pinOf(c);
    const r = await LV.readLaunch({ read, pin, address: key(a.presale, "presale"), wallet, receipts });
    r.name = LV.selfName(r.mintData); await LM.addMetaplexNames(read, [r]).catch(() => {});
    return { r, read, pin };
  }
  async function walletReceipts(c, a, wallet, presale) {
    const pin = pinOf(c), filters = presale ? L.receiptFilters(presale, wallet) : [{ dataSize: L.RECEIPT_SIZE }, { memcmp: { offset: 40, bytes: wallet } }];
    return (await Promise.all(pin.programs.map((p) => LV.scan(nodes(c, a.rpc), fetchFn, p.program, filters).catch(() => [])))).flat();
  }

  // ---- transactions: unsigned for the wallet, the fresh keys' signatures only
  async function assemble(c, a, wallet, ixs, signers = [], altAddress = null, what = "") {
    const read = readerOf(c, a.rpc);
    const alts = altAddress ? [await LV.readAlt({ read, pin: pinOf(c), address: altAddress })] : [];
    const { value: bh } = await rpcCall(c, a.rpc, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    const msg = new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: bh.blockhash, instructions: ixs.map(toIx) }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg); if (signers.length) tx.sign(signers);
    const packet = Buffer.from(tx.serialize());
    need(packet.length<=1232, "The transaction exceeds the v0 packet size. An address lookup table is required.");
    const b64 = packet.toString("base64");
    const keys = msg.staticAccountKeys.map(String), programs = [...new Set(msg.compiledInstructions.map((i) => keys[i.programIdIndex]))];
    const before = await rpcCall(c, a.rpc, "getBalance", [wallet, { commitment: "confirmed" }]).then((x) => x.value).catch(() => null);
    const sim = await rpcCall(c, a.rpc, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }]).then((x) => x.value).catch((e) => ({ err: `not simulated: ${clean(e)}` }));
    const after = sim?.accounts?.[0]?.lamports;
    return { what, cluster: c, transaction_base64: b64, version: 0, fee_payer: wallet, must_sign: [wallet], already_signed_by_fresh_keys: signers.map((s) => s.publicKey.toBase58()),
      programs, instructions: msg.compiledInstructions.length, last_valid_block_height: bh.lastValidBlockHeight, expires: "about a minute: rebuild if it lapses",
      simulation: { error: sim?.err ?? null, compute_units: sim?.unitsConsumed ?? null, wallet_sol_change: before != null && after != null ? sol(BigInt(after) - BigInt(before)) : null, logs_tail: (sim?.logs || []).slice(-6) },
      check_before_signing: CHECKLIST };
  }
  const W = (a) => key(a.wallet, "wallet");

  // ---- planning a Fair Launch (the wizard's rules; Announce checks every one again on chain)
  async function plan(a, building = false) {
    const c = cl(a), pin = pinOf(c), net = LV.netOf(c), read = readerOf(c, a.rpc), problems = [], wallet = a.wallet ? W(a) : null;
    const venue = a.venue === "lean_amm" && LV.creationVenues(pin).includes(LV.AMM_V2)
      ? LV.AMM_V2 : VENUE[a.venue ?? defaultVenue(pin)];
    const native = venue === LV.AMM_V2;
    need(pin.programs.some((p) => p.venue === venue), `no launch program for ${a.venue} on ${c}`);
    const supplied = k => Object.hasOwn(a, k);
    const usdc = ["min_usdc", "max_usdc", "wallet_cap_usdc"].some(supplied);
    const scheduled = c === "mainnet-beta" && !!a.stop_at_max;
    if (usdc) {
      need(c === "mainnet-beta", "USDC planning is available on mainnet only.");
      need(!["min_sol", "max_sol", "wallet_cap_sol", "fees_in_sol_only"].some(supplied), "Do not mix SOL and USDC terms.");
      need(supplied("min_usdc") && supplied("max_usdc"), "Supply both min_usdc and max_usdc.");
    } else need(supplied("min_sol") && supplied("max_sol"), "Supply both min_sol and max_sol.");
    const currency = usdc ? "USDC" : "SOL", decimalsQuote = usdc ? 6 : 9;
    const fmtQuote = n => tok(n, decimalsQuote);
    if (!usdc) need(!supplied("fees_in_usdc_only"), "Use fees_in_usdc_only only with USDC caps.");
    const quoteFeesOnly = (usdc ? a.fees_in_usdc_only : a.fees_in_sol_only) !== false;
    const soft = usdc ? quoteUnits(a.min_usdc, true) : units(a.min_sol, 9);
    const hard = usdc ? quoteUnits(a.max_usdc, true) : units(a.max_sol, 9);
    const walletCap = usdc ? (supplied("wallet_cap_usdc") ? walletCapUsdc(a.wallet_cap_usdc, hard) : 0n)
      : (supplied("wallet_cap_sol") ? walletCapLamports(a.wallet_cap_sol, hard) : 0n);
    const scheduledFamily = native || usdc || scheduled;
    need(!supplied("wallet_cap_bps") || (native && pin.custom), "Wallet percentages require a configurable Lean AMM v2 program.");
    need(!walletCap || !supplied("wallet_cap_bps"), "Use either a wallet percentage or a fixed wallet cap.");
    const walletCapBps = a.wallet_cap_bps ?? (native && pin.custom && !walletCap ? 200 : 0);
    const initialLimit = walletCapBps ? L.openingCap(soft,walletCapBps) : walletCap;
    const limited = !!(walletCap || walletCapBps);
    const release = scheduledFamily ? LV.scheduledProgram(pin, venue, limited) : null;
    const configurable = native && release?.configurableFees === true;
    need(!supplied("amm_v2_fees") || native, "Set venue to lean_amm_v2 for amm_v2_fees." + (pin.custom ? "" : " Omitting venue selects Raydium."));
    if (supplied("amm_v2_fees")) need(configurable,
      "No configurable Lean AMM v2 Fair Launch program is available for this wallet limit. The original frozen program requires a fixed 1% swap fee.");
    const mintMode = a.mint_authority === "retain" ? 2 : a.mint_authority === "protocol" ? 1 : 0;
    const customToken = a.custom_token ?? false;
    need(mintMode!==2 || customToken, "Retaining mint authority requires custom_token.");
    need(!a.protocol || native, "Use Lean AMM v2 for a protocol handover.");
    need(a.protocol || (mintMode!==1 && a.lp_to!=="protocol"), "Provide the reviewed protocol for a handover.");
    const protocol = a.protocol ? await verifiedProtocol(read,a.protocol,mintMode) : null;
    const bps = a.protocol?.pool_bps ?? 9500;
    need(!customToken || configurable, "No matching Fair Launch program supports custom tokens. Check about for the selected venue and wallet limit.");
    need(!a.token?.extensions || customToken, "Set custom_token to true for mint extensions.");
    need(!(supplied("mint") && supplied("token")), "Supply either an existing mint or a new token, never both.");
    const ammV2Fees = configurable ? parsePool(a.amm_v2_fees) : null;
    const swap = native ? describePool(ammV2Fees) : null;
    const capReady = scheduledFamily && !!LV.scheduledProgram(pin, venue, true);
    const availability = scheduledFamily ? { wallet_cap_available: capReady,
      wallet_cap_reason: capReady ? null : "No matching scheduled wallet-limit program is active for this venue." } : capStatus(pin, venue);
    const restrictions = [];
    if (native && !release) restrictions.push("No matching native Lean AMM v2 release is active for these terms.");
    if (usdc && !release) restrictions.push(usdcPreview);
    if (scheduled && !release) restrictions.push(scheduledPreview);
    if (limited && !availability.wallet_cap_available) restrictions.push(availability.wallet_cap_reason);
    const previewOnly = restrictions.length > 0;
    if (building && previewOnly) throw Error(restrictions.join(" "));
    if (!scheduledFamily && !limited) need(pin.programs.some(p => p.venue === venue && !p.walletCaps && !p.scheduled), "No uncapped program is pinned for this venue.");
    if (!soft || !hard || soft > hard) problems.push(usdc ? "Use a positive min_usdc no greater than max_usdc." : "Use a positive min_sol no greater than max_sol.");
    if (native && soft < LV.MIN[usdc ? LV.USDC : LV.SOL]) problems.push("Lean AMM v2 needs a minimum raise of at least " + (usdc ? "1 USDC." : "0.01 SOL."));
    const wrongFee = venue !== LV.CPMM && supplied("raydium_fee_pct") ||
      venue !== LV.DAMM && ["meteora_fee_pct","anti_sniper","dynamic_fee","fees_in_sol_only","fees_in_usdc_only"].some(supplied);
    if (wrongFee) {
      const reason = native ? (configurable ? "Use amm_v2_fees for native swap settings." :
        "This Lean AMM v2 Fair Launch program requires a fixed 1% swap fee.") : "Fee settings must match the chosen venue.";
      if (!native || building) throw Error(reason);
      problems.push(reason);
    }
    // the token
    let mint = a.mint || null, supply, decimals, create = null, controls = null, epoch = null;
    let fixes = [];
    if (mint) {
      key(mint, "mint"); const t = await LV.readToken({ read, mint, launcher: wallet, mintMode, customToken });
      need(t.mint?.program, "mint: not a token mint on this cluster");
      supply = t.mint.supply; decimals = t.mint.decimals; problems.push(...t.problems);
      if (!wallet && mintMode===1 && !t.mint.mintAuthority) problems.push("There is no mint authority to hand over.");
      fixes = t.fixes || [];
      if (customToken) {
        controls = t.creatorMint;
        need(controls, "Cannot inspect this token's mint controls.");
        epoch = t.epoch;
      }
    } else {
      need(a.token?.name && a.token?.symbol && a.token?.supply, "give mint (an existing token) or token { name, symbol, supply[, decimals, uri] } to create one");
      decimals = Number(a.token.decimals ?? 6); supply = units(String(a.token.supply), decimals);
      create = { name: String(a.token.name), symbol: String(a.token.symbol), uri: String(a.token.uri || ""), decimals, supply };
      create.program = a.token.token_program==="spl" ? "spl" : "2022";
      create.lock = a.token.lock_metadata ?? true;
      if (a.token.extensions) create.extensions = controls = parseExtensions(a.token.extensions,create.program);
      problems.push(...LM.problems(create));
    }
    // the split
    const teamPct = Number(a.team_pct ?? 0); need(teamPct >= 0 && teamPct <= 10, "team_pct: 0 to 10");
    const netSupply = netAmount(supply, controls?.transferFee, epoch);
    const tb = units(teamPct, 2), protocolUnits = netSupply * BigInt(a.protocol?.token_bps ?? 0) / 10000n;
    const solved = LV.solveTable(netSupply, (netSupply * tb) / 10000n, protocolUnits, bps);
    if (solved?.burn && netAmount(supply - solved.burn, controls?.transferFee, epoch) !== solved.supply)
      problems.push("The transfer tax changes the result of rounding. Adjust the token allocation and plan again.");
    if (solved && configurable) validateV2Reserves(ammV2Fees, solved.pool, hard, BigInt(bps), !!protocol);
    if (!solved) problems.push("These shares leave nothing for buyers or the pool.");
    if (solved && solved.team > netSupply / 10n) problems.push("The team's share is more than a tenth of the supply once rounded: lower it a little.");
    if (solved && solved.team > 0n && !M.isKey(a.team_wallet)) problems.push("team_wallet: name the wallet the team's tokens vest to.");
    if (solved && solved.presale < L.MIN_PRESALE) problems.push("The supply is too small: buyers must get at least 1,000,000 base units.");
    if (solved && solved.pool < L.MIN_POOL) problems.push("The pool needs at least 10,000 token base units.");
    const table = solved ? [[LV.PRESALE, solved.presale], [LV.POOL, solved.pool], ...(solved.team ? [[LV.TEAM, solved.team]] : []),
      ...(solved.protocol ? [[LV.PROTOCOL, solved.protocol]] : [])] : [];
    // the window (the cluster's clock)
    const clock = LV.clockTime((await read([LV.CLOCK]))[0]) ?? Math.floor(Date.now() / 1000);
    const start = a.opens_at ? Math.floor((/^\d+$/.test(String(a.opens_at)) ? Number(a.opens_at) * 1000 : Date.parse(a.opens_at)) / 1000) : Math.ceil((clock + net.notice + 1800) / 3600) * 3600;
    need(Number.isFinite(start), "opens_at: an ISO time or unix seconds");
    const end = start + Math.round(Number(a.duration_days ?? 3) * 86400);
    if (start < clock + net.notice + 120) problems.push(`opens_at: at least ${net.notice >= 3600 ? `${net.notice / 3600} hours` : `${net.notice} seconds`} after it is announced, plus two minutes' margin.`);
    if (start > clock + Number(L.MAX_DELAY) - 300) problems.push("opens_at: within 30 days.");
    if (!(end > start) || end - start > Number(L.MAX_LEN)) problems.push("duration_days: more than 0, at most 30.");
    // the pool and the LP
    const lpLock = venue === LV.AMM ? (a.lp_locked === false ? 1 : 2) : a.lp_locked === false ? 1 : 0;
    const lpDest = lpLock === 2 ? null : a.lp_to==="protocol" ? protocol.destination :
      a.lp_to && a.lp_to !== "launcher" ? key(a.lp_to, "lp_to") : wallet;
    if (native && lpDest && [String(L.SYSTEM), String(L.TOKEN), String(L.TOKEN_2022), mint, release?.program, LV.NATIVE_AMM].includes(lpDest))
      problems.push("Use a distinct address for the position NFT recipient.");
    // A planning-only link can defer the default recipient to the launcher.
    // build_announce requires the wallet and the checked SDK binds the address.
    const deferred = native && !building && !lpDest;
    if (lpLock !== 2 && !lpDest && !deferred) problems.push("Name the wallet (wallet or lp_to) that receives the LP's fee rights.");
    const terms = { fill: a.stop_at_max ? 1 : 0, lpLock, lpDest, ...(configurable ? {ammV2Fees} : {}) };
    let tier = null;
    if (venue === LV.CPMM) {
      const tiers = await LV.cpmmTiers({ read, pin, addresses: net.cpmmTiers.map(String) }), want = Math.round(Number(a.raydium_fee_pct ?? 0.25) * 10000);
      tier = tiers.find((t) => t.fee === want); if (!tier) problems.push(`raydium_fee_pct: one of ${tiers.map((t) => t.fee / 10000).join(", ")}`); else terms.config = tier.address;
    }
    if (venue === LV.DAMM) {
      const base = units(String(a.meteora_fee_pct ?? 1), 7); terms.cliff = base; terms.collect = quoteFeesOnly ? 1 : 0;
      if (a.anti_sniper) { const st = units(String(a.anti_sniper.start_pct), 7), mins = Math.floor(Number(a.anti_sniper.minutes)); if (!(st > base && mins >= 1 && mins <= 1440)) problems.push("anti_sniper: start_pct above the fee, minutes 1 to 1440."); else Object.assign(terms, { cliff: st, periods: mins, period: 60, reduction: (st - base) / BigInt(mins) }); }
      if (a.dynamic_fee) Object.assign(terms, { dynamicFee: 1, ...L.dynamicFeeTerms(base) });
    }
    if (!deferred && !problems.length && L.checkPoolTerms(venue, terms)) problems.push("The pool settings are out of bounds: a Meteora fee from 0.01% to 10%, an anti-sniper fee starting at most at 50% and lasting at most a day.");
    const warnings = [];
    if (native) warnings.push(v2Risk, v2Settlement, ...poolWarnings(ammV2Fees,lpLock), ...tokenWarnings(controls));
    if (mintMode === 2) warnings.push("Mint authority remains active. Supply can increase after launch.");
    if (protocol) warnings.push("The program is frozen. Verify its behavior and ability to use the assets independently. Fair Launch proofs do not cover its code.");
    if (usdc) warnings.push("A freeze on a USDC account can block transfers, including refunds.");
    else {
      const minimum = await LV.rentOf(read, 0).catch(() => null);
      if (minimum == null) warnings.push("Could not check the current rent minimum for an empty account.");
      else if (soft && L.treasuryCut(soft) < minimum) warnings.push("At min_sol the treasury’s cut is below the current rent minimum. Finalize would fail if the treasury account were empty.");
      if (protocol && minimum && bps<9500 && L.protocolQuote({protocol,poolBps:BigInt(bps)},soft)<minimum)
        warnings.push("At min_sol the protocol share is below the current rent minimum. An empty protocol destination can block Finalize.");
    }
    const draft = { ...(configurable ? { ammV2Fees:Buffer.from(encodeV2Fees(ammV2Fees)).toString("base64url"),mintMode,customToken,walletCapBps } : {}),
      ...(scheduledFamily ? { v: configurable ? 5 : native ? 4 : 3, quote: usdc ? LV.USDC : LV.SOL } : { v: walletCap ? 2 : 1 }),
      ...(walletCap ? { walletCap: fmtQuote(walletCap) } : {}), cluster: c, ...(create ? { tm: { mode: "new", name: create.name, symbol: create.symbol, uri: create.uri, decimals: String(decimals), supply: tok(supply, decimals), ...(create.extensions ? {extensions:create.extensions} : {}) } } : { mint }),
      teamPct: String(teamPct), team: a.team_wallet || "", soft: fmtQuote(soft), hard: fmtQuote(hard), venue, start, end, fill: terms.fill, lp: lpLock,
      lpTo: lpLock === 2 ? "me" : a.lp_to && a.lp_to !== "launcher" ? "other" : "me", lpOther: a.lp_to && a.lp_to !== "launcher" ? a.lp_to : "",
      tier: tier?.address || null, dfee: String(a.meteora_fee_pct ?? 1), anti: !!a.anti_sniper, aStart: String(a.anti_sniper?.start_pct ?? 25), aMin: String(a.anti_sniper?.minutes ?? 10), dyn: !!a.dynamic_fee, qOnly: !native && quoteFeesOnly };
    const directReview = !!protocol || (create && !configurable && (create.program==="spl" || !create.lock));
    if (create && configurable) Object.assign(draft.tm,{program:create.program,lock:create.lock});
    const link = directReview ? null : `${c === "devnet" ? PROOFS + "/launch" : SITE}/new${c === "devnet" ? "/devnet" : ""}#draft=${Buffer.from(JSON.stringify(draft, (_,v) => typeof v === "bigint" ? String(v) : v)).toString("base64url")}`;
    const summary = solved ? [
      ...restrictions,
      `${create ? `A new token, ${create.name} (${create.symbol}), ${a.token.supply} supply, wallet receives mint authority when created, ${create.extensions?.freezeAuthority ? "freeze authority " + create.extensions.freezeAuthority : "no freeze authority"}, ${create.lock ? "name and metadata URI locked" : "name and metadata URI editable by the creator"}.` : `The token ${mint}.`}`,
      ...(mintMode === 2 ? ["The mint authority stays in place and can increase the token supply."] :
        create ? [mintMode===1 ? "Announce escrows mint authority for the protocol." : "Announce revokes mint authority."] : fixes.map(f => "Announce will " + f.what + ".")),
      ...(protocol ? [`At settlement ${protocol.destination} receives ${tok(solved.protocol,decimals)} tokens and ${(9500-bps)/100}% of accepted ${currency} before rounding.${mintMode===1 ? " The protocol receives mint authority and can increase supply." : ""}`] : []),
      ...(controls?.transferFee ? ["The launch vault receives " + tok(solved.supply, decimals) + " tokens after the transfer tax. Claims and pool funding may incur further tax."] : []),
      `Buyers get ${tok(solved.presale, decimals)} tokens, the pool ${tok(solved.pool, decimals)}${solved.team ? `, the team ${tok(solved.team, decimals)} vested over six months to ${a.team_wallet}` : ""}.`,
      ...(solved.burn ? [`To split the supply exactly, Announce first burns one base unit (${tok(solved.burn, decimals)} tokens). No recipient receives it.`] : []),
      `Open from ${iso(start)} to ${iso(end)}, minimum ${fmtQuote(soft)} ${currency}, maximum ${fmtQuote(hard)} ${currency}. Below the minimum, everyone is eligible for a full refund.`,
      scheduled ? "At the hard cap deposits stop. Finalization must wait for the scheduled close." :
        terms.fill ? "At the hard cap deposits stop and anyone can finalize early." : "Above the hard cap, everyone is scaled down and the excess is returned.",
      ...(walletCapBps ? ["The wallet cap starts at " + fmtQuote(initialLimit) + " " + currency +
        " (" + tok(walletCapBps,2) + "%). " + variableCapRule] : []),
      ...(walletCap ? [`Requested cap per wallet is ${fmtQuote(walletCap)} ${currency}. ${capRule}`] : []),
      usdc ? usdcFee : feeRule,
      native ? `After the scheduled close, anyone can pair the pool tokens with the remaining ${currency} on Lean AMM v2. The pool swap fee is ${swap.label}. ${swap.note}` :
        `The remaining ${currency} and the pool's token allocation provide liquidity on ${a.venue || "raydium"}. Trading fees are separate.`,
      native ? v2Pool(lpLock, lpDest) : `The LP is ${lpLock === 2 ? "burned" : lpLock === 0 ? `locked for ever; its trading fees go to ${lpDest}` : `sent UNLOCKED to ${lpDest}, who can withdraw the liquidity`}.`] : [];
    problems.push(...restrictions);
    const split = solved ? { fee_pct: 5, fee_currency: currency, token_fee: "0", fee_basis: usdc ? usdcFee : feeRule,
      at_minimum: quoteSplit(soft, usdc, protocol, bps), at_maximum: quoteSplit(hard, usdc, protocol, bps),
      ...(protocol ? { tokens_to_protocol:tok(solved.protocol,decimals),raise_to_pool_pct:bps/100 } : {}),
      tokens_to_buyers: tok(solved.presale, decimals), tokens_to_pool: tok(solved.pool, decimals), tokens_to_team: tok(solved.team, decimals),
      rounding_burn_base_units: String(solved.burn), rounding_burn_tokens: tok(solved.burn, decimals) } : null;
    return { ok: !problems.length, problems, warnings, cluster: c, summary, split, ...availability,
      ...(create ? {token_program:create.program==="spl"?"spl":"token-2022",lock_metadata:create.lock} : {}),
      ...(native ? { venue:VENUE_NAME[venue], launch_program:release?.program || null, pool_program:LV.NATIVE_AMM, scheduled:true,
        swap_fee:swap, mint_authority:a.mint_authority ?? "revoke", custom_token:customToken,
        ...(protocol ? { protocol:{...a.protocol,bump:protocol.destBump,lp_rights:lpDest===protocol.destination} } : {}),
        token_controls:controls ?? null, net_deposit_units:solved ? String(solved.supply) : null } : {}),
      ...(native && pin.custom ? { wallet_cap_bps:walletCapBps,
        wallet_cap_mode:walletCapBps ? "percentage" : walletCap ? "fixed" : "off",
        ...(walletCapBps ? {wallet_cap_pct:tok(walletCapBps,2),wallet_cap_rule:variableCapRule,
          [usdc?"minimum_deposit_usdc":"minimum_deposit_sol"]:fmtQuote(L.effectiveMinimum({quote:+usdc,soft,walletCapBps}))} : {}) } : {}),
      [usdc ? "wallet_cap_usdc" : "wallet_cap_sol"]: initialLimit ? fmtQuote(initialLimit) : null,
      preview_only: previewOnly, review_and_sign_link: wrongFee || (native && problems.length && (!previewOnly || pin.custom)) ? null : link,
      link_note: protocol ? "Handovers require direct review. No importable draft." :
        directReview ? "This draft version cannot preserve these metadata choices. Use build_create_token and plan with the resulting mint." : previewOnly ? restrictions.join(" ") : native && problems.length ? "Resolve the plan problems before opening a draft." : "Open the filled-in launch wizard and check each step before signing.",
      _built: { venue, pin, read, release, bps, protocol, quote: usdc ? LV.USDC : LV.SOL, wallet, mint, mintMode, customToken, create, decimals, supply, solved, table, soft, hard, walletCap, walletCapBps, start, end, terms, team: solved?.team ? a.team_wallet : LV.NO_TEAM, burn: solved?.burn || 0n } };
  }

  // ------------------------------------------------------------------ the tools
  const T = [];
  const tool = (name, description, properties, required, run) => {
    const fields = { ...properties };
    if (!allowCustomRpc) delete fields.rpc;
    T.push({ name, description, inputSchema: { type: "object", properties: fields, required, additionalProperties: false }, run });
  };
  const P = {
    cluster: { type: "string", enum: ["mainnet-beta", "devnet"], description: "Default mainnet-beta (real money). devnet: test tokens." },
    rpc: { type: "string", description: "Optional: your own node's https URL, so the reads do not rely on this server's nodes." },
    presale: { type: "string", description: "The presale's (launch account's) address." },
    wallet: { type: "string", description: "The wallet that will sign and pay. Its key never comes here." },
  };

  tool("about", "What Lean Launch is, how a Fair Launch works, what is proven and what you should check yourself. Start here.", { cluster: P.cluster }, [], async (a) => {
    const c = cl(a), pin = pinOf(c);
    return { what: `Announce fixes the Fair Launch terms. Everyone pays one price. ${feeRule} Successful USDC sales use the same percentage in USDC. The remaining funds go to the pool and any disclosed protocol allocation. Buyers can reclaim their full contribution if the minimum is missed or the sale expires without finalization.`,
      default_venue:defaultVenue(pin),
      review: "Before contributing, call review_fair_launch on mainnet. Compare independent creator and mint addresses. Reproduce eligible proofs locally.",
      wallet_caps: "A capped sale uses a separate program. Check wallet_cap_available and preview_only in plan_presale. Use check_programs to verify the frozen build before signing.",
      ...(c === "mainnet-beta" ? { creation: "USDC and scheduled first-come terms require a matching program for the venue and wallet limit. Check preview_only in plan_presale. Older first-come sales can finalize early when full." } : {}),
      ...(LV.creationVenues(pin).includes(LV.AMM_V2) ? {
        lean_amm: { new_launches:"lean_amm_v2", pool_program:LV.NATIVE_AMM, quotes:["SOL","USDC"],
          venue_note:(pin.custom ? "The default is Lean AMM v2." : "The agent default when venue is omitted is Raydium.") + " For new launches lean_amm selects lean_amm_v2. Existing sales keep their recorded venue. A missing variant blocks creation.",
          ...(pin.custom ? { default_wallet_cap_bps:200, wallet_cap_rule:variableCapRule } : {}),
          protocol_handover:"Provide a reviewed program, exact padded ProgramData hash, seed, destination and allocations in protocol. Mint and LP authority are independent choices. No draft links for handovers.",
          pool_terms:[false,true].map(wallet_caps => {
            const p=LV.scheduledProgram(pin,LV.AMM_V2,wallet_caps);
            return {wallet_caps, launch_program:p?.program ?? null, configurable_fees:!!p?.configurableFees, custom_tokens:!!p?.configurableFees,
              swap_fee:p ? describePool().note : null,
              settings:!p ? "No matching release." : p.configurableFees
                ? "Set amm_v2_fees for a custom pool. A 1% fixed swap fee is the default. Use custom_token for retained mint authority or extensions."
                : "This frozen launch program fixes the swap fee at 1%. It requires mint authority revocation or protocol handover, freeze authority revocation and metadata extensions only."};
          }),
          settlement:v2Settlement, upgrade_risk:v2Risk }
      } : {}),
      site: SITE, docs: "https://leanclient.app/agents/presales", programs: pin.programs.map((p) => ({ venue: VENUE_NAME[p.venue], program: p.program, build_sha256: p.build, size: p.size, wallet_caps: !!p.walletCaps, ...(p.scheduled ? { scheduled:true } : {}) })), lookup_table: pin.alt,
      server_rules: "This server holds no wallet key, signs only with fresh one-use account keys it made for that transaction, and sends nothing. You sign as the wallet after your own checks.",
      check_before_signing: CHECKLIST, not_covered: NOT_COVERED };
  });
  async function saleAddresses(c,pin,rpc,publicView=false) {
    const scan=publicView ? LV.findAddresses : LV.scan;
    const found=new Set();
    for(let i=0;i<pin.programs.length;i+=4){
      const batch=pin.programs.slice(i,i+4);
      const rows=await Promise.all(batch.map(p=>scan(nodes(c,rpc),fetchFn,p.program,L.launchFilters())));
      for(const address of rows.flat())found.add(address);
    }
    return [...found];
  }
  async function browsePresales(){
    const c="mainnet-beta",pin=pinOf(c);
    return buildLaunchIndex(pin,await saleAddresses(c,pin,null,true),readerOf(c));
  }
  async function presaleIndex(a,publicView=false) {
    const c = cl(a), pin = pinOf(c), read = readerOf(c, a.rpc);
    const addrs=await saleAddresses(c,pin,a.rpc,publicView);
    const got = addrs.length ? await LV.readLaunches({ read, pin, addresses: addrs }) : [];
    const ok = got.filter((r) => !r.error); for (const r of ok) r.name = LV.selfName(r.mintData); await LM.addMetaplexNames(read, ok).catch(() => {});
    return { cluster: c, items: ok.map(r => facts(r, c)), unreadable: got.length - ok.length };
  }
  // Public, read-only homepage preview. The caller cannot choose the network,
  // program set, addresses or RPC provider.
  async function previewPresales() {
    const { cluster, items, unreadable } = await presaleIndex({ cluster: "mainnet-beta" },true);
    const rank = { open: 0, filled: 1, notice: 2 };
    const order = f => f.phase === "notice" ? f.window.opens : f.window.closes;
    const stats = new Map();
    for(const {launcher,phase} of items) {
      const counts=stats.get(launcher) || {total:0,launched:0,refunding:0,cancelled:0};
      counts.total++;
      if (phase==="claim") counts.launched++;
      if (phase==="refund") counts.refunding++;
      if (phase==="reclaimed") counts.cancelled++;
      stats.set(launcher,counts);
    }
    const active = items.filter(f => Object.hasOwn(rank, f.phase));
    const presales = active
      .sort((a, b) => rank[a.phase] - rank[b.phase] || order(a).localeCompare(order(b)))
      .slice(0, 100)
      .map(({ presale, launcher, token, program, phase, window, raise, starting_fdv, opening_pool_fdv, pool }) => ({
        program, creatorStats:stats.get(launcher),
        presale, launcher, mint: token.mint, name: token.name, symbol: token.symbol, phase,
        opens: window.opens, closes: window.closes, raised: raise.raised, maximum: raise.maximum,
        currency: raise.currency, full: raise.full, starting_fdv, opening_pool_fdv,
        token_supply:token.supply, custom_token:!!token.custom_token, mint_mode:token.mint_mode,
        wallet_cap_bps:raise.wallet_cap_bps || 0, wallet_cap:raise.wallet_cap_sol ?? raise.wallet_cap_usdc ?? null,
        virtual_curve:pool.virtual_curve, adjustable:pool.adjustable, trade_fee_ppb:pool.trade_fee_ppb, variable_fee:pool.variable_fee,
      }));
    return { cluster, presales, unreadable, truncated:active.length>presales.length };
  }
  tool("list_presales", "Every Fair Launch of the pinned launch programs, read from the chain: phase, creator wallet (launcher), raise against its minimum and maximum, venue, LP, flags.", { cluster: P.cluster, phase: { type: "string", enum: PHASES }, rpc: P.rpc }, [], async (a) => {
    const { cluster: c, items, unreadable } = await presaleIndex(a);
    const out = items.filter((f) => !a.phase || f.phase === a.phase)
      .map((f) => ({ presale: f.presale, launcher: f.launcher, token: f.token.name ? `${f.token.name} (${f.token.symbol})` : f.token.mint, phase: f.phase, raised: `${f.raise.raised} / min ${f.raise.minimum} / max ${f.raise.maximum} ${f.raise.currency}`,
        wallet_cap_sol: f.raise.wallet_cap_sol, wallet_cap_usdc: f.raise.wallet_cap_usdc, wallet_cap_enforced: f.raise.wallet_cap_enforced, wallet_cap_bps:f.raise.wallet_cap_bps,
        opens: f.window.opens, closes: f.window.closes, venue: f.venue, trading_fee:f.pool.trading_fee, lp: f.pool.lp, flags: f.flags.length, page: f.page }));
    return { cluster: c, count: out.length, presales: out, unreadable };
  });
  // Keep the program data, pool, vaults and NFT in one finalized RPC response.
  // The ordinary reader splits long lists across batches, which can span slots.
  async function observePosition(c, rpc, pin, r) {
    const batch = async (keys, options) => {
      const result = await rpcCall(c,rpc,"getMultipleAccounts",[keys.map(String),{...options,encoding:"base64"}]);
      need(result?.value?.length === keys.length, "Incomplete position read.");
      return {context:result.context, value:result.value.map(a => {
        if (!a) return null;
        need(a.data?.[1] === "base64", "Invalid position account encoding.");
        return {...a,owner:new PublicKey(a.owner),data:Buffer.from(a.data[0],"base64")};
      })};
    };
    const connection = {
      getGenesisHash: () => rpcCall(c,rpc,"getGenesisHash",[]),
      getAccountInfoAndContext: async (address,commitment) => {
        const {context,value} = await batch([address],{commitment});
        return {context,value:value[0]};
      },
      getMultipleAccountsInfoAndContext: batch
    };
    const result = await reviewVenue4(connection,r.address,undefined,LV.nativeRelease(pin,r.program));
    const position = result.position;
    need(position?.pool === r.l.pool && position.position === r.l.position && position.nft.mint === r.l.lpKey &&
      result.mint === r.l.mint && result.creator === r.l.launcher, "Position links changed. Refresh the sale.");
    return position;
  }

  // The frozen launch program and its upgradeable AMM are different checks.
  // Failure to read the dependency must not hide an existing launch or refund.
  async function nativeCheck(read, pin, prog, b) {
    if (prog.venue !== LV.AMM_V2) return {};
    const amm_v2_evidence = nativeSourceFor(pin.cluster, prog, b);
    const creator_evidence = creatorSourceFor(pin.cluster,prog,b);
    try {
      const verified = await LV.verifyNative({read, pin, program:prog.program});
      return { amm_v2_evidence, ...(creator_evidence ? {creator_evidence} : {}), settlement_dependency: { program:verified.amm, verified:true,
        frozen:verified.venueFrozen, finalized_slot:verified.slot, note:v2Risk } };
    } catch (err) {
      return { amm_v2_evidence, ...(creator_evidence ? {creator_evidence} : {}), settlement_dependency: { program:LV.NATIVE_AMM, verified:false,
        frozen:null, problem:clean(err), note:v2Risk } };
    }
  }
  tool("review_fair_launch", "Investigate one mainnet Fair Launch before contributing. From a finalized snapshot check identities, custody, permissions, LP, fees and release hashes against optional requirements. Get the exact local replay command and proof limits. No wallet, transaction, hosted execution or safety verdict.", reviewSchema, ["presale"], async a=>{
    need(validAddresses(a),"Use canonical Solana addresses for the sale and optional identities.");
    const c="mainnet-beta";
    try {
      const pin=pinOf(c), s=await reviewSnapshot(nodes(c),fetchFn,a.presale,pin);
      const {read,r,prog,b}=s;
      const tier=await tierOf(c,read,r.l);
      const f=facts(r,c,{tier});
      const native=await nativeCheck(read,pin,prog,b);
      const evidence=prog.venue===LV.AMM_V2 ? native.creator_evidence || native.amm_v2_evidence :
        prog.scheduled ? scheduledSourceFor(c,prog,b) :
        prog.walletCaps ? capSourceFor(c,prog,b) : v5SourceFor(c,prog,b);
      const protocol=f.protocol ? await verifiedProtocol(read,f.protocol,r.l.mintMode).catch(()=>null) : null;
      return report(a,s,f,evidence,native.settlement_dependency,!!protocol && protocol.destBump===f.protocol.bump,tier);
    } catch {return incomplete(a.presale);}
  });

  tool("check_presale", "Everything about one presale, read from the chain now: its terms in plain words, phase, the raise, price so far, where the money and the LP go, its program frozen and of the published build, the mint's powers and limits on coverage. For a settled native sale, pool.position_observation reports current vault coverage and the original NFT recipient account at a finalized slot when available.", { presale: P.presale, cluster: P.cluster, rpc: P.rpc }, ["presale"], async (a) => {
    const c = cl(a), { r, read } = await readOne(c, a), pin = pinOf(c);
    const prog = pin.programs.find((p) => p.program === r.program), b = await LV.checkBuild({ read, prog });
    const f = facts(r, c, { tier: await tierOf(c, read, r.l) });
    const checks = [
      { check: "launch program frozen (no upgrade authority)", ok: !!b.frozen },
      { check: "launch program bytes are the published build", ok: b.match === true, build_sha256: prog.build },
      { check: "mint has no mint authority", ok: !r.mint.mintAuthority, note: r.l.mintMode === 1 ? "Mint authority is escrowed for the pinned protocol until Finalize." : r.l.mintMode === 2 ? "The creator chose to retain mint authority." : undefined },
      { check: "mint has no freeze authority", ok: !r.mint.freezeAuthority },
      { check: "the vault covers all announced allocations before Finalize", ok: r.l.state === L.FINALIZED || BigInt(r.vault.amount) >= r.l.tPresale + r.l.tPool + r.l.tTeam + r.l.tProtocol },
      { check: prog.venue === LV.AMM_V2 ? "Announced permanent initial liquidity lock" : "LP locked or burned", ok: r.l.terms.lpLock !== 1 },
      { check: "no protocol program receives part of it", ok: !r.l.protocol },
      { check: "at least a day's notice before it opened", ok: r.l.start - r.l.announced >= LV.netOf(c).notice },
    ];
    if (f.protocol) {
      const verified = await verifiedProtocol(read,f.protocol,r.l.mintMode).catch(()=>null);
      const pinned = !!verified && verified.destBump===f.protocol.bump;
      checks.push({check:"Frozen protocol bytes and canonical destination match this handover",ok:pinned});
      if (!pinned) f.flags.push("Could not verify the reviewed program bytes and canonical handover destination.");
    }
    const source_evidence = prog.scheduled ? null : v5SourceFor(c, prog, b);
    const wallet_cap_evidence = prog.scheduled ? null : capSourceFor(c, prog, b);
    const scheduled_evidence = scheduledSourceFor(c, prog, b);
    const native = await nativeCheck(read,pin,prog,b);
    if (native.settlement_dependency) checks.push({ check:"Pinned Launch and Lean AMM v2 programs verified at a finalized slot", ok:native.settlement_dependency.verified });
    if (prog.venue === LV.AMM_V2 && r.l.state === L.FINALIZED) {
      f.pool.position_observation = null;
      if (native.settlement_dependency.verified) {
        try {
          const position = await observePosition(c,a.rpc,pin,r);
          f.pool.position_observation = position;
          checks.push({check:"Both pool vaults cover reserves and recorded fees at the observation slot",ok:position.covered});
          if (r.l.terms.lpLock === 0)
            checks.push({check:"Permanent liquidity covers the original locked amount",ok:position.liquidity.permanentFloorMet === true});
        } catch { /* Account changes do not invalidate the user's claim. */ }
      }
      if (!f.pool.position_observation) f.flags.push("Could not confirm the current position and vault balances at a finalized slot.");
    }
    return { ...f, checks, source_evidence, wallet_cap_evidence, scheduled_evidence, ...native,
      proofs: native.creator_evidence ? "Use replay_proofs with family creator for current builds and the scope of the wallet-cap arithmetic proofs." :
      native.amm_v2_evidence ? "Use replay_proofs with family amm-v2 to check the settlement source." :
      prog.venue === LV.AMM_V2 ? "No frozen match to the native Lean AMM v2 Fair Launch proof release was confirmed." :
      scheduled_evidence ? "Use replay_proofs with family scheduled for the source timing and deposit checks." :
      prog.scheduled ? "No frozen match to the scheduled proof release was confirmed." :
      wallet_cap_evidence ? "Use replay_proofs with family wallet_caps to check deposits and settlement." :
      prog.walletCaps ? "No frozen match to the wallet-cap proof build was confirmed." :
      source_evidence ? "Call proof_status for source scope and replay_proofs to reproduce it." :
        "No frozen match to a v5 proof build was confirmed." };
  });
  tool("check_programs", "The launch programs by venue and wallet-cap support, read now: frozen or not, and whether their bytes on chain are the published build.", { cluster: P.cluster, rpc: P.rpc }, [], async (a) => {
    const c = cl(a), read = readerOf(c, a.rpc), pin = pinOf(c);
    return { cluster: c, programs: await Promise.all(pin.programs.map(async p => {
      const b = await LV.checkBuild({ read, prog:p });
      return { venue:VENUE_NAME[p.venue], program:p.program, wallet_caps:!!p.walletCaps,
        frozen:!!b.frozen, upgrade_authority:b.authority || null, published_build_sha256:p.build,
        ...(p.venue === LV.AMM_V2 ? {configurable_fees:!!p.configurableFees,custom_tokens:!!p.configurableFees} : {}),
        size:p.size, bytes_match_build:b.match, ...(p.scheduled ? { scheduled:true } : {}),
        source_evidence:p.scheduled ? null : v5SourceFor(c,p,b),
        wallet_cap_evidence:p.scheduled ? null : capSourceFor(c,p,b),
        scheduled_evidence:scheduledSourceFor(c,p,b),
        ...await nativeCheck(read,pin,p,b),
        proofs_page:`${PROOFS}/p/${p.program}${c === "devnet" ? "/devnet" : ""}` };
    })) };
  });
  tool("proof_status", "The Fair Presale Standard's rules (slots), the Lean theorem behind each, and what is proven today and what is not.", {}, [], async () => ({
    standard: "Fair Presale Standard v1 (lean-launch standard/FairPresale/Standard.lean)",
    ...V5,
    wallet_caps: CAP_SOURCE, scheduled: scheduledSource, "amm-v2": nativeSource, creator:creatorSource,
    applies_to: "Use review_fair_launch for a single mainnet sale. Source scope only. Use check_programs or check_presale for a matching frozen build. The original v5 proof uses source_evidence. The original wallet-cap proof uses wallet_cap_evidence. The six original scheduled programs use scheduled_evidence. Native Lean AMM v2 Fair Launch uses amm_v2_evidence. Review settlement_dependency separately. Null means there is no verified match to that replay.",
    slots: SLOTS.map(([id, name, statement]) => ({ id, name, statement, ...v5Slot(id) })),
    checked_records: `At https://leanclient.app/proofs a checked badge requires a signed checker record for the same slot and build. This tool does not read checker records.`,
  }));
  tool("replay_proofs", "Rebuild, compare pinned deployments and replay Lean source proofs. Use creator for configurable releases, amm-v2 for original native settlement, scheduled for earlier scheduled releases.", {
    cluster: P.cluster, family: { type: "string", enum: ["v5", "wallet_caps", "scheduled", "amm-v2", "creator"], description: "Match creator_evidence to creator, amm_v2_evidence to amm-v2, scheduled_evidence to scheduled, wallet_cap_evidence to wallet_caps or source_evidence to v5 (default)." },
  }, [], async (a) => {
    const c = cl(a), capped = a.family === "wallet_caps";
    const creator = a.family === "creator";
    if (creator || a.family === "scheduled" || a.family === "amm-v2") {
      const native = a.family === "amm-v2";
      const source = creator ? creatorSource : native ? nativeSource : scheduledSource;
      const buildFor = creator ? creatorBuildFor : native ? nativeBuildFor : scheduledBuildFor;
      const matches = pinOf(c).programs.map(p => buildFor(c,p)).filter(Boolean);
      const {revision, guide, manifest, status, assumptions, limits} = source;
      return {family:a.family, revision, guide, manifest, steps:[
        { do:`Check out the published ${a.family} release`, run:[
          `git -C . clone https://github.com/Lean-Client/lean-launch.git && cd lean-launch && git -C . checkout --detach ${revision}`
        ] },
        { do:creator ? "Rebuild both creator adapters and check build/CREATOR-SHA256SUMS" : native ? "Rebuild the native Fair Launch settlement adapters and check build/AMM-V2-SHA256SUMS" :
            "Rebuild all six scheduled programs, check build/SCHEDULED-SHA256SUMS and derive the USDC accounts",
          run:[creator ? "make -j1 check-creator-built" : native ? "make -j1 check-amm-v2-built" : "make -j1 check-scheduled"],
          published:matches.map(p=>({program:p.program, venue:VENUE_NAME[p.venue], wallet_caps:p.walletCaps, size:p.size, sha256:p.build, file:p.file})) },
        { do:matches.length ? "Check the matching deployment pins on mainnet using your own Solana CLI connection" :
            `No ${a.family} release pins match this cluster. Only the local checks apply.`,
          note:"These commands list matching pins, not a live verification result. Check mainnet, the ProgramData pointer and absence of upgrade authority. The bytes after the 45-byte ProgramData header must match the exact-sized release file.",
          run:matches.map(p=>`solana program show ${p.program} && solana program dump ${p.program} ${p.file}.chain && cmp ${p.file} ${p.file}.chain && sha256sum ${p.file}.chain | grep -F ${p.build}`) },
        ...(native || creator ? [{ do:"Check the separate AMM deployment and inspect its current upgrade authority",
          note:"The 89,232-byte executable payload includes zero padding. AMM upgrades may block settlement. Review AMM-V2.md for the fixture requirements.",
          run:matches.length ? [`solana program show ${LV.NATIVE_AMM} && solana program dump ${LV.NATIVE_AMM} amm-v2.chain && echo "a63b91054d46052e87021c84cf9904d2f368b8385ca6a59a3b91c6d21fa4181d  amm-v2.chain" | sha256sum -c -`] : [] }] : []),
        { do:"Check the Lean source proofs", run:[creator ? "make -j1 creator-proofs" : native ? "make -j1 scheduled-proofs amm-v2-proofs" : "make -j1 scheduled-proofs"], note:[status,assumptions,limits].join(" ") },
        { do:"Run the separate LiteSVM scenarios with the local venue fixtures", run:[creator ? "make -j1 creator-test" : native ? "make -j1 amm-v2-test" : "make -j1 scheduled-test"],
          note:"These finite runtime tests are separate from the source proofs." }
      ],cost:"Prepared checkout with pinned Lean dependencies, web SDK dependencies, venue binaries and locked Rust dependencies. No transaction is required."};
    }
    const programs = pinOf(c).programs.filter(p => !p.scheduled && (capped ? capBuildMatches(c, p) : !p.walletCaps));
    const revision = capped ? CAP_SOURCE.revision : V5.revision;
    const family = capped ? "wallet_caps" : "v5";
    const proof = capped ? {
      do: "Check the per-wallet source proofs and their axiom inventory", run: ["make capped-proofs"],
      note: [CAP_SOURCE.status, CAP_SOURCE.assumptions, CAP_SOURCE.limits].join(" "),
    } : null;
    return { family, revision, steps: [
      { do: "Check out the " + family + " proof revision", run: ["git -C . clone https://github.com/Lean-Client/lean-launch && cd lean-launch && git -C . checkout --detach " + revision] },
      { do: "Rebuild and verify build/" + (capped ? "CAPPED-SHA256SUMS" : "SHA256SUMS"), run: [capped ? "make check-capped-built" : "make check-built"], published: programs.map((p) => ({ venue: VENUE_NAME[p.venue], program: p.program, sha256: p.build, size: p.size })) },
      { do: programs.length ? "Compare deployed bytes using a CLI configured for the selected cluster and your own RPC" : "No matching deployments are pinned for this cluster. Only the local source and build checks apply.", run: programs.map(p => {
        const f = "build/lean_launch_" + ["", "amm", "cpmm", "damm"][p.venue] + (capped ? "_capped" : "") + (c === "devnet" ? "_devnet" : "") + ".so";
        return `solana program dump ${p.program} ${f}.chain && cmp -n ${p.size} ${f} ${f}.chain && head -c ${p.size} ${f}.chain | sha256sum | grep -F ${p.build} && tail -c +${p.size+1} ${f}.chain | cmp -n "$(($(wc -c < ${f}.chain) - ${p.size}))" - /dev/zero`;
      }) },
      proof || { do: "Check the v5 source proofs and inspect their axioms", run: ["make proofs"],
        note: `Inspect ${V5.dispatcher}. The older dispatchNF excludes Finalize and LockLp. ${V5.history} ${V5.assumptions} ${V5.lp} Inspect lock_once and reachable_slots. ${V5.combined} ${V5.handover} ${V5.custody} ${V5.limits} Expect only propext, Classical.choice and Quot.sound.` },
    ], cost: capped ? "Local Lean builds and kernel checks. No transaction is required." : "a few CPU-hours and ~20 GB of memory for the proofs; minutes for the build and hash checks" };
  });
  tool("my_presales", "Read a wallet's open receipts, total deposited per Fair Launch and any remaining wallet allowance.", { wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["wallet"], async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), keys = [...new Set(await walletReceipts(c, a, w))], accs = keys.length ? await read(keys) : [], by = new Map();
    accs.forEach((x, i) => {
      const rc = x && L.decodeReceipt(x.data, keys[i]);
      if (!rc || rc.contributor.toBase58() !== w) return;
      const k = rc.launch.toBase58();
      if (!by.has(k)) by.set(k, []);
      by.get(k).push({ address: keys[i], owner: x.owner, amount: rc.amount });
    });
    const out = [];
    for (const [p, receipts] of by) {
      try {
        const { r } = await readOne(c, { ...a, presale: p }), f = facts(r, c);
        const owned = receipts.filter(x => x.owner === r.program);
        if (!owned.length) continue;
        if (r.l.walletCap) need(owned.length === 1 && owned[0].address === LV.walletReceipt(p, w, r.program), "Invalid capped receipt.");
        const amt = owned.reduce((n, x) => n + x.amount, 0n), limit = walletLimit(r.l, amt);
        const canAdd = !r.l.walletCap || amt < r.l.walletCap;
        out.push({ presale: p, token: f.token.name || f.token.mint, phase: f.phase,
          put_in_sol: r.l.quote === LV.SOL ? sol(amt) : null, deposited: tok(amt, r.l.quoteDecimals), currency: f.raise.currency, ...limit,
          next: { claim: "build_claim", refund: "build_refund", reclaimed: "build_refund", finalize: "build_finalize (anyone), then build_claim",
            open: canAdd ? "build_buy to add more" : null }[f.phase] || null });
      } catch (e) { out.push({ presale: p, error: clean(e) }); }
    }
    return { wallet: w, cluster: c, bought_into: out };
  });

  tool("build_buy", "Prepare one contribution in the sale's currency. Give either amount_sol or amount_usdc. Stop-at-max sales take only the amount that fits. A wallet limit applies to cumulative deposits.", {
    presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc,
    amount_sol: { type: ["number","string"], description: "SOL to request. Use a decimal string for exact lamports." },
    amount_usdc: { type: "string", description: "USDC as a decimal string with up to six fractional digits. SOL is still needed for network fees and any receipt rent." }
  }, ["presale", "wallet"], async (a) => {
    const usdc = Object.hasOwn(a, "amount_usdc");
    need(usdc !== Object.hasOwn(a, "amount_sol"), "Give exactly one of amount_sol or amount_usdc.");
    const unit = usdc ? "usdc" : "sol", quote = usdc ? LV.USDC : LV.SOL, places = usdc ? 6 : 9;
    const c = cl(a), w = W(a), amount = usdc ? quoteUnits(a.amount_usdc, true) : units(a.amount_sol, 9), pin = pinOf(c);
    const mine = await walletReceipts(c, a, w, a.presale), read = readerOf(c, a.rpc);
    const r0 = await LV.readLaunch({ read, pin, address: a.presale, wallet: w, receipts: mine });
    need(r0.l.quote === quote && r0.l.quoteDecimals === places, "Wrong contribution currency. Check the sale's currency before preparing a deposit.");
    if (usdc && c === "mainnet-beta") {
      need(r0.l.scheduled && pin.programs.some(p => p.scheduled && p.program === r0.program &&
        p.venue === r0.l.venue && !!p.walletCaps === !!r0.l.walletCap),
        "No matching mainnet USDC program is active for this sale.");
    }
    need(LV.phase(r0.l, r0.now) !== "filled", "This sale is full. Deposits have stopped. Finalization opens at the scheduled close.");
    const existing = r0.receipts[0]?.address || null, rc = existing || r0.l.walletCap ? null : Keypair.generate();
    const t = await LV.contributeTx({ read, pin, address: a.presale, wallet: w, amount, receipt: rc?.publicKey.toBase58(), existing });
    const l = t.read.l, take = t.amount, receipt = t.receipt;
    need(t.read.program === r0.program && l.quote === quote && l.quoteDecimals === places &&
      l.walletCapBps === r0.l.walletCapBps && (l.walletCapBps || l.walletCap === r0.l.walletCap), "The sale terms changed. Read the Fair Launch again.");
    const prior = t.read.receipts[0]?.r.amount ?? 0n;
    if (l.walletCap) {
      need(pin.programs.some(p => p.program === r0.program && p.walletCaps) &&
        receipt === LV.walletReceipt(a.presale, w, r0.program), "Could not verify the wallet cap and receipt.");
      need(prior + take <= l.walletCap, "This contribution exceeds the remaining wallet cap.");
    }
    const format = n => tok(n, places) + " " + unit.toUpperCase();
    const what = `Buy into ${a.presale} with ${format(amount)}${take !== amount ? ` (only ${format(take)} fits under the maximum)` : ""}`;
    return { ...(await assemble(c, a, w, t.ixs, rc ? [rc] : [], null, what)), receipt, ["requested_" + unit]: tok(amount, places),
      ["estimated_deposit_" + unit]: tok(take, places), ...walletLimit(l, prior),
      ...(l.walletCap ? { ["estimated_wallet_remaining_after_" + unit]: tok(t.remaining, places) } : {}) };
  });
  const perReceipt = (kind) => async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), mine = await walletReceipts(c, a, w, a.presale), r = await LV.readLaunch({ read, pin: pinOf(c), address: key(a.presale, "presale"), wallet: w, receipts: mine });
    need(r.receipts.length, "This wallet has no open receipt in this Fair Launch.");
    const out = [];
    for (const x of r.receipts) { const t = await (kind === "claim" ? LV.claimTx : LV.refundTx)({ read, pin: pinOf(c), address: a.presale, wallet: w, receipt: x.address }); out.push(await assemble(c, a, w, t.ixs, [], null, `${kind === "claim" ? "Claim tokens" : "Refund"} of receipt ${x.address} (${tok(x.r.amount, r.l.quoteDecimals)} ${r.l.quote ? "USDC" : "SOL"} put in)`)); }
    return { transactions: out };
  };
  tool("build_claim", "Unsigned transactions (one per receipt) for the wallet to claim its tokens from a completed Fair Launch.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], perReceipt("claim"));
  tool("build_refund", "Unsigned transactions (one per receipt) for the wallet to take back 100% of what it put in, when refunds are open.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], perReceipt("refund"));
  tool("build_finalize", "Unsigned transaction(s) for anyone to finalize a closed Fair Launch that reached its minimum: opens the pool and settles the LP. Raydium and Meteora Fair Launches require the wallet to lend 1 SOL during the transaction. A Lean AMM Fair Launch is finalized from its page.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), pin = pinOf(c), address = key(a.presale, "presale");
    const [sale] = await LV.readLaunches({read, pin, addresses:[address]});
    need(!sale.error, sale.error);
    const page = c === "devnet" ? `proofs.leanclient.app/launch/${address}/devnet` : `leanclient.app/presales/${address}`;
    need(sale.venue !== LV.AMM_V2, `${v2Settlement} ${page}`);
    need(sale.venue !== LV.AMM, `Finalize a Lean AMM sale in two steps from its page. ${page}`);
    const alt = await LV.readAlt({ read, pin, address: pin.alt });
    const t = await LV.finalizeTx({ read, pin, address, wallet: w, alt });
    need(t.read.program === sale.program, "The Fair Launch program changed. Review the sale again.");
    const out = [await assemble(c, a, w, t.ixs, t.signers, pin.alt, "Finalize: open the pool")];
    if (t.later) out.push({ note: "after the first lands, call build_lock_lp (the LP lock did not fit in one transaction)" });
    return { transactions: out };
  });
  tool("build_lock_lp", "Unsigned transaction for anyone to lock (or send) a finalized Raydium presale's LP, when Finalize's lock did not go in the same transaction.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), t = await LV.lockLpTx({ read: readerOf(c, a.rpc), pin: pinOf(c), address: key(a.presale, "presale"), wallet: w });
    return assemble(c, a, w, t.ixs, t.signers, null, "Lock the LP");
  });
  tool("build_claim_fees", "Unsigned transaction for the wallet holding a launched presale's fee key (Raydium) or position NFT (Meteora) to claim trading fees. Manage Lean AMM v2 positions at https://leanclient.app/#pools.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), t = await LV.feesTx({ read: readerOf(c, a.rpc), pin: pinOf(c), address: key(a.presale, "presale"), wallet: w });
    return assemble(c, a, w, t.ixs, [], null, "Claim the pool's trading fees");
  });

  const planProps = { cluster: P.cluster, rpc: P.rpc, wallet: { type: "string", description: "The launcher's wallet: holds the token's whole supply, signs Announce. Optional for plan_presale." },
    amm_v2_fees:poolSchema, protocol:protocolSchema,
    custom_token:{type:"boolean",description:"Enable creator-controlled mint features. Requires a compatible launch program for this venue and wallet cap. The default is false."},
    mint_authority:{type:"string",enum:["revoke","retain","protocol"],description:"Announce normally revokes mint authority. Protocol escrows mint authority for the reviewed program until settlement. Retain requires custom_token and leaves the current authority in place."},
    mint: { type: "string", description: "An existing token's mint (the wallet must hold its whole supply). Or give token." },
    token: { type: "object", additionalProperties: false, required: ["name", "symbol", "supply"], description: "A new token to create first: { name (≤32), symbol (≤10), supply (whole tokens), decimals (default 6), uri (optional metadata JSON URL) }. Defaults to Token-2022 with locked metadata. Include extensions only with custom_token.", properties: { token_program:tokenProgram,lock_metadata:lockMetadata,extensions:extensionsSchema,name: { type: "string" }, symbol: { type: "string" }, supply: { type: ["string", "number"] }, decimals: { type: "number" }, uri: { type: "string" } } },
    venue: { type: "string", enum: Object.keys(VENUE), description: "Read about.default_venue. Configurable mainnet sales default to lean_amm_v2, older releases to raydium. lean_amm selects the active version for new launches on this network. Read about for the current release." },
    min_sol: { type: ["number", "string"], description: "The minimum raise in SOL: below it, everyone is refunded." }, max_sol: { type: ["number", "string"], description: "The maximum raise in SOL." },
    wallet_cap_bps: { type: "integer", minimum:0, maximum:10000, description: "Configurable Lean AMM v2 sales only. Default 200 (2% of the greater of the soft cap and total deposits). Use 0 to disable, or supply a fixed cap instead." },
    wallet_cap_sol: { type: "string", pattern: CAP_PATTERN, maxLength: 32, description: "Optional SOL decimal string from 0.01 to max_sol, with up to nine decimal places. Total deposits per wallet per sale before refunds. A fixed amount replaces the default percentage. Check wallet_cap_available and preview_only for the chosen venue." },
    min_usdc: { type: "string", description: "Mainnet soft cap in USDC, up to six decimal places. Pair with max_usdc and omit SOL fields." },
    max_usdc: { type: "string", description: "Hard cap in USDC, at least min_usdc. Use a decimal string with up to six decimal places." },
    wallet_cap_usdc: { type: "string", description: "Optional limit per wallet in USDC, from 1 to max_usdc. Use a decimal string with up to six decimal places." },
    stop_at_max: { type: "boolean", description: "True stops deposits at the maximum and waits for the scheduled close on mainnet. Check preview_only for availability. Devnet allows early finalization when full. False (default) uses a proportional split." },
    opens_at: { type: ["string", "number"], description: "ISO time or unix seconds; at least a day after Announce. Default: the earliest, on the hour." }, duration_days: { type: "number", description: "Default 3, at most 30." },
    team_pct: { type: "number", description: "0 to 10 (% of the supply), vested over six months. Default 0." }, team_wallet: { type: "string" },
    raydium_fee_pct: { type: "number", description: "Raydium fee tier, e.g. 0.25 (default), 1, 2, 4." },
    meteora_fee_pct: { type: "number", description: "Meteora trading fee, 0.01 to 10 (default 1)." }, anti_sniper: { type: "object", additionalProperties: false, required: ["start_pct", "minutes"], description: "Meteora: { start_pct, minutes }: a higher fee at the open falling to meteora_fee_pct.", properties: { start_pct: { type: "number" }, minutes: { type: "number" } } },
    dynamic_fee: { type: "boolean", description:"Meteora only. For native pools use amm_v2_fees.dynamic when supported." },
    fees_in_sol_only: { type: "boolean", description: "For Meteora SOL sales, collect trading fees in SOL only (default true)." },
    fees_in_usdc_only: { type: "boolean", description: "For Meteora USDC sales, collect trading fees in USDC only (default true)." },
    lp_locked: { type: "boolean", description: "Default true locks the initial liquidity permanently on Lean AMM v2, Raydium and Meteora. The original Lean AMM burns LP instead. False delivers unlocked liquidity." },
    lp_to: { type: "string", description: "Who gets LP rights, either 'launcher' (default), another address, or 'protocol' for the reviewed destination." } };
  tool("plan_presale", "Set min_sol and max_sol, or min_usdc and max_usdc for a mainnet plan. Returns an editable draft link except for protocol handovers. Check ok, preview_only, wallet_cap_available, swap_fee and token_controls before announcing. Lean AMM v2, USDC and scheduled first-come sales need a matching active program. Sends nothing.", planProps, [], async (a) => { const p = await plan(a); delete p._built; return p; });
  tool("build_create_token", "Create a mint and issue the full supply to the wallet. Metadata locks by default. Optional authorities, permanent delegate, transfer tax and hooks can affect sale eligibility. Check about before creation. Unsigned by the wallet.", { wallet: P.wallet, extensions:extensionsSchema, name: { type: "string" }, symbol: { type: "string" }, supply: { type: ["string", "number"] }, decimals: { type: "number" }, uri: { type: "string" }, token_program:tokenProgram, lock_metadata:lockMetadata, cluster: P.cluster, rpc: P.rpc }, ["wallet", "name", "symbol", "supply"], async (a) => {
    const c = cl(a), w = W(a), d = Number(a.decimals ?? 6), mint = Keypair.generate();
    const program = a.token_program === "spl" ? "spl" : "2022";
    const extensions = a.extensions ? parseExtensions(a.extensions,program) : {};
    const t = LM.createToken({ launcher: w, mint: mint.publicKey.toBase58(), program, extensions, lock:a.lock_metadata ?? true, name: String(a.name), symbol: String(a.symbol), uri: String(a.uri || ""), decimals: d, supply: units(String(a.supply), d) });
    return { ...(await assemble(c, a, w, t.ixs, [mint], null, `Create ${a.name} (${a.symbol})`)), mint: mint.publicKey.toBase58(), mint_authority:w, token_program:a.token_program ?? "token-2022", lock_metadata:a.lock_metadata ?? true, extensions, warnings:tokenWarnings(extensions), next: a.extensions ? "Check venue eligibility and inspect the created mint with plan_presale and custom_token true before announcing." : "after it lands, plan_presale / build_announce with this mint" };
  });
  tool("build_announce", "Prepare Announce for an existing mint. Supply min_sol and max_sol, or min_usdc and max_usdc where supported. Only announce a plan with ok true and preview_only false. Review token authorities, extensions, swap_fee and rounding burn. Announce fixes every term and deposits the remaining supply.", planProps, ["wallet", "mint"], async (a) => {
    const p = await plan(a, true); need(p.ok, `Not announceable: ${p.problems.join(" ")}`);
    const b = p._built, launch = Keypair.generate(), c = p.cluster;
    const t = await LV.announceTx({ read: b.read, pin: b.pin, venue: b.venue, launcher: b.wallet, launch: launch.publicKey.toBase58(), mint: b.mint,
      t: { quote: b.quote, mintMode:b.mintMode, customToken:b.customToken, start: b.start, end: b.end, soft: b.soft, hard: b.hard, walletCap: b.walletCap, walletCapBps:b.walletCapBps, bps: b.bps, table: b.table, team: b.team, protocol: b.protocol, burn: b.burn, terms: b.terms } });
    if (b.release) need(t.program === b.release.program, "The scheduled program changed. Review the plan again.");
    else if (b.walletCap) need(t.program === LV.capProgram(b.pin, b.venue)?.program, capUnavailable);
    return { ...(await assemble(c, a, b.wallet, t.ixs, [launch], null, "Announce the Fair Launch")), presale: launch.publicKey.toBase58(), summary: p.summary,
      ...(b.venue === LV.AMM_V2 ? { venue:p.venue, launch_program:t.program, pool_program:p.pool_program, scheduled:true, warnings:p.warnings,
        swap_fee:p.swap_fee, protocol:p.protocol, mint_authority:p.mint_authority, custom_token:p.custom_token, token_controls:p.token_controls, net_deposit_units:p.net_deposit_units } : {}),
      wallet_cap_bps:p.wallet_cap_bps, wallet_cap_mode:p.wallet_cap_mode, wallet_cap_pct:p.wallet_cap_pct,
      wallet_cap_rule:p.wallet_cap_rule, minimum_deposit_sol:p.minimum_deposit_sol, minimum_deposit_usdc:p.minimum_deposit_usdc,
      split: p.split, wallet_cap_sol: p.wallet_cap_sol, wallet_cap_usdc: p.wallet_cap_usdc, wallet_cap_available: p.wallet_cap_available, wallet_cap_reason: p.wallet_cap_reason,
      page: `${c === "devnet" ? PROOFS + "/launch" : SITE}/${launch.publicKey.toBase58()}${c === "devnet" ? "/devnet" : ""}` };
  });

  const byName = new Map(T.map((t) => [t.name, t]));
  return {
    previewPresales, browsePresales,
    list: () => T.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async call(name, args = {}) {
      const t = byName.get(name); if (!t) return { isError: true, content: [{ type: "text", text: "Unknown tool. Request tools/list." }] };
      try {
        need(allowCustomRpc || args?.rpc === undefined, "Custom nodes are disabled on this server.");
        validateArgs(t.inputSchema, args);
        const out = await t.run(args); return { content: [{ type: "text", text: JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2) }] }; }
      catch (e) { return { isError: true, content: [{ type: "text", text: clean(e) }] }; }
    },
  };
}

/** One MCP JSON-RPC message → its answer (null for a notification). Stateless: the same for stdio and HTTP. */
export async function handleMcp(tools, msg) {
  const { id, method, params } = msg || {}, ok = (result) => ({ jsonrpc: "2.0", id, result });
  if (id === undefined || id === null) return null;
  if (method === "initialize") return ok({ protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "lean-launch", version: "1.0.0" },
    instructions: "Lean Launch: Fair Launches on Solana by a frozen Lean program. Call `about` first. Read and check Fair Launches (list_presales, check_presale, check_programs, proof_status, replay_proofs); build unsigned transactions for a wallet you control or a person approves (build_buy, build_claim, build_refund, build_finalize, build_claim_fees, build_create_token, build_announce); or hand a person a filled-in wizard link (plan_presale). This server never holds keys and never sends. Decode and simulate every transaction yourself before signing (check_before_signing)." });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: tools.list() });
  if (method === "tools/call") return ok(await tools.call(params?.name, params?.arguments));
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${method}` } };
}
