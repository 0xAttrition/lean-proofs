import { mountPolicy, releaseInfo, scheduledLaunchInfo } from "./policyUI.js";
import { rankPrograms } from "./directoryCoverage.js";
import { getDeployments, mountShare, markSnapshot } from "./directoryTools.js";
import { mountDirectoryStatus, stopDirectoryStatus, aheadOfIndex, watchedProgram, watchChanges, notifyWatched } from "./directoryStatus.js";
import { icon } from "./ui.js";
// Lean Proofs' page: the directory of programs and the proof bounties, both from the backend (server/); every
// transaction is built here with market.js and
// handed to the user's wallet to sign. Statement packages and archives are checked and hashed in the browser before
// they are uploaded or committed (pkg.js, the same rules the backend and the checker apply). No key, no custody.

import { Buffer } from "buffer";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import * as M from "./market.js";
import * as V from "./verify.js";
import { featured,showEvidence } from "./ammPage.js";
import { ammEvidence } from "./ammEvidence.js";
import { readTar, checkPackage, checkArchive, LIMITS, isGzip } from "./pkg.js";
import { positionPanel } from "./positions.js";
import * as FV from "./farmverify.js";
import { uploadHeaders } from "./projectUpload.js";
import { fetchLaunchIndex } from "./launchIndex.js";
import { prepareLaunch, supportsV1 } from "./launchWallet.js";
import { launchPage } from "./launchpage.js";
import { ACTIVE_VAULT, resolveVault, directoryConfig, publicRelease, publicPin } from "./vaultRelease.js";
import { sponsorReader, SponsorError, validAddress } from "./sponsor.js";
import { mountInvariants, loadProposal } from "./invariants.js";
import { mountSponsor, sponsorControls } from "./sponsorUI.js";
import { mountFreeProof, renderFreeProofs } from "./freeProof.js";
import { vaultActions } from "./vaultClient.js";
import { mountVault } from "./vaultPanel.js";
import * as LV from "./launchverify.js";
import { pathOfHash, viewOfPath, TITLES, LAUNCH_TITLE, clientSite, directoryHome, presalesHome, ownsPath } from "./routes.js";

globalThis.Buffer = globalThis.Buffer || Buffer;
const cfg = window.LPM || {};
// launch.leanclient.app: the launch app on its own, mainnet only, every page a launch page; it asks no backend
// (the launch pages read and build from the nodes in config.js), and the directory's pages are on the proofs site
const LAUNCH_HOST = clientSite ? ownsPath(location.pathname,true) : /^launch\./.test(location.hostname);
const walletPreference = clientSite ? "amm.wallet" : "lpm.wallet";
const PROOFS_SITE = (cfg.site || "https://proofs.leanclient.app").replace(/\/$/, "");
const API = (cfg.api || "").replace(/\/$/, "");
// Only the explicit local test fixture reads its synthetic directory.
const loopback = (location.hostname === "localhost" || location.hostname === "127.0.0.1") &&
  (!API || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(API));
const ARCHIVE = !!ACTIVE_VAULT || !loopback;
const pinnedRelease = !LAUNCH_HOST && resolveVault(ACTIVE_VAULT,API);
// Main-site API paths are mapped individually to the pinned public index.
// Keep the market, program, receipt signer and statement checks identical.
const release = clientSite && pinnedRelease ?
  Object.freeze({...pinnedRelease,api:"https://leanclient.app"}) : pinnedRelease;
const mainnetDirectory = !!release && !loopback;
const directoryApi = mainnetDirectory ? release.api : API;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

let C = { cluster: mainnetDirectory ? release.cluster : cfg.cluster || "devnet", environments: [] }; // /api/config
let connection = new Connection(API + "/api/rpc", "confirmed");

async function getJson(path, origin = API) {
  const r = await fetch(origin + path, { signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `the backend answered ${r.status}`);
  return j;
}
/** A JSON-RPC call through the relay, its result as the node sent it (no client-side schema). */
const rpcPath = (cluster) => `/api/rpc${cluster && cluster !== (cfg.cluster || C.cluster) ? `?cluster=${cluster}` : ""}`;
const connections = new Map();
/** The relay for the bounty market or an existing position on another network. */
const connectionOn = (cluster) => { if (!cluster || cluster === (cfg.cluster || C.cluster)) return connection; if (!connections.has(cluster)) connections.set(cluster, new Connection(API + rpcPath(cluster), "confirmed")); return connections.get(cluster); };
async function rawRpc(method, params, cluster = null) {
  const r = await fetch(API + rpcPath(cluster), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
async function postGzip(path, bytes, headers = {}) {
  if (ARCHIVE) throw Error("Uploads are paused while the proof checker moves off-site.");
  const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/gzip", ...headers }, body: bytes, signal: AbortSignal.timeout(180000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `the backend answered ${r.status}`);
  return j;
}

// ------------------------------------------------------------------ formatting

const DEC = { sol: 9, lean: 6 }, SYM = { sol: "SOL", lean: "$LEAN" };
function fmt(units, kind, digits = 4) {
  if (units == null) return "–";
  const u = BigInt(units), d = DEC[kind], base = 10n ** BigInt(d), whole = u / base;
  const frac = (u % base).toString().padStart(d, "0").slice(0, whole >= 1000n ? 0 : digits).replace(/0+$/, "");
  return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}
const amount = (units, kind) => `${fmt(units, kind)} ${SYM[kind]}`;
function parseUnits(text, kind) {
  const t = String(text).trim().replace(/,/g, ""), d = DEC[kind];
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > d) return null;
  return BigInt(w || "0") * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
}
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "–");
const shortHash = (h) => (h ? `${h.slice(0, 8)}…${h.slice(-6)}` : "–");
function span(s) {
  s = Math.abs(s);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}
const rel = (t) => (t == null ? "–" : t > now() ? `in ${span(t - now())}` : `${span(now() - t)} ago`);
const date = (t) => (t ? new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const clock = (t) => `<span data-until="${t}">${rel(t)}</span>`;
const explorer = (kind, id) => `https://solscan.io/${kind}/${id}${C.cluster === "devnet" ? "?cluster=devnet" : ""}`;
const acctLink = (a) => (a ? `<a href="${explorer("account", a)}" target="_blank" rel="noopener"><code>${short(a)}</code></a>` : "–");
const txLink = (s, text = "tx") => (s ? `<a href="${explorer("tx", s)}" target="_blank" rel="noopener">${text}</a>` : "");
const pill = (s) => `<span class="pill ${esc(s)}">${esc(s)}</span>`;
const kindChip = (subject) => (subject === "bytecode" ? `<span class="chip bytecode" title="About the deployed build">bytecode</span>`
  : subject === "source" ? `<span class="chip source" title="About the program's Lean source, not the deployed build">source level</span>` : `<span class="chip model" title="About a Lean model of the program">model-level</span>`);
const envName = (h) => C.environments?.find((e) => e.env_hash === h)?.name || (h ? shortHash(h) : "–");

const FLAGS = {
  TRIVIAL: ["bad", "Proved by simple automation within 120 s: a sponsor would pay for nothing."],
  REFUTED: ["bad", "Its negation was proved: no one can win this."],
  CHAIN_DIFFERS: ["bad", "The program on chain is not the pinned build."],
  BAD_ELF: ["bad", "program.so is not a readable ELF file."],
  NO_SANITY: ["", "No Bounty/Sanity.lean: nothing shows the hypotheses can hold."],
  NO_SATISFIABLE: ["", "Sanity.lean does not prove the hypotheses satisfiable."],
  UNMODELLED_SYSCALL: ["", "The build makes system calls the sBPF model does not know; a run through one stops, so statements about runs that finish say nothing of those paths."],
  NOT_SBPF_V3: ["", "The build is not sBPF v3, the version the kit's model describes."],
  CHAIN_NOT_CHECKED: ["", "The program on chain was not compared with the pinned build."],
};
function flagList(flags) {
  const shown = (flags || []).filter((f) => !f.startsWith("MODEL_LEVEL"));
  if (!shown.length) return `<div class="flags"><div><span class="flag" style="background:color-mix(in srgb,var(--ok) 14%,var(--paper));color:var(--ok-ink)">no flags</span><span>The preflight raised nothing.</span></div></div>`;
  return `<div class="flags">${shown.map((f) => { const [name, detail] = f.split(/:(.*)/); const [cls, text] = FLAGS[name] || ["", ""];
    return `<div><span class="flag ${cls}">${esc(name)}</span><span>${esc(text)}${detail ? ` <code>${esc(detail)}</code>` : ""}</span></div>`; }).join("")}</div>`;
}

// ------------------------------------------------------------------ toasts, the wallet, sending

function toast(title, text = "", kind = "", link = null, keep = false) {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.innerHTML = `<b>${kind === "busy" ? '<span class="spin"></span>' : ""}${esc(title)}</b><span>${esc(text)}</span>`;
  if (link) t.insertAdjacentHTML("beforeend", `<a href="${link}" target="_blank" rel="noopener">View on Solscan ↗</a>`);
  $("toasts").append(t);
  if (!keep) setTimeout(() => t.remove(), kind === "bad" ? 14000 : 8000);
  return t;
}

let wallet = null, account = null, user = null;
const wallets = getWallets();
const chain = () => `solana:${C.cluster === "mainnet-beta" ? "mainnet" : C.cluster}`;
const usable = () => wallets.get().filter((w) => w.chains?.some((c) => c.startsWith("solana:")) && w.features["standard:connect"] &&
  (viewOf()[0] === "invariants" ? w.features["solana:signMessage"] || w.features["solana:signTransaction"]
    : w.features[viewOf()[0] === "free" ? "solana:signMessage" : "solana:signTransaction"]));
function showWallets() {
  const list = $("walletList"); list.innerHTML = "";
  const ws = usable();
  $("noWallet").hidden = ws.length > 0;
  for (const w of ws) {
    const b = document.createElement("button");
    b.className = "w"; b.type = "button";
    b.innerHTML = `<img alt="" src="${esc(w.icon)}"><span></span>`;
    b.querySelector("span").textContent = w.name;
    b.onclick = async () => {
      try {
        const r = await w.features["standard:connect"].connect();
        const acc = (r.accounts || w.accounts)[0];
        if (!acc) throw new Error("the wallet gave no account");
        wallet = w; account = acc; user = new PublicKey(acc.address);
        store.set(walletPreference, w.name);
        $("walletDialog").close();
        onWallet();
      } catch (e) { toast("Couldn't connect", e.message || String(e), "bad"); }
    };
    list.append(b);
  }
}
wallets.on("register", showWallets);
const askWallet = () => { showWallets(); $("walletDialog").showModal(); };
function walletLabel() {
  const c = $("connect");
  c.classList.toggle("on", !!user);
  c.innerHTML = user ? `<span class="dot"></span>${short(user.toBase58())}` : `${icon("wallet")}<span>Connect<span class="long-label"> wallet</span></span>`;
  c.title = user ? "Disconnect" : "Connect wallet";
  c.setAttribute("aria-label", user ? `Disconnect wallet ${short(user.toBase58())}` : "Connect wallet");
}
function onWallet() {
  walletLabel();
  if (!release) loadInvited().then(() => { if (viewOf()[0] === "post") renderPost(); });
  route();
}

/** Is the connected wallet one the checker builds for? (true when checking is open to all; null when unknown) */
let invited = null;
async function loadInvited() {
  if (release) return;
  invited = null;
  if (C.checking !== "allow-list") { invited = true; return; }
  if (!user) return;
  try { invited = !!(await getJson(`/api/allowed?wallet=${user.toBase58()}`)).allowed; } catch {}
}
const WAITING = () => C.waiting_note || "waiting for the checker";
/** The headers that tie a statement upload to the connected wallet: its signature (signMessage) over
 * market.js uploadMessage. Null if there is no wallet, it cannot sign messages, or the user declines. */
async function uploadSignature(statementHash) {
  const f = wallet?.features["solana:signMessage"];
  if (!user || !f) return null;
  try {
    const [out] = await f.signMessage({ account, message: M.uploadMessage(C.cluster, statementHash) });
    return { "X-Wallet": user.toBase58(), "X-Signature": M.b58encode(out.signature) };
  } catch { return null; }
}

const toIx = (m) => new TransactionInstruction({ programId: new PublicKey(m.programId), keys: m.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(m.data) });
function explain(e, position = false) {
  const m = String(e?.message || e);
  if (/reject|denied|cancel/i.test(m)) return "You cancelled it in your wallet.";
  const c = /custom program error: 0x([0-9a-f]+)/i.exec(m);
  if (position && c) return "Position request declined on-chain. Refresh the balance and check the network before retrying.";
  if (c && viewOf()[0] === "launch") { const n = parseInt(c[1], 16), why = LAUNCH.explainError(n); return why ? `The launch program refused it: ${why}.` : `Refused with code ${n} (a token program's, or the launch program's runtime check).`; }
  if (c && M.MARKET_ERRORS[parseInt(c[1], 16)]) return `The market refused it: ${M.MARKET_ERRORS[parseInt(c[1], 16)]}.`;
  if (/insufficient (funds|lamports)/i.test(m)) return "Not enough SOL in the wallet.";
  return m.slice(0, 300);
}
/** Signs (the wallet, plus `extra` keypairs), sends and waits for confirmation: the signature. Through the backend's
 * relay, or with `direct` through the first node config.js names for the cluster (the relay passes on the market's and
 * the farm's transactions only; a launch's go to the node directly). */
const directs = new Map();
let preferV0=false;
const directOn = (c) => { if (!directs.has(c)) directs.set(c, new Connection((cfg.verify?.[c] || [])[0] || API + rpcPath(c), "confirmed")); return directs.get(c); };
async function send(label, ixs, extra = [], cluster = null, direct = false, alt = null) {
  if (!user) { askWallet(); throw new Error("connect a wallet first"); }
  const on = cluster || C.cluster, connection = direct ? directOn(on) : connectionOn(cluster); // (the cluster this transaction is for)
  const payer=user, owner=account, signer=wallet;
  const feature=signer.features["solana:signTransaction"];
  const current=()=>payer===user && owner===account && signer===wallet && account.address===payer.toBase58();
  const busy = toast(label, direct ? "Simulating on Solana…" : "Waiting for your wallet to sign", "busy", null, true);
  try {
    const all = ixs.map((x) => (x instanceof TransactionInstruction ? x : toIx(x)));
    const sign=async transaction=>{
      const [out]=await feature.signTransaction({transaction,account:owner,chain:`solana:${on==="mainnet-beta"?"mainnet":on}`});
      return out.signedTransaction;
    };
    let signed;
    if (direct) {
      signed=await prepareLaunch({payer,instructions:all,extra,alt,feature,connection,sign,current,
        preferV0:preferV0 || on!=="mainnet-beta",progress:()=>{busy.querySelector("span").textContent="Simulation passed. Review in your wallet";}});
    } else {
      const {blockhash}=await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer:payer, recentBlockhash:blockhash }).add(...all);
      if (extra.length) tx.partialSign(...extra);
      signed=await sign(tx.serialize({requireAllSignatures:false,verifySignatures:false}));
    }
    if (!current()) throw Error("Wallet changed. Nothing was sent.");
    const sig = await connection.sendRawTransaction(signed, { skipPreflight: false, preflightCommitment:"confirmed", maxRetries: 5 });
    busy.querySelector("span").textContent = "Sent. Waiting for the network to confirm";
    for (let i = 0; i < 60; i++) {
      const st = (await connection.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw new Error(JSON.stringify(st.err));
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { busy.remove(); toast(`${label}: done`, "", "ok", `https://solscan.io/tx/${sig}${on === "devnet" ? "?cluster=devnet" : ""}`); return sig; }
      await sleep(1500);
    }
    throw new Error("not confirmed within 90 s: check the explorer before trying again");
  } catch (e) { busy.remove(); toast(`${label} didn't go through`, explain(e, !!cluster && !direct), "bad"); throw e; }
}
async function runButton(btn, f) {
  const was = btn.textContent; btn.disabled = true;
  try { await f(); } catch {} finally { btn.disabled = false; btn.textContent = was; }
}

// ------------------------------------------------------------------ the market, by cluster (DESIGN.md §10)
// The backend indexes the market of one cluster (C.cluster) and names the market of each (C.markets): a cluster
// whose entry is null has no market yet, and nothing is sent there. On mainnet the funds are real.
const marketOn = (cluster) => C.markets?.[cluster] ?? (cluster === C.cluster && C.market_program ? { market_program: C.market_program, config: C.config } : null);
const realFunds = () => C.cluster === "mainnet-beta";
/** A line for the top of every page that moves funds: which cluster this is, and what holds on it. */
function marketNote() {
  if (release) return `<div class="msg"><b>Mainnet</b> · Your activity across <a href="/bounties">proof bounties</a>.</div>`;
  if (ARCHIVE) return `<div class="msg"><b>Devnet archive · test funds</b> Review past proofs or <a href="/agents#prompts">practice with an agent</a>. New submissions and funding are paused.</div>`;
  if (!marketOn(C.cluster)) return `<div class="msg warn">The bounty market is not deployed on ${esc(clusterName(C.cluster))} yet: there is nothing to fund or post here.</div>`;
  if (realFunds()) return `<div class="msg warn"><b>Mainnet: real funds.</b> A vault pays whoever the checker's signed verdict names, after the veto window; what you put in cannot be withdrawn before the bounty ends. Read a bounty's terms before funding it.</div>`;
  return `<div class="msg"><b>Devnet: test funds only.</b> ${marketOn("mainnet-beta") ? "The market is also on mainnet; this page shows devnet's bounties." : "The market's programs are not on mainnet yet: nothing here can be sent to mainnet."}</div>`;
}
/** What a contributor is told before funding, with this bounty's own times. */
function fundTerms(b) {
  const end = b.refund_at ?? (b.grace != null ? b.expiry + b.grace : null);
  return `What you add goes into this bounty's vault with a receipt in your wallet's name. It <b>cannot be withdrawn before the bounty ends</b>. If the checker signs a verdict accepting a proof, the whole vault is paid to that proof's payee after a veto window of ${span(b.delay || 0)}${b.kind === "sol" ? " (5% of it to the fee vault)" : ""}. If no proof is awarded, anyone can send your refund from ${end ? date(end) : "the end of the grace period"} on (expiry plus ${span(b.grace || 0)} of grace): exactly what you put in, and the receipt's rent, back to your wallet. The expiry cannot be changed by anyone.`;
}

// ------------------------------------------------------------------ reading files in the browser

async function readFile(file, lim) {
  if (file.size > lim.gz) throw new Error(`over ${lim.gz >> 20} MB`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isGzip(bytes)) throw new Error("not a .tar.gz file");
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > lim.unpacked + (1 << 20)) { reader.cancel(); throw new Error(`over ${lim.unpacked >> 20} MB unpacked`); }
    parts.push(value);
  }
  const tar = new Uint8Array(size); let o = 0; for (const p of parts) { tar.set(p, o); o += p.length; }
  return { bytes, entries: readTar(tar, { max: lim.unpacked, files: lim.files }), sha256: M.hex(await M.sha256(bytes)) };
}
function dropZone(label, input, onFile) {
  input.onchange = () => input.files[0] && onFile(input.files[0]);
  label.ondragover = (e) => { e.preventDefault(); label.classList.add("over"); };
  label.ondragleave = () => label.classList.remove("over");
  label.ondrop = (e) => { e.preventDefault(); label.classList.remove("over"); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); };
}

// ------------------------------------------------------------------ browse

let bounties = [], loadedAt = 0;
const filters = { state: ARCHIVE ? "closed" : "open", kind: "", token: "", small: false, q: "" };
async function loadBounties(force = false) {
  if (!force && Date.now() - loadedAt < 8000) return bounties;
  bounties = (await getJson("/api/bounties")).bounties;
  loadedAt = Date.now();
  // "canonical" is the chain's to say, not the backend's: the chip shows once the page has read the accounts itself
  const live = bounties.filter((b) => b.canonical && !b.superseded && b.chain_state);
  for (const b of bounties) b.canonical = false;
  if (live.length && PIN.market) V.verifyBounties({ read: chainRead, market: PIN.market, config: PIN.config, items: live.slice(0, 100).map((b) => ({ address: b.address, claim: claimOf(b) })) })
    .then((m) => { for (const b of live) b.canonical = !!(m.get(b.address)?.ok && m.get(b.address).canonical); if (location.pathname === "/bounties") renderBrowse(); }).catch(() => {});
  return bounties;
}
/** What the backend's bounty view claims of the account, for the page's own check against the chain (verify.js):
 * its statement, its sponsor, its token, and the terms a contributor reads (expiry, grace, veto window). */
const claimOf = (b, canonical = false) => ({ kind: b.kind, sponsor: b.sponsor, program_id: b.program_id ?? null, build_hash: b.build_hash ?? null, statement_hash: b.statement_hash, env_hash: b.env_hash,
  ...(b.expiry != null ? { expiry: b.expiry } : {}), ...(b.grace != null ? { grace: b.grace } : {}), ...(b.delay != null ? { delay: b.delay } : {}), canonical });
/** The pinned market of this cluster (config.js `markets`): { market, config, mint }; market null when none is pinned. */
let PIN = { market: null, config: null, mint: null };
/** Reads accounts from nodes asked directly (config.js `verify`), not through the backend's relay: at least two must
 * answer and agree; on devnet config.js may allow one (`verifyMin`), on mainnet never fewer than two. */
const verifyNodes = () => cfg.verify?.[C.cluster] || [];
const verifyMin = () => (C.cluster === "mainnet-beta" ? 2 : Math.max(1, Number(cfg.verifyMin?.[C.cluster] ?? 2) || 2));
let reader = null;
const chainRead = (list) => (reader ??= V.rpcReader(verifyNodes(), fetch, { min: verifyMin() }))(list);
const readNote = () => { const l = reader?.last; return l ? `${l.answered.map((u) => new URL(u).host).join(" and ")}${l.answered.length < 2 ? " (one node only: this devnet page allows that; on mainnet two must agree)" : ", which agree"}` : "a node"; };
/** The bounty as the page read it from the chain: { ok, problems, onchain, canonical, files, record, via } (verify.js).
 * A bounty of a superseded program, or one whose account is gone, is not checked (the site builds nothing for those). */
async function chainCheck(b, st) {
  if (b.superseded || !b.chain_state) return null;
  try {
    const [c, a] = await chainRead([PIN.config, b.address]);
    const config = V.checkConfig(PIN, c);
    const v = V.checkBounty({ market: PIN.market, config: PIN.config, address: b.address, account: a, claim: claimOf(b, !!b.canonical) });
    const files = v.onchain && st?.files ? V.checkStatementFiles(st.files, v.onchain) : null;
    // the checker's preflight record: its signature against the checker key of the config on chain
    const pf = b.preflight || st?.preflight;
    const record = pf && v.onchain ? V.checkRecord({ text: pf.record, signature: pf.signature, config, statementHash: v.onchain.statementHash, kind: "preflight", onchain: v.onchain, cluster: C.cluster }) : null;
    return { ...v, files, record, config, via: readNote() };
  } catch (e) { return { ok: false, problems: [e.message], onchain: null, canonical: false, files: null, record: null }; }
}
const titleOf = (b) => b.statement?.title || `Bounty ${short(b.address)}`;
const subjectOf = (b) => b.statement?.subject || (b.build_hash && !b.directory ? "bytecode" : "model");
function rowHtml(b) {
  const st = b.state === "closed" ? b.closed?.how || "closed" : b.superseded ? "superseded" : b.state;
  const when = b.state === "open" ? (b.expiry > now() ? clock(b.expiry) : "submissions closed")
    : b.state === "awarded" ? (b.delay ? `veto ends ${clock(b.award_time + b.delay)}` : "payout pending") : rel(b.closed?.time);
  const note = b.superseded ? "superseded program"
    : b.directory && b.state === "open" && !b.submission_enabled ? "submissions paused"
    : b.receipts ? b.receipts+" contributor"+(b.receipts===1?"":"s")
    : b.listed || release ? "" : "below the listing minimum";
  return `<a class="brow" href="/bounties/${esc(b.address)}">
    <div class="title"><b>${esc(titleOf(b))}</b><div class="meta">${kindChip(subjectOf(b))}${b.statement?.campaign ? `<span class="chip">${esc(b.statement.campaign)}</span>` : ""}
      ${b.canonical ? `<span class="chip" title="The one vault of this statement: its address follows from the statement">canonical vault</span>` : ""}${b.superseded ? `<span class="chip" title="A bounty of an earlier market program: it can still be paid out or refunded; nothing new is posted there">superseded</span>` : ""}
      ${b.program_id ? `<span>program <code>${esc(short(b.program_id))}</code></span>` : ""}${(b.statement?.flags || []).filter((f) => /^(TRIVIAL|REFUTED|CHAIN_DIFFERS)/.test(f)).map((f) => `<span class="flag bad">${esc(f)}</span>`).join("")}</div></div>
    <div class="rw"><span class="k">vault</span><b class="num">${amount(b.reward, b.kind)}</b>${note ? `<small>${esc(note)}</small>` : ""}</div>
    <div><span class="k">${b.state === "open" ? "submissions close" : b.state === "awarded" ? "payout" : "closed"}</span><span class="num">${when}</span></div>
    <div><span class="k">submissions</span><span class="num">${esc(b.submissions ?? 0)}</span></div>
    <div><span class="k">state</span>${pill(st)}</div></a>`;
}
const headRow = `<div class="brow headrow" aria-hidden="true"><span>statement</span><span>vault</span><span>when</span><span>submissions</span><span>state</span></div>`;
function renderBrowse() {
  const sum = (list, kind) => list.filter((b) => b.kind === kind).reduce((n, b) => n + BigInt(b.reward || 0), 0n);
  const current = b => !ARCHIVE && !b.superseded && b.market === PIN.market && (b.state !== "open" || (b.expiry > now() && b.chain_state === "open"));
  const live = bounties.filter((b) => b.state !== "closed" && current(b)), paid = bounties.filter((b) => b.closed?.how === "released");
  if (ARCHIVE) {
    const past = bounties.filter(b=>b.state==="closed");
    $("bPast").textContent = past.length;
    $("bPaid").textContent = paid.length;
    $("bExamples").textContent = new Set(past.map(b=>b.statement_hash).filter(Boolean)).size;
  }
  $("stOpen").textContent = live.filter((b) => b.state === "open").length;
  $("stEscrow").textContent = `${fmt(sum(live, "sol"), "sol", 2)} SOL` + (sum(live, "lean") ? ` · ${fmt(sum(live, "lean"), "lean", 0)} $LEAN` : "");
  $("stPaid").textContent = `${fmt(sum(paid, "sol"), "sol", 2)} SOL`;
  const q = filters.q.toLowerCase();
  const list = bounties.filter((b) => (!filters.state || (b.state === filters.state && (filters.state !== "open" || current(b)))) && (!filters.kind || subjectOf(b) === filters.kind) && (!filters.token || b.kind === filters.token)
    && (filters.small || b.listed || b.state !== "open") && (!q || [titleOf(b), b.program_id, b.statement?.campaign, b.address].some((x) => String(x || "").toLowerCase().includes(q))));
  $("blist").innerHTML = (ARCHIVE ? "" : marketNote()) + (list.length ? headRow + list.map(rowHtml).join("") : `<div class="empty-state">${loadedAt ? ARCHIVE && filters.state === "open" ? "No open bounties. Choose Closed for past examples." : "No bounty matches these filters." : "Loading bounties…"}</div>`);
}
for (const [id, k] of [["fState", "state"], ["fKind", "kind"], ["fToken", "token"]]) {
  $(id).onclick = (e) => { const b = e.target.closest("button"); if (!b) return; filters[k] = b.dataset.v; for (const x of $(id).children) x.setAttribute("aria-pressed", String(x === b)); renderBrowse(); };
}
$("bMore").onclick = () => {
  $("bFilters").hidden = !$("bFilters").hidden;
  $("bMore").setAttribute("aria-expanded",String(!$("bFilters").hidden));
};
$("q").oninput = () => { filters.q = $("q").value; renderBrowse(); };
$("fSmall").onchange = () => { filters.small = $("fSmall").checked; renderBrowse(); };

// ------------------------------------------------------------------ one bounty

let cur = null; // { b, st }
async function loadBounty(addr) {
  const b = await getJson(`/api/bounties/${addr}`);
  let st = null;
  try { st = await getJson(`/api/statements/${b.statement_hash}`); } catch {}
  const chain = await chainCheck(b, st);
  b.canonical = !!(chain?.ok && chain.canonical); // (said only of an address the page derived from the account itself)
  // what the page prints of the terms is the account's own
  if (chain?.onchain) Object.assign(b, { expiry: chain.onchain.expiry, grace: chain.onchain.grace, delay: chain.onchain.delay, refund_at: chain.onchain.expiry + chain.onchain.grace });
  cur = { b, st, chain };
  return cur;
}
const osec = new Map();
async function verifiedBuild(program) {
  if (!program || C.cluster !== "mainnet-beta") return null;
  if (!osec.has(program)) osec.set(program, fetch(`https://verify.osec.io/status/${program}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).then((j) => !!j.is_verified).catch(() => null));
  return osec.get(program);
}

function renderBounty() {
  if (!cur) { $("bounty").innerHTML = `<div class="empty-state">Loading…</div>`; return; }
  const { b, st } = cur, pfRaw = b.preflight ? JSON.parse(b.preflight.record) : st?.preflight ? JSON.parse(st.preflight.record) : null;
  // the checker's preflight record counts as the checker's word only if this page checked its signature against the
  // checker key of the config on chain; else it is shown as what the backend gave
  const signed = !!cur.chain?.record?.ok, pf = signed ? cur.chain.record.record : pfRaw;
  const filesOk = !!cur.chain?.files?.ok, meta = filesOk ? cur.chain.files.meta : null;
  const by = (ok, yes, no) => `<small class="note" style="display:block">${ok ? yes : no}</small>`;
  const subject = (signed ? pf.subject || (pf.standard && pf.level === "source" ? "source" : pf.flags?.includes("MODEL_LEVEL") ? "model" : cur.chain.onchain.buildHash ? "bytecode" : "model") : null) || st?.subject || subjectOf(b), me = user?.toBase58();
  const state = b.state === "closed" ? b.closed?.how || "closed" : b.state;
  const files = st?.files || [];
  // the files first (their text hashes to the statement hash on chain: the page checked), the statement itself in front; the kernel's print last
  const tabs = [...files.filter((f) => f.text != null || f.path === "program.so").sort((x, y) => (x.path === "Bounty.lean" ? -1 : y.path === "Bounty.lean" ? 1 : x.path.localeCompare(y.path))).map((f) => [f.path, f.path]), ["kernel", signed ? "Kernel's view (checker's record)" : "Kernel's view (not checked)"]];
  const chainMatch = pf?.chain_match;
  const band = subject === "bytecode"
    ? `<div class="kindband"><span class="chip bytecode">bytecode</span><div><b>A statement about the deployed build.</b><p>It speaks of the exact <code>program.so</code> whose sha256 is pinned in the bounty (<code>${shortHash(b.build_hash)}</code>), under the kit's sBPF v3 model.
       ${chainMatch === "match" ? "At preflight the program on chain was this build, followed by zeros." : chainMatch === "differs" ? '<span class="bad">At preflight the program on chain was not this build.</span>' : "The program on chain was not compared at preflight."} An upgrade later does not change what the statement is about.</p></div></div>`
    : subject === "source" ? `<div class="kindband model"><span class="chip source">source level</span><div><b>A statement about the program’s Lean source.</b><p>The proof leaves the behavior of the deployed bytes unproven.
       ${b.build_hash ? `The package pins build <code>${shortHash(b.build_hash)}</code> beside it, so that the directory can say whether the program on chain is that build${chainMatch === "match" ? " (at preflight it was)" : chainMatch === "differs" ? ' (<span class="bad">at preflight it was not</span>)' : ""}.` : ""}</p></div></div>`
    : `<div class="kindband model"><span class="chip model">model-level</span><div><b>A statement about a Lean model, not the deployed bytes.</b><p>A proof shows the model has the property. Whether the model matches the program on chain is the sponsor's argument (see the README${st?.meta?.verify ? " and the verified build it links" : ""}); the checker does not check it.</p></div></div>`;
  const aw = b.award_time ? b.award_time + (b.delay || 0) : null;
  const clocks = b.state === "closed" ? `<div class="clock"><span>Closed</span><b>${date(b.closed?.time)} ${txLink(b.closed?.sig)}</b></div>` : [
    ["Submissions close", b.expiry], ["Awards possible until", b.grace != null ? b.expiry + b.grace : null],
    ...(b.state === "awarded" ? [["Veto window ends", aw]] : []),
    ...(b.state === "open" && b.grace != null ? [["Refunds open if unawarded", b.expiry + b.grace]] : []),
  ].filter(([, t]) => t).map(([l, t]) => `<div class="clock"><span>${l}</span><b>${t > now() ? clock(t) : `${date(t)}`}</b></div>`).join("");
  const isSponsor = me && me === b.sponsor;
  // on chain: open, awarded, refunding (receipts and the sponsor's part are being paid back), paid (receipts are being closed), or gone
  const live = b.chain_state, ended = b.grace != null && now() >= b.expiry + b.grace, receipts = b.receipt_list || [], nReceipts = b.receipts ?? 0;
  const myReceipts = me ? receipts.filter((r) => r.contributor === me) : [], myTotal = myReceipts.reduce((n, r) => n + BigInt(r.amount), 0n);
  const refundable = live === "refunding" || live === "paid" || (live === "open" && ended);
  const chain = cur.chain, oc = chain?.onchain, filesBad = chain?.files && !chain.files.ok;
  const fundable = !ARCHIVE && live === "open" && b.expiry > now() && !b.superseded && !!marketOn(C.cluster) && !!chain?.ok && !filesBad;
  const acts = [];
  if (!ARCHIVE && b.state === "open" && b.expiry > now() && !b.superseded) acts.push(`<button class="go" id="actSubmit">Submit a proof</button>`);
  if (b.superseded && live) acts.push(`<p class="note">A bounty of an earlier market program: this site builds no transaction for it; the market's crank releases and refunds it.</p>`);
  else if (b.state === "awarded" && aw && now() >= aw) acts.push(`<button class="go" id="actRelease">Release the payout</button>`);
  if (!b.superseded && live === "open" && ended) acts.push(`<button class="go ghost" id="actRefund">${nReceipts ? "Refund the sponsor's part" : "Refund to the sponsor"}</button>`);
  if (!b.superseded && (live === "refunding" || live === "paid") && nReceipts === 0) acts.push(`<button class="go ghost" id="actRefund">Close the vault (rent to the sponsor)</button>`);
  if (!b.superseded && live === "open" && !ended && isSponsor && (b.submissions ?? 0) === 0 && nReceipts === 0) acts.push(`<button class="go ghost" id="actCancel">Cancel and take the escrow back</button>`);
  const contributedNow = BigInt(b.contributed || 0), minFund = BigInt((b.kind === "lean" ? C.min_lean : C.min_sol) || 0);
  const vaultCard = `
          <div class="reward"><span class="tag" style="color:var(--accent);font-size:12px">${b.state === "closed" ? (b.closed?.how === "released" ? "paid out" : "returned") : "in the vault"}</span><span class="big num">${fmt(b.reward, b.kind)}</span><small>${SYM[b.kind]}${b.kind === "sol" && b.state !== "closed" ? " · the winner gets 95%, 5% goes to the fee vault" : b.kind === "lean" ? " · no fee" : ""}</small></div>
          ${live && live !== "paid" ? `<div class="facts"><div><span>Sponsor's part</span><b class="num">${b.sponsor_part != null ? amount(b.sponsor_part, b.kind) : "–"}</b></div>
            <div><span>Contributed</span><b class="num">${amount(contributedNow, b.kind)} · ${nReceipts} contributor${nReceipts === 1 ? "" : "s"}</b></div></div>` : live === "paid" ? `<p class="note">Paid to the winner. ${nReceipts} receipt${nReceipts === 1 ? "" : "s"} still to be closed (each returns its rent to its contributor); then the vault's rent goes back to the sponsor.</p>` : ""}
          ${fundable ? `<div class="topup"><input id="fundAmt" inputmode="decimal" placeholder="Amount (${SYM[b.kind]}${minFund ? `, at least ${fmt(minFund, b.kind)}` : ""})" autocomplete="off"><button id="fundGo">Fund this vault</button></div>
            <p class="note">${fundTerms(b)}${realFunds() ? " <b>Real funds.</b>" : " Test funds (devnet)."}</p>` : ""}
          ${live === "open" && !fundable && !ended ? `<p class="note">${b.superseded ? "A bounty of an earlier market program: it is not funded any more." : "Submissions have closed: this vault takes no more contributions."}</p>` : ""}
          ${myReceipts.length ? `<div class="msg">${live === "paid" ? `Your contribution of ${amount(myTotal, b.kind)} was paid to the winner. Closing your receipt returns its rent.` : `You put in <b>${amount(myTotal, b.kind)}</b>. ${refundable ? "It can be taken back now." : `It can be taken back from ${date(b.refund_at)} on if no proof is awarded.`}`}
            ${refundable ? myReceipts.map((r) => `<button class="smallbtn" data-receipt="${esc(r.address)}">${live === "paid" ? "Close your receipt" : `Take back ${amount(r.amount, b.kind)}`}</button>`).join(" ") : ""}</div>` : ""}
          ${refundable && live !== "paid" && receipts.length > myReceipts.length ? `<p class="note">${receipts.length - myReceipts.length} other receipt${receipts.length - myReceipts.length === 1 ? "" : "s"} can be refunded by anyone; the market's crank sends them${b.kind === "lean" ? " into a $LEAN account the contributor already has (it makes none: a contributor without one takes its refund back here, from its own wallet)" : ""}.</p>` : ""}`;
  const subs = b.submission_list || [];
  const myPending = JSON.parse(store.get("lpm.pending", "[]")).filter((p) => p.bounty === b.address);
  const subRows = subs.map((s) => {
    const mine = me && (s.prover === me || s.payee === me), canReveal = !ARCHIVE && s.status === "committed" && s.reveal_by > now();
    return `<tr><td class="num">#${s.index}</td><td>${acctLink(s.payee)}${mine ? ' <span class="chip">you</span>' : ""}</td><td class="hide-s">${rel(s.time)}</td>
      <td>${pill(s.status)}${s.status === "committed" ? `<br><small class="note">reveal ${clock(s.reveal_by)}</small>` : ""}${s.waiting ? `<br><small class="note">${esc(s.waiting)}</small>` : ""}${s.verdict?.reason ? `<br><small class="note">${esc(s.verdict.reason)}</small>` : ""}</td>
      <td>${s.verdict ? `<button class="linkbtn" data-record="${s.verdict.hash}">record</button>${s.verdict.log_sha256 ? ` · <a href="${API}/api/logs/${s.verdict.log_sha256}" target="_blank" rel="noopener">log</a>` : ""}` : ""}
        ${canReveal && (mine || myPending.some((p) => p.index === s.index)) ? `<button class="smallbtn" data-reveal="${s.index}">Upload archive</button>` : ""}
        ${s.archive_sha256 && b.state === "closed" ? ` · <a href="${API}/api/archives/${s.archive_sha256}">archive</a>` : ""} ${txLink(s.sig)}</td></tr>`;
  }).join("");
  const events = [
    ...(b.events || []).map((e) => ({ t: e.time, html: { Post: "Posted", Submit: `Submission #${e.index} committed`, Award: `Awarded to #${e.index}`, Veto: "Award vetoed: open again", Release: `Paid out${e.paid ? `: ${amount(e.paid, b.kind)} to the winner${e.fee && e.fee !== "0" ? `, ${amount(e.fee, b.kind)} fee` : ""}` : ""}`,
      Refund: e.paid && e.paid !== "0" ? `Sponsor refunded: ${amount(e.paid, b.kind)}` : "Sponsor's refund / close", Contribute: `Funded with ${amount(e.amount ?? 0, b.kind)} by ${acctLink(e.contributor)}`,
      RefundContribution: e.amount && e.amount !== "0" ? `Contribution of ${amount(e.amount, b.kind)} refunded to ${acctLink(e.contributor)}` : `Receipt of ${acctLink(e.contributor)} closed` }[e.name] || e.name, sig: e.sig })),
    ...(b.topups || []).filter((e) => e.sig !== b.posted?.sig).map((e) => ({ t: e.time, html: `Plain transfer of ${amount(e.amount, b.kind)} from ${acctLink(e.from)} (no receipt: it counts as the sponsor's part)`, sig: e.sig })),
    ...(b.topups || []).filter((e) => e.sig === b.posted?.sig).map((e) => ({ t: e.time, html: `Funded with ${amount(e.amount, b.kind)}`, sig: e.sig })),
    ...(b.verdicts || []).map((r) => ({ t: JSON.parse(r.record).finished || r.at, html: `Checker: #${r.index} ${pill(r.result)}`, rec: r.hash })),
  ].sort((x, y) => (y.t ?? 0) - (x.t ?? 0));
  const cmd = `curl -fo statement.tar.gz ${API || location.origin}/api/statements/${b.statement_hash}/package\nchecker/local-check.sh statement.tar.gz solution.tar.gz`;
  $("bounty").innerHTML = `
    <a class="back" href="/bounties">← All bounties</a>
    ${marketNote()}
    ${chain && (!chain.ok || filesBad) ? `<div class="msg bad"><b>This page does not match the chain. Do not fund it.</b> ${[...chain.problems, ...(chain.files?.problems || [])].map(esc).join("; ")}. The page read the bounty's account itself; what the backend shows for it differs, so nothing can be sent from here.</div>` : ""}
    <div class="bhead"><h1>${esc(meta?.title || titleOf(b))}</h1>
      ${b.superseded || !b.chain_state ? "" : by(!!meta?.title, "The title is the statement package's own (its bounty.json, which the statement hash on chain covers).", "The title is as the backend gives it: this page could not check it against the statement on chain. Read the statement's files below.")}
      ${b.superseded || !b.chain_state || !pfRaw ? "" : by(signed, "Kind, flags, sanity results and the kernel's print are from the checker's preflight record: this page checked its signature against the checker key of the config on chain, and that it is about this statement hash.", "Kind, flags, sanity results and the kernel's print are as the backend gives them: this page could not check the checker's signature on them.")}
      <div class="row">${pill(state)}${kindChip(subject)}<span class="chip ${b.kind}">${SYM[b.kind]}</span>${b.canonical ? `<span class="chip" title="The one vault of this statement under the market's config: its address follows from the statement, so funding gathers here">canonical vault</span>` : ""}${b.superseded ? `<span class="chip">superseded program</span>` : ""}${st?.meta?.campaign ? `<span class="chip">${esc(st.meta.campaign)}</span>` : ""}</div>
      ${band}</div>
    <div class="bgrid">
      <div style="display:grid;gap:26px;min-width:0">
        <div class="card panel"><h3><span class="tag">statement</span>As the kernel sees it</h3>
          <div class="ftabs" id="ftabs">${tabs.map(([k, l], i) => `<button data-f="${esc(k)}" aria-pressed="${i === 0}">${esc(l)}</button>`).join("")}</div>
          <div id="fbody"></div>
          ${pf ? `${pf.result === "refused" ? `<div class="msg bad">The preflight refused this statement: ${esc(pf.reason)}</div>` : ""}
            <h3 style="margin-top:6px"><span class="tag">preflight</span>Flags</h3>${flagList(pf.flags)}
            <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="note">Sanity theorems:</span>${["satisfiable", "discriminates"].map((k) => `<span class="chip" style="${pf.sanity?.[k] ? "background:color-mix(in srgb,var(--ok) 16%,var(--paper));color:var(--ok-ink)" : ""}">${k} ${pf.sanity?.[k] ? "✓" : "–"}</span>`).join("")}
            <button class="linkbtn note" data-record="${b.preflight?.hash || st?.preflight?.hash}">the signed preflight record</button></div>`
            : `<div class="msg warn">${st ? (st.waiting ? `Not preflighted yet: ${esc(st.waiting)}.` : "Waiting for the checker's preflight.") : "This statement's package was not uploaded to this backend: only its hash is known."}</div>`}
        </div>
        <div class="card panel"><h3><span class="tag">proofs</span>Submissions</h3>
          ${subs.length ? `<table class="t"><thead><tr><th>#</th><th>payee</th><th class="hide-s">committed</th><th>status</th><th></th></tr></thead><tbody>${subRows}</tbody></table>` : `<p class="note">No submission yet.</p>`}
          <p class="note">The lowest index that passes wins, once every lower index is resolved (rejected, lapsed, or refused by a signed record). A commitment not revealed within ${span(b.reveal_window || C.reveal_window || 0)} lapses.${C.checking === "allow-list" ? " During the devnet beta the checker builds proofs from invited wallets only; a proof from any other wallet is stored and waits, and the indices after it wait with it." : ""}</p>
        </div>
        <div class="card panel"><h3><span class="tag">history</span>Timeline</h3>
          <ul class="tline">${events.map((e) => `<li><time>${e.t ? date(e.t) : "–"}</time><span>${e.html} ${e.sig ? txLink(e.sig) : ""}${e.rec ? `<button class="linkbtn note" data-record="${e.rec}">record</button>` : ""}</span></li>`).join("")}</ul>
        </div>
        <div class="card panel"><h3><span class="tag">locally</span>Run the check yourself</h3>
          <p class="note">The same pipeline the checker runs (build in the environment's sandbox, both kernels, the comparison), without signing, so you know the verdict before you commit.</p>
          <div class="cmd"><pre id="localCmd">${esc(cmd)}</pre><button class="copy" data-copy="localCmd">copy</button></div>
        </div>
      </div>
      <aside class="side">
        <div class="card panel">
          ${vaultCard}
          <div class="clocks">${clocks}</div>
          ${acts.length ? `<div class="acts">${acts.join("")}</div>` : ""}
          ${b.state === "awarded" ? `<div class="msg">The checker signed a verdict for submission #${b.award_index}: awarded to ${acctLink(b.winner)}. During the veto window (${span(b.delay || 0)}) the market's admin can send the award back; after it anyone can release the payout.</div>` : ""}
        </div>
        <div class="card panel"><h3><span class="tag">pinned</span>On chain</h3><div class="facts">
          <div><span>Bounty</span><b>${acctLink(b.address)}</b></div>
          <div><span>${b.canonical ? "Posted by" : "Sponsor"}</span><b>${acctLink(b.sponsor)}${isSponsor ? ' <span class="chip">you</span>' : ""}</b></div>
          ${b.superseded ? `<div><span>Market program</span><b>${acctLink(b.market)} (superseded)</b></div>` : ""}
          <div><span>Program</span><b>${b.program_id ? acctLink(b.program_id) : "none named"}</b></div>
          ${b.program_id ? `<div><span>In the directory</span><b><a href="/p/${esc(b.program_id)}/${esc(C.cluster)}">what is proven about it →</a></b></div>` : ""}
          ${b.program_id ? `<div><span>Verified build</span><b id="osec">${C.cluster === "mainnet-beta" ? "checking…" : "mainnet only"}</b></div>` : ""}
          ${oc ? `<div><span>Program id</span><b><code class="wrap">${oc.programId ? esc(oc.programId) : "none"}</code></b></div>
          <div><span>Build hash</span><b><code class="wrap">${oc.buildHash ? esc(oc.buildHash) : "none"}</code></b></div>
          <div><span>Statement hash</span><b><code class="wrap">${esc(oc.statementHash)}</code></b></div>
          <div><span>Environment hash</span><b><code class="wrap">${esc(oc.envHash)}</code> (${esc(envName(oc.envHash))})</b></div>
          <div><span>Read</span><b>from the bounty's account, by this page, through ${esc(chain.via || "a node")}: not from this site's backend${chain.canonical ? "; the address is the one these four fields derive (canonical)" : ""}${chain.files?.ok ? "; the files shown hash to this statement hash" : ""}</b></div>`
            : `<div><span>Build hash</span><b><code>${shortHash(b.build_hash)}</code></b></div>
          <div><span>Statement</span><b><code>${shortHash(b.statement_hash)}</code></b></div>
          <div><span>Environment</span><b><code>${esc(envName(b.env_hash))}</code></b></div>
          ${b.chain_state && !b.superseded ? `<div><span>Read</span><b>from the backend only: this page could not check the account on chain</b></div>` : ""}`}
          <div><span>Grace / veto window</span><b>${b.grace != null ? `${span(b.grace)} / ${span(b.delay)}` : "–"}</b></div>
          <div><span>Payout</span><b>by the checker's signed verdict</b></div>
          ${b.posted ? `<div><span>Posted</span><b>${date(b.posted.time)} ${txLink(b.posted.sig)}</b></div>` : ""}
        </div></div>
      </aside>
    </div>`;
  const fileBody = (k) => {
    if (k === "kernel") return pf?.kernel_print ? `<pre class="src kernel">${esc(pf.kernel_print)}</pre><p class="note">${signed ? "From the checker's signed preflight record (signature checked by this page)." : "<b>Not checked by this page</b>: as the backend gives it."} Printed by nanoda from the statement's own export: what the kernel checks a proof against. The sources are in the other tabs.</p>` : `<pre class="src">${st ? "The kernel's print arrives with the preflight." : "–"}</pre>`;
    const f = files.find((x) => x.path === k);
    if (k === "program.so") return `<div class="facts"><div><span>program.so</span><b>${(f.size / 1024).toFixed(1)} KiB</b></div><div><span>sha256</span><b><code>${esc(f.sha256)}</code></b></div></div><p class="note">The statement generates <code>Bounty/Built.lean</code> from these bytes (the kit's <code>spec-gen.mjs</code>).</p>`;
    return `<pre class="src">${esc(f?.text ?? "")}</pre>`;
  };
  $("fbody").innerHTML = fileBody("kernel");
  $("ftabs").onclick = (e) => { const t = e.target.closest("button"); if (!t) return; for (const x of $("ftabs").children) x.setAttribute("aria-pressed", String(x === t)); $("fbody").innerHTML = fileBody(t.dataset.f); };
  if (b.program_id && C.cluster === "mainnet-beta") verifiedBuild(b.program_id).then((v) => { if ($("osec")) $("osec").innerHTML = v ? '<span class="good">verified (OtterSec)</span>' : v === false ? "not verified" : "unknown"; });
  $("actSubmit") && ($("actSubmit").onclick = () => openSubmit(b));
  $("actRelease") && ($("actRelease").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "release")));
  $("actRefund") && ($("actRefund").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "refund")));
  $("actCancel") && ($("actCancel").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "cancel")));
  $("fundGo") && ($("fundGo").onclick = (e) => runButton(e.target, () => fundVault(b)));
  for (const x of document.querySelectorAll("[data-receipt]")) x.onclick = (e) => runButton(e.target, () => refundReceipt(b, x.dataset.receipt));
  if ($("fundAmt") && new URLSearchParams(location.search).has("fund")) $("fundAmt").focus();
  for (const x of document.querySelectorAll("[data-reveal]")) x.onclick = () => openSubmit(b, Number(x.dataset.reveal));
}

/** Release, the sponsor's Refund (or the close), or the sponsor's cancel: built from the bounty's account as this page
 * reads it from the chain now, with the pinned market, config and mint (verify.js): nothing of it is the backend's. */
async function releaseOrRefund(b, what) {
  if (!user) return askWallet();
  const me = user.toBase58();
  let built;
  try {
    built = what === "release" ? await V.releaseTx({ read: chainRead, pin: PIN, address: b.address, me })
      : await V.refundTx({ read: chainRead, pin: PIN, address: b.address, me, cancel: what === "cancel" });
  } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  // a payout below the rent of an empty account, into an account that holds nothing: the network refuses it unless
  // the account is topped up in the same transaction; the crank does not do that for small payouts, the sender does
  if (built.topUp > 0n && !confirm(`This payout is below the rent of an empty account (${fmt(M.rent(0), "sol", 6)} SOL), and the account it goes to holds nothing: the network refuses it alone.\n\nYour wallet adds ${fmt(built.topUp, "sol", 6)} SOL to it in the same transaction, which then goes through. The crank does not do this for small payouts.\n\nSend the Release with the top-up?`)) return;
  await send(what === "release" ? "Release" : what === "cancel" ? "Cancel" : "Refund", built.ixs);
  await refreshView(true);
}
/** Contribute: the amount into the vault, with a receipt for the connected wallet (made now, or the one it has). */
async function fundVault(b) {
  const amt = parseUnits($("fundAmt").value, b.kind);
  if (!amt) { toast("Enter an amount", "", "bad"); return; }
  if (!user) return askWallet();
  // what a contributor funds must be readable: the statement (Bounty.lean) shown, and every file shown hashing in
  if (cur?.b.address === b.address && !cur.chain?.files?.ok) { toast("Not sent", `The statement's files shown here are not the statement on chain, or Bounty.lean is not shown${cur.chain?.files?.problems?.length ? `: ${cur.chain.files.problems.join("; ")}` : ""}. Nothing is funded that cannot be read.`, "bad"); return; }
  const me = user.toBase58();
  // the wallet's earlier receipt, as the backend lists it: the builder checks it on chain before it is used
  let mine = null;
  try { mine = ((await getJson(`/api/bounties/${b.address}`)).receipt_list || []).find((r) => r.contributor === me) ?? null; } catch {}
  const receipt = mine ? null : Keypair.generate();
  // the instruction is built from the bounty's account as this page reads it from the chain now, with the pinned
  // market: if it is not what the page showed (its statement, its sponsor, its terms, canonical or not), nothing is sent
  let built;
  try {
    built = await V.fundTx({ read: chainRead, pin: PIN, address: b.address, claim: claimOf(b, !!b.canonical), contributor: me,
      receipt: receipt?.publicKey.toBase58() ?? null, existing: mine?.address ?? null, amount: amt });
  } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  await send("Fund", built.ixs, receipt ? [receipt] : []);
  $("fundAmt").value = "";
  await sleep(1500);
  await refreshView(true);
}
/** RefundContribution of one receipt (anyone may send it; it pays the receipt's contributor). */
async function refundReceipt(b, address) {
  if (!user) return askWallet();
  let built;
  try { built = await V.receiptTx({ read: chainRead, pin: PIN, address: b.address, receipt: address, me: user.toBase58() }); } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  await send(built.paid ? "Close receipt" : "Refund", built.ixs);
  await sleep(1500);
  await refreshView(true);
}

// ------------------------------------------------------------------ submit: commit, then reveal

const sub = { b: null, index: null, file: null, step: 0 };
function subStep(n) { sub.step = n; [...$("subSteps").children].forEach((li, i) => { li.className = i < n ? "done" : i === n ? "now" : ""; }); }
function openSubmit(b, index = null) {
  if (ARCHIVE) return;
  Object.assign(sub, { b, index, file: null });
  $("subTitle").textContent = index == null ? "Submit a proof" : `Upload the archive of #${index}`;
  $("arcInfo").innerHTML = ""; $("subInfo").innerHTML = ""; $("arcFile").value = "";
  $("payeeField").hidden = index != null;
  $("payee").value = user ? user.toBase58() : ""; // ($LEAN: the wallet whose $LEAN accounts the payout may go to)
  if (user && invited === false) $("subInfo").innerHTML = `<div class="msg warn">This wallet is not invited to the devnet beta's checker: your proof will be committed and stored, then it waits (${esc(WAITING())}).</div>`;
  subStep(0);
  renderSubmit();
  $("submitDialog").showModal();
}
function renderSubmit() {
  const go = $("subGo");
  if (!sub.file) { go.disabled = true; go.textContent = "Choose an archive"; return; }
  if (!user) { go.disabled = false; go.textContent = "Connect a wallet"; return; }
  go.disabled = false;
  go.textContent = sub.index == null ? "Commit on chain, then upload" : "Upload";
}
dropZone($("arcDrop"), $("arcFile"), async (file) => {
  try {
    const f = await readFile(file, LIMITS.archive);
    const files = checkArchive(f.entries);
    sub.file = f;
    $("arcInfo").innerHTML = `<div class="msg ok">${files.length} file${files.length > 1 ? "s" : ""}, ${(f.bytes.length / 1024).toFixed(1)} KiB · sha256 <code>${shortHash(f.sha256)}</code></div>
      <div class="filelist">${files.map((x) => `<div><span>${esc(x.path)}</span><span>${x.size} B</span></div>`).join("")}</div>`;
    subStep(1);
  } catch (e) { sub.file = null; $("arcInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
  renderSubmit();
});
$("subGo").onclick = () => runButton($("subGo"), async () => {
  if (ARCHIVE) return;
  if (!user) return askWallet();
  const b = sub.b, f = sub.file;
  let index = sub.index;
  if (index == null) {
    const payee = $("payee").value.trim();
    if (!M.isKey(payee)) return toast("The payee is not an address", "", "bad");
    // built from the bounty as this page reads it from the chain now (verify.js): the pinned market, and a payee the
    // program will take (a $LEAN bounty's is a wallet, read from the chain: not a token account, not a program's)
    let built;
    try { built = await V.submitTx({ read: chainRead, pin: PIN, address: b.address, claim: claimOf(b), prover: user.toBase58(), payee, archiveSha256: f.sha256 }); } catch (e) { return toast("Not committed", e.message, "bad"); }
    subStep(2);
    const sig = await send("Commit", built.ixs);
    // the index: what the program logged (sol_log_64), read back from the transaction
    for (let i = 0; i < 10 && index == null; i++) {
      const tx = await rawRpc("getTransaction", [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]).catch(() => null);
      index = tx ? M.submitIndices(tx.meta?.logMessages)[0] ?? null : null;
      if (index == null) await sleep(1500);
    }
    if (index == null) return void ($("subInfo").innerHTML = `<div class="msg bad">Committed (${txLink(sig)}), but the index could not be read yet. Open the bounty again and use “Upload archive”.</div>`);
    const pend = JSON.parse(store.get("lpm.pending", "[]")).filter((p) => p.t > now() - 86400);
    pend.push({ bounty: b.address, index, sha256: f.sha256, t: now() });
    store.set("lpm.pending", JSON.stringify(pend));
    sub.index = index;
  } else {
    const s = (b.submission_list || []).find((x) => x.index === index);
    if (s && (M.hex(M.commitment(b.address, s.payee, f.sha256))) !== s.commitment) return void ($("subInfo").innerHTML = `<div class="msg bad">This is not the archive committed as #${index} (or it was committed with another payee).</div>`);
  }
  subStep(3);
  $("subInfo").innerHTML = `<div class="msg"><span class="spin"></span>Uploading #${index}…</div>`;
  for (let i = 0; ; i++) {
    try {
      const r = await postGzip(`/api/submissions/${b.address}/${index}/archive`, f.bytes);
      subStep(4);
      $("subInfo").innerHTML = r.waiting ? `<div class="msg warn">Revealed as #${index} at ${date(r.receipt.uploaded)} and stored: ${esc(r.waiting)}.</div>`
        : `<div class="msg ok">Revealed as #${index} at ${date(r.receipt.uploaded)}. The checker builds it next; its verdict appears on the bounty page.</div>`;
      $("subGo").hidden = true;
      setTimeout(() => { $("subGo").hidden = false; }, 4000);
      break;
    } catch (e) {
      if (i >= 4 || !/index yet|busy|try again/i.test(e.message)) { $("subInfo").innerHTML = `<div class="msg bad">Upload failed: ${esc(e.message)}. Committed as #${index}: upload again before the reveal window closes.</div>`; sub.index = index; renderSubmit(); throw e; }
      await sleep(2500);
    }
  }
  await refreshView(true);
});

// ------------------------------------------------------------------ post

const post = { file: null, pkg: null, statement: null, pf: null, waiting: null, signed: false, token: "sol", polling: 0, canonical: null, exists: null };
/** Is the bounty posted as its statement's canonical vault? The poster's choice, else yes for a standard-slot statement. */
const postCanonical = () => post.canonical ?? !!post.pf?.standard;
/** The canonical vault's address for the chosen package and token, and whether an account is there already. */
function canonicalOfPost() {
  const env = C.environments.find((e) => e.name === post.pkg?.meta.env);
  if (!post.pkg || !env?.env_hash || !PIN.market) return null;
  return M.canonicalBounty({ market: PIN.market, config: PIN.config, kind: post.token === "lean" ? M.LEAN : M.SOL, programId: post.pkg.meta.program, buildHash: post.pkg.buildHash, statementHash: post.pkg.statementHash, envHash: env.env_hash });
}
async function lookCanonical() {
  const c = canonicalOfPost();
  if (!c || post.exists?.address === c.address) return;
  post.exists = { address: c.address, there: null };
  try { const i = await connection.getAccountInfo(new PublicKey(c.address)); if (post.exists?.address === c.address) { post.exists.there = !!i && i.owner.toBase58() === PIN.market && !i.data.every((x) => x === 0); renderPost(); } } catch {}
}
function postStep(n) { [...$("postSteps").children].forEach((li, i) => { li.className = i < n ? "done" : i === n ? "now" : ""; }); }
dropZone($("pkgDrop"), $("pkgFile"), async (file) => {
  if (ARCHIVE) return;
  Object.assign(post, { file: null, pkg: null, statement: null, pf: null, waiting: null, signed: false });
  $("pfInfo").innerHTML = ""; $("terms").hidden = true;
  try {
    const f = await readFile(file, LIMITS.package);
    const pkg = await checkPackage(f.entries);
    if (pkg.meta.cluster !== C.cluster) throw new Error(`bounty.json names ${pkg.meta.cluster}; this market runs on ${C.cluster}`);
    if (!C.environments.some((e) => e.name === pkg.meta.env)) throw new Error(`bounty.json: unknown environment "${pkg.meta.env}"`);
    Object.assign(post, { file: f, pkg });
    $("pkgInfo").innerHTML = `<div class="msg ok">${pkg.files.length} files · statement <code>${shortHash(pkg.statementHash)}</code> · ${pkg.buildHash ? "pins <b>program.so</b>: a bytecode statement" : "no program.so: a model-level statement"}</div>
      <div class="filelist">${pkg.files.map((x) => `<div><span>${esc(x.path)}</span><span>${x.data.length} B</span></div>`).join("")}</div>`;
    postStep(1);
    await uploadPackage();
  } catch (e) { $("pkgInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
  renderPost();
});
/** Uploads the chosen package, signed by the connected wallet when it can sign a message (that signature is what
 * ties the package to a wallet for the checker's allow-list), then follows its preflight. */
async function uploadPackage() {
  const f = post.file;
  $("pfInfo").innerHTML = `<div class="msg"><span class="spin"></span>${user && wallet?.features["solana:signMessage"] ? "Sign the upload in your wallet (a message, not a transaction)…" : "Uploading the package…"}</div>`;
  const headers = await uploadSignature(post.pkg.statementHash);
  const r = await postGzip("/api/statements", f.bytes, headers || {});
  post.statement = r.statement_hash; post.signed = !!headers; post.waiting = r.waiting || null;
  pollPreflight(++post.polling);
}
async function pollPreflight(n) {
  while (n === post.polling && post.statement) {
    try {
      const s = await getJson(`/api/statements/${post.statement}`);
      if (s.preflight) { post.pf = { ...JSON.parse(s.preflight.record), hash: s.preflight.hash, subject: s.subject }; post.waiting = null; break; }
      post.waiting = s.waiting || null;
      if (s.waiting) {
        $("pfInfo").innerHTML = `<div class="msg warn"><b>Stored, not preflighted:</b> ${esc(s.waiting)}. ${post.signed ? "Your wallet signed this upload, and it is not on the checker's list yet." : "The checker preflights a package only when an invited wallet has signed its upload."}
          You can still post the bounty: its statement will show as waiting, and proofs for it wait too.${!post.signed && user && wallet?.features["solana:signMessage"] ? ' <button class="smallbtn" id="pkgSign" type="button">Sign the upload</button>' : ""}</div>`;
        if ($("pkgSign")) $("pkgSign").onclick = () => uploadPackage().catch((e) => { $("pfInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; });
        $("terms").hidden = false;
        renderPost();
      } else $("pfInfo").innerHTML = `<div class="msg"><span class="spin"></span>Waiting for the checker's preflight (${esc(s.job_state || "queued")}). It builds the statement, has both kernels check it, and probes it for 120 s each way: usually a few minutes.</div>`;
    } catch (e) { $("pfInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
    await sleep(post.waiting ? 15000 : 4000);
  }
  renderPost();
}
function postBlock() {
  const pf = post.pf;
  if (!pf) return post.waiting ? null : "the preflight"; // a waiting statement can be posted without a preflight
  if (pf.result === "refused") return "refused";
  if (pf.subject === "bytecode" && pf.chain_match === "differs") return "chain";
  return null;
}
function renderPost() {
  const pf = post.pf, go = $("postGo");
  if (pf) {
    postStep(2);
    $("pfInfo").innerHTML = `<div class="msg ${pf.result === "refused" ? "bad" : "ok"}">${pf.result === "refused" ? `Refused: ${esc(pf.reason)}` : "Both kernels accept the statement."} ${kindChip(pf.subject)}</div>
      ${pf.kernel_print ? `<pre class="src kernel" style="max-height:200px">${esc(pf.kernel_print)}</pre>` : ""}${flagList(pf.flags)}
      ${pf.subject === "bytecode" && pf.chain_match === "differs" ? `<div class="msg bad">The program on chain is not the pinned build: a bytecode bounty needs a match to post.</div>` : ""}`;
    $("terms").hidden = !!postBlock();
  }
  if (!post.pkg) { go.disabled = true; go.textContent = "Choose a package"; return; }
  if (postBlock()) { go.disabled = true; go.textContent = postBlock() === "the preflight" ? "Waiting for the preflight" : "This statement cannot be posted"; return; }
  postStep(3);
  const amt = parseUnits($("tAmount").value, post.token), exp = Math.floor(new Date($("tExpiry").value).getTime() / 1000);
  const rent = M.BOUNTY_RENT + (post.token === "lean" ? 2_074_080 : 0), canon = postCanonical(), c = canon ? canonicalOfPost() : null;
  for (const x of $("tVault").children) x.setAttribute("aria-pressed", String((x.dataset.v === "canonical") === canon));
  $("tExpiryField").hidden = canon;
  if (canon) lookCanonical();
  const there = canon && post.exists?.address === c?.address ? post.exists.there : null;
  $("tFacts").innerHTML = `${canon ? `<div><span>Canonical vault</span><b>${c ? `<code title="${esc(c.address)}">${short(c.address)}</code>` : "–"}${there ? ` · <a href="/bounties/${esc(c.address)}?fund">already open: fund it →</a>` : ""}</b></div>
      <div><span>Expiry</span><b>${span(C.term || 0)} after posting (the market's term; not yours to choose)</b></div>` : ""}
    <div><span>Rent (bounty${post.token === "lean" ? " and vault" : ""})</span><b>${fmt(rent, "sol", 6)} SOL, returned to you when the bounty is closed</b></div>
    <div><span>Grace after expiry</span><b>${span(C.grace || 0)}</b></div><div><span>Veto window</span><b>${span(C.delay || 0)}</b></div>
    ${amt != null && BigInt(C.listing_min?.[post.token] || 0) > amt ? `<div><span class="warn">Below the listing minimum</span><b>${amount(C.listing_min[post.token], post.token)}</b></div>` : ""}`;
  $("tVaultNote").innerHTML = (canon ? `The one vault of this statement: its address follows from the statement, so everyone funding this statement funds the same vault. Whoever posts it has no say over its terms and can cancel only while nobody else has funded it or submitted.`
    : `A bounty account of your own, with the expiry you choose. Others can still fund it; the statement's canonical vault, if someone opens it, is a different one.`)
    + ` Anyone can add to an open bounty. Nothing can be withdrawn before it ends; a payout is decided by the checker's signed verdict and can be sent back by the market's admin during the veto window (${span(C.delay || 0)}).${realFunds() ? " <b>Real funds.</b>" : ""}`;
  const bad = !marketOn(C.cluster) ? `The market is not deployed on ${clusterName(C.cluster)}` : !user ? "Connect a wallet" : there ? "This statement's vault is already open" : !amt ? "Enter your stake" : canon ? null : !(exp > now() + 60) ? "Choose an expiry in the future" : exp > now() + M.TWO_YEARS ? "At most two years ahead" : null;
  go.disabled = !!bad && (!!user || !marketOn(C.cluster)); go.textContent = bad || `${canon ? "Open the vault" : "Post"} with ${amount(amt, post.token)}`;
  if (!user && marketOn(C.cluster)) go.disabled = false;
}
$("tToken").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; post.token = b.dataset.v; for (const x of $("tToken").children) x.setAttribute("aria-pressed", String(x === b)); renderPost(); };
$("tAmount").oninput = renderPost; $("tExpiry").oninput = renderPost;
$("tVault").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; post.canonical = b.dataset.v === "canonical"; renderPost(); };
$("postGo").onclick = () => runButton($("postGo"), async () => {
  if (ARCHIVE) return;
  if (!user) return askWallet();
  const amt = parseUnits($("tAmount").value, post.token), expiry = Math.floor(new Date($("tExpiry").value).getTime() / 1000);
  const env = C.environments.find((e) => e.name === post.pkg.meta.env);
  if (!env?.env_hash) { toast("The environment's digest is not published yet", "", "bad"); return; }
  const lean = post.token === "lean", me = user.toBase58(), canon = postCanonical();
  // built against the pinned market, config and mint, from this page's own read of the chain (verify.js): the
  // statement is the package chosen here, hashed in this browser; the canonical address is derived here
  const bounty = canon ? null : Keypair.generate();
  let built;
  try {
    built = await V.postTx({ read: chainRead, pin: PIN, sponsor: me, kind: lean ? M.LEAN : M.SOL, canonical: canon, bounty: bounty?.publicKey.toBase58() ?? null, expiry, stake: amt,
      statement: { programId: post.pkg.meta.program, buildHash: post.pkg.buildHash, statementHash: post.pkg.statementHash, envHash: env.env_hash } });
  } catch (e) {
    toast("Not sent", e.message, "bad");
    if (canon && /open already/.test(e.message)) go(`/bounties/${canonicalOfPost().address}?fund`);
    return;
  }
  const address = built.bounty;
  await send(canon ? "Open the vault" : "Post", built.ixs, bounty ? [bounty] : []);
  go(`/bounties/${address}`);
});

// ------------------------------------------------------------------ mine, checker, treasury

// Secondary views use the same enrolled market as the submission panel.
// The market default delay can differ from the terms of the individual vault.
async function mainnetConfig() {
  const c = await getJson("/api/config", release.api);
  const enrollment = c.instant;
  if (c.cluster !== release.cluster || c.market_program !== release.market ||
      c.config !== release.config || c.checker !== release.checker ||
      enrollment?.bounty !== release.bounty || enrollment.post_signature !== release.post ||
      enrollment.env_hash !== release.envHash) throw Error("Could not confirm the mainnet market.");
  return c;
}
async function mainnetBounties(query = "") {
  const { bounties } = await getJson("/api/bounties" + query, release.api);
  return bounties.filter(b => b.address === release.bounty
    ? b.market === release.market && b.env_hash === release.envHash
    : !!publicRelease(release,b));
}
async function renderMine() {
  if (!user) { $("mine").innerHTML = `<div class="empty-state">Connect a wallet to see your bounties and proofs. <button class="smallbtn" id="mineConnect">Connect</button></div>`; $("mineConnect").onclick = askWallet; return; }
  const wallet = user.toBase58(), query = "?wallet=" + wallet;
  const list = release ? await mainnetBounties(query) : (await getJson("/api/bounties" + query)).bounties;
  if (user?.toBase58() !== wallet) return;
  for (const b of list) b.canonical = false; // (said only on the bounty's own page, after the page's check)
  const posted = list.filter((b) => b.mine.sponsor), claims = list.flatMap((b) => b.mine.claims.map((s) => ({ b, s })));
  const funded = list.flatMap((b) => (b.mine.receipts || []).map((r) => ({ b, r })));
  const fundedHtml = `<div class="sec" style="margin-top:0"><h2>Vaults you funded</h2><div class="card panel">${funded.length ? `<table class="t"><thead><tr><th>bounty</th><th>you put in</th><th>state</th><th></th></tr></thead><tbody>${funded.map(({ b, r }) => {
    const can = b.chain_state === "refunding" || b.chain_state === "paid" || (b.chain_state === "open" && b.refund_at != null && now() >= b.refund_at);
    return `<tr><td><a href="/bounties/${b.address}">${esc(titleOf(b))}</a></td><td class="num">${amount(r.amount, b.kind)}</td><td>${pill(b.chain_state || b.state)}</td>
      <td>${can ? `<a class="smallbtn" style="text-decoration:none" href="/bounties/${b.address}">${b.chain_state === "paid" ? "Close receipt" : "Take back"}</a>` : b.refund_at ? `<small class="note">refundable ${clock(b.refund_at)} if unawarded</small>` : ""}</td></tr>`; }).join("")}</tbody></table>`
    : `<p class="note">No open receipt for this wallet. When you fund a vault, what you put in is listed here until it is paid out or refunded.</p>`}</div></div>`;
  $("mine").innerHTML = `${marketNote()}${fundedHtml}<div class="sec"><h2>Bounties you posted</h2><div class="blist">${posted.length ? headRow + posted.map(rowHtml).join("") : `<div class="empty-state">None yet. ${ARCHIVE ? "" : '<a href="/bounties/post" style="color:var(--accent)">Post one</a>.'}</div>`}</div></div>
    <div class="sec"><h2>Your proofs</h2><div class="card panel">${claims.length ? `<table class="t"><thead><tr><th>bounty</th><th>#</th><th class="hide-s">committed</th><th>status</th><th></th></tr></thead><tbody>${claims.map(({ b, s }) => `<tr>
      <td><a href="/bounties/${b.address}">${esc(titleOf(b))}</a></td><td class="num">#${s.index}</td><td class="hide-s">${rel(s.time)}</td><td>${pill(s.status)}${s.status === "committed" ? `<br><small class="note">reveal ${clock(s.reveal_by)}</small>` : ""}</td>
      <td>${s.status === "committed" && s.reveal_by > now() ? `<a class="smallbtn" style="text-decoration:none" href="/bounties/${b.address}">Upload</a>` : s.status === "awarded" || s.status === "paid" ? amount(b.reward, b.kind) : ""}</td></tr>`).join("")}</tbody></table>` : `<p class="note">You have not committed a proof from this wallet.</p>`}</div></div>`;
}

async function renderChecker() {
  const api = release ? release.api : API;
  const config = release ? await mainnetConfig() : C;
  const [recs, list] = await Promise.all([getJson("/api/verdicts?limit=200", api), release ? mainnetBounties() : loadBounties()]);
  const e0 = config.environments || [];
  const terms = release ? list.find(b => b.address === release.bounty) || list[0] : config;
  $("ckFacts").innerHTML = `<div><span>Checker key</span><b>${acctOn(config.cluster, config.checker)}</b></div><div><span>Code</span><b><code>${esc(config.checker_commit || "–")}</code></b></div>
    ${!release && config.checking === "allow-list" ? `<div><span>Checking</span><b>by invitation<br><small class="note">Devnet beta: uploads from other wallets are stored and wait${user ? `; this wallet is ${invited ? "invited" : invited === false ? "not invited" : "…"}` : ""}.</small></b></div>` : ""}
    <div><span>Reveal window</span><b>${span(config.reveal_window || 0)}</b></div><div><span>Grace / payout delay</span><b>${terms?.grace != null ? `${span(terms.grace)} / ${terms.delay === 0 ? "None" : span(terms.delay)}` : "–"}</b></div>
    <div><span>Records</span><b>${config.records ?? "–"}</b></div>${e0.map((e) => `<div><span>Environment</span><b><code>${esc(e.name)}</code><br><small class="note"><code>${shortHash(e.env_hash)}</code></small></b></div>`).join("")}`;
  if (!release) $("watchCmd").textContent = `node scripts/watch.mjs --rpc <your RPC URL> --api ${api || location.origin} --market ${config.market_program} --config ${config.config}${cfg.watchFrom ? ` --from ${cfg.watchFrom}` : ""} --once`;
  const title = (a) => { const b = list.find((x) => x.address === a); return b ? titleOf(b) : short(a); };
  const stTitle = (h) => list.find((x) => x.statement_hash === h)?.statement?.title || `statement ${shortHash(h)}`;
  $("ckLog").innerHTML = recs.records.length ? `<table class="t"><thead><tr><th>when</th><th>kind</th><th>about</th><th>result</th><th></th></tr></thead><tbody>${recs.records.slice().reverse().map((r) => {
    const p = JSON.parse(r.record);
    return `<tr><td class="num">${date(p.finished || r.at)}</td><td><span class="chip">${esc(r.kind)}</span></td>
      <td>${r.kind === "check" ? `<a href="/bounties/${esc(r.bounty)}">${esc(title(r.bounty))}</a> #${r.index}` : esc(stTitle(r.statement_hash))}</td>
      <td>${r.kind === "preflight" ? (p.result === "ok" ? '<span class="pill accepted">ok</span>' : pill("refused")) : pill(r.result)}</td>
      <td><button class="linkbtn" data-record="${r.hash}"><code>${r.hash.slice(0, 10)}</code></button>${r.log_sha256 ? ` · <a href="${api}/api/logs/${r.log_sha256}" target="_blank" rel="noopener">log</a>` : ""}</td></tr>`; }).join("")}</tbody></table>` : `<p class="note">No records yet.</p>`;
}

async function renderTreasury() {
  if (release) {
    const { fee_vault } = await mainnetConfig();
    if (!M.isKey(fee_vault)) throw Error("The mainnet fee vault is unavailable.");
    $("trList").innerHTML = `<p>The mainnet vault collects 5% of each paid SOL bounty. <a href="${explorerOn(release.cluster, "account", fee_vault)}" target="_blank" rel="noopener">View the fee vault on Solscan ↗</a></p>`;
    return;
  }
  const t = await getJson("/api/treasury");
  $("trFees").textContent = t.fees != null ? `${fmt(t.fees, "sol")} SOL` : "–";
  $("trLean").textContent = t.treasury ? fmt(t.treasury.lean, "lean", 0) : "–";
  $("trBuys").textContent = t.buybacks.length;
  $("trList").innerHTML = `<h3><span class="tag">buybacks</span>Fee SOL into $LEAN</h3>${t.buybacks.length ? `<table class="t"><thead><tr><th>when</th><th>SOL in</th><th class="hide-s">min out</th><th>$LEAN received</th><th></th></tr></thead><tbody>${t.buybacks.slice().reverse().map((x) =>
    `<tr><td>${date(x.time)}</td><td class="num">${fmt(x.amount, "sol", 6)}</td><td class="num hide-s">${fmt(x.min_out, "lean", 0)}</td><td class="num">${fmt(x.received, "lean", 0)}</td><td>${txLink(x.sig)}</td></tr>`).join("")}</tbody></table>` : `<p class="note">No buyback yet.</p>`}
    ${t.treasury ? `<div class="facts"><div><span>Max per buyback</span><b>${fmt(t.treasury.maxIn, "sol", 6)} SOL</b></div><div><span>Interval</span><b>${span(t.treasury.interval)}</b></div><div><span>Pool</span><b>${acctLink(t.treasury.pool)}</b></div><div><span>Treasury authority</span><b>${acctLink(t.treasury.admin)}</b></div></div>` : ""}`;
  $("trBounties").innerHTML = t.bounties.length ? headRow + t.bounties.map(rowHtml).join("") : `<div class="empty-state">No treasury bounty yet.</div>`;
}

// ------------------------------------------------------------------ the directory of programs (DESIGN.md §9)

let dir = { programs: [], loaded: 0 };
const dfilters = { q: "", cluster: "", evidence: "", group:"all", sort:"coverage" };
const clusterName = (c) => (c === "mainnet-beta" ? "mainnet" : c);
const explorerOn = (cluster, kind, id) => `https://solscan.io/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
const acctOn = (cluster, a, text = null) => (a ? `<a href="${explorerOn(cluster, "account", a)}" target="_blank" rel="noopener"><code>${esc(text || short(a))}</code></a>` : "–");
const progHref = (p) => `/p/${p.address}${p.cluster === "devnet" ? "/devnet" : ""}`;
// The address is a program's identity. A name is whatever its lister typed: shown in quotes, marked self-described.
const mid = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-6)}` : "–");
const selfName = (p) => (p.name ? `<span class="selfd">“${esc(p.name)}” <i>self-described</i></span>` : `<span class="selfd"><i>no name given</i></span>`);
const WARN = { names_upgradeable_program: "names upgradeable code", names_program_of_unknown_state: "names code of unknown state", slots_with_different_adapters: "proofs use different account definitions" };
const clusterChips = (c) => (c === "devnet" ? '<span class="chip" title="Devnet: test tokens only">devnet beta</span>' : `<span class="chip">${clusterName(c)}</span>`);
/** The frozen fact as [class, word, sentence]. */
function frozenFact(f) {
  if (!f) return ["none", "Not read yet", "The program's accounts have not been read yet."];
  if (f.frozen === "frozen") return ["good", "Frozen", f.loader === "upgradeable" ? "The program has no upgrade authority: no key can replace its code." : `No key can replace its code: ${f.note || "this loader has no upgrade instruction"}.`];
  if (f.frozen === "upgradeable") return ["warn", "Upgradeable", "An authority can replace this code. Recheck the build after an upgrade."];
  if (f.frozen === "closed") return ["bad", "Closed", "The program's code was closed: it cannot run."];
  return ["none", "Unknown", f.note ? `Not decided here: ${f.note}.` : "This page could not decide whether the code can be changed."];
}
/** The build-match fact as [class, word, sentence]. */
function buildFact(p) {
  if (!p.records_here) return ["none", "No build to compare", `Proofs are checked on ${clusterName(C.cluster)} for now, so no build is pinned for a ${clusterName(p.cluster)} program yet.`];
  if (p.build_match === "match") return ["good", "Build match", "A statement names this deployed build, allowing for zero padding. Check each proof’s scope separately."];
  if (p.build_match === "stale") return ["bad", "Stale", "At least one checked build could not be matched to the code on chain. See each proof for its build."];
  if (p.build_match === "differs") return ["bad", "Differs", "Statements pin a build for this program, and the code on chain is not it."];
  return ["none", "No build pinned", "No Directory statement pins the build. Published replay archives appear separately."];
}
const proofKinds = [["bytecode", "bytecode"], ["source", "Lean source"], ["model", "model"]];
// free_count is the number of distinct accepted statements without a counted bounty proof.
// Several submissions can prove one statement. Never sum the individual records here.
const directCount = p => Number.isSafeInteger(p.free_count) && p.free_count > 0 ? p.free_count : 0;
const levelCount = (p, kind) => Number(p.counts?.[kind] || 0) + (kind === "model" ? directCount(p) : 0);
const proofLevels = p => proofKinds.filter(([k]) => levelCount(p,k) > 0)
  .map(([k, text]) => `${levelCount(p,k)} ${text}`).join(" · ");
const proofCount = p => proofKinds.reduce((n, [k]) => n + levelCount(p,k), 0);
const directLabel = p => directCount(p) ? `<small>${directCount(p)} without a bounty</small>` : "";
// Older directory APIs still order by farm rules. Use only current counts and stable tie breakers.
const programOrder = (a, b) => proofCount(b) - proofCount(a) || (b.open_bounties || 0) - (a.open_bounties || 0)
  || (a.name || a.address).localeCompare(b.name || b.address, "en") || a.address.localeCompare(b.address, "en")
  || a.cluster.localeCompare(b.cluster);
// A deterministic visual aid only. Always show the address itself beside the pattern.
function programMark(address) {
  let bits = 0;
  for (const c of address) bits = (Math.imul(bits, 31) + c.charCodeAt(0)) >>> 0;
  const pixels = Array.from({ length: 25 }, (_, i) => {
    const col = i % 5, row = Math.floor(i / 5);
    return bits & (1 << (row * 3 + Math.min(col, 4 - col))) ? `M${col} ${row}h1v1h-1z` : "";
  });
  return `<svg class="identicon" style="--h:${190 + bits % 99}" viewBox="0 0 5 5" aria-hidden="true"><path d="${pixels.join("")}" fill="currentColor"/></svg>`;
}
/** Is this row the reference farm's program? A label, not evidence. */
const isRefFarm = (p) => !!p.address && cfg.farms?.[p.cluster]?.program === p.address; // (config.js's pin, not the backend's word)
/** …or an earlier program of the reference farm, which the one in force superseded? */
const isOldFarm = (p) => !!p.address && (cfg.farms?.[p.cluster]?.superseded || []).includes(p.address);
/** Is this row one of the pinned launch programs (config.js `launches`)? → its venue's name, or null. A label, not evidence. */
function launchVenue(p) {
  const pins=cfg.launches?.[p.cluster], scheduled=scheduledLaunchInfo(p,pins);
  if(scheduled)return scheduled.name;
  for(const [key,name] of Object.entries({amm:"Lean AMM",cpmm:"Raydium CPMM",damm:"Meteora DAMM v2"})) {
    if(pins?.[key]?.program===p.address)return name;
    if(pins?.capped?.[key]?.program===p.address)return name+" · capped";
  }
  return null;
}
const escrowText = (p) => [BigInt(p.escrow?.sol || 0) ? `${fmt(p.escrow.sol, "sol", 2)} SOL` : "", BigInt(p.escrow?.lean || 0) ? `${fmt(p.escrow.lean, "lean", 0)} $LEAN` : ""].filter(Boolean).join(" · ");

async function loadDir(force = false) {
  if (!force && Date.now() - dir.loaded < 8000) return dir;
  const j = await getJson("/api/programs",directoryApi);
  if (mainnetDirectory) j.programs = j.programs.filter(p => p.cluster === release.cluster && validAddress(p.address));
  if (mainnetDirectory && viewOf()[0]==="dir" && document.visibilityState==="visible")
    for(const p of j.programs) notifyWatched(p);
  dir = { programs: j.programs.sort(programOrder), loaded: Date.now() };
  return dir;
}
function dirRow(p,ranking) {
  const changes=ranking ? watchChanges(p) : [];
  const marker=ranking?.rank && dfilters.sort==="coverage" ?
    `<span class="dc-rank" aria-label="Coverage position ${ranking.rank}">#${ranking.rank}</span>` : "";
  const update=changes.length ? "Changed · "+changes.join(", ") : ranking?.review ? "Review build" :
    ranking&&!ranking.usable ? "Check pending" : ranking&&watchedProgram(p.address) ? "Watching" : "";
  const [fc, fw] = frozenFact(p.facts), [bc, bw] = ranking && aheadOfIndex(p) ? ["bad","Rechecking"] : buildFact(p);
  const levels = proofLevels(p), counts = p.counts || {}, extra = releaseInfo(p, cfg.launches?.["mainnet-beta"]);
  const labels = [
    isRefFarm(p) && "reference farm · under review",
    isOldFarm(p) && "reference farm · superseded program",
    launchVenue(p) && `launch program · ${launchVenue(p)}`
  ].filter(Boolean);
  return `<a class="drow" href="${progHref(p)}">
    <div class="title">${programMark(p.address)}<div class="identity">
      <div class="id-line">${marker}<b class="mono">${esc(mid(p.address))}</b>${clusterChips(p.cluster)}</div>
      ${selfName(p)}${update?`<small class="dc-change">${esc(update)}</small>`:""}${labels.map((label) => `<small class="dlabel">${esc(label)}</small>`).join("")}
    </div></div>
    <div><span class="k">Code</span><span class="fact ${fc}">${fw}</span>${(p.warnings || []).map((w) => `<small class="bad">${esc(WARN[w] || w)}</small>`).join("")}</div>
    <div><span class="k">Build</span><span class="fact ${bc}">${bw}</span></div>
    <div class="d-proof"><span class="k">Directory receipts</span>${levels ? `<b>${levels}</b>` : '<span class="none">None recorded</span>'}
      ${directLabel(p)}${extra ? `<small class="pc-replay">${esc(extra.title)} ↗</small>` : ""}${counts.stale ? `<small class="bad">${Number(counts.stale)} stale</small>` : ""}${counts.flagged ? `<small class="bad">${Number(counts.flagged)} flagged</small>` : ""}</div>
    <div class="d-bounties"><span class="k">Open bounties</span><span class="num">${p.open_bounties === null ? "–" : Number(p.open_bounties || 0)}</span>${escrowText(p) ? `<small class="num">${escrowText(p)}</small>` : ""}</div>
    ${icon("chevron")}</a>`;
}
const dirHead = `<div class="drow headrow" aria-hidden="true"><span>Program</span><span>Code</span><span>Build</span><span>Directory receipts</span><span>Open bounties</span></div>`;
const evidence = {
  replay: p=>!!releaseInfo(p,cfg.launches?.["mainnet-beta"]),
  upgradeable: p=>p.facts?.frozen==="upgradeable",
  proven: (p) => proofCount(p) > 0, bytecode: (p) => p.counts?.bytecode > 0,
  source: (p) => p.counts?.source > 0, model: (p) => levelCount(p,"model") > 0, direct: (p) => directCount(p) > 0,
  frozen: (p) => p.facts?.frozen === "frozen", bounties: (p) => p.open_bounties > 0,
};
function renderDir() {
  const focus = document.activeElement?.closest(".dlist a.drow")?.href;
  const all = dir.programs, query = dfilters.q.trim(), q = query.toLowerCase(), exactAddress = M.isKey(query);
  const hasFeature=featured(dfilters,exactAddress) && dfilters.group==="all";
  if(!hasFeature)$("ammFeature").hidden=true;
  const ranked=mainnetDirectory ? rankPrograms(all,dfilters.sort,Date.now()/1000,aheadOfIndex) : all.map(p=>({p}));
  const meta=new Map(ranked.map(r=>[r.p,r]));
  const changed=p=>meta.get(p)?.review||watchChanges(p).length>0;
  if (mainnetDirectory) {
    $("dwCount").textContent=all.filter(p=>watchedProgram(p.address)).length;
    $("dcCount").textContent=all.filter(changed).length;
    for(const b of $("dControls").querySelectorAll("[data-dlist]"))b.setAttribute("aria-pressed",String(dfilters.group===b.dataset.dlist));
  }
  $("dsListed").textContent = dir.loaded ? all.length : "–";
  $("dsFrozen").textContent = dir.loaded ? all.filter(evidence.frozen).length : "–";
  $("dsProven").textContent = dir.loaded ? all.filter(evidence.proven).length : "–";
  const list = ranked.map(r=>r.p).filter((p) =>
    (dfilters.group==="all" || (dfilters.group==="watch" ? watchedProgram(p.address) : changed(p))) && (!dfilters.cluster || p.cluster === dfilters.cluster)
    && (!dfilters.evidence || evidence[dfilters.evidence](p))
    && (!q || (exactAddress ? p.address === query : [p.name, p.address, p.description].some((x) => String(x || "").toLowerCase().includes(q)))));
  const filtered = !!(q || dfilters.cluster || dfilters.evidence || dfilters.group!=="all");
  $("dClear").hidden = !filtered;
  $("dClear").textContent = dfilters.evidence ? `${$("dEvidence").selectedOptions[0].text} ×` : "Clear filters";
  $("dClear").setAttribute("aria-label", dfilters.evidence ? `Remove ${$("dEvidence").selectedOptions[0].text} filter` : "Clear filters");
  $("dCount").textContent = hasFeature && q && !list.length ? "1 proof collection" : dir.loaded ? `${list.length}${filtered ? ` of ${all.length}` : ""} program${(filtered ? all : list).length === 1 ? "" : "s"}` : "";
  const empty = !dir.loaded ? ($("dStatus") ? "" : '<span class="spin"></span>Loading the directory…') : !all.length ? `No programs listed yet. <a href="${directoryHome}#list">List a program</a>`
    : dfilters.group==="watch" && $("dwCount").textContent==="0" ? 'Open a program and choose Watch to track changes here. <button type="button" class="linkbtn" id="dReset">See all programs</button>'
    : dfilters.group==="changes" && $("dcCount").textContent==="0" ? 'No changed watches or outdated builds in the latest read. <button type="button" class="linkbtn" id="dReset">See all programs</button>'
    : `No programs match these filters. <button type="button" class="linkbtn" id="dReset">Clear filters</button>`;
  $("dlist").innerHTML = list.length ? dirHead + list.map(p=>dirRow(p,mainnetDirectory?meta.get(p):null)).join("") : !empty || (hasFeature && q) ? "" : `<div class="empty-state">${empty}</div>`;
  if (focus) [...document.querySelectorAll(".dlist a.drow")].find(a => a.href === focus)?.focus({ preventScroll: true });
  $("dClear").onclick = () => {
    if (dfilters.evidence) {
      $("dEvidence").value = dfilters.evidence = "";
      renderDir();
      $("dEvidence").focus();
    } else {
      dfilters.group="all";
      $("dq").value = dfilters.q = "";
      $("dCluster").firstElementChild.click();
      $("dq").focus();
    }
  };
  if ($("dReset")) $("dReset").onclick = () => {
    dfilters.group="all";
    $("dq").value = dfilters.q = "";
    $("dEvidence").value = dfilters.evidence = "";
    $("dCluster").firstElementChild.click();
    $("dq").focus();
  };
}
$("dControls").onclick=e=>{
  const b=e.target.closest("[data-dlist]");
  if(b){dfilters.group=b.dataset.dlist;renderDir();}
};
$("dSort").onchange=()=>{dfilters.sort=$("dSort").value;renderDir();};
$("dEvidence").onchange = () => { dfilters.evidence = $("dEvidence").value; renderDir(); };
$("dq").oninput = () => { dfilters.q = $("dq").value; renderDir(); };
$("dCluster").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  dfilters.cluster = b.dataset.v;
  for (const x of $("dCluster").children) x.setAttribute("aria-pressed", String(x === b));
  renderDir();
};
$("lpGo").onclick = (e) => runButton(e.target, async () => {
  const body = { address: $("lpAddr").value.trim(), cluster: $("lpCluster").value, name: $("lpName").value || null, url: $("lpUrl").value.trim() || null, description: $("lpDesc").value || null };
  const say = (cls, text) => { $("lpMsg").innerHTML = `<div class="msg ${cls}">${esc(text)}</div>`; };
  if (!M.isKey(body.address)) return say("bad", "That is not a program address (base58, 32 bytes).");
  say("", `Reading the program on ${clusterName(body.cluster)}…`);
  if (mainnetDirectory && body.cluster !== release.cluster) return say("bad", "Choose a mainnet program.");
  const r = await fetch(directoryApi + "/api/programs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return say("bad", j.error || `the backend answered ${r.status}`);
  if (mainnetDirectory && (j.program?.cluster !== release.cluster || j.program?.address !== body.address))
    return say("bad","The directory returned a different program. Refresh to check your listing.");
  say("ok", j.already ? "It is already listed." : "Listed.");
  dir.loaded = 0;
  go(progHref(j.program));
});

// ---- one program ----

let curProg = null; // { key, data } | { key, missing }
let programRequest = 0;
async function loadProgram(arg) {
  const [address, cluster] = arg.split("/"), request = ++programRequest;
  const current = () => request === programRequest && viewOf()[0] === "program" && viewOf()[1] === arg;
  try {
    if (mainnetDirectory && (!validAddress(address) || (cluster && cluster !== release.cluster)))
      throw Error("Open the Directory to find a mainnet program.");
    const network = mainnetDirectory ? release.cluster : cluster;
    const data = await getJson(`/api/programs/${encodeURIComponent(address)}${network ? `?cluster=${encodeURIComponent(network)}` : ""}`,directoryApi);
    if (mainnetDirectory) {
      if (data.program?.address !== address || data.program.cluster !== release.cluster)
        throw Error("The directory returned a different program. Refresh to check the address.");
      data.also = [];
    }
    if (!current()) return false;
    curProg = { key: arg, data };
  } catch (e) {
    if (!current()) return false;
    if (!/not listed/.test(e.message)) throw e;
    curProg = { key: arg, missing: true, address, cluster };
  }
  return true;
}
const readAt = (f) => (f ? `Read ${rel(f.read_at)}${f.read_slot ? `, at slot ${Number(f.read_slot).toLocaleString("en-US")}` : ""} · ${date(f.read_at)}` : "Not read yet");
function programActions(address,facts) {
  const locked = facts?.frozen === "frozen" && facts?.loader === "upgradeable";
  return `<div class="card sb-run">
    <div><h2>Build on this program</h2>
      <p class="sb-note">Submit a proof without a bounty, fund a claim or start a Fair Launch. ${locked ?
        "Launch checks the deployed bytes again before handover." :
        "Protocol handover requires a frozen program under the upgradeable loader."}</p>
    </div>
    <a class="smallbtn prog-submit" href="/directory/submit?program=${address}">Submit a proof</a>
    <a class="smallbtn" href="/invariants?program=${address}">Invariants</a>
    <a class="go" href="/bounties/post?program=${address}">Open a bounty</a>
    <a class="sb-link" href="${presalesHome}/new?program=${address}">Start a Fair Launch ↗</a>
  </div>`;
}
function programBounties(p) {
  const rows = (p.bounties || []).filter(b => !mainnetDirectory || (b.kind === "sol" && validAddress(b.address)));
  const at = now();
  const open = b => b.state === "open" && !b.superseded && (!b.expiry || b.expiry > at);
  const row = b => {
    const state = b.superseded ? "superseded" : b.state === "open" && !open(b) ? "submissions closed" : b.state;
    return `<a class="brow" href="/bounties/${esc(b.address)}">
      <div class="title"><b>${esc(b.title || `Bounty ${short(b.address)}`)}</b>
        <div class="meta">${b.subject ? kindChip(b.subject) : ""}<code>${esc(mid(b.address))}</code>
          ${open(b) && b.expiry ? `<span>Closes ${date(b.expiry)}</span>` : ""}</div></div>
      <div class="rw"><b class="num">${amount(b.reward, b.kind)}</b><small>Gross reward</small></div>
      <div class="bounty-state">${pill(state)}${b.state === "closed" ? '<small>View result →</small>' : ""}</div></a>`;
  };
  return `<div class="sec"><h2>${mainnetDirectory ? "Mainnet proof bounties" : "Proof bounties"}</h2>
    ${rows.length ? `<div class="blist">${rows.sort((a, b) => Number(open(b)) - Number(open(a))).map(row).join("")}</div>` :
      '<div class="card panel"><p class="note">No bounty is listed for this program.</p></div>'}
    ${release ? "" : ARCHIVE ?
      '<div class="card panel"><h3>Explore Lean proofs</h3><p>Practice examples have no reward.</p><a href="/agents">Practice with an agent ↗</a></div>' :
      '<div class="card sb-run"><div>Open a bounty to add funds or post a new statement.</div><a class="go" href="/bounties/post">Fund a proof</a></div>'}
  </div>`;
}

// A record’s signed subject determines its scope. A build alongside source or a model does not raise that scope.
function proofRow(x, standard) {
  const flags = x.flags || [], excluded = flags.filter(fl => /^(TRIVIAL|REFUTED)/.test(fl));
  const statement = x.slot && standard?.slots?.[x.slot]?.text;
  const files = (x.files || []).filter(fl => !x.adapter || fl.path === "Bounty.lean");
  const status = x.superseded ? pill("superseded") : x.build === "stale" ? '<span class="stale">stale</span>'
    : x.counts ? pill("accepted") : pill("excluded");
  const scope = x.subject === "bytecode" ? "Covers only the specified instructions under the sBPF model."
    : x.subject === "source" ? "Covers the Lean source. The deployed bytecode remains unproven by this check."
    : "Covers a Lean model. Whether it matches the deployed program remains unproven.";
  return `<div class="prop">
    <div><b>${esc(x.title || "Untitled statement")}</b>
      ${statement ? `<p>${esc(statement)}</p>` : ""}
      <p>${scope}</p>
      ${x.build_hash ? `<p class="${x.build === "match" ? "" : "bad"}">Build <code>${esc(shortHash(x.build_hash))}</code> ${x.build === "match" ? "matches the deployed code." : "could not be matched to the deployed code."}</p>` : ""}
      ${x.adapter ? `<p>Applies only to accounts defined by adapter <code>${esc(shortHash(x.adapter))}</code>.</p>` : ""}
      ${excluded.length ? `<p class="bad">The checker flagged this statement during preflight (${esc(excluded.join(", "))}).</p>` : ""}
      ${files.length ? `<details class="file"><summary>Read the Lean statement${files.length > 1 ? " and supporting files" : ""}</summary>
        ${files.map(fl => `<p class="note"><code>${esc(fl.path)}</code></p>${fl.text != null ? `<pre class="src">${esc(fl.text)}</pre>` : '<p class="note">See the full file in the statement package.</p>'}`).join("")}</details>` : ""}
      <div class="links">
        ${x.record ? `<button class="linkbtn" data-record="${esc(x.record)}">Signed check</button>` : ""}
        ${x.preflight ? `<button class="linkbtn" data-record="${esc(x.preflight)}">Signed preflight</button>` : ""}
        ${validAddress(x.bounty) ? `<a href="/bounties/${esc(x.bounty)}">View bounty${x.index != null ? ` · submission #${esc(x.index)}` : ""} →</a>` : ""}
        ${flags.map(fl => `<span class="flag ${/^(TRIVIAL|REFUTED|CHAIN_DIFFERS)/.test(fl) ? "bad" : ""}" title="${esc((FLAGS[fl.split(":")[0]] || ["", ""])[1])}">${esc(fl.split(":")[0])}</span>`).join("")}
      </div></div>
    <div class="side2">${kindChip(x.subject)}${status}<small class="note">${x.proven_at ? date(x.proven_at) : ""}</small></div>
  </div>`;
}

function proofAdapters(p) {
  const groups = new Map();
  for (const x of p.properties || []) {
    if (!x.adapter) continue;
    if (!groups.has(x.adapter)) groups.set(x.adapter, { titles: [], files: new Map() });
    const group = groups.get(x.adapter);
    group.titles.push(x.title);
    for (const file of x.files || []) if (file.path !== "Bounty.lean") group.files.set(file.sha256 + file.path, file);
  }
  if (!groups.size) return "";
  const fileBlock = fl => `<details class="file" open><summary><code>${esc(fl.path)}</code> <small class="note">sha256 ${esc(fl.sha256.slice(0, 16))}… · ${Number(fl.size)} bytes</small></summary>${fl.text != null ? `<pre class="src">${esc(fl.text)}</pre>` : '<p class="note">See the full file in the statement package.</p>'}</details>`;
  return `<div class="sec"><h2>Account definitions</h2><div class="card panel">
    <p class="note">An adapter tells the proof which accounts and balances to read. The checker cannot tell whether the adapter identifies the right accounts or leaves funds out. Compare its hash with the signed preflight.</p>
    ${p.adapters_differ ? '<div class="msg bad">These proofs use different adapters and may cover different accounts.</div>' : ""}
    ${[...groups].map(([hash, group]) => `<div class="facts"><div><span>Adapter hash</span><b><code title="${esc(hash)}">${esc(shortHash(hash))}</code></b></div>
      <div><span>Used by</span><b>${esc(group.titles.join(", "))}</b></div></div>
      ${group.files.size ? [...group.files.values()].map(fileBlock).join("") : '<p class="note">The adapter is inside <code>Bounty.lean</code> in each statement above.</p>'}`).join("")}
  </div></div>`;
}

function renderProgram() {
  stopDirectoryStatus();
  if (!curProg) { $("program").innerHTML = `<div class="empty-state">Loading…</div>`; return; }
  const isAmm = (curProg.data?.program?.address ?? curProg.address) === ammEvidence.program &&
    (curProg.data?.program?.cluster ?? curProg.cluster ?? "mainnet-beta") !== "devnet";
  const back = `<a class="back" href="${directoryHome}">← The directory</a>` + (isAmm && curProg.missing ?
    `<a class="av-feature" href="/amm-v2"><span class="av-desc"><b>Lean AMM v2</b><span>Check the deployed program and replay its proofs.</span></span><span class="av-link">View evidence →</span></a>` : "");
  if (curProg.missing) {
    const ok = M.isKey(curProg.address);
    $("program").innerHTML = `${back}<div class="bhead"><h1>Not listed</h1></div><div class="card panel" style="max-width:720px">
      <p class="note">${ok ? `<code>${esc(curProg.address)}</code> is not in the directory${curProg.cluster ? ` on ${esc(clusterName(curProg.cluster))}` : ""}. Anyone can list it: the address is read from the chain and must be an executable program.` : "That is not a program address."}</p>
      ${ok ? `<a class="go" style="display:grid;place-items:center;text-decoration:none" href="${directoryHome}#list" id="listThis">List this program</a>` : ""}</div>`;
    if (ok) $("listThis").onclick = () => { $("lpAddr").value = curProg.address; if (curProg.cluster) $("lpCluster").value = curProg.cluster; };
    return;
  }
  const { program: p, also, standard } = curProg.data, f = p.facts, c = p.cluster;
  const [fc, fw, ft] = frozenFact(f), [bc, bw, bt] = buildFact(p);
  const listingURL = typeof p.url === "string" && /^https?:\/\//i.test(p.url) ? p.url : "";
  const records = p.properties || [], current = records.filter(x => x.counts && !x.superseded);
  const excluded = records.filter(x => !x.counts && !x.superseded), previous = records.filter(x => x.superseded);
  const scheduledLaunch=scheduledLaunchInfo(p,cfg.launches?.[p.cluster]);
  const row = x => proofRow(x, standard);
  const levels = proofLevels(p);
  const scope = !levels ? p.records_here ? "No current proof in the checker’s log." : `This checker records proofs on ${esc(clusterName(C.cluster))} only.`
    : current.some(x => x.subject === "bytecode") ? "Only bytecode proofs cover instructions in the matching build."
    : "These Directory statements do not establish what the deployed instructions do.";
  // what the code depends on from outside: the programs its build names, the mints named for it
  const d = p.depends, frz = (x) => (x == null ? '<span class="note">not read yet</span>' : x === "frozen" ? '<span class="good">frozen</span>' : x === "upgradeable" ? '<span class="bad">upgradeable</span>' : `<span class="warn">${esc(x)}</span>`);
  const mintRow = (m) => {
    if (!m.program) return `<tr><td>${acctOn(c, m.address)}</td><td colspan="3"><span class="note">${m.read_at ? "no longer a token mint" : "not read yet"}</span></td></tr>`;
    const flags = [m.freeze_authority ? `<span class="bad">Freeze authority ${acctOn(c, m.freeze_authority)}: it can freeze any account holding this token, a vault included.</span>` : `<span class="good">No freeze authority.</span>`,
      m.mint_authority ? `<span class="warn">Mint authority ${acctOn(c, m.mint_authority)}: it can make more of this token.</span>` : `<span class="good">No mint authority. More tokens cannot be minted.</span>`,
      ...(m.risky_extensions || []).map((e) => `<span class="bad">Token-2022 extension: ${esc(e)}.</span>`)];
    return `<tr><td>${acctOn(c, m.address)}<br><small class="note">${m.program === "token-2022" ? "Token-2022" : "SPL Token"}${m.extensions?.length ? ` · ${esc(m.extensions.join(", "))}` : ""}</small></td><td>${flags.join("<br>")}</td><td class="hide-s"><small class="note">read ${rel(m.read_at)}</small></td></tr>`;
  };
  const dependsHtml = `<div class="sec"><h2>Program and token dependencies</h2><div class="card panel">
      <p class="note">A frozen program still relies on other programs and tokens. The directory reads their account details from Solana.</p>
      <h3><span class="tag">programs</span>Named in the code</h3>
      ${!d || d.cpi == null ? `<p class="note">The code has not been scanned yet.</p>` : `<p class="note">${d.cpi ? "The code makes cross-program calls." : "No cross-program call was found in the code."} ${d.calls.length ? "Addresses of known programs found among its constants:" : "No known program's address was found among its constants."}</p>
        ${d.calls.length ? `<table class="t"><thead><tr><th>program</th><th>can its code change?</th><th class="hide-s">read</th></tr></thead><tbody>${d.calls.map((x) => `<tr><td>${x.listed ? `<a href="/p/${esc(x.address)}/${esc(c)}"><code>${short(x.address)}</code></a>` : acctOn(c, x.address)}${x.known_as ? ` <small class="note">${esc(x.known_as)}</small>` : ""}</td>
          <td>${frz(x.frozen)}${x.authority ? ` by ${acctOn(c, x.authority)}` : ""}</td><td class="hide-s"><small class="note">${x.read_at ? rel(x.read_at) : "–"}</small></td></tr>`).join("")}</tbody></table>` : ""}
        <p class="note">This is a scan for the addresses of well-known and listed programs, not a proof: a program can also compute an address while it runs. What a proof assumes about calls is in its statement.</p>`}
      <h3 style="margin-top:8px"><span class="tag">tokens</span>Mints named for this program</h3>
      ${d?.mints?.length ? `<table class="t"><thead><tr><th>mint</th><th>who controls it</th><th class="hide-s">read</th></tr></thead><tbody>${d.mints.map(mintRow).join("")}</tbody></table>` : `<p class="note">No mint has been named.</p>`}
      <p class="note">Anyone can add a mint. The list may be incomplete, and the directory cannot confirm that the program uses every mint listed.</p>
      <div class="topup"><input id="mintAddr" aria-label="Token mint address" autocapitalize="off" placeholder="A token mint's address" spellcheck="false" autocomplete="off"><button id="mintGo" type="button">Read this mint</button></div><div id="mintMsg"></div>
    </div></div>`;
  $("program").innerHTML = `${back}
    <div class="bhead program-head">
      <div class="address-line">${programMark(p.address)}<h1 id="programId" class="addr">${esc(p.address)}</h1>
        <button class="iconbtn" type="button" data-copy="programId" aria-label="Copy program address" title="Copy program address">${icon("copy")}</button></div>
      <div class="row">${selfName(p)}
        <span class="chip">${c === "devnet" ? "Devnet beta · test tokens" : "Mainnet"}</span>
        ${acctOn(c, p.address, "explorer ↗")}
        ${also?.length ? also.map((o) => `<a class="chip" href="/p/${esc(p.address)}/${esc(o)}">also on ${esc(clusterName(o))} →</a>`).join("") : ""}
      </div>
      ${(p.warnings || []).map((w) => `<span class="stale">${esc(WARN[w] || w)}</span>`).join("")}
    </div>
    ${mainnetDirectory ? '<section id="directoryStatus" class="card dir-status" aria-label="Deployment history and alerts"></section><section id="policy" class="card policy-card" aria-label="Proof coverage and criteria"></section><details class="pc-details"><summary>Code, authority and receipt details</summary>' : ""}
    <div class="fgrid">
      <div class="card fcard"><span class="tag">Code changes</span><div class="verdict ${fc}">${fw}</div><p>${esc(ft)}</p>
        <div class="facts">${f?.authority ? `<div><span>Upgrade authority</span><b>${acctOn(c, f.authority)}</b></div>` : f?.frozen === "frozen" && f.loader === "upgradeable" ? `<div><span>Upgrade authority</span><b>none</b></div>` : ""}
          ${f?.last_deploy_slot != null ? `<div><span>Last deployed at slot</span><b>${Number(f.last_deploy_slot).toLocaleString("en-US")}</b></div>` : ""}
          ${f?.loader ? `<div><span>Loader</span><b>${esc({ upgradeable: "upgradeable loader", v2: "loader v2", v1: "loader v1", v4: "loader v4", native: "built in" }[f.loader] || f.loader)}</b></div>` : ""}
          ${f?.programdata ? `<div><span>Program data</span><b>${acctOn(c, f.programdata)}</b></div>` : ""}</div>
        <div class="readat">${readAt(f)}</div></div>
      <div class="card fcard"><span class="tag">Build comparison</span><div class="verdict ${bc}">${bw}</div><p>${esc(bt)}</p>
        <div class="facts">${f?.code_sha256 ? `<div><span>SHA-256 (trailing zeros removed)</span><b><code title="${esc(f.code_sha256)}">${esc(shortHash(f.code_sha256))}</code></b></div><div><span>Size</span><b>${Number(f.code_length).toLocaleString("en-US")} bytes</b></div>` : ""}
          ${(p.builds || []).map((b) => `<div><span>Pinned build <code>${esc(shortHash(b.build_hash))}</code></span><b class="${b.verdict === "match" ? "good" : "bad"}">${b.verdict === "match" ? "on chain now" : b.verdict === "stale" ? "different build" : "unconfirmed"}</b></div>`).join("")}
          ${f?.code_changed_at ? `<div><span>Code last seen to change</span><b>${date(f.code_changed_at)}</b></div>` : ""}</div>
        <div class="readat">${readAt(f)}</div></div>
      <div class="card fcard"><span class="tag">Directory receipts</span><div class="verdict ${levels ? "" : "none"}">${levels || "None recorded"}</div>${directLabel(p)}
        <p>${scope} <a href="${directoryHome}#assumptions">Assumptions and limits</a></p>
        <div class="readat">From the directory’s checker log${excluded.length ? ` · ${excluded.length} excluded` : ""}${previous.length ? ` · ${previous.length} superseded` : ""}</div></div>
    </div>
    ${mainnetDirectory ? "</details>"+programActions(p.address,f) : ""}
    <div class="program-context">
      ${isOldFarm(p) ? `<div class="msg warn"><b>Superseded reference farm.</b> This frozen program still handles claims and exits for existing positions.</div>` : ""}
      ${scheduledLaunch ? `<div class="msg warn"><b>Fair Launch · ${esc(scheduledLaunch.name)}</b>
        <p>Deposits stop when a first-come sale fills. Finalization waits for the announced close.
          ${scheduledLaunch.native ? "Check the upgradeable AMM separately in <code>settlement_dependency</code>." : ""}
          Use <code>check_programs</code> to verify the frozen build.
          ${scheduledLaunch.release ? `<a href="${scheduledLaunch.release.link}">${esc(scheduledLaunch.release.title)} →</a>` : "No matching source replay is pinned."}
          <a href="https://leanclient.app/presales">Browse Fair Launches →</a></p></div>` :
        launchVenue(p) ? `<div class="msg warn"><b>The Lean Proofs launch program · ${esc(launchVenue(p))} · under review</b>
        <p>${c === "devnet" ? "Devnet beta, test tokens only." : "On mainnet: real funds."} Compare this program with the <a href="https://github.com/Lean-Client/lean-launch/tree/9231d71042cae8c4586c273b9d31e4a84dc074d7#proof-coverage">v5 source proofs</a> using <code>check_programs</code>. They cover selected Finalize and LockLp checks. For a capped sale, check the separate <a href="https://github.com/Lean-Client/lean-launch/blob/d1f734fc6d56d65f69fb7c0903a5fdebee45205d/CAPPED.md#what-the-capped-proofs-cover">capped settlement proofs</a>. Both replays cover source code. <a href="https://launch.leanclient.app/">Browse Fair Launches →</a></p></div>` : ""}
      ${isRefFarm(p) ? `<div class="msg warn"><b>Reference farm · under review</b>
        <p>${c === "devnet" ? "Devnet beta, test tokens only." : "On mainnet: real funds."} The farm's Lean source and its deployed bytecode are distinct proof targets. Check the scope of each proof.</p></div>` : ""}
      ${p.description || listingURL ? `<details class="listing-info"><summary>Details from the lister · self-described</summary><p>${esc(p.description || "")} ${listingURL ? `<a href="${esc(listingURL)}" target="_blank" rel="noopener nofollow ugc">${esc(listingURL)} ↗</a>` : ""}</p></details>` : ""}
    </div>
    <div id="freeProofs"></div>
    ${records.length ? `<div class="sec"><h2>Bounty proof records</h2><div class="card panel">
      <p class="note">The directory reports the checker’s results. Read the statement and its assumptions before relying on a title.</p>
      ${current.map(row).join("")}
      ${excluded.length ? `<h3>Excluded from current proofs</h3>${excluded.map(row).join("")}` : ""}
      ${previous.length ? `<details class="listing-info"><summary>Superseded statements (${previous.length})</summary>${previous.map(row).join("")}</details>` : ""}
    </div></div>` : ""}
    ${proofAdapters(p)}
    ${programBounties(p)}
    ${dependsHtml}`;
  if(mainnetDirectory) {
    const policy=$("policy"), share=document.createElement("div");
    mountPolicy(policy,p,cfg.launches?.["mainnet-beta"]);
    share.hidden=true;
    policy.append(share);
    mountShare(share,p);
    mountDirectoryStatus($("directoryStatus"),p,{
      getDeployments,
      getProgram:async address=>(await getJson(`/api/programs/${encodeURIComponent(address)}?cluster=mainnet-beta`,directoryApi)).program,
      onChange:s=>markSnapshot(policy,share,p,s)
    });
  }
  if (mainnetDirectory && p.free_proofs?.length)
    renderFreeProofs($("freeProofs"),release,sponsorReader(cfg.verify?.["mainnet-beta"] || []),p);
  $("mintGo").onclick = (e) => runButton(e.target, () => nameMint(p));
}

async function nameMint(p) {
  const current = curProg, mint = $("mintAddr").value.trim(), say = (cls, text) => { $("mintMsg").innerHTML = `<div class="msg ${cls}">${esc(text)}</div>`; };
  if (!M.isKey(mint)) return say("bad", "That is not an address.");
  const r = await fetch(`${directoryApi}/api/programs/${p.address}/mints`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cluster: p.cluster, mint }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (curProg !== current || viewOf()[0] !== "program" || viewOf()[1] !== current.key) return;
  if (!r.ok) return say("bad", j.error || `the backend answered ${r.status}`);
  if (mainnetDirectory && (j.program?.address !== p.address || j.program.cluster !== release.cluster))
    return say("bad","The directory returned a different program.");
  if (mainnetDirectory) j.also = [];
  curProg = { key: curProg.key, data: j }; renderProgram();
}

// Account reads for presales and existing positions use the independent nodes pinned by the site.
const readers = new Map(), clocks = new Map();
const minOn = (c) => (c === "mainnet-beta" ? 2 : Math.max(1, Number(cfg.verifyMin?.[c] ?? 2) || 2));
const readerOn = (c) => { if (!readers.has(c)) readers.set(c, V.rpcReader(cfg.verify?.[c] || [], fetch, { min: minOn(c) })); return readers.get(c); };
const clockOn = (c) => { if (!clocks.has(c)) clocks.set(c, FV.rpcClock(cfg.verify?.[c] || [], fetch, { min: minOn(c) })); return clocks.get(c); };
const positions = positionPanel({ $, esc, getJson, send, runButton, short, readerOn, clockOn, confirmTx,
  pins: ACTIVE_VAULT ? { "mainnet-beta": cfg.farms?.["mainnet-beta"] } : cfg.farms, user: () => user?.toBase58(), config: () => C, active: () => !LAUNCH_HOST && viewOf()[0] === "mine" });

/** The fair-presale launches (launchpage.js): pinned programs (config.js `launches`), the same direct nodes. */
const readNoteOn = (c) => { const l = readers.get(c)?.last; return l ? `${l.answered.map((u) => new URL(u).host).join(" and ")}${l.answered.length < 2 ? " (one node only: this devnet page allows that; on mainnet two must agree)" : ", which agree"}` : "a node"; };
/** The transaction in words, before the wallet is asked: resolves true if the visitor goes on. */
function confirmTx(title, rows, note = "", {signed=false}={}) {
  $("txTitle").textContent = title;
  $("txGo").textContent = signed ? "Send signed transaction" : "Review in wallet";
  const reminder = signed ? "Your wallet has signed. Cancel to discard this transaction without sending it." :
    "Verify the program, amounts and recipients in your wallet before signing.";
  $("txBody").innerHTML = `<div class="facts">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>${note ? `<p class="note">${esc(note)}</p>` : ""}<p class="note">${reminder}</p>`;
  if (viewOf()[0]==="launch" && supportsV1(wallet?.features?.["solana:signTransaction"])) {
    const option=document.createElement("label");
    option.className="check";
    const input=document.createElement("input");
    input.type="checkbox"; input.checked=preferV0;
    input.onchange=()=>{preferV0=input.checked;};
    option.append(input,"Use v0 for Ledger or other hardware wallets");
    $("txBody").append(option);
  }
  return new Promise((ok) => {
    const d = $("txDialog");
    d.onclose = () => ok(d.returnValue === "go");
    d.returnValue = "";
    d.showModal();
    d.scrollTop = d.querySelector(".menu").scrollTop = $("txBody").scrollTop = 0;
  });
}
/** A slot of a program's row, as this page checks it (not the backend's word): the check record and the preflight it
 * names, each signed by the checker key in force of the market config read from the chain (verify.js checkRecord);
 * the check accepted, the preflight tagging this slot, both about one statement and about `build` (the bytes pinned
 * for the program). → { ok, why }. */
async function verifySlot(prop, slot, build) {
  try {
    if (!PIN.market) return { ok: false, why: "no market is pinned to read the checker key from" };
    const [c] = await chainRead([PIN.config]), config = V.checkConfig(PIN, c), get = (h) => getJson(`/api/verdicts/${encodeURIComponent(h)}`,directoryApi);
    const [check, preflight] = await Promise.all([get(prop.record), get(prop.preflight)]);
    return LV.verifySlot({ check, preflight, config, cluster: C.cluster, slot, build });
  } catch (e) { return { ok: false, why: e.message }; }
}
const LAUNCH = launchPage({ $, esc, getJson: LAUNCH_HOST ? () => Promise.reject(new Error("no backend")) : getJson, rawRpc: LAUNCH_HOST ? () => Promise.reject(new Error("no backend")) : rawRpc,
  browseIndex: LAUNCH_HOST ? fetchLaunchIndex : null,
  mainnetWallet: sponsorContext,
  signProject: (body, origin) => uploadHeaders(body, { wallet, account, user }, origin),
  send, toast, askWallet, runButton, short, date, span, sleep, user: () => user, route: () => viewOf(), go: (href) => go(href),
  network: updateNetwork, base: clientSite ? "/presales" : LAUNCH_HOST ? "" : "/launch",
  proofs: LAUNCH_HOST && !clientSite ? PROOFS_SITE : "", directory:clientSite ? directoryHome : null,
  pins: LAUNCH_HOST || mainnetDirectory ? { "mainnet-beta": cfg.launches?.["mainnet-beta"] ?? null } : cfg.launches || {}, readerOn, verifyOn: (c) => cfg.verify?.[c] || [], readNote: readNoteOn, confirmTx,
  slotOn: async (c) => (await directOn(c).getSlot("finalized")), verifySlot });

// ------------------------------------------------------------------ records

async function showRecord(hash) {
  const r = await getJson(`/api/verdicts/${hash}`, release && viewOf()[0] === "checker" ? release.api : directoryApi);
  let pretty = r.record; try { pretty = JSON.stringify(JSON.parse(r.record), null, 2); } catch {}
  $("recTitle").textContent = `${r.kind === "preflight" ? "Preflight" : "Check"} record`;
  $("recBody").innerHTML = `<div class="facts"><div><span>sha256 (the verdict hash)</span><b><code>${esc(r.hash)}</code></b></div><div><span>Signature</span><b><code>${esc(String(r.signature).slice(0, 24))}…</code></b></div>
    <div><span>Signed by the checker key</span><b class="${r.signed ? "good" : "bad"}">${r.signed ? "yes (checked by the backend; the watchdog checks it on its own)" : "no"}</b></div></div>
    <pre class="src">${esc(pretty)}</pre><p class="note">The signature covers 0xff ‖ "lean-proof-market verdict v1\\n" ‖ sha256 of the record's exact bytes.</p>`;
  $("recordDialog").showModal();
}
document.addEventListener("click", (e) => {
  const r = e.target.closest("[data-record]"); if (r && r.dataset.record && r.dataset.record !== "undefined") { e.preventDefault(); showRecord(r.dataset.record).catch((x) => toast("Couldn't load the record", x.message, "bad")); }
  const c = e.target.closest("[data-copy]");
  if (!c || c.dataset.busy) return;
  c.dataset.busy = "true";
  const before = c.innerHTML;
  const handle = async () => {
    try {
      await navigator.clipboard.writeText($(c.dataset.copy).textContent);
      c.innerHTML = c.classList.contains("iconbtn") ? icon("check") : "Copied";
      toast("Copied to clipboard");
      await sleep(1500);
    } catch { toast("Copy unavailable", "Select the text and copy it manually.", "warn"); }
    finally { c.innerHTML = before; delete c.dataset.busy; }
  };
  handle();
});

// The inaugural vault has build-time pins. A public statement derives a new
// canonical address from the enrolled release, never from URL parameters alone.
const isMarketView = view => ["browse", "bounty", "post", "mine", "checker", "treasury"].includes(view);
let mountedVault, directorySettings, sponsorForm, freeForm, ivPage, proposalLoad, pageGeneration = 0;
const isPaidDetail = (view,arg) => !!release && view === "bounty" &&
  (arg === release.bounty || arg === mountedVault?.release.bounty);

function sponsorContext() {
  const nodes = cfg.verify?.["mainnet-beta"] || [];
  const canSignTransaction = () => !!account &&
    typeof wallet?.features["solana:signTransaction"]?.signTransaction === "function" &&
    wallet.chains.includes("solana:mainnet") &&
    (!account.chains || account.chains.includes("solana:mainnet")) &&
    (!account.features || account.features.includes("solana:signTransaction"));
  return {
    wallet:()=>user?.toBase58() || null, connect:askWallet, confirm:confirmTx, readFile, go,
    canSignTransaction,
    read:sponsorReader(nodes), connection:()=>directOn("mainnet-beta"),
    async signMessage(message) {
      const feature = wallet?.features["solana:signMessage"];
      if (!feature || !account) throw new SponsorError("Use a connected wallet that can sign messages.");
      const [out] = await feature.signMessage({account,message:message.slice()});
      return out.signature;
    },
    async signTransaction(transaction) {
      if (!canSignTransaction()) throw new SponsorError("Use a wallet that can sign mainnet transactions.");
      const [out] = await wallet.features["solana:signTransaction"].signTransaction({transaction,account,chain:"solana:mainnet"});
      return out.signedTransaction;
    }
  };
}

async function showPublicBounties() {
  const generation = pageGeneration;
  const box = $("sbPublic");
  try {
    const c = await mainnetConfig();
    if (!directoryConfig(release,c)) {
      if (generation === pageGeneration) { box.hidden = true; box.replaceChildren(); }
      return;
    }
    const all = await mainnetBounties();
    const open = all.filter(b => b.state === "open" && b.expiry > now());
    const list = open.filter(b => b.address !== release.bounty);
    if (generation !== pageGeneration) return;
    box.hidden = false;
    const posting = c.directory.posting_enabled ? "New bounties can be posted." : "New bounty posting is paused.";
    const empty = open.length ? "" : "No open mainnet bounties right now. ";
    box.innerHTML = `<p class="sb-note" role="status">${empty}${posting}</p>` +
      (list.length ? `<h2>Open program bounties</h2><div class="blist">${headRow}${list.map(rowHtml).join("")}</div>` : "");
  } catch {
    if (generation !== pageGeneration) return;
    box.innerHTML = '<p class="sb-note">Couldn’t refresh other mainnet bounties. <button type="button" class="sb-link">Retry</button></p>';
    box.hidden = false;
    box.querySelector("button").onclick = showPublicBounties;
  }
}

async function openPublicDetail(address) {
  const generation = pageGeneration;
  if (!validAddress(address)) throw Error("This bounty link is incomplete or invalid. Open All bounties to find the full mainnet address.");
  const unavailable = "This address has no listed mainnet bounty. Open All bounties to see available work.";
  const c = await mainnetConfig();
  if (!directoryConfig(release,c)) throw Error(unavailable);
  const response = await fetch(release.api+"/api/bounties/"+address,{redirect:"error",signal:AbortSignal.timeout(16000)});
  if (!response.ok) throw Error(response.status === 404 ? unavailable : "Could not read this mainnet vault. Try again.");
  const selected = publicRelease(release,await response.json());
  if (!selected || selected.bounty !== address) throw Error(unavailable);
  if (generation === pageGeneration) syncPaidView("bounty",address,selected);
}

function syncPaidView(view,arg,selected=null) {
  if (!release) return;
  const detail = view === "bounty";
  const root = detail ? $("bounty") : view === "browse" ? $("paidVault") : null;
  const current = selected || (detail && arg !== release.bounty ?
    (mountedVault?.release.bounty === arg ? mountedVault.release : null) : release);
  if (!root || mountedVault?.root !== root || mountedVault.release !== current) {
    mountedVault?.control.dispose();
    if (mountedVault) mountedVault.root.replaceChildren();
    mountedVault = null;
  }
  if (!current) {
    if (detail) root.innerHTML = '<div class="empty-state" role="status">Checking mainnet bounty…</div>';
    return;
  }
  if (!root) return;
  if (mountedVault) {
    if (mountedVault.wallet!==user?.toBase58()) {
      mountedVault.wallet=user?.toBase58();
      root.querySelector(".sb-owner")?.remove();
      if (detail && current.directory) sponsorControls(root,current,sponsorContext());
      mountedVault.control.refresh();
    }
    return;
  }
  root.replaceChildren();
  const panel=document.createElement("div");
  if (detail) {
    const back=document.createElement("a");
    back.href="/bounties";back.className="back";back.textContent="← All bounties";
    root.append(back);
  }
  root.hidden=false;
  root.append(panel);
  const nodes=(cfg.verify?.["mainnet-beta"]||[]).filter(u=>u.startsWith("https://"));
  const read=V.rpcReader(nodes,fetch,{min:2});
  const deps=vaultActions(current,{
    read,wallet:()=>user?.toBase58()||null,connect:askWallet,
    async sign(transaction) {
      if (!panel.isConnected || !account || !wallet) throw Error("Reconnect your wallet first.");
      const [out]=await wallet.features["solana:signTransaction"].signTransaction({transaction,account,chain:"solana:mainnet"});
      return out.signedTransaction;
    },
    async send(bytes) {
      if (!panel.isConnected || !nodes.length) throw Error("Reopen this vault.");
      return directOn("mainnet-beta").sendRawTransaction(bytes,{skipPreflight:false,maxRetries:3});
    }
  });
  const control=mountVault(panel,deps);
  if (detail && current.directory) sponsorControls(root,current,sponsorContext());
  mountedVault={root,control,wallet:user?.toBase58(),release:current};
}

// ------------------------------------------------------------------ routing, chrome, start

// Pages are paths (routes.js); a link of this site is followed here, without loading the page again.
const viewOf = () => {
  const view = viewOfPath(location.pathname, location.hash.slice(1), LAUNCH_HOST);
  if (!release && ["free","invariants"].includes(view[0])) return ["dir",null];
  return ARCHIVE && !release && view[0] === "post" ? ["browse",null] : view;
};
/** A link posted before the pages had paths (`/#farm/…`, `/#b/…`) becomes the path it now is. */
function oldLink() { const p = !LAUNCH_HOST && location.pathname === "/" ? pathOfHash(location.hash.slice(1)) : null; if (p) history.replaceState(null, "", p); }
function arrived() { stopDirectoryStatus(); oldLink(); $("main").focus({ preventScroll: true }); if (viewOf()[0] !== "dir" || !viewOf()[1]) scrollTo(0, 0); route(); }
function go(href) { history.pushState(null, "", href); arrived(); }
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (a && (a.origin !== location.origin || clientSite && !ownsPath(a.pathname,LAUNCH_HOST))) return;
  if (a?.pathname === "/agents" || !a || a.hasAttribute("download") || a.target || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault(); go(a.getAttribute("href"));
});
async function refreshView(force = false) {
  const [v, arg] = viewOf(), generation = pageGeneration;
  try {
    if (v === "amm") await showEvidence(cfg.verify?.["mainnet-beta"] || [],force);
    if (v === "dir") { await loadDir(force); $("dStatus")?.remove(); renderDir(); }
    if (v === "program") {
      if ((!curProg || curProg.key !== arg || force) && !await loadProgram(arg)) return;
      renderProgram();
    }
    if (v === "launch") await LAUNCH.show(arg, force);
    if (v === "browse" && release) await showPublicBounties();
    if (v === "browse" && !release) { await loadBounties(force); renderBrowse(); }
    if (v === "bounty" && !isPaidDetail(v,arg)) {
      if (release) { await openPublicDetail(arg); return; }
      if (!cur || cur.b.address !== arg || force) await loadBounty(arg);
      if (viewOf()[0]==="bounty" && viewOf()[1]===arg) renderBounty();
    }
    if (v === "mine") { positions.sync(); await renderMine(); }
    if (v === "checker") await renderChecker();
    if (v === "treasury") await renderTreasury();
    if (v === "post" && !release) renderPost();
  } catch (e) {
    if (generation !== pageGeneration) return;
    if (v === "bounty" && (viewOf()[0]!=="bounty" || viewOf()[1]!==arg || isPaidDetail(v,arg))) return;
    if (v === "bounty") $("bounty").innerHTML = `<a class="back" href="/bounties">← All bounties</a><div class="empty-state">${esc(e.message)}</div>`;
    else if (v === "program") $("program").innerHTML = `<a class="back" href="${directoryHome}">← The directory</a><div class="empty-state">${esc(e.message)}</div>`;
    else if (v === "launch") { if (!force) $("launch").innerHTML = `<a class="back" href="${presalesHome}/">← Launches</a><div class="empty-state">${esc(e.message)}</div>`; }
    else if (v === "dir" && viewOf()[0] === "dir") {
      if (!$("dStatus")) $("dlist").insertAdjacentHTML("beforebegin", `<div id="dStatus" class="msg warn" role="alert">
        ${dir.loaded ? "Couldn’t refresh. Showing the last directory read." : "Couldn’t load the directory."}
        <button class="linkbtn" type="button">Try again</button></div>`);
      if (!dir.loaded) $("dlist").innerHTML = "";
      $("dStatus").querySelector("button").onclick = (e) => runButton(e.currentTarget, () => refreshView(true));
    } else toast("The backend did not answer", e.message, "bad");
  }
}
// Header context belongs to the current view. The market network is unrelated to a program or launch.
function updateNetwork() {
  const [view, arg] = viewOf();
  const isMarket = isMarketView(view);
  if (LAUNCH_HOST) return;
  const c = release && (isMarket || view === "free" || view === "invariants" || mainnetDirectory && ["program","dir","amm"].includes(view)) ? release.cluster
    : view === "launch" ? LAUNCH.shown(arg)
    : view === "program" ? (curProg?.key === arg && curProg?.data?.program?.cluster) || arg.split("/")[1] : isMarket ? C.cluster : null;
  const mainnet = c === "mainnet-beta", test = c === "devnet";
  $("cluster").hidden = (!release && view === "mine") || (!mainnet && !test);
  $("cluster").classList.toggle("test", test);
  $("cluster").textContent = mainnet ? "Mainnet" : "Devnet";
  $("cluster").title = mainnet ? "Mainnet · real funds" : "Devnet · test tokens";
  const note = $("betaNote");
  note.hidden = !(isMarket && test);
  note.textContent = note.hidden ? "" : ARCHIVE ? "Devnet archive · Test tokens only · Submissions paused" : `Devnet beta · Proof bounties use test tokens.${C.checking === "allow-list" ? " Proof checking is by invitation." : ""}`;
}
function route() {
  $("boot").hidden = true;
  const [v, arg] = viewOf();
  pageGeneration++;
  if (release && !isMarketView(v)) loadDirectoryConfig();
  if (release) {
    const key = location.pathname+location.search;
    if (ivPage && (v!=="invariants" || key!==ivPage.key)) { ivPage.dispose(); ivPage=null; }
    if (v==="invariants") {
      if(!ivPage) ivPage={...mountInvariants($("view-invariants"),release,{...sponsorContext(),go}),key};
      else ivPage.refresh();
    }
    if(proposalLoad && key!==proposalLoad.key){proposalLoad.controller.abort(); proposalLoad=null;}
    if (sponsorForm && (v !== "post" || sponsorForm.key !== key)) {
      sponsorForm.dispose();
      sponsorForm = null;
    }
    if (v === "post") {
      if (!sponsorForm) sponsorForm = {...mountSponsor($("view-post"),release,sponsorContext()),key};
      else sponsorForm.refresh();
    }
    if (freeForm && (v !== "free" || freeForm.key !== key)) {
      freeForm.dispose();
      freeForm = null;
    }
    if (v === "free") {
      if (!freeForm) {
        const {wallet,connect,readFile,read,signMessage} = sponsorContext();
        freeForm = {...mountFreeProof($("view-free"),release,{wallet,connect,readFile,read,signMessage,go},arg),key};
        if (arg) { curProg = null; dir.loaded = 0; }
      } else freeForm.refresh();
    }
    const params = new URLSearchParams(location.search);
    if(!proposalLoad && (v==="post" || (v==="free"&&!arg)) && params.has("statement")){
      const controller=new AbortController();
      proposalLoad={key,controller};
      loadProposal($("view-"+v),release,sponsorContext(),v==="post"?"sb":"fpStatement",
        params.get("statement"),params.get("program"),controller.signal);
    }
  }
  document.title = clientSite && LAUNCH_HOST ?
    (({new:"Create a Fair Launch",mine:"My Fair Launches",check:"Fair Launch checks",creator:"Creator history"})[String(arg || "").split("/")[0]] || "Fair Launches")+" · Lean Client" :
    LAUNCH_HOST ? LAUNCH_TITLE : v === "free" && arg ? "Proof receipt · Lean Proofs" : TITLES[v];
  for (const s of document.querySelectorAll(".view")) s.hidden = s.id !== `view-${v}`;
  const tab = LAUNCH_HOST ? ({ new: "lnew", mine: "lmine", check: "lcheck" }[String(arg || "").split("/")[0]] || "llist") : { post:"browse", bounty: "browse", program: "dir", amm:"dir", free:"dir" }[v] || v;
  if (clientSite && !LAUNCH_HOST) document.title = document.title.replace("Lean Proofs","Lean Client");
  const activeTab = clientSite && v==="free" && !arg ? "free" : tab;
  for (const a of document.querySelectorAll(clientSite ? ".section-nav a" : ".tabs a")) {
    if (a.dataset.view === activeTab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  syncPaidView(v,arg);
  if (v === "bounty" && !release && cur?.b.address !== arg) { cur = null; renderBounty(); }
  if (isPaidDetail(v,arg)) cur=null;
  if (v === "program" && curProg?.key !== arg) { curProg = null; renderProgram(); }
  if (v === "dir") renderDir();
  if (v !== "mine" && $("positions")) $("positions").open = false;
  updateNetwork();
  const chip = () => { if (viewOf()[0] === v) updateNetwork(); };
  const done = v === "launch" ? LAUNCH.show(arg, "nav").then(chip).catch((e) => { $("launch").innerHTML = `<a class="back" href="${presalesHome}/">← Launches</a><div class="empty-state">${esc(e.message)}</div>`; }) : refreshView().then(chip);
  if (v === "dir" && arg) {
    const target = $(arg);
    if (target instanceof HTMLDetailsElement) target.open = true;
    const reveal = () => { if (viewOf()[0] === v && viewOf()[1] === arg) target?.scrollIntoView({ block: "start" }); };
    reveal();
    done.then(reveal);
    const focus = arg === "list" ? $("lpAddr") : target instanceof HTMLDetailsElement ? target.querySelector("summary") : target;
    focus?.focus({ preventScroll: true });
  }
}
addEventListener("popstate", arrived);
setInterval(() => { for (const el of document.querySelectorAll("[data-until]")) el.textContent = rel(Number(el.dataset.until)); }, 1000);
setInterval(() => { if (document.visibilityState === "visible" && !document.querySelector("dialog[open]") && !["post"].includes(viewOf()[0]) && !(viewOf()[0] === "dir" && document.activeElement?.closest?.("#list")) && !["program","amm"].includes(viewOf()[0])) refreshView(true); }, 20000);

$("connect").onclick = async () => {
  if (user) { try { await wallet.features["standard:disconnect"]?.disconnect(); } catch {} wallet = account = user = null; store.set(walletPreference, ""); onWallet(); return; }
  askWallet();
};
$("txGo").onclick = () => $("txDialog").close("go");
for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
const root = document.documentElement;
function themeLabel() {
  const night = root.dataset.theme === "night", label = night ? "Use light theme" : "Use dark theme";
  $("theme").innerHTML = icon(night ? "sun" : "moon");
  $("theme").title = label;
  $("theme").setAttribute("aria-label", label);
}
$("theme").onclick = () => { root.dataset.theme = root.dataset.theme === "night" ? "blue" : "night"; store.set("theme", root.dataset.theme); themeLabel(); };
themeLabel();
walletLabel();
for (const el of document.querySelectorAll("[data-icon]")) el.outerHTML = icon(el.dataset.icon);
document.addEventListener("click", (e) => {
  const menu = document.querySelector(":is(.more-nav,.lc-more)[open]");
  if (menu && !e.target.closest(":is(.more-nav,.lc-more) > summary")) menu.open = false;
});
document.addEventListener("keydown", (e) => {
  const menu = document.querySelector(":is(.more-nav,.lc-more)[open]");
  if (menu && e.key === "Escape") { menu.open = false; menu.querySelector("summary").focus(); }
});
addEventListener("scroll", () => $("nav").classList.toggle("scrolled", scrollY > 8), { passive: true });
$("tExpiry").value = new Date(Date.now() + 30 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** The launch app's chrome: its name, its four pages, mainnet; the proofs site's pages are links out. */
function launchChrome() {
  document.documentElement.classList.add("launchapp");
  if (clientSite) {
    for (const v of document.querySelectorAll(".view")) if (v.id !== "view-launch") v.remove();
    C.cluster = "mainnet-beta";
    return;
  }
  const brand = $("nav").querySelector(".brand"); brand.setAttribute("aria-label", "Lean Launch"); brand.querySelector("span").textContent = "Lean Launch";
  $("nav").querySelector(".tabs").innerHTML = `<a href="/" data-view="llist">Fair Launches</a><a href="/new" data-view="lnew">Launch</a><a href="/mine" data-view="lmine">My Fair Launches</a><a href="/check" data-view="lcheck">Check</a><a class="amm-link" href="https://amm.leanclient.app/">AMM</a><a href="${esc(PROOFS_SITE)}/" class="cross-site">Proofs ↗</a>`;
  document.querySelector("footer .wrap > span").textContent = "Lean Launch · Fair Launches on Solana · open source";
  document.querySelector("footer nav").innerHTML = `<a href="/agents">For agents</a><a href="/check">What is checked</a><a href="${esc(PROOFS_SITE)}/">Lean Proofs</a><a href="${esc(PROOFS_SITE)}/#assumptions">Assumptions</a><a href="https://github.com/Lean-Client/lean-launch" target="_blank" rel="noopener">GitHub</a><a href="https://amm.leanclient.app" target="_blank" rel="noopener">Lean AMM</a>`;
  for (const v of document.querySelectorAll(".view")) if (v.id !== "view-launch") v.remove();
  C.cluster = "mainnet-beta";
}

(async () => {
  if (LAUNCH_HOST) { launchChrome(); $("cluster").remove(); route(); setTimeout(reconnect, 400); return; }
  if (ARCHIVE) {
    document.querySelector('.tabs [data-view="post"]')?.remove();
    $("bStats").hidden = true;
    if (release) {
      $("sbOpen").hidden = false;
      $("bLead").textContent = "Fund a specific claim about a mainnet program or solve one for SOL. Work with your wallet or an agent.";
      if (mainnetDirectory) {
        $("dCluster").hidden = true;
        $("dControls").hidden=$("dMethod").hidden=false;
        $("lpCluster").replaceChildren(new Option("Mainnet",release.cluster));
        $("lpCluster").disabled = true;
        $("sbDirectoryLinks").hidden = false;
        PIN = publicPin(release);
      }
      $("bToolbar").hidden = $("blist").hidden = true;
      $("positions").querySelector(".note").textContent = "Claim rewards or withdraw an existing mainnet stake.";
      $("view-checker").querySelector(".how li:last-child span").textContent =
        "The earliest accepted proof wins once all earlier submissions are resolved. The signer awards and releases this vault in one transaction.";
      $("watchCmd").closest(".sec").hidden = true;
      $("view-treasury").querySelector(".vhead p").textContent = "SOL fees from mainnet proof bounties.";
      $("view-treasury").querySelector(".stats").hidden = $("trBounties").closest(".sec").hidden = true;
    } else {
      $("proofHistory").hidden = false;
      $("bLead").textContent = "Explore completed bounties, inspect the checker’s verdicts or practice a Lean proof locally. Practice has no payout.";
      for (const button of $("fState").children) button.setAttribute("aria-pressed", String(button.dataset.v === "closed"));
    }
    if (!release && location.pathname === "/bounties/post") history.replaceState(null, "", "/bounties");
  }
  oldLink();
  if (!release) await loadDirectoryConfig();
  route();
  setTimeout(reconnect, 400);
})();

// The mainnet directory and checker use the enrolled mainnet API. No
// alternate directory can provide market settings to a public sponsor.
function loadDirectoryConfig() {
  return directorySettings ??= initDirectoryConfig();
}
async function initDirectoryConfig() {
  if (mainnetDirectory) {
    try {
      const c = await mainnetConfig();
      if (directoryConfig(release,c)) C = {...C,...c,cluster:release.cluster,config:release.config,market_program:release.market};
    } catch { directorySettings = null; }
    return;
  }
  try { C = { ...C, ...(await getJson("/api/config")) }; } catch (e) { toast("The backend did not answer", e.message, "bad"); }
  // the cluster is this site's (config.js), not the backend's: a backend of another cluster is said, and not believed
  if (cfg.cluster && C.cluster !== cfg.cluster) { toast("The backend serves another cluster", `It says ${C.cluster}; this site is for ${cfg.cluster}. The pages read and send on ${cfg.cluster} only; what the backend lists may not be there.`, "bad"); C.cluster = cfg.cluster; }
  // the market, its config and the $LEAN mint are the ones pinned in this site's config.js, whatever the backend
  // names (verify.js); every transaction this page builds uses them and the chain, never the backend's values
  {
    const named = { ...C, markets: C.markets };
    C.markets = Object.fromEntries(["devnet", "mainnet-beta"].map((k) => { const p = V.pinnedMarket(cfg.markets, k, named); return [k, p.market ? { ...(named.markets?.[k]?.market_program === p.market ? named.markets[k] : {}), market_program: p.market, config: p.config } : null]; }));
    const pin = V.pinnedMarket(cfg.markets, C.cluster, named);
    PIN = { market: pin.market, config: pin.config, mint: pin.mint };
    C.market_program = pin.market; C.config = pin.config; if (pin.mint) C.lean_mint = pin.mint;
    if (pin.problem) toast("The backend and this site disagree about the market", `${pin.problem}. The pinned one is used; what the backend lists may be of another program and cannot be funded from here.`, "bad");
  }
  loadInvited();
}
/** The wallet connected here before, silently, if it allows that. */
async function reconnect() {
  const last=store.get(walletPreference, "");
  const w = usable().find((x) => x.name === last);
  if (!w) return;
  try { const r = await w.features["standard:connect"].connect({ silent: true }); const acc = (r.accounts || w.accounts)[0]; if (acc && !wallet && last===store.get(walletPreference,"")) { wallet = w; account = acc; user = new PublicKey(acc.address); onWallet(); } } catch {}
}
