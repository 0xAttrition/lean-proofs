// The Lean Proofs backend (DESIGN.md §5, §10): the indexer, the public API, uploads checked against their
// on-chain commitments, the checker's job queue, the RPC relay and (with their keys) the release and buyback cranks.
// Node 20+, no dependencies. State is rebuilt from the chain and kept as JSON lines on the volume (DATA_DIR).
//
// Public:   GET  /api/config  /api/bounties?state=&kind=&program=&wallet=  /api/bounties/:bounty   /api/receipts?wallet=
//           POST /api/statements (a .tar.gz, Content-Type application/gzip)   GET /api/statements/:hash
//           POST /api/submissions/:bounty/:index/archive (a .tar.gz)          GET /api/verdicts?bounty=&after=
//           GET  /api/verdicts/:hash  /api/logs/:hash  /api/archives/:sha256  /api/treasury   POST /api/rpc
//           GET  /api/allowed?wallet=
//           GET  /api/programs  /api/programs/:address?cluster=   POST /api/programs (JSON: a listing)   (§9)
//           POST /api/programs/:address/mints (JSON: { cluster, mint })
//           GET  /api/farms   /api/farms/positions?owner=   /api/faucet?wallet=   POST /api/faucet (JSON: { wallet })                 (§9.10)
// Mainnet uses role credentials and GET /internal/role. Legacy devnet uses CHECKER_TOKEN.
// Internal: GET /internal/jobs?role=build|sign&limit=  GET /internal/files/:sha256
//           POST /internal/jobs/:id/export   POST /internal/jobs/:id/result   PUT /internal/allow   PUT /internal/programs
//           GET /internal/faucet   POST /internal/faucet
//
// The allow-list (DESIGN.md §3.11): every upload is stored, but a job for the checker is made, and handed out, only
// when the wallets behind it are on the list: a statement package's by a signature over its statement hash (headers
// X-Wallet and X-Signature on the upload), a submission's by the signer of its Submit transaction. Anything else
// shows as waiting. The list comes from the checker (PUT /internal/allow, kept on the volume; none until it is
// told), or from ALLOW_LIST (addresses separated by commas; "open": no restriction).
//
// Environment: PORT, RPC_URL, CLUSTER (devnet | mainnet-beta), MARKET_PROGRAM, MARKET_CONFIG, TREASURY_PROGRAM,
// TREASURY_CONFIG, MARKET_SUPERSEDED ("program:config,…": earlier market programs on this cluster; their bounties are
// read, listed last and marked superseded, and can still be released and refunded, but nothing new is posted or
// submitted there), MARKET_PROGRAM_MAINNET and MARKET_CONFIG_MAINNET (the market on the other cluster, for
// /api/config's `markets`: unset until it is deployed there; this backend indexes the market of CLUSTER only), REVEAL_WINDOW (s), DATA_DIR, CHECKER_TOKEN, RECEIPT_KEY (a 64-hex seed or a keypair file; else a
// key made on first start and kept in DATA_DIR/receipt.seed), ALLOWED_ORIGINS, ALLOW_LIST, LISTING_MIN_SOL,
// LISTING_MIN_LEAN, ENVS_FILE, POLL_MS, CRANK_KEY, BUYBACK_KEY, RELEASE_EVERY, BUYBACK_EVERY (the cranks' periods, s;
// the cranks can also run apart from the backend: scripts/crank.mjs). The directory (§9): MAINNET_RPC_URL and
// DEVNET_RPC_URL (the read-only node of the cluster the market is not on; public by default), STANDARDS_FILE,
// PROGRAMS_REFRESH (s between two readings of a program, 600), PROGRAMS_MAX (2000). The reference farm (§9.10):
// FARM_PROGRAM, FARM_DEMO, FARM_STAKE_MINT, FARM_REWARD_MINT, FAUCET_MINT, FAUCET_AMOUNT, FAUCET_MAX_PER_DAY; and
// FARM_PROGRAM_MAINNET (the reference farm's program on the other cluster: unset until it is deployed there; with
// it, POST /api/rpc?cluster=mainnet-beta relays the farm page's reads and farm transactions to MAINNET_RPC_URL);
// FARM_PROGRAM_SUPERSEDED (earlier farm programs on the market's cluster, separated by commas: listed last, still usable);
// FARM_TOKEN2022 (the clusters, separated by commas, whose farm program takes Token-2022 mints: the open form's rule).

import http from "node:http";
import { workerAccess, workerRoute } from "./roles.mjs";
import { FIRST } from "../web/src/firstVault.js";
import * as Vault from "./vault.mjs";
import * as Directory from "./directory-vault.mjs";
import * as Free from "./free-proofs.mjs";
// Data-only readers. The server never invokes a checker or runs uploaded files.
import { packageFiles, manifestHash, archiveFiles } from "../checker/common.mjs";
import { vaultJournal } from "./journal.mjs";
import { finished } from "node:stream/promises";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync, renameSync, createWriteStream, createReadStream, statSync, statfsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { rpcClient, eventsOf, signer, checkRecord, signedBytes, sha256, verify58 } from "./chain.mjs";
import * as M from "../web/src/market.js";
import { readTar, checkPackage, checkArchive, LIMITS, isGzip } from "../web/src/pkg.js";
import { startCranks, readBounties, readReceipts } from "./crank.mjs";
import { proposals } from "./proposals.mjs";
import { createDirectory, CLUSTERS } from "./programs.mjs";
import { createFarms, farmTransaction } from "./farms.mjs";

const env = process.env;
const PORT = Number(env.PORT || 8080);
const CLUSTER = env.CLUSTER || "devnet";
const RPC_URL_FOR_RELAY = env.RPC_URL || (CLUSTER === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com");
const RPC = rpcClient(RPC_URL_FOR_RELAY);
// The other cluster (mainnet, for a market on devnet): read through a node of its own, MAINNET_RPC_URL (or
// DEVNET_RPC_URL), the public endpoint by default. Account reads for the directory; and, once the reference farm
// is deployed there (FARM_PROGRAM_MAINNET), the farm page's reads and its farm transactions through the relay.
const OTHER = CLUSTER === "devnet" ? "mainnet-beta" : "devnet";
const OTHER_RPC_URL = env[OTHER === "mainnet-beta" ? "MAINNET_RPC_URL" : "DEVNET_RPC_URL"] || (OTHER === "mainnet-beta" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");
const OTHER_RPC = rpcClient(OTHER_RPC_URL, { timeout: 30000 });
const MARKET = env.MARKET_PROGRAM || "", CONFIG = env.MARKET_CONFIG || "";
// earlier market programs on this cluster (v1 accounts), read so that their bounties can be shown and ended
const SUPERSEDED = String(env.MARKET_SUPERSEDED || "").split(",").map((x) => x.trim().split(":")).filter((x) => x.length === 2 && x.every(M.isKey)).map(([program, config]) => ({ program, config }));
const MARKETS = MARKET && CONFIG ? [{ program: MARKET, config: CONFIG }, ...SUPERSEDED] : [];
const CONFIGS = new Set(MARKETS.map((m) => m.config)), PROGRAMS = new Set(MARKETS.map((m) => m.program));
const OTHER_MARKET = (() => { const k = OTHER === "mainnet-beta" ? "MAINNET" : "DEVNET", p = env[`MARKET_PROGRAM_${k}`], c = env[`MARKET_CONFIG_${k}`]; return M.isKey(p) && M.isKey(c) ? { program: p, config: c } : null; })();
const TREASURY = env.TREASURY_PROGRAM || "", TCONFIG = env.TREASURY_CONFIG || "";
const R = Number(env.REVEAL_WINDOW || (CLUSTER === "devnet" ? 600 : 7200));
// the stalling fix: a revealed submission the checker will not judge is refused (a signed record that resolves its
// index) this long after its Submit, never earlier; the signer keeps the same bound by the chain's clock
const REFUSE_AFTER = Math.max(R, Number(env.REFUSE_AFTER || (CLUSTER === "devnet" ? 600 : 86400)));
const REFUSE_MARGIN = Number(env.REFUSE_MARGIN ?? 45);
const DATA = env.DATA_DIR || "./data";
const ORIGINS = (env.ALLOWED_ORIGINS || "https://farms.leanclient.app,https://proofs.leanclient.app,https://lean-proof-market.vercel.app").split(",").map((o) => o.trim()).filter(Boolean);
const LISTING = { sol: BigInt(env.LISTING_MIN_SOL || 100_000_000), lean: BigInt(env.LISTING_MIN_LEAN || 10_000_000_000) };
const POLL_MS = Number(env.POLL_MS || 10000);
const access = workerAccess(env,CLUSTER,MARKET,CONFIG);
mkdirSync(`${DATA}/files`, { recursive: true });
// the key that signs upload receipts: given, or made here once and kept on the volume (so receipts outlive a restart)
const receiptKey = env.RECEIPT_KEY ? signer(/^[0-9a-f]{64}$/i.test(env.RECEIPT_KEY) ? Buffer.from(env.RECEIPT_KEY, "hex") : env.RECEIPT_KEY) : (() => {
  const f = path.join(DATA, "receipt.seed");
  if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  return signer(Buffer.from(readFileSync(f, "utf8").trim(), "hex"));
})();
const WAITING = access.scoped ? "Waiting for the off-site checker." : "waiting for the checker (devnet beta: checking is by invitation)";
const ALLOW_FIXED = access.archived || (env.ALLOW_LIST != null && env.ALLOW_LIST !== "");
const ENVS = (() => {
  for (const f of [env.ENVS_FILE, new URL("../checker/envs.json", import.meta.url).pathname]) if (f && existsSync(f)) try { return JSON.parse(readFileSync(f, "utf8")); } catch {}
  return [{ name: "lean-4.36.0-kit-0.2.0", digest: null, contents: "Lean 4.36.0, lean-solana-kit v0.2.0 (Kit, Spec), lean-svm 0b534f9" }];
})().map((e) => ({ ...e, env_hash: e.env_hash || (e.digest ? String(e.digest).replace(/^sha256:/, "") : null) }));
const approved = access.scoped ? Vault.admission(MARKET,CONFIG,ENVS,env.LPM_VAULT_POST) : null;
const workerHealth = approved ? Vault.workerHealth(approved,env.LPM_OPEN_SUBMISSIONS) : null;
const indexRPC = access.scoped ? Vault.finalized(RPC) : RPC;
if (!MARKET || !CONFIG) console.log("MARKET_PROGRAM and MARKET_CONFIG are not set: nothing is indexed");

const now = () => Math.floor(Date.now() / 1000);
const directory = Directory.policy(env.LPM_PUBLIC_BOUNTIES, approved, LISTING.sol);
const publicHealth = directory ? Directory.health(env.LPM_OPEN_SUBMISSIONS, now) : null;
const refuse = (status, message) => Object.assign(new Error(message), { status, visitor: true });

// ------------------------------------------------------------------ state, as JSON lines

const S = {
  config: null, configs: {}, treasury: null, slot: 0, indexedAt: 0,
  // address → { address, market, post, account, lamports, vaultAmount, receipts: [], events: [], closed, topups: [] }
  bounties: new Map(),
  subs: new Map(), // "bounty:index" → { bounty, index, prover, payee, commitment, sig, slot, time, upload, award }
  statements: new Map(), // statement_hash → { files, meta, buildHash, packageSha256, title, uploaded, preflight }
  jobs: new Map(), records: [], recordBy: new Map(), logs: new Set(), seen: new Set(), cursors: {}, treasuryEvents: [],
  // the allow-list: null means no restriction; a Set, only its wallets (empty until the checker tells, or ALLOW_LIST)
  allow: access.archived ? new Set() : env.ALLOW_LIST === "open" ? null : new Set(ALLOW_FIXED ? env.ALLOW_LIST.split(",").map((a) => a.trim()).filter(M.isKey) : []),
};
const LOG = `${DATA}/state.jsonl`;
const persist = (entry) => appendFileSync(LOG, JSON.stringify(entry, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
const journal = approved ? vaultJournal(DATA, { market:MARKET, config:CONFIG, receipt:receiptKey.publicKey,
  bounty:approved.address, env:approved.envHash, statement:approved.statementHash },approved.post,apply) : null;
function recordBatch(entries) {
  if (journal) return journal.record(entries);
  for (const entry of entries) { apply(entry); persist(entry); }
}
const record = entry => recordBatch([entry]);

function apply(x) {
  switch (x.t) {
    case "ev": return applyEvent(x.e);
    case "cur": S.cursors[x.addr] = x.sig; return;
    case "acct": { const b = bounty(x.address); b.account = x.account; if (x.market) b.market = x.market; return; }
    case "stmt": S.statements.set(x.s.statementHash, { ...S.statements.get(x.s.statementHash), ...x.s }); board?.apply(x.s); return;
    case "up": {
      let s = S.subs.get(x.key);
      if (!s) S.subs.set(x.key, (s = { ...x.sub }));
      if (x.upload !== undefined) s.upload = x.upload;
      if (x.job) s.upload = { ...s.upload, job: x.job };
      if (x.lapseJob) s.lapseJob = x.lapseJob;
      if (x.refuseJob) s.refuseJob = x.refuseJob;
      return;
    }
    case "job": S.jobs.set(x.job.id, x.job); free?.apply(x.job); return;
    case "rec": {
      if (S.recordBy.has(x.r.hash)) return;
      S.records.push(x.r); S.recordBy.set(x.r.hash, x.r);
      if (x.r.kind === "preflight" && x.r.statement_hash) { const st = S.statements.get(x.r.statement_hash); if (st) st.preflight = x.r.hash; }
      return;
    }
    case "log": S.logs.add(x.hash); return;
    case "allow": if (!ALLOW_FIXED) S.allow = new Set(x.wallets); return;
    default: if (!FARMS.apply(x)) DIR.apply(x);
  }
}

function bounty(address) {
  let b = S.bounties.get(address);
  if (!b) S.bounties.set(address, (b = { address, market: null, post: null, account: null, lamports: null, vaultAmount: null, receipts: [], events: [], closed: null, topups: [] }));
  return b;
}

function applyEvent(e) {
  const id = `${e.sig}:${e.n}`;
  if (S.seen.has(id)) return;
  S.seen.add(id);
  if (e.treasury) { S.treasuryEvents.push(e); return; }
  if (e.name === "Transfer" || e.name === "TokenTransfer") {
    const b = [...S.bounties.values()].find((x) => x.address === e.to || x.account?.vault === e.to || x.post?.accounts.vault === e.to);
    if (b && !b.closed) b.topups.push(e);
    return;
  }
  const addr = e.accounts?.bounty;
  if (!addr) return;
  // (entries written before a program was superseded carry no `market`: they are of the configs known now, or dropped)
  const extra = approved && addr !== approved.address;
  // Replaying a public journal with new admissions paused still preserves
  // lifetime markers, including closed rounds and rejected reposts.
  if (extra && !S.bounties.has(addr)) return;
  if (e.name === "Post") {
    if (!CONFIGS.has(e.accounts.config)) return;
    const nb = bounty(addr);
    if (approved) {
      if (nb.post || (!extra && e.sig!==approved.post)) {
        if (nb.post && nb.post.sig!==e.sig) nb.reposted=true;
        return;
      }
      // The release is enrolled against a single public Post signature.
      // An earlier close, submission or upload never enters this namespace.
    }
    nb.post = e;
    if (e.market) nb.market = e.market;
  }
  const b = S.bounties.get(addr);
  if (approved && (!b?.post || b.reposted || (!extra && b.post.sig!==approved.post) || e.slot < b.post.slot)) return;
  if (!b || !(b.post || b.account)) return; // a bounty of another config: a fork, not ours
  b.events.push(e);
  if (e.name === "Submit" && e.index != null) {
    const key = `${addr}:${e.index}`, s = S.subs.get(key) || {};
    if (approved && e.expectedIndex!==e.index) return;
    if (approved && s.sig && (s.sig!==e.sig || s.commitment!==e.commitment)) { s.conflict=true; return; }
    S.subs.set(key, { ...s, bounty: addr, index: e.index, expiry:e.expectedExpiry, prover: e.accounts.prover, payee: e.accounts.payee, commitment: e.commitment, sig: e.sig, slot: e.slot, time: e.time });
  }
  // The first Release or Refund ends a bounty (the later Refund that closes it changes nothing here). `escrow`: what
  // the vault held just before, contributions included; `paid`: what the winner (Release) or the sponsor (Refund) got.
  if ((e.name === "Release" || e.name === "Refund") && !b.closed) {
    const end = (b.account?.expiry ?? b.post?.expiry ?? Infinity) + (b.account?.grace ?? S.config?.grace ?? 0);
    const expired = e.time != null && e.time >= end;
    b.closed = { how: e.name === "Release" ? "released" : expired ? "refunded" : "cancelled", sig: e.sig, time: e.time, paid: e.paid ?? e.tokens ?? null, fee: e.fee ?? null, lamports: e.bountyLamports,
      escrow: e.vaultBefore ?? null };
  }
}

function replay() {
  if (journal) { journal.replay(); return; }
  if (!existsSync(LOG)) return;
  let n = 0;
  for (const line of readFileSync(LOG, "utf8").split("\n")) { if (!line) continue; try { apply(JSON.parse(line)); n++; } catch {} }
  for (const r of S.records) S.recordBy.set(r.hash, r);
  console.log(`replayed ${n} entries: ${S.bounties.size} bounties, ${S.subs.size} submissions, ${S.records.length} records`);
}

// ------------------------------------------------------------------ the indexer (§5.2)

const b64 = (s) => Buffer.from(s, "base64");
const accountJson = (a) => JSON.parse(JSON.stringify(a, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

/** New signatures of an address since its cursor, oldest first (a page of 1000 at a time, at most 50 pages a pass). */
async function newSignatures(addr) {
  const until = S.cursors[addr], out = [];
  let before;
  for (let page = 0; page < 50; page++) {
    const list = await indexRPC.call("getSignaturesForAddress", [addr, { limit: 1000, commitment: "confirmed", ...(until && { until }), ...(before && { before }) }]);
    out.push(...list);
    if (list.length < 1000) break;
    if (approved && page===49) throw Error("Finalized history exceeds the scan window.");
    before = list.at(-1).signature;
  }
  return out.reverse();
}

async function follow(addr, filter = () => true) {
  const sigs = await newSignatures(addr);
  for (const s of sigs) {
    if (!s.err && !S.seen.has(`${s.signature}:tx`)) {
      const tx = await indexRPC.call("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
      if (approved) Vault.requireTransaction(s,tx);
      // (the events of every market program in the transaction, numbered in one sequence)
      MARKETS.flatMap((m) => eventsOf(tx, s.signature, { market: m.program, treasury: m.program === MARKET ? TREASURY : "" }).filter((e) => m.program === MARKET || e.market === m.program))
        .forEach((e, n) => {
          if (!filter(e)) return;
          if (directory && e.name === "Post" && e.accounts.bounty !== approved.address) {
            const st = S.statements.get(e.statementHash);
            const spec = st?.directory && Directory.target(approved, st);
            if (spec?.address !== e.accounts.bounty) return;
            e.stake = Directory.funding(tx, spec, e.accounts.sponsor);
          }
          record({ t: "ev", e: { ...e, n } });
        });
    }
    record({ t: "cur", addr, sig: s.signature });
  }
}

let pass = 0, indexing = null;
async function indexOnce() {
  if (!MARKET || !CONFIG) return;
  const live = new Set();
  for (const m of MARKETS) {
    const c = await indexRPC.call("getAccountInfo", [m.config, { encoding: "base64", commitment: "confirmed" }]);
    const cfg = c?.value?.owner === m.program ? M.decodeConfig(b64(c.value.data[0])) : null;
    if (cfg) { S.configs[m.config] = cfg; if (m.config === CONFIG) S.config = cfg; m.v1 = !!cfg.v1; } // (a superseded program's layout is its config's)
    const receipts = m.v1 ? new Map() : await readReceipts(indexRPC, M, m.program);
    for (const x of await readBounties(indexRPC, M, m)) {
      if (approved && x.address !== approved.address) {
        if (!directory) continue;
        const st = S.statements.get(x.account.statementHash);
        if (!st?.directory || !Directory.matches(Directory.target(approved,st), x.account, x.address)) continue;
      }
      live.add(x.address);
      const b = bounty(x.address), j = accountJson(x.account);
      // A closed account may disappear and be recreated at the same address.
      // Keep the earlier record and never apply later account terms to it.
      if (approved && (b.closed || b.reposted)) continue;
      if (JSON.stringify(b.account) !== JSON.stringify(j) || b.market !== m.program) record({ t: "acct", address: x.address, account: j, market: m.program });
      b.lamports = x.lamports;
      b.receipts = receipts.get(x.address) || [];
      b.live = true;
    }
  }
  for (const b of S.bounties.values()) if (!live.has(b.address)) { b.live = false; b.receipts = []; }
  const lean = [...S.bounties.values()].filter((b) => b.live && b.account.kind === M.LEAN && b.account.vault);
  for (let i = 0; i < lean.length; i += 100) {
    const part = lean.slice(i, i + 100);
    const r = await RPC.call("getMultipleAccounts", [part.map((b) => b.account.vault), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 64, length: 8 } }]);
    r.value.forEach((v, k) => { part[k].vaultAmount = v ? b64(v.data[0]).readBigUInt64LE(0) : 0n; });
  }
  if (approved) {
    if (approved.post) await follow(approved.address);
    if (directory) {
      // Follow only addresses derived from signed packages. Revisit a missing
      // account until its closing event is known. Isolate history failures so
      // one unavailable transaction cannot stall the existing funded vault.
      for (const b of S.bounties.values()) {
        if (b.address === approved.address || b.closed && !b.live) continue;
        try {
          await follow(b.address);
          b.indexedAt = now();
        } catch { b.indexedAt = 0; }
      }
    }
  } else for (const m of MARKETS) await follow(m.program);
  // top-ups: transfers into the open bounties (SOL) and their vaults ($LEAN), every sixth pass
  if (!approved && pass++ % 6 === 0) for (const b of S.bounties.values()) if (b.live) await follow(b.account.kind === M.LEAN ? b.account.vault : b.address, (e) => e.name === "Transfer" || e.name === "TokenTransfer");
  if (TREASURY && TCONFIG) await indexTreasury();
  S.indexedAt = now();
  if (access.archived) return;
  queueLapses();
  queueAllowed();
  queueRefusals();
}

async function indexTreasury() {
  const r = await RPC.call("getAccountInfo", [TCONFIG, { encoding: "base64", commitment: "confirmed" }]);
  const t = r?.value?.owner === TREASURY ? M.decodeTreasury(b64(r.value.data[0])) : null;
  if (!t) return;
  const acc = await RPC.call("getMultipleAccounts", [[t.leanAcct], { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 64, length: 8 } }]);
  const v = acc.value[0];
  S.treasury = { ...accountJson(t), auth: M.treasuryAuth(TCONFIG, TREASURY)[0], lamports: String(r.value.lamports), lean: v ? b64(v.data[0]).readBigUInt64LE(0).toString() : "0" };
  await follow(TREASURY, (e) => e.treasury);
}

/** Look for a bounty's newest transactions now (an upload for an index the last pass did not see yet): one look at a
 * time per bounty, at most one a second (a caller in between waits for the next). */
const looks = new Map();
async function lookNow(addr) {
  const l = looks.get(addr) || { at: 0, running: null };
  if (l.running) return l.running;
  const wait = 1000 - (Date.now() - l.at);
  if (looks.size > 10000) looks.clear();
  looks.set(addr, l);
  l.running = (async () => { if (wait > 0) await new Promise((r) => setTimeout(r, wait)); await follow(addr, (e) => !e.treasury); })()
    .finally(() => { l.at = Date.now(); l.running = null; });
  return l.running;
}

/** One pass at a time; after a pass that failed (the node's rate limit, mostly) the next waits, doubling up to two minutes. */
let failures = 0, notBefore = 0;
function keepIndexing() {
  if (indexing || Date.now() < notBefore) return indexing;
  indexing = indexOnce().then(() => { failures = 0; }, (e) => { notBefore = Date.now() + Math.min(120000, POLL_MS * 2 ** ++failures); console.log("indexing:", approved ? "vault index unavailable" : e.message); }).finally(() => { indexing = null; });
  return indexing;
}

// ------------------------------------------------------------------ views

const str = (v) => (v == null ? null : v.toString());
/** open, awarded, or closed: ended by a Release or a Refund (the account may live on while its receipts are settled:
 * `chain_state` says refunding or paid). */
function bountyState(b) {
  if (b.closed || b.reposted || (b.live && b.account?.state >= M.REFUNDING)) return "closed";
  if (b.account) return b.account.state === M.AWARDED ? "awarded" : "open";
  return "open";
}
/** The vault's total: what the escrow holds, contributions included (an ended bounty: what it held when it ended). */
function reward(b) {
  const a = b.account;
  if (b.closed) return (a?.kind ?? b.post?.kind) === M.LEAN ? b.closed.escrow ?? b.closed.paid : b.closed.lamports != null ? str(BigInt(b.closed.lamports) - BigInt(a?.base ?? M.BOUNTY_RENT)) : null;
  if (!a) return null;
  if (a.kind === M.LEAN) return str(b.vaultAmount);
  return b.lamports == null ? null : str(b.lamports - BigInt(a.base));
}
function verdictsOf(bountyAddr, index = null) {
  return S.records.filter((r) => r.kind === "check" && r.bounty === bountyAddr && (index == null || r.index === index));
}
/** The bounty's current award { index, payee, verdictHash, time }: the account's while it is live, else the last
 * Award not undone by a Veto. */
function awardOf(b) {
  if (b.account && !b.closed) return b.account.awardTime ? { index: b.account.awardIndex, payee: b.account.winner, verdictHash: b.account.verdictHash, time: b.account.awardTime } : null;
  let aw = null;
  for (const e of b.events) { if (e.name === "Award") aw = { index: e.index, payee: e.accounts.payee, verdictHash: e.verdictHash, time: e.time }; if (e.name === "Veto") aw = null; }
  return aw;
}
function subStatus(s, b) {
  const aw = awardOf(b), won = aw && aw.index === s.index && aw.payee === s.payee;
  if (won) return b.closed?.how === "released" ? "paid" : "awarded";
  const v = verdictsOf(b.address, s.index).at(-1);
  if (v && v.result !== "error") return v.result;
  if (s.upload) {
    const j = S.jobs.get(s.upload.job);
    if (v?.result === "error") return "retrying";
    if (!j) return "waiting"; // stored, no job: a wallet behind it is not on the allow-list (WAITING)
    return j.state === "queued" ? (j.role === "sign" ? "built" : "revealed") : j.role === "build" ? "building" : "checking";
  }
  return s.time != null && now() >= s.time + R ? "lapsed" : "committed";
}
function subView(s, b) {
  const v = verdictsOf(b.address, s.index).at(-1);
  const status = subStatus(s, b);
  return { index: s.index, prover: s.prover, payee: s.payee, commitment: s.commitment, sig: s.sig, slot: s.slot, time: s.time,
    reveal_by: s.time != null ? s.time + R : null, status, waiting: status === "waiting" ? WAITING : null,
    refuse_at: status === "waiting" && s.time != null && !allowed(s.prover) ? s.time + REFUSE_AFTER : null,
    archive_sha256: s.upload?.archive_sha256 ?? null, uploaded: s.upload?.uploaded ?? null, files: s.upload?.files ?? null,
    verdict: v ? { hash: v.hash, result: v.result, reason: v.reason, log_sha256: v.log_sha256 } : null };
}
/** What a statement is about (§6.7): the pinned build ("bytecode"), a program's Lean source ("source": a standard
 * statement the checker tagged so, §9.4) or a Lean model ("model"). The preflight's MODEL_LEVEL flag decides when
 * there is one; else whether the package pins a program.so. */
const subjectOf = (st, pf) => st.directory && !pf?.standard ? "model" : pf?.subject || (pf?.standard && pf.level === "source" ? "source" : pf?.flags?.includes("MODEL_LEVEL") ? "model" : st.buildHash ? "bytecode" : "model");
function statementView(hash) {
  const st = S.statements.get(hash);
  if (!st) return null;
  const pf = st.preflight ? S.recordBy.get(st.preflight) : null;
  return { title: st.title, campaign: st.meta?.campaign ?? null, env: st.meta?.env ?? null, cluster: st.meta?.cluster ?? null, verify: st.meta?.verify ?? null,
    subject: subjectOf(st, pf), flags: pf?.flags ?? null, preflight: pf ? pf.hash : null, preflight_result: pf?.result ?? null,
    waiting: !pf && !st.job ? WAITING : null };
}
function bountyView(b, full = false) {
  const a = b.account || {}, p = b.post || {};
  const kind = a.kind ?? p.kind, rw = b.reposted && !b.closed ? null : reward(b);
  const info = publicInfo(b);
  const ready = !approved || (info ? publicReady(b) : b.address === approved.address && vaultReady());
  const out = {
    address: b.address, state: bountyState(b), closed: b.closed, kind: kind === M.LEAN ? "lean" : "sol",
    market: b.market ?? MARKET, superseded: !!(b.market && b.market !== MARKET) || !!a.v1,
    // on chain now: open, awarded, refunding (receipts and the sponsor's part are being paid back), paid (the winner
    // was paid; receipts are being closed), or null once the account is gone
    chain_state: b.live && a.state ? M.STATES[a.state] : null,
    canonical: !!(a.statementHash && !a.v1 && b.market === MARKET && M.isCanonical(MARKET, b.address, a)),
    // the vault: `reward` is its total; `contributed` the receipts' total (0 once paid), the rest is the sponsor's part
    receipts: b.live ? Number(a.receipts ?? 0) : 0, contributed: b.live ? str(a.contributed ?? 0) : "0",
    sponsor_part: b.live && rw != null && a.state !== M.PAID ? str(M.vaultParts(rw, a).sponsor) : null,
    refund_at: (a.expiry ?? p.expiry) != null && a.grace != null ? (a.expiry ?? p.expiry) + a.grace : null,
    sponsor: a.sponsor ?? p.accounts?.sponsor, refund_owner: a.refundOwner ?? p.accounts?.refundOwner ?? p.accounts?.sponsor, vault: a.vault ?? p.accounts?.vault ?? null,
    vault_bump: a.vaultBump ?? p.bump ?? null, fee_vault: a.feeVault ?? null, base: a.base ?? null, expiry: a.expiry ?? p.expiry, grace: a.grace ?? null, delay: a.delay ?? null,
    program_id: a.programId ?? p.programId ?? null, build_hash: a.buildHash ?? p.buildHash ?? null,
    statement_hash: a.statementHash ?? p.statementHash, env_hash: a.envHash ?? p.envHash,
    submissions: a.submissions ?? [...S.subs.values()].filter((s) => s.bounty === b.address).length,
    ...(() => { const aw = awardOf(b); return { winner: aw?.payee ?? null, verdict_hash: aw?.verdictHash ?? null, award_time: aw?.time ?? null, award_index: aw?.index ?? null }; })(),
    commitment: a.commitment ?? null,
    ...(info && { directory:info, submission_enabled:ready, reveal_enabled:publicReady(b,true) }),
    reward: rw, listed: !access.archived && ready && rw != null && BigInt(rw) >= (kind === M.LEAN ? LISTING.lean : LISTING.sol),
    posted: p.sig ? { sig: p.sig, time: p.time, slot: p.slot } : null, statement: statementView(a.statementHash ?? p.statementHash),
  };
  if (!full) return out;
  const subs = [...S.subs.values()].filter((s) => s.bounty === b.address).sort((x, y) => x.index - y.index);
  const pf = out.statement?.preflight ? S.recordBy.get(out.statement.preflight) : null;
  return { ...out, receipt_list: b.live ? b.receipts : [], submission_list: subs.map((s) => subView(s, b)), events: b.events.map(eventView), topups: b.topups.map(eventView),
    verdicts: verdictsOf(b.address).map(recordView), preflight: pf ? recordView(pf) : null, reveal_window: R };
}
const eventView = (e) => ({ name: e.name, sig: e.sig, time: e.time, slot: e.slot, index: e.index ?? null, commitment: e.commitment ?? null, verdict_hash: e.verdictHash ?? null,
  payee: e.accounts?.payee ?? null, prover: e.accounts?.prover ?? null, contributor: e.accounts?.contributor ?? null, receipt: e.accounts?.receipt ?? null, from: e.from ?? null, amount: e.amount ?? null, paid: e.paid ?? e.tokens ?? null, fee: e.fee ?? null });
const recordView = (r) => ({ hash: r.hash, record: r.text, signature: r.signature, signed: r.signed, kind: r.kind, result: r.result ?? null, reason: r.reason ?? null,
  bounty: r.bounty ?? null, index: r.index ?? null, statement_hash: r.statement_hash ?? null, log_sha256: r.log_sha256 ?? null, at: r.at });

/** `v` while a key change due at `from` is still pending; null once it is in force or when none is. */
const pendingKey = (v, from) => (from && now() < from ? v ?? null : null);
function publicInfo(b) {
  if (!directory || !b || b.address === approved.address) return null;
  const st = S.statements.get(b.account?.statementHash);
  return Directory.metadata(approved,st,b);
}
const visibleVault = b => (!approved || b.address === approved.address || !!publicInfo(b)) && !!(b.post || b.account);
function online(reveal=false) {
  return !!(directory && journal.healthy() && S.config && now()-S.indexedAt <= 120 &&
    (reveal || publicHealth.available(M.checkerAt(S.config, now()))));
}
function acceptingStatements() {
  if (!online() || !publicHealth.acceptsPreflight()) return false;
  // Preserve working space for committed reveals and the journal.
  try {
    const disk = statfsSync(DATA);
    const reserve = Math.min(1024**3, disk.blocks * disk.bsize / 3);
    return disk.bavail * disk.bsize > reserve + LIMITS.package.gz + LIMITS.package.unpacked;
  } catch { return false; }
}
function publicRound(b) {
  if (!directory || !b || !b.indexedAt || now()-b.indexedAt > 120) return false;
  const st = S.statements.get(b.account?.statementHash);
  return Directory.round(approved,st,S.recordBy.get(st?.preflight),b);
}
function validSubmission(b,s) {
  if (!approved) return true;
  if (b?.address === approved.address) return Vault.approvedSubmission(approved,b,s);
  return publicRound(b) && Directory.submission(b,s);
}
function publicReady(b,reveal=false) {
  if (!online(reveal) || !publicRound(b) || now() >= b.account.expiry + (reveal ? b.account.grace : 0)) return false;
  if (!reveal) for (let i=0; i<b.account.submissions; i++) {
    if (!Directory.submission(b,S.subs.get(b.address+":"+i))) return false;
  }
  return true;
}
function vaultReady(reveal=false) {
  if (!approved || !journal.healthy() || !approved.post || !S.config || now()-S.indexedAt>120) return false;
  const b=S.bounties.get(approved.address), st=S.statements.get(approved.statementHash);
  if (!Vault.approvedRound(approved,b) || !Vault.approvedStatement(approved,st) ||
      now()>=b.account.expiry+(reveal?b.account.grace:0)) return false;
  const pf=S.recordBy.get(st.preflight);
  if (!pf?.signed || pf.result!=="ok" || pf.statement_hash!==approved.statementHash) return false;
  if (reveal) return true;
  if (!workerHealth.available(M.checkerAt(S.config,now()))) return false;
  // A gap in the finalized order suspends new commitments. Keep letting
  // existing solvers supply their committed bytes through their deadlines.
  for (let i=0;i<b.account.submissions;i++) {
    if (!Vault.approvedSubmission(approved,b,S.subs.get(b.address+":"+i))) return false;
  }
  return true;
}
function configView() {
  const c = S.config;
  return { cluster: CLUSTER, market_program: MARKET, config: CONFIG, treasury_program: TREASURY || null, treasury_config: TCONFIG || null,
    // the keys in force now (a change that has come due counts: adminAt, checkerAt), and a change still pending
    admin: c ? M.adminAt(c, now()) : null, next_admin: pendingKey(c?.nextAdmin, c?.adminFrom), admin_from: pendingKey(c?.adminFrom, c?.adminFrom),
    checker: c ? M.checkerAt(c, now()) : null, next_checker: pendingKey(c?.nextChecker, c?.nextFrom), next_from: pendingKey(c?.nextFrom, c?.nextFrom),
    // (a lowered delay holds key changes back until then: DESIGN §10.12)
    key_hold_until: c?.hold && now() < c.hold ? c.hold : null, fee_vault: c?.feeVault ?? null, lean_mint: c?.leanMint ?? null, lean_decimals: c?.leanDecimals ?? 6,
    delay: c?.delay ?? null, grace: c?.grace ?? null, min_sol: str(c?.minSol ?? null), min_lean: str(c?.minLean ?? null), term: c?.term ?? null, reveal_window: R, refuse_after: REFUSE_AFTER,
    // the market by cluster: this backend's own, and the other cluster's once it is deployed there (null until then:
    // the pages then say so and send nothing there); and the earlier programs here, superseded
    markets: { [CLUSTER]: MARKET && CONFIG ? { market_program: MARKET, config: CONFIG, treasury_program: TREASURY || null, treasury_config: TCONFIG || null } : null, [OTHER]: OTHER_MARKET && { market_program: OTHER_MARKET.program, config: OTHER_MARKET.config } },
    superseded: SUPERSEDED.map((m) => ({ market_program: m.program, config: m.config })), environments: ENVS, listing_min: { sol: LISTING.sol.toString(), lean: LISTING.lean.toString() },
    ...(approved ? {instant:Vault.publicStatus(approved,vaultReady(),vaultReady(true))} : {}),
    ...(directory && { directory:{ version:1, minimum_sol:String(Directory.MINIMUM),
      free_version:1, free_enabled:freeAvailable(), posting_enabled:acceptingStatements(), submission_enabled:online(), reveal_enabled:online(true) } }),
    ...(access.archived ? {archived:true} : {}),
    checking: S.allow === null ? "open" : "allow-list", waiting_note: access.archived ? "Devnet archive. Submissions are paused." : S.allow === null ? null : WAITING,
    farm: FARMS.config(), receipt_key: receiptKey.publicKey, checker_commit: S.records.at(-1)?.checker_commit ?? null, indexed_through: S.indexedAt, records: S.records.length };
}

// ------------------------------------------------------------------ the reference farm (§9.10): relay rule, farms, faucet queue

const FARM_PROGRAM = env.FARM_PROGRAM || "";
const FARM_PROGRAM_OTHER = M.isKey(env[OTHER === "mainnet-beta" ? "FARM_PROGRAM_MAINNET" : "FARM_PROGRAM_DEVNET"]) ? env[OTHER === "mainnet-beta" ? "FARM_PROGRAM_MAINNET" : "FARM_PROGRAM_DEVNET"] : "";
const FARMS = createFarms({ superseded: String(env.FARM_PROGRAM_SUPERSEDED || "").split(",").map((c) => c.trim()).filter(Boolean), token2022: String(env.FARM_TOKEN2022 || "").split(",").map((c) => c.trim()).filter(Boolean), cluster: CLUSTER, others: { [OTHER]: { program: FARM_PROGRAM_OTHER, rpc: OTHER_RPC } }, program: FARM_PROGRAM, demo: env.FARM_DEMO || "", stakeMint: env.FARM_STAKE_MINT || "", rewardMint: env.FARM_REWARD_MINT || "",
  faucetMint: env.FAUCET_MINT || "", faucetAmount: String(env.FAUCET_AMOUNT || "1000000000"), maxPerDay: Number(env.FAUCET_MAX_PER_DAY || 300),
  rpc: RPC, isKey: M.isKey, now, record: (e) => record(e) });

// ------------------------------------------------------------------ the directory of programs (§9)

// The other cluster is read through a node of its own: public, read-only, and sent nothing but account reads.
const PUBLIC_RPC = { "mainnet-beta": "https://api.mainnet-beta.solana.com", devnet: "https://api.devnet.solana.com" };
const STANDARD = (() => {
  for (const f of [env.STANDARDS_FILE, new URL("../checker/standards.json", import.meta.url).pathname]) if (f && existsSync(f)) try {
    // the first entry is the standard in force; the others are standards it superseded (still recognised by the
    // checker: their statements are shown under their name, and fill no slot)
    const all = Object.entries(JSON.parse(readFileSync(f, "utf8"))), [id, s] = all[0], slotsOf = (x) => Object.fromEntries(Object.entries(x.slots).map(([k, v]) => [k, { title: v.title, text: v.text }]));
    return { id, title: s.title, pinned: Object.keys(s.files || {}).length > 0, paths: [...new Set(all.flatMap(([, x]) => Object.keys(x.files || {})))], slots: slotsOf(s),
      superseded: Object.fromEntries(all.slice(1).map(([i, x]) => [i, { title: x.title, slots: slotsOf(x) }])) };
  } catch {}
  return null;
})();
const DIR = createDirectory({
  cluster: CLUSTER, isKey: M.isKey, now, record: (e) => record(e), standard: STANDARD,
  rpcs: directory ? { [CLUSTER]:{ call(method,[arg,opts]) {
    if (method === "getSlot") return RPC.call(method,[{commitment:"finalized"}]);
    return indexRPC.call(method,[arg,opts]);
  } } } : Object.fromEntries(CLUSTERS.map((c) => [c, c === CLUSTER ? RPC : OTHER_RPC])),
  freeProofs: directory ? address=>free.accepted(address) : null,
  records: () => S.records, recordBy: S.recordBy, statements: S.statements, bounties: () => [...S.bounties.values()].filter(b => visibleVault(b) ||
    (directory && b.reposted && b.post?.stake && S.statements.get(b.post.statementHash)?.directory)).map(b => bountyView(b)),
  fileBytes: (h) => (hasFile(h) ? readFileSync(fileOf(h)) : null), refreshMs: Number(env.PROGRAMS_REFRESH || 600) * 1000, maxPrograms: Number(env.PROGRAMS_MAX || 2000),
});
let listings = 0, listingsSince = 0; // listings accepted in the current hour, from everyone
const dirCache = { at: 0, body: null };

// ------------------------------------------------------------------ files on the volume, by sha256

const fileOf = (h) => `${DATA}/files/${h}`;
const hasFile = (h) => /^[0-9a-f]{64}$/.test(h) && existsSync(fileOf(h));
function putFile(bytes) {
  const h=sha256(bytes).toString("hex");
  if (journal) journal.put(fileOf(h),bytes);
  else if (!existsSync(fileOf(h))) { writeFileSync(fileOf(h) + ".part", bytes); renameSync(fileOf(h) + ".part", fileOf(h)); }
  return h;
}

function gunzipCapped(bytes, max) {
  if (!isGzip(bytes)) throw refuse(400, "not a .tar.gz file");
  try { return gunzipSync(bytes, { maxOutputLength: max + (1 << 20) }); } catch (e) { throw refuse(400, /larger|buffer/i.test(e.message) ? `over ${max >> 20} MB unpacked` : "not a .tar.gz file"); }
}
const tarOf = (bytes, lim) => { try { return readTar(gunzipCapped(bytes, lim.unpacked), { max: lim.unpacked, files: lim.files }); } catch (e) { throw e.visitor ? e : refuse(400, e.message); } };

// ------------------------------------------------------------------ statements, submissions, jobs

function newJob(fields,link) {
  const job = { id: randomBytes(8).toString("hex"), state: "queued", created: now(), attempts: 0, bounty: null, index: null, statement_hash: null, env_hash: null,
    archive_sha256: null, upload_receipt: null, ...fields };
  recordBatch([{ t:"job", job },link(job.id)]);
}
const updateJob = (job, change) => record({ t: "job", job: { ...job, ...change } });
const envHashOf = (name) => ENVS.find((e) => e.name === name)?.env_hash ?? null;

// ---- the allow-list: who an upload is from, and the one place jobs for built code are made ----

const allowed = (wallet) => S.allow === null || (!!wallet && S.allow.has(wallet));
/** What a wallet signs to upload a statement package (market.js uploadMessage; the checker verifies the same
 * signature itself, checker/common.mjs). */
const uploadMessage = (statementHash) => M.uploadMessage(CLUSTER, statementHash);
/** The listed wallets that signed a statement's upload, with their signatures (all its signers when open). */
const vouchers = (st) => Object.entries(st?.auth || {}).filter(([w]) => allowed(w)).map(([wallet, signature]) => ({ wallet, signature }));
const statementAllowed = (st) => !access.archived && !!st && (!approved || Vault.approvedStatement(approved,st) || (directory && !!Directory.metadata(approved,st))) && (S.allow === null || vouchers(st).length > 0);
const submissionAllowed = (s) => allowed(s.prover) && statementAllowed(S.statements.get(statementOf(s.bounty))) &&
  validSubmission(S.bounties.get(s.bounty),s);
const freeHealth = directory ? Directory.health(env.LPM_OPEN_SUBMISSIONS, now) : null;
function freeAvailable() {
  return !!(directory && acceptingStatements() && freeHealth.available(M.checkerAt(S.config,now())));
}
const free = directory ? Free.publicProofs({
  S, pins:approved, now, recordView, allowed, available:freeAvailable, attempt, store:putFile,
  validate(bytes) {
    // Only parse archive metadata on the API. Compilation stays off-host.
    try {
      const entries=tarOf(bytes,LIMITS.archive);
      checkArchive(entries);
      if (manifestHash(archiveFiles(bytes)) !== manifestHash(entries.filter(e=>e.type==="file"))) throw Error();
    } catch { throw refuse(400,"Use a solution archive with Solution.lean at its root."); }
  },
  enqueue(fields) {
    record({t:"job",job:{id:randomBytes(8).toString("hex"),state:"queued",created:now(),attempts:0,
      bounty:null,index:null,upload_receipt:null,...fields}});
  }
}) : null;

function statementOf(addr) { const b = S.bounties.get(addr); return b?.account?.statementHash ?? b?.post?.statementHash ?? null; }
/** May this job be handed to the checker now? (The list can shrink after a job was made.) A lapse job builds nothing. */
function jobAllowed(j) {
  if (access.archived) return false;
  if (j.type==="proof") {
    const st=S.statements.get(j.statement_hash);
    return !!free && statementAllowed(st) && free.canLease(j,st);
  }
  if (approved) {
    const st = S.statements.get(j.statement_hash);
    if (j.env_hash !== approved.envHash || j.refuse || !statementAllowed(st)) return false;
    if (j.type === "preflight" && j.package_sha256 !== st.packageSha256) return false;
    if (j.type !== "preflight") {
      const b = S.bounties.get(j.bounty);
      if (b?.account?.statementHash !== j.statement_hash || !validSubmission(b, S.subs.get(j.bounty+":"+j.index))) return false;
    }
  }
  if (j.lapsed) return true;
  if (j.refuse) { const s = S.subs.get(`${j.bounty}:${j.index}`); return !!s && !allowed(s.prover); } // (builds nothing; pointless once the wallet is listed)
  if (j.type === "preflight") return statementAllowed(S.statements.get(j.statement_hash));
  const s = S.subs.get(`${j.bounty}:${j.index}`);
  return !!s && submissionAllowed(s);
}
/** Jobs for the stored uploads that have none and whose wallets are on the list: after an upload, after each pass
 * of the indexer, and when the list changes. Preflight and check jobs are made nowhere else. */
function queueAllowed() {
  for (const [hash, st] of S.statements) {
    if (st.job || !statementAllowed(st)) continue;
    newJob({ type: "preflight", role: "sign", statement_hash: hash, env: st.meta.env, env_hash: envHashOf(st.meta.env), package_sha256: st.packageSha256 },
      id=>({ t: "stmt", s: { statementHash: hash, job: id } }));
  }
  for (const [key, s] of S.subs) {
    if (!s.upload || s.upload.job || !submissionAllowed(s)) continue;
    const b = S.bounties.get(s.bounty), a = b?.account || {}, p = b?.post || {};
    newJob({ type: "check", role: "build", bounty: s.bounty, index: s.index, statement_hash: a.statementHash ?? p.statementHash, env_hash: a.envHash ?? p.envHash,
      archive_sha256: s.upload.archive_sha256, upload_receipt: s.upload.receipt },
      id=>({ t: "up", key, sub: s, job: id }));
  }
}
function setAllow(wallets) {
  if (!Array.isArray(wallets) || wallets.length > 10000 || !wallets.every(M.isKey)) throw refuse(400, "wallets: at most 10,000 addresses");
  if (ALLOW_FIXED) return { ok: true, fixed: true, wallets: S.allow ? S.allow.size : null };
  const list = [...new Set(wallets)].sort();
  if (list.join() !== [...S.allow].sort().join()) { record({ t: "allow", wallets: list }); console.log(`allow-list: ${list.length} wallets`); queueAllowed(); }
  return { ok: true, wallets: S.allow.size };
}

async function postStatement(bytes, wallet = null, signature = null) {
  const custom = approved && sha256(bytes).toString("hex") !== FIRST.archiveSha256;
  if (custom && !directory)
    throw refuse(403,"Only the reviewed SOL vault statement is accepted.");
  const pkg = await checkPackage(tarOf(bytes, LIMITS.package)).catch((e) => { throw e.visitor ? e : refuse(400, e.message); });
  if (custom) {
    // Verify both parsers agree on compressed size, paths and exact manifest
    // before consuming a preflight lease. Reject ambiguous archives here.
    try {
      if (manifestHash(packageFiles(bytes)) !== pkg.statementHash) throw Error();
    } catch { throw refuse(400,"The statement must decode identically in the browser and checker."); }
    if (!wallet || wallet.length>44 || !signature || signature.length>88) throw refuse(403,"Sign the statement hash with your sponsor wallet.");
    if (!Directory.validStatement({ ...pkg, packageSha256:sha256(bytes).toString("hex") }) ||
        pkg.meta.campaign?.length > 140 || pkg.meta.verify?.repo?.length > 512 || pkg.meta.verify?.commit?.length > 128 ||
        JSON.stringify(pkg.meta).length > 2048)
      throw refuse(400,"Name one mainnet program and use the published checker environment in bounty.json.");
    if (!acceptingStatements()) throw refuse(503,"Public posting is paused. Check the worker status and retry.");
  } else if (approved && !Vault.approvedStatement(approved,{ ...pkg,packageSha256:FIRST.archiveSha256 }))
    throw refuse(403,"The statement does not match the approved manifest.");
  if (!ENVS.some((e) => e.name === pkg.meta.env)) throw refuse(400, `bounty.json: unknown environment "${pkg.meta.env}" (known: ${ENVS.map((e) => e.name).join(", ")})`);
  // a statement may be about a program on the other cluster (a mainnet program, while the bounties run on devnet):
  // bounty.json's cluster says where the program is; the directory compares its build with that cluster's chain
  if (!CLUSTERS.includes(pkg.meta.cluster)) throw refuse(400, `bounty.json: cluster is ${CLUSTERS.join(" or ")}`);
  if (pkg.meta.cluster !== CLUSTER && !pkg.meta.program) throw refuse(400, `bounty.json: a statement for ${pkg.meta.cluster} names its program (this market's bounties run on ${CLUSTER})`);
  if (wallet != null || signature != null) {
    let sig = null; try { sig = M.b58decode(String(signature)); } catch {}
    if (!M.isKey(wallet) || sig?.length !== 64 || !verify58(wallet, uploadMessage(pkg.statementHash), sig)) throw refuse(400, "X-Signature is not X-Wallet's signature over this package's upload message");
  }
  const preflightFull = () => [...S.jobs.values()].filter(j=>j.type==="preflight" && j.state!=="done").length >= 8;
  if (custom && !S.statements.has(pkg.statementHash)) {
    // Global capacity protects paid reveals even if wallets rotate. The same
    // manifest reuses its stored archive and job instead of starting a build.
    if (!attempt("sponsor|"+wallet, 6) || !attempt("public-preflight", 24) ||
        preflightFull())
      throw refuse(429,"Statement checks are busy. Retry in a few minutes.");
    const program = pkg.meta.program;
    const read = await indexRPC.call("getAccountInfo",[program,{encoding:"base64",dataSlice:{offset:0,length:0}}]);
    if (read?.value?.executable !== true) throw refuse(400,"This address is not a mainnet executable program.");
    await DIR.post({ address:program, cluster:CLUSTER });
    dirCache.at = 0;
  }
  const old = S.statements.get(pkg.statementHash);
  if (custom && !old && (!acceptingStatements() || preflightFull()))
    throw refuse(503,"Statement checks are busy. Please retry.");
  if (custom && old && (!old.directory || (!Object.hasOwn(old.auth,wallet) && Object.keys(old.auth).length>=16)))
    throw refuse(409,"This statement has reached its sponsor limit.");
  if (!old) {
    const packageSha256 = putFile(bytes);
    for (const f of pkg.files) putFile(f.data);
    const readme = new TextDecoder().decode(pkg.files.find((f) => f.path === "README.md").data);
    const title = (readme.match(/^#+\s*(.+)$/m)?.[1] || readme.split("\n").find((l) => l.trim()) || "").trim().slice(0, 140);
    record({ t: "stmt", s: { statementHash: pkg.statementHash, files: pkg.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.data.length })), meta: pkg.meta,
      buildHash: pkg.buildHash, packageSha256, title, uploaded: now(), job: null, preflight: null,
      ...(custom && { directory:true }), auth: custom ? { [wallet]:String(signature) } : {} } });
  }
  // who signed the upload: at most 16 wallets kept, a listed one taking the place of one that is not
  const auth = { ...S.statements.get(pkg.statementHash).auth };
  if (wallet && !auth[wallet]) {
    const out = Object.keys(auth).length < 16 ? null : allowed(wallet) ? Object.keys(auth).find((w) => !allowed(w)) : undefined;
    if (out !== undefined) { if (out) delete auth[out]; auth[wallet] = String(signature); record({ t: "stmt", s: { statementHash: pkg.statementHash, auth } }); }
  }
  queueAllowed();
  const st = S.statements.get(pkg.statementHash);
  return { statement_hash: pkg.statementHash, job: st.job, build_hash: st.buildHash, meta: st.meta, waiting: !st.job && !st.preflight ? WAITING : null };
}

function getStatement(hash) {
  const st = S.statements.get(hash);
  if (!st) return null;
  const pf = st.preflight ? S.recordBy.get(st.preflight) : null;
  const files = st.files.map((f) => {
    const textual = /\.(lean|md|json)$/.test(f.path) && f.size <= 256 << 10;
    return { ...f, text: textual && hasFile(f.sha256) ? readFileSync(fileOf(f.sha256), "utf8") : null };
  });
  return { statement_hash: hash, files, package_sha256:st.packageSha256, meta: st.meta, build_hash: st.buildHash, title: st.title, uploaded: st.uploaded, job: st.job,
    job_state: st.job ? S.jobs.get(st.job)?.state ?? null : pf ? null : "waiting", waiting: !pf && !st.job ? WAITING : null, signed_by: Object.keys(st.auth || {}),
    preflight: pf ? recordView(pf) : null, kernel_print: pf?.kernel_print ?? null, subject: subjectOf(st, pf), flags: pf?.flags ?? null };
}

async function postArchive(addr, index, bytes) {
  const b = S.bounties.get(addr);
  if (!b || !(b.post || b.account)) throw refuse(404, "no such bounty");
  let s = S.subs.get(`${addr}:${index}`);
  if (!s?.commitment) { await lookNow(addr).catch(() => {}); s = S.subs.get(`${addr}:${index}`); }
  if (!s?.commitment) throw refuse(404, "no submission with that index yet (if you just sent it, try again in a few seconds)");
  if (!validSubmission(b,s)) throw refuse(409,"Wait for this Submit to finalize in the enrolled vault.");
  const sha = sha256(bytes).toString("hex");
  if (s.upload) {
    if (s.upload.archive_sha256 === sha) return s.upload.receipt;
    throw refuse(409, "this submission's archive is already uploaded");
  }
  if (M.hex(M.commitment(addr, s.payee, sha)) !== s.commitment) throw refuse(400, "the archive does not match the commitment (a different file, or a different payee)");
  const t = now();
  if (approved && t < s.time) throw refuse(503,"Waiting for the finalized Submit time. Please retry the exact archive.");
  if (s.time == null || t > s.time + R) throw refuse(410, "the reveal window of this submission has closed");
  let entries, files;
  try { entries = tarOf(bytes, LIMITS.archive); files = checkArchive(entries); } catch (e) { throw e.visitor ? e : refuse(400, e.message); }
  if (approved) {
    try {
      if (manifestHash(archiveFiles(bytes)) !== manifestHash(entries.filter(e=>e.type==="file"))) throw Error();
    } catch { throw refuse(400,"The archive must decode identically in the browser and checker."); }
  }
  putFile(bytes);
  // the receipt the signer checks the upload time by (§3.5 S1): its bytes are exactly this JSON, in this order
  const r = { v: 1, kind: "receipt", bounty: addr, index, archive_sha256: sha, uploaded: t };
  const receipt = { receipt: r, signature: M.b58encode(receiptKey.sign(signedBytes(sha256(Buffer.from(JSON.stringify(r))), "receipt"))), signer: receiptKey.publicKey };
  // stored; its job is made by queueAllowed, now or when the wallets behind it are on the allow-list
  record({ t: "up", key: `${addr}:${index}`, sub: s, upload: { archive_sha256: sha, uploaded: t, files, receipt, job: null } });
  queueAllowed();
  return S.subs.get(`${addr}:${index}`).upload.job ? receipt : { ...receipt, waiting: WAITING };
}

/** A submission not revealed within R gets a job for the signer, which records it as lapsed (§3.5 S4). */
function queueLapses() {
  const t = now();
  for (const s of S.subs.values()) {
    if (s.upload || s.lapseJob || s.time == null || t <= s.time + R) continue;
    if (!validSubmission(S.bounties.get(s.bounty),s)) continue;
    const b = S.bounties.get(s.bounty), a = b?.account || {}, p = b?.post || {};
    if (!b || b.closed) continue;
    newJob({ type: "check", role: "sign", lapsed: true, bounty: s.bounty, index: s.index, statement_hash: a.statementHash ?? p.statementHash, env_hash: a.envHash ?? p.envHash },
      id=>({ t: "up", key: `${s.bounty}:${s.index}`, sub: s, lapseJob: id }));
  }
}

/** A revealed submission whose Submit signer is not on the allow-list gets, REFUSE_AFTER after its Submit, a job for
 * the signer, which records it as refused (reason not-invited) if its own list and the chain's clock agree: the
 * index is then resolved and no longer holds back the ones after it. Nothing of it is built. */
function queueRefusals() {
  if (S.allow === null) return;
  const t = now();
  for (const s of S.subs.values()) {
    // (asked a little after the bound: the signer goes by the chain's finalized clock, which runs behind this one)
    if (!s.upload || s.upload.job || s.refuseJob || s.time == null || t < s.time + REFUSE_AFTER + REFUSE_MARGIN || allowed(s.prover)) continue;
    const b = S.bounties.get(s.bounty), a = b?.account || {}, p = b?.post || {};
    if (!b || b.closed) continue;
    newJob({ type: "check", role: "sign", refuse: true, bounty: s.bounty, index: s.index, statement_hash: a.statementHash ?? p.statementHash, env_hash: a.envHash ?? p.envHash,
      archive_sha256: s.upload.archive_sha256, upload_receipt: s.upload.receipt },
      id=>({ t: "up", key: `${s.bounty}:${s.index}`, sub: s, refuseJob: id }));
  }
}

const LEASE = { build: 70 * 60, sign: 20 * 60 };
function takeJobs(role, limit, supportsDirectory = false, supportsFree = false) {
  const t = now(), out = [];
  // New statement checks cannot outrank reveals backed by paid commitments.
  const priority = j => j.type==="proof" ? 2 : j.type==="preflight" ? 1 : 0;
  const queue = directory ? [...S.jobs.values()].sort((a,b)=>priority(a)-priority(b)) : S.jobs.values();
  for (const j of queue) {
    if (out.length >= limit) break;
    if (j.type==="proof" && !supportsFree) continue;
    if (approved && j.statement_hash !== FIRST.statementHash &&
        (!supportsDirectory || (j.type === "preflight" && !publicHealth?.acceptsPreflight()))) continue;
    if (j.role !== role || j.state === "done" || (j.not_before && t < j.not_before) || !jobAllowed(j)) continue;
    // a job whose lease ran out without a result (the checker could not finish it: an infrastructure fault, or a
    // kernel that does not answer) is handed out again, each time after twice as long (20 min, 40 min, … at most
    // 64 leases), so that one such job does not keep the one sandbox busy and the others waiting
    // (a job that only asks for a refusal builds nothing: it is asked again every two minutes until the signer's clock agrees)
    if (j.state === "taken" && t < j.taken_at + (j.refuse ? 120 : LEASE[role] * 2 ** Math.min(j.retakes || 0, 6))) continue;
    updateJob(j, { state: "taken", taken_at: t, retakes: j.state === "taken" ? (j.retakes || 0) + 1 : j.retakes || 0 });
    out.push(S.jobs.get(j.id));
  }
  return out.map((j) => ({ id: j.id, type: j.type, bounty: j.bounty, index: j.index, statement_hash: j.statement_hash, env_hash: j.env_hash, env: j.env ?? null,
    archive_sha256: j.archive_sha256, upload_receipt: j.upload_receipt, statement_file: j.package_sha256 ?? S.statements.get(j.statement_hash)?.packageSha256 ?? null,
    export_sha256: j.export_sha256 ?? null, log_sha256: j.log_sha256 ?? null, exit_code: j.exit_code ?? null, lapsed: !!j.lapsed, refuse: !!j.refuse,
    ...(directory && j.statement_hash !== FIRST.statementHash && {
      directory:Directory.metadata(approved,S.statements.get(j.statement_hash),j.bounty ? S.bounties.get(j.bounty) : null) }),
    ...(j.type==="proof" && {proof:j.proof}),
    statement_auth: vouchers(S.statements.get(j.statement_hash)) }));
}

/** The build host's output for a job (checker/common.mjs api() is the client): application/octet-stream with headers
 * X-Exit-Code and X-Log-Length, the body the log then the export (up to 2 GB; empty: none). */
async function postExport(req, job) {
  if (!/^application\/octet-stream/i.test(req.headers["content-type"] || "")) throw refuse(415, "Content-Type: application/octet-stream");
  const exitCode = Number(req.headers["x-exit-code"]);
  const L = Number(req.headers["x-log-length"]);
  if (!(Number.isInteger(L) && L >= 0 && L <= 8 << 20)) throw refuse(400, "X-Log-Length: 0 to 8 MiB");
  if (!Number.isInteger(exitCode)) throw refuse(400, "exit_code: an integer");
  const tmp = `${DATA}/files/.upload-${job.id}-${randomBytes(8).toString("hex")}`;
  const out = createWriteStream(tmp,{flags:"wx",mode:0o600}), hash = createHash("sha256"), parts = [];
  const closed=finished(out).then(()=>null,e=>e);
  let got = 0, size = 0;
  try {
    for await (const chunk of req) {
      let c = chunk;
      if (got < L) { const take = c.subarray(0, L - got); parts.push(take); got += take.length; c = c.subarray(take.length); }
      if (!c.length) continue;
      size += c.length;
      if (approved && size > 256 << 20) throw refuse(413, "the export exceeds the checker limit");
      if (size > 2 ** 31) throw refuse(413, "the export is over 2 GB");
      hash.update(c);
      if (out.destroyed) throw Error("Export storage unavailable.");
      if (!out.write(c)) await once(out,"drain");
    }
    out.end();
    const error=await closed;
    if (error) throw error;
  } catch (e) { out.destroy(); await closed; try { unlinkSync(tmp); } catch {} throw e; }
  if (got < L) { try { unlinkSync(tmp); } catch {} throw refuse(400, "the body is shorter than X-Log-Length"); }
  const exportSha = size ? hash.digest("hex") : null, logBytes = Buffer.concat(parts);
  if (approved && S.jobs.get(job.id)!==job) {
    unlinkSync(tmp);
    throw refuse(409,"This build lease has already changed.");
  }
  if (!exportSha) unlinkSync(tmp);
  else if (journal) journal.publish(tmp,fileOf(exportSha));
  else renameSync(tmp, fileOf(exportSha));
  const logSha = putFile(logBytes);
  recordBatch([{ t:"log", hash:logSha },{ t:"job", job:{ ...job, role:"sign", state:"queued",
    export_sha256:exportSha, log_sha256:logSha, exit_code:exitCode } }]);
  return { ok: true, export_sha256: exportSha, log_sha256: logSha };
}

/** The signer's result (checker/common.mjs api() is the client): { record, verdict_hash, signature, checker },
 * the record an object whose JSON is its signed bytes (or that text), the signature base58 (or
 * hex). The record must be signed by the checker key the config makes effective now (checkerAt), chain onto the last
 * record, and be about this job. A result "error" puts the job back in the queue (in 5 minutes; at most 5 times). */
function matchesLeasedResult(job,r,st) {
  // A signed result can be in transit as a vault closes. Check against its
  // immutable, previously leased job and Submit, never current availability.
  if (job.role !== "sign" || !["taken","done"].includes(job.state)) return false;
  if (r.kind !== job.type) return false;
  if (r.kind === "proof") return !!free && Free.matches(job,st,r,approved);
  if (r.kind === "preflight") return job.package_sha256 === st.packageSha256;
  const expected = st?.directory ? Directory.target(approved,st) : approved;
  const sub = S.subs.get(job.bounty+":"+job.index);
  return r.kind === "check" && job.bounty === expected?.address && !!sub &&
    r.commitment === sub.commitment && r.payee === sub.payee && !sub.conflict &&
    r.archive_sha256 === (job.archive_sha256 ?? "");
}
function postResult(job, body) {
  const text = typeof body?.record === "string" ? body.record : body?.record && typeof body.record === "object" ? JSON.stringify(body.record) : null;
  if (text == null || text.length > 1 << 20) throw refuse(400, "record: the signed record");
  let r; try { r = JSON.parse(text); } catch { throw refuse(400, "the record is not JSON"); }
  if (!r || typeof r !== "object") throw refuse(400, "the record is not an object");
  if ((r.kind==="proof" || job.type==="proof") && (!free || job.type!=="proof" || r.kind!=="proof" || !job.proof)) throw refuse(403,"Wrong proof channel.");
  if (directory && job.statement_hash !== FIRST.statementHash) {
    const st = S.statements.get(job.statement_hash);
    if (!st?.directory || r.cluster !== CLUSTER || r.statement_hash !== job.statement_hash ||
        r.env_hash !== approved.envHash || r.build_hash !== (st.buildHash ?? "") ||
        (r.kind === "preflight" && (r.program !== st.meta.program ||
          (r.result === "ok" && st.buildHash && r.chain_match !== "match"))) ||
        !matchesLeasedResult(job,r,st)) throw refuse(403,"Result does not match the signed mainnet statement.");
  } else if (approved && (r.statement_hash!==approved.statementHash || r.env_hash!==approved.envHash || r.build_hash ||
    r.cluster!==CLUSTER || !matchesLeasedResult(job,r,S.statements.get(FIRST.statementHash)) ||
    (r.kind==="check" && (r.bounty!==approved.address || !approved.post))))
    throw refuse(403,"Result outside the approved campaign.");
  const key = S.config ? M.checkerAt(S.config, now()) : env.CHECKER_KEY;
  if (!key) throw refuse(503, "the checker key is not known yet");
  const { hash, signed } = checkRecord(text, body.signature, key);
  if (!signed || (body.checker != null && body.checker !== key)) throw refuse(400, "the signature is not the checker key's over this record");
  if (body.verdict_hash != null && body.verdict_hash !== hash) throw refuse(400, "verdict_hash is not the record's hash");
  if (S.recordBy.has(hash)) return { ok: true, hash, duplicate: true };
  const last = S.records.at(-1);
  if (last && r.prev !== last.hash) throw refuse(409, `prev must be ${last.hash}`);
  if (r.v !== 1 || r.kind !== job.type) throw refuse(400, `a v1 "${job.type}" record`);
  if (r.kind === "check" && !(r.bounty === job.bounty && r.index === job.index && r.cluster === CLUSTER && r.market === MARKET && r.config === CONFIG))
    throw refuse(400, "the record is not about this job's bounty and index");
  if (r.kind === "check" && job.archive_sha256 && r.archive_sha256 !== job.archive_sha256) throw refuse(400, "the record names another archive");
  if (r.kind === "preflight" && r.statement_hash !== job.statement_hash) throw refuse(400, "the record is about another statement");
  const result={ t: "rec", r: { hash, text, signature: body.signature, signed: true, kind: r.kind, result: r.result ?? null, reason: r.reason ?? null,
    bounty: r.bounty ?? null, index: r.index ?? null, statement_hash: r.statement_hash ?? null, log_sha256: r.log_sha256 ?? null, kernel_print: r.kernel_print ?? null,
    subject: r.subject ?? null, flags: r.flags ?? null, build_hash: r.build_hash ?? null, standard: r.standard ?? null, slot: r.slot ?? null, level: r.level ?? null, checker_commit: r.checker_commit ?? null, at: now() } };
  const next=r.result==="error" && job.attempts<5 ?
    {state:"queued",attempts:job.attempts+1,not_before:now()+300} : {state:"done",finished:now()};
  if (job.type==="proof") next.verdict = hash;
  recordBatch([result,{t:"job",job:{...job,...next}}]);
  if (directory) dirCache.at = 0;
  return { ok: true, hash };
}

// ------------------------------------------------------------------ the RPC relay (§5.3)

const ALLOWED = new Set(["getAccountInfo", "getMultipleAccounts", "getBalance", "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getSignatureStatuses",
  "sendTransaction", "getTokenAccountBalance", "getTokenAccountsByOwner", "getSlot", "getBlockHeight", "getTransaction", "getRecentPerformanceSamples"]);
const WALLET_PROGRAMS = ["ComputeBudget111111111111111111111111111111", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"];

/** Is this transaction (base64, legacy or v0) one the page sends? Every top-level instruction is the market's (or the
 * treasury's), a wallet's compute budget, memo or guard, or one of: the System createAccount of a bounty this
 * transaction posts, a System transfer or Token-2022 transferChecked into a bounty it posts or an open bounty (or
 * its vault), an associated token account created alongside a market instruction. Or it is one of the farm page's
 * (farms.mjs: instructions of the reference farm with the accounts they need made beside them). */
export function pageTransaction(base64, open, cluster = CLUSTER) {
  if (typeof base64 !== "string" || base64.length > 1700) return false;
  const ixs = parseTransaction(base64);
  if (!ixs) return false;
  if (access.archived && ixs.some(ix=>PROGRAMS.has(ix.program) && [2,3,8].includes(ix.data[0]))) return false;
  if (approved && ixs.some(ix=>ix.program===MARKET && ix.data[0]===3 &&
      (!vaultReady() || ix.keys[1]!==approved.address || ix.data.length!==45))) return false;
  // on the other cluster the page sends the reference farm's transactions and nothing else
  if (cluster === CLUSTER && marketTransaction(ixs, open)) return true;
  return farmTransaction(ixs, { farm: FARMS.programOn(cluster), system: M.SYSTEM, tokens: [M.TOKEN, M.TOKEN_2022], ata: M.ATA, walletPrograms: WALLET_PROGRAMS });
}
/** The top-level instructions of a transaction (base64, legacy or v0) as [{ program, keys, data }], or null. */
function parseTransaction(base64) {
  const b = Buffer.from(base64, "base64");
  let o = 0;
  const len = () => { let n = 0, s = 0, x; do { x = b[o++]; n |= (x & 0x7f) << s; s += 7; } while (x & 0x80 && s < 21); return n; };
  const nsig = len(); // (not `o += 64 * len()`: that reads o before len moves it)
  o += 64 * nsig;
  if (b[o] & 0x80) o++;
  o += 3;
  const nk = len(), at = o;
  o += 32 * nk + 32;
  if (o > b.length) return null;
  const key = (j) => (j < nk ? M.b58encode(b.subarray(at + 32 * j, at + 32 * j + 32)) : null);
  const ixs = [];
  for (let i = 0, n = len(); i < n; i++) {
    if (o >= b.length) return null;
    const p = b[o++], na = len(), accts = [...b.subarray(o, o + na)];
    o += na;
    const size = len(), data = b.subarray(o, o + size);
    o += size;
    if (p >= nk || o > b.length) return null;
    ixs.push({ program: key(p), keys: accts.map(key), data });
  }
  return ixs;
}
function marketTransaction(ixs, open) {
  const mine = (x) => x.program === MARKET, old = (x) => x.program !== MARKET && PROGRAMS.has(x.program);
  // a superseded program takes only what ends its bounties: Release and Refund
  if (ixs.some((x) => old(x) && !(x.data.length === 1 && (x.data[0] === 6 || x.data[0] === 7)))) return false;
  const posts = ixs.filter((x) => mine(x) && x.data[0] === 2), ours = ixs.some((x) => PROGRAMS.has(x.program) || (TREASURY && x.program === TREASURY));
  // what a Post makes: the bounty and (a $LEAN one) its vault; what a Contribute fills: its receipt
  const posted = new Set(posts.flatMap((x) => [x.keys[1], x.keys[6]]).filter(Boolean));
  const receipts = new Set(ixs.filter((x) => mine(x) && x.data[0] === 8).map((x) => x.keys[2]).filter(Boolean));
  let moves = 0;
  for (const x of ixs) {
    if (PROGRAMS.has(x.program) || (TREASURY && x.program === TREASURY) || WALLET_PROGRAMS.includes(x.program)) continue;
    if (x.program === M.SYSTEM && x.data.length === 52 && x.data.readUInt32LE(0) === 0 && M.b58encode(x.data.subarray(20, 52)) === MARKET
      && (posted.has(x.keys[1]) || (receipts.has(x.keys[1]) && x.data.readBigUInt64LE(12) === BigInt(M.RECEIPT_SIZE)))) continue;
    if (x.program === M.SYSTEM && x.data.length === 12 && x.data.readUInt32LE(0) === 2 && (posted.has(x.keys[1]) || open.sol.has(x.keys[1]))) { moves++; continue; }
    if (x.program === M.TOKEN_2022 && x.data.length === 10 && x.data[0] === 12 && (posted.has(x.keys[2]) || open.vaults.has(x.keys[2]))) { moves++; continue; }
    if (x.program === M.ATA && ours && (x.data.length === 0 || (x.data.length === 1 && x.data[0] <= 1))) continue;
    return false;
  }
  return ours || moves > 0;
}
function openSets() {
  const sol = new Set(), vaults = new Set();
  for (const b of S.bounties.values()) if (b.live && b.account.state === M.OPEN && !b.account.v1) { if (b.account.kind === M.LEAN) vaults.add(b.account.vault); else sol.add(b.address); }
  return { sol, vaults };
}

const recent = new Map();
function tooMany(ip, what, most) {
  const t = Date.now(), k = `${what}|${ip}`;
  let r = recent.get(k);
  if (!r || t - r.since > 60000) {
    if (r) recent.delete(k);
    if (recent.size >= 20000) for (const [kk, v] of recent) { if (recent.size < 15000 && t - v.since <= 60000) break; recent.delete(kk); }
    recent.set(k, (r = { since: t, n: 0 }));
  }
  return ++r.n > most;
}
const maxAnswer = (method) => (method === "getTokenAccountsByOwner" || method === "getTransaction" ? 2 << 20 : 1 << 20);

async function relay(body, ip, cluster = CLUSTER) {
  const fail = (id, message, code = -32601) => ({ status: 200, json: { jsonrpc: "2.0", id: id ?? null, error: { code, message } } });
  if (!body || Array.isArray(body) || typeof body.method !== "string") return fail(null, "one JSON-RPC request at a time");
  const { method, params = [], id } = body;
  if (!Array.isArray(params)) return fail(id, "params: an array", -32602);
  if (access.archived && method==="sendTransaction") return fail(id,"The devnet archive is read-only.");
  if (!ALLOWED.has(method)) return fail(id, `${String(method).slice(0, 40)} is not passed on here`);
  // the other cluster is relayed only for the reference farm deployed there (its page's reads and transactions)
  const other = cluster !== CLUSTER;
  if (other && !(cluster === OTHER && FARMS.programOn(cluster))) return fail(id, `nothing is passed on to ${String(cluster).slice(0, 20)} from here`);
  if (tooMany(ip, other ? "rpc-o" : "rpc", other ? 240 : 300) || (method === "sendTransaction" && tooMany(ip, other ? "send-o" : "send", 12))) return { status: 429, json: { jsonrpc: "2.0", id, error: { code: -32005, message: "too many requests: wait a minute" } } };
  if (method === "sendTransaction") {
    if (!(params[1]?.encoding === "base64" && pageTransaction(params[0], other ? null : openSets(), cluster))) return fail(id, "only the page's own transactions are sent from here");
    params[1] = { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: Math.min(5, Number(params[1].maxRetries) || 0) };
  }
  if (method === "getMultipleAccounts" && !(Array.isArray(params[0]) && params[0].length <= 100)) return fail(id, "at most 100 accounts at a time");
  if (method === "getSignatureStatuses" && !(Array.isArray(params[0]) && params[0].length <= 50)) return fail(id, "at most 50 signatures at a time");
  // the node's rate limits are shared by every visitor (one address upstream): the same read asked again within two
  // seconds is answered from here, and a 429 from the node is tried again twice, backing off
  const ckey = method === "sendTransaction" ? null : cluster + method + JSON.stringify(params), hit = ckey && relayCache.get(ckey);
  if (hit && Date.now() - hit.at < 2000) return { status: 200, json: { ...hit.json, id } };
  try {
    for (let i = 0; ; i++) {
      const r = await fetch(other ? OTHER_RPC_URL : RPC_URL_FOR_RELAY, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(15000) });
      if (r.status === 429 && i < 2) { await r.body?.cancel().catch(() => {}); await new Promise((ok) => setTimeout(ok, 400 * 3 ** i)); continue; }
      const parts = []; let size = 0;
      for await (const c of r.body) { size += c.length; if (size > maxAnswer(method)) return fail(id, "the answer is too large to pass on", -32000); parts.push(c); }
      const raw = Buffer.concat(parts);
      if (ckey && r.status === 200 && raw.length <= 65536) {
        let json = null; try { json = JSON.parse(raw); } catch {}
        if (json && !json.error) { if (relayCache.size >= 2000) relayCache.clear(); relayCache.set(ckey, { at: Date.now(), json }); }
      }
      return { status: r.status, raw };
    }
  } catch { return { status: 502, json: { jsonrpc: "2.0", id, error: { code: -32000, message: "the RPC node did not answer" } } }; }
}
const relayCache = new Map(); // method + params → { at, json }

// ------------------------------------------------------------------ http

function clientIp(req) {
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "").trim().replace(/^::ffff:/i, "");
  if (!ip.includes(":")) return ip;
  let h; try { h = new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return ip; }
  const [a, b = ""] = h.split("::"), x = a ? a.split(":") : [], y = b ? b.split(":") : [];
  return [...x, ...Array(Math.max(0, 8 - x.length - y.length)).fill("0"), ...y].slice(0, 4).join(":") + "::/64";
}
function cors(req, res) {
  const o = req.headers.origin;
  if (o && (ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o))) {
    res.setHeader("Access-Control-Allow-Origin", o); res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS"); res.setHeader("Access-Control-Allow-Headers", "Content-Type, solana-client, X-Wallet, X-Signature");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
}
function send(res, status, body, type = "application/json", cache = "no-store") {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { "Content-Type": type, "Cache-Control": cache, "X-Content-Type-Options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}
/** A body as bytes; null when over `max` (said or sent). The socket is dropped if it is not all in within `ms`. */
async function readBody(req, max, ms = 30000) {
  if (Number(req.headers["content-length"]) > max) return null;
  const timer = setTimeout(() => req.destroy(), ms);
  try {
    const parts = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > max) return null; parts.push(c); }
    return Buffer.concat(parts);
  } finally { clearTimeout(timer); }
}
const uploads = { all: 0, by: new Map() }, relays = { all: 0, by: new Map() };
function slot(table, ip, res, most, each) {
  if (table.all >= most || (table.by.get(ip) || 0) >= each) return false;
  table.all++; table.by.set(ip, (table.by.get(ip) || 0) + 1);
  const socket = res.req.socket, free = () => {
    if (free.done) return; free.done = true; socket.off("close", free);
    table.all--; const n = table.by.get(ip) - 1; if (n) table.by.set(ip, n); else table.by.delete(ip);
  };
  res.on("close", free);
  if (!res.socket) socket.setMaxListeners(0).on("close", free);
  return true;
}
const attempts = new Map(); // address → times of its upload attempts in the last 10 minutes
function attempt(ip, most) {
  const t = Date.now(), list = (attempts.get(ip) || []).filter((x) => t - x < 600000);
  if (list.length >= most) return false;
  attempts.delete(ip); attempts.set(ip, [...list, t]);
  if (attempts.size > 20000) for (const k of attempts.keys()) { if (attempts.size <= 15000) break; attempts.delete(k); }
  return true;
}
const isGzipType = (req) => /^application\/(gzip|x-gzip|octet-stream)\b/i.test(req.headers["content-type"] || "");
const HEX = /^[0-9a-f]{64}$/;

const proofUploads = {all:0,by:new Map()};
const board = directory ? proposals({S,free,pins:approved,allowed,record,now,visible:visibleVault,available:()=>online(true)}) : null;
async function route(req, res, url, ip) {
  const p = url.pathname, q = url.searchParams, get = req.method === "GET";
  if (access.archived) {
    if (p.startsWith("/internal/")) return send(res,404,{ error:"not found" });
    if (!get && p!=="/api/rpc") return send(res,403,{ error:"The devnet archive is read-only." });
  }
  if (p === "/health") return send(res, 200, { ok: true, indexed_through: S.indexedAt, bounties: S.bounties.size, records: S.records.length, programs: DIR.size(), ...(!approved && !access.archived && { upstream: RPC.host }) });
  // Expose only Directory reads and listing requests on the mainnet API. No relay.
  if (approved && (/^\/api\/(?:treasury|farms|faucet|rpc)(?:\/|$)/.test(p) ||
      (!directory && /^\/api\/programs(?:\/|$)/.test(p))))
    return send(res,404,{error:"not found"});
  if (p.startsWith("/api/") && get && p !== "/api/rpc" && tooMany(ip, "api", 600)) return send(res, 429, { error: "too many requests: wait a minute" });
  if (p === "/api/config" && get) return send(res, 200, configView(), "application/json", approved ? "no-store" : "public, max-age=10");
  if (board && p === "/api/invariants") {
    if (get) return send(res,200,board.list(q));
    if (req.method !== "POST") return send(res,405,{error:"Use GET or POST."});
    if (!/^application\/json\b/i.test(req.headers["content-type"]||"")) return send(res,415,{error:"Send JSON."});
    if (!attempt("proposals|"+ip,12)) return send(res,429,{error:"Please wait before trying again."});
    const raw=await readBody(req,8192,10000);
    if (!raw) return send(res,413,{error:"Proposal too large."});
    let data;
    try { data=JSON.parse(raw); } catch { return send(res,400,{error:"Invalid JSON."}); }
    return send(res,200,board.post(data));
  }
  if (p === "/api/bounties" && get) {
    const state = q.get("state"), kind = q.get("kind"), program = q.get("program"), wallet = q.get("wallet");
    let list = [...S.bounties.values()].filter(visibleVault).map((b) => bountyView(b));
    if (state) list = list.filter((b) => b.state === state);
    if (kind) list = list.filter((b) => b.kind === kind);
    if (program) list = list.filter((b) => b.program_id === program);
    if (wallet) {
      const mine = new Set([...S.subs.values()].filter((s) => s.prover === wallet || s.payee === wallet).map((s) => s.bounty));
      const funded = (b) => (S.bounties.get(b.address)?.receipts || []).filter((r) => r.contributor === wallet);
      list = list.filter((b) => b.sponsor === wallet || mine.has(b.address) || funded(b).length).map((b) => ({ ...b, mine: { sponsor: b.sponsor === wallet, receipts: funded(b),
        claims: [...S.subs.values()].filter((s) => s.bounty === b.address && (s.prover === wallet || s.payee === wallet)).map((s) => subView(s, S.bounties.get(b.address))) } }));
    }
    // a superseded program's bounties last
    const rank = (x) => (x.superseded ? 3 : 0) + ["open", "awarded", "closed"].indexOf(x.state);
    list.sort((a, b) => (rank(a) === rank(b) ? (b.posted?.time ?? 0) - (a.posted?.time ?? 0) : rank(a) - rank(b)));
    return send(res, 200, { bounties: list, indexed_through: S.indexedAt }, "application/json", "public, max-age=5");
  }
  if (p === "/api/receipts" && get) {
    // the live receipts of a wallet (what it put into which vault), from the last pass of the indexer
    const w = q.get("wallet");
    if (!M.isKey(w)) return send(res, 400, { error: "wallet: an address" });
    const list = [...S.bounties.values()].flatMap((b) => (b.live ? b.receipts : []).filter((r) => r.contributor === w).map((r) => ({ ...r, kind: b.account.kind === M.LEAN ? "lean" : "sol", chain_state: M.STATES[b.account.state] ?? null,
      refundable: M.receiptDue(b.account, now()), refund_at: b.account.expiry + b.account.grace })));
    return send(res, 200, { wallet: w, receipts: list, indexed_through: S.indexedAt }, "application/json", "public, max-age=5");
  }
  let m;
  if ((m = /^\/api\/bounties\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(p)) && get) {
    const b = S.bounties.get(m[1]);
    if (directory && b && !visibleVault(b))
      return send(res, 409, { error:"This canonical address has already been used. Choose a new statement." });
    if (!b || !visibleVault(b)) return send(res, 404, { error: "no such bounty" });
    return send(res, 200, bountyView(b, true), "application/json", "public, max-age=5");
  }
  if (directory && (m = /^\/api\/proofs\/([0-9a-f]{64})(\/archive)?$/.exec(p))) {
    if (get) {
      const proof=free.get(m[1]);
      if (!proof) return send(res,404,{error:"No such proof receipt."});
      if (!m[2]) return send(res,200,proof);
      if (proof.state!=="accepted" || !hasFile(proof.archive_sha256))
        return send(res,404,{error:"Only accepted proof archives are public."});
      res.writeHead(200,{"Content-Type":"application/gzip","X-Content-Type-Options":"nosniff",
        "Content-Disposition":'attachment; filename="solution.tar.gz"',"Cache-Control":"public, max-age=31536000, immutable"});
      return createReadStream(fileOf(proof.archive_sha256)).pipe(res);
    }
    if (req.method==="POST" && !m[2]) {
      if (!isGzipType(req)) return send(res,415,{error:"Use application/gzip."});
      if (!attempt("free-ip|"+ip,15)) return send(res,429,{error:"Please wait before uploading again."});
      if (!slot(proofUploads,ip,res,2,1)) return send(res,503,{error:"Proof uploads are busy. Retry shortly."});
      const body=await readBody(req,Math.min(2 << 20,LIMITS.archive.gz),60000);
      if (!body) return send(res,413,{error:"A compressed proof must fit in 2 MiB."});
      const proof=await free.submit(m[1],req.headers["x-wallet"],req.headers["x-signature"],body);
      return send(res,200,proof);
    }
  }
  if (p === "/api/statements" && req.method === "POST") {
    if (access.archived) return send(res,403,{error:"The devnet archive is read-only."});
    if (!isGzipType(req)) return send(res, 415, { error: "Content-Type: application/gzip" });
    if (!attempt(ip, 20)) return send(res, 429, { error: "too many uploads from here: wait a few minutes" });
    if (!slot(uploads, ip, res, 4, 1)) return send(res, 503, { error: "busy: try again in a moment" });
    const body = await readBody(req, LIMITS.package.gz, 120000);
    if (body == null) return send(res, 413, { error: "a package is at most 5 MB" });
    return send(res, 200, await postStatement(body, req.headers["x-wallet"] ?? null, req.headers["x-signature"] ?? null));
  }
  if ((m = /^\/api\/statements\/([0-9a-f]{64})\/package$/.exec(p)) && get) {
    // the package as uploaded (statements are public): what checker/local-check.sh takes
    const st = S.statements.get(m[1]);
    if (!st || !hasFile(st.packageSha256)) return send(res, 404, { error: "no such statement" });
    res.writeHead(200, { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="statement-${m[1].slice(0, 12)}.tar.gz"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" });
    return createReadStream(fileOf(st.packageSha256)).pipe(res);
  }
  if ((m = /^\/api\/statements\/([0-9a-f]{64})$/.exec(p)) && get) {
    const st = getStatement(m[1]);
    return st ? send(res, 200, st, "application/json", !directory && st.preflight ? "public, max-age=60" : "no-store") : send(res, 404, { error: "no such statement" });
  }
  if ((m = /^\/api\/submissions\/([1-9A-HJ-NP-Za-km-z]{32,44})\/(\d{1,10})\/archive$/.exec(p)) && req.method === "POST") {
    if (!isGzipType(req)) return send(res, 415, { error: "Content-Type: application/gzip" });
    if (access.archived || (approved && (m[1]!==approved.address || !approved.post) && !publicInfo(S.bounties.get(m[1]))))
      return send(res,403,{error:"Submission uploads are closed for this vault."});
    if (!attempt(ip, 30)) return send(res, 429, { error: "too many uploads from here: wait a few minutes" });
    if (!slot(uploads, ip, res, 4, 1)) return send(res, 503, { error: "busy: try again in a moment" });
    const body = await readBody(req, LIMITS.archive.gz, 120000);
    if (body == null) return send(res, 413, { error: "an archive is at most 10 MB" });
    return send(res, 200, await postArchive(m[1], Number(m[2]), body));
  }
  if (p === "/api/verdicts" && get) {
    // after=<hash>: the records after that one, oldest first (after=000…0: from the first), a page at a time;
    // without it, the newest `limit`
    let list = S.records;
    const after = q.get("after"), bountyQ = q.get("bounty"), kind = q.get("kind");
    const limit = Math.max(1, Math.min(500, Number(q.get("limit")) || 200));
    if (after) { const start = /^0{64}$/.test(after) ? 0 : list.findIndex((r) => r.hash === after) + 1; list = start > 0 || /^0{64}$/.test(after) ? list.slice(start) : []; }
    if (bountyQ) list = list.filter((r) => r.bounty === bountyQ);
    if (kind) list = list.filter((r) => r.kind === kind);
    list = after ? list.slice(0, limit) : list.slice(-limit);
    return send(res, 200, { records: list.map(recordView), last: S.records.at(-1)?.hash ?? null, total: S.records.length }, "application/json", "public, max-age=5");
  }
  if ((m = /^\/api\/verdicts\/([0-9a-f]{64})$/.exec(p)) && get) {
    const r = S.recordBy.get(m[1]);
    return r ? send(res, 200, recordView(r), "application/json", "public, max-age=31536000, immutable") : send(res, 404, { error: "no such record" });
  }
  if ((m = /^\/api\/logs\/([0-9a-f]{64})$/.exec(p)) && get) {
    if (!S.logs.has(m[1]) || !hasFile(m[1])) return send(res, 404, { error: "no such log" });
    return send(res, 200, readFileSync(fileOf(m[1])), "text/plain; charset=utf-8", "public, max-age=31536000, immutable");
  }
  if ((m = /^\/api\/archives\/([0-9a-f]{64})$/.exec(p)) && get) {
    const s = [...S.subs.values()].find((x) => x.upload?.archive_sha256 === m[1]);
    if (!s || !hasFile(m[1])) return send(res, 404, { error: "no such archive" });
    if (!S.bounties.get(s.bounty)?.closed) return send(res, 403, { error: "archives are published once their bounty closes" });
    res.writeHead(200, { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${m[1].slice(0, 12)}.tar.gz"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" });
    return createReadStream(fileOf(m[1])).pipe(res);
  }
  if (p === "/api/allowed" && get) {
    const w = q.get("wallet");
    return send(res, 200, { wallet: w, allowed: M.isKey(w) && allowed(w), checking: S.allow === null ? "open" : "allow-list" });
  }
  if (p === "/api/treasury" && get) {
    const t = S.treasury;
    const fees = t ? (BigInt(t.lamports) - BigInt(t.base)).toString() : null;
    const bounties = t ? [...S.bounties.values()].filter((b) => [t.auth, t.leanAcct].includes(b.account?.refundOwner ?? b.post?.accounts.refundOwner)).map((b) => bountyView(b)) : [];
    return send(res, 200, { treasury: t, fees, buybacks: S.treasuryEvents.filter((e) => e.name === "Buyback").map((e) => ({ sig: e.sig, time: e.time, amount: e.amount, min_out: e.minOut, received: e.received })),
      funded: S.treasuryEvents.filter((e) => e.name === "Fund").map((e) => ({ sig: e.sig, time: e.time, amount: e.amount, bounty: e.accounts.bounty })), bounties }, "application/json", "public, max-age=10");
  }
  if (p === "/api/programs" && get) {
    // derived from the records and the bounties on every read: kept for five seconds
    if (Date.now() - dirCache.at > 5000) { dirCache.body = JSON.stringify(DIR.list()); dirCache.at = Date.now(); }
    return send(res, 200, dirCache.body, "application/json", "public, max-age=5");
  }
  if ((m = /^\/api\/programs\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(p)) && get) {
    const c = q.get("cluster");
    if (directory && c && c !== CLUSTER) return send(res,400,{error:"Choose a mainnet program."});
    const r = DIR.get(m[1], CLUSTERS.includes(c) ? c : null);
    return r ? send(res, 200, r, "application/json", "public, max-age=5") : send(res, 404, { error: "not listed", listed: false });
  }
  if (p === "/api/programs" && req.method === "POST") {
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Content-Type: application/json" });
    const raw = await readBody(req, 4096, 10000);
    if (raw == null) return send(res, 413, { error: "too large" });
    let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
    // each attempt costs reads of a public node: 8 in ten minutes from one address, 120 listings an hour from everyone
    if (!attempt(`list|${ip}`, 8)) return send(res, 429, { error: "too many listings from here: wait a few minutes" });
    if (Date.now() - listingsSince > 3600000) { listings = 0; listingsSince = Date.now(); }
    if (listings >= 120) return send(res, 429, { error: "many programs were listed in the last hour: try again later" });
    const r = await DIR.post(body);
    if (!r.already) { listings++; dirCache.at = 0; }
    return send(res, 200, r);
  }
  if ((m = /^\/api\/programs\/([1-9A-HJ-NP-Za-km-z]{32,44})\/mints$/.exec(p)) && req.method === "POST") {
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Content-Type: application/json" });
    const raw = await readBody(req, 1024, 10000);
    if (raw == null) return send(res, 413, { error: "too large" });
    let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
    if (!attempt(`list|${ip}`, 8)) return send(res, 429, { error: "too many requests from here: wait a few minutes" });
    const r = await DIR.addMint(m[1], body);
    dirCache.at = 0;
    return send(res, 200, r);
  }
  if (p === "/api/farms" && get) return send(res, 200, await FARMS.list(), "application/json", "public, max-age=10");
  if (p === "/api/farms/positions" && get) {
    if (tooMany(ip, "pos", 60)) return send(res, 429, { error: "too many requests: wait a minute" });
    return send(res, 200, await FARMS.positions(q.get("owner"), CLUSTERS.includes(q.get("cluster")) ? q.get("cluster") : CLUSTER), "application/json", "no-store");
  }
  if (p === "/api/faucet" && get) {
    const w = q.get("wallet");
    if (!FARMS.on || !M.isKey(w)) return send(res, FARMS.on ? 400 : 404, { error: FARMS.on ? "wallet: a base58 address" : "there is no test-token faucet here" });
    return send(res, 200, FARMS.view(w), "application/json", "no-store");
  }
  if (p === "/api/faucet" && req.method === "POST") {
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Content-Type: application/json" });
    const raw = await readBody(req, 1024, 10000);
    if (raw == null) return send(res, 413, { error: "too large" });
    let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
    return send(res, 200, FARMS.ask(body?.wallet, ip), "application/json", "no-store");
  }
  if (p === "/api/rpc" && req.method === "POST") {
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Content-Type: application/json" });
    res.setTimeout(20000, () => res.destroy());
    const raw = await readBody(req, 20000, 20000);
    if (raw == null) return send(res, 413, { error: "too large" });
    if (req.socket.destroyed) return;
    if (!slot(relays, ip, res, 64, 8)) return send(res, 429, { jsonrpc: "2.0", id: null, error: { code: -32005, message: "too many requests at once: try again" } });
    let body = null; try { body = JSON.parse(raw); } catch {}
    const r = await relay(body, ip, q.get("cluster") || CLUSTER);
    return send(res, r.status, r.raw || r.json);
  }
  if (p.startsWith("/internal/")) {
    const worker = access.identify(req.headers.authorization);
    if (!workerRoute(worker,req.method,url,S.jobs,S.statements)) return send(res, 404, { error: "not found" });
    if (p === "/internal/role" && get)
      return send(res, 200, { role:worker,cluster:CLUSTER,market_program:MARKET,config:CONFIG });
    if (p === "/internal/jobs" && get) {
      const role = q.get("role");
      if (role !== "build" && role !== "sign") return send(res, 400, { error: "role=build|sign" });
      workerHealth?.poll(role,req.headers["x-vault-post"],req.headers["x-vault-checker"]);
      const version = req.headers["x-directory-version"];
      publicHealth?.poll(role, version, req.headers["x-directory-checker"], req.headers["x-directory-preflight"]);
      const supportsFree = version==="1" && req.headers["x-free-proof-version"]==="1";
      freeHealth?.poll(role,supportsFree ? "1" : null,req.headers["x-directory-checker"],req.headers["x-directory-preflight"]);
      return send(res, 200, { jobs: takeJobs(role, Math.max(1, Math.min(20, Number(q.get("limit")) || 1)), version === "1",supportsFree) });
    }
    if (p === "/internal/allow" && req.method === "PUT") {
      const raw = await readBody(req, 1 << 20, 30000);
      if (raw == null) return send(res, 413, { error: "too large" });
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
      return send(res, 200, setAllow(body?.wallets));
    }
    if (p === "/internal/faucet" && get) return send(res, 200, { jobs: FARMS.take() });
    if (p === "/internal/faucet" && req.method === "POST") {
      const raw = await readBody(req, 4096, 10000);
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
      return send(res, 200, FARMS.done(body));
    }
    if (p === "/internal/programs" && req.method === "PUT") {
      // the owner's hand on the directory: { address, cluster, hidden?, name?, url?, description? }
      const raw = await readBody(req, 4096, 10000);
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
      dirCache.at = 0;
      return send(res, 200, DIR.set(body));
    }
    if ((m = /^\/internal\/files\/([0-9a-f]{64})$/.exec(p)) && get) {
      if (!hasFile(m[1])) return send(res, 404, { error: "no such file" });
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": statSync(fileOf(m[1])).size });
      return createReadStream(fileOf(m[1])).pipe(res);
    }
    if ((m = /^\/internal\/jobs\/([0-9a-f]{16})\/(export|result)$/.exec(p)) && req.method === "POST") {
      const job = S.jobs.get(m[1]);
      if (!job) return send(res, 404, { error: "no such job" });
      if (m[2] === "export") {
        if (job.role !== "build" || job.state === "done") return send(res, 409, { error: "this job is not waiting for a build" });
        return send(res, 200, await postExport(req, job));
      }
      if (job.role !== "sign" || job.state === "done") return send(res, 409, { error: "this job is not waiting for the signer" });
      const raw = await readBody(req, 16 << 20, 120000);
      if (raw == null) return send(res, 413, { error: "too large" });
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "JSON, please" }); }
      return send(res, 200, postResult(job, body));
    }
    return send(res, 404, { error: "not found" });
  }
  if (approved && p === "/") return send(res,200,"Lean Proofs vault service. See /api/config and /api/bounties.");
  if (p === "/") return send(res, 200, "Lean Proofs backend (the directory, the farms and the proof bounties): /api/config, /api/programs, /api/bounties, /api/verdicts, POST /api/rpc\n", "text/plain");
  send(res, 404, { error: "not found" });
}

const server = http.createServer({ requestTimeout: 0, headersTimeout: 20000, connectionsCheckingInterval: 5000 }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return send(res, 204, "");
  if (journal && !journal.healthy()) return send(res,503,{error:"Storage unavailable. Keep your receipt and retry later."});
  const ip = clientIp(req);
  try {
    let url;
    try { url = new URL(req.url, "http://x"); } catch { return send(res, 400, { error: "bad request" }); }
    await route(req, res, url, ip);
  } catch (e) {
    if (e?.visitor) return send(res, e.status || 400, { error: e.message });
    if (approved) console.log("Vault request failed.");
    else if (e?.code !== "ECONNRESET" && e?.code !== "ERR_STREAM_PREMATURE_CLOSE") console.log(`${req.method} ${String(req.url).slice(0, 120)}:`, e?.message || e);
    if (res.headersSent) res.destroy(); else send(res, 500, { error: "internal error" });
  }
});
server.timeout = 120000;
server.on("clientError", (_e, socket) => { if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n", () => socket.destroy()); else socket.destroy(); });
process.on("unhandledRejection", (e) => console.log("unhandled:", approved || access.archived ? "operation failed" : e?.message || e));

replay();
server.listen(PORT, () => console.log(approved ? "Dedicated vault service started" : access.archived ? "Read-only archive started" : `lean-proof-market backend on :${PORT}, ${CLUSTER}, upstream ${RPC.host}, receipt key ${receiptKey.publicKey}, checking ${S.allow === null ? "open" : `by allow-list (${S.allow.size} wallets${ALLOW_FIXED ? ", fixed" : ""})`}`));
if (MARKET && CONFIG) { keepIndexing(); setInterval(keepIndexing, POLL_MS); }
if (!access.scoped && !access.archived) startCranks({ S, RPC, M, MARKET, CONFIG, TREASURY, TCONFIG, CLUSTER, env });
if (directory || !access.scoped) DIR.start(Number(env.PROGRAMS_TICK || 3000));
