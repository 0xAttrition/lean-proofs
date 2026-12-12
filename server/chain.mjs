// What the backend and the watchdog share: a JSON-RPC client, reading the market's instructions out of a
// transaction, ed25519 with Node's crypto, a legacy transaction built and signed by hand, and the signed records
// (DESIGN.md §3.8). Node 20+, no dependencies.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { b58decode, b58encode, decodeIx, decodeTreasuryIx, submitIndices, SYSTEM, TOKEN_2022 } from "../web/src/market.js";

export const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ RPC

/** A client of one RPC node. `call` retries rate limits and transport failures (6 times, backing off). The URL can
 * hold a key: it is never printed, and errors say only the method. */
export function rpcClient(url, { timeout = 15000 } = {}) {
  let id = 0;
  async function once(method, params) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const j = await r.json().catch(() => null);
    if (!j) throw Object.assign(new Error(`${method}: http ${r.status}`), { retry: r.status === 429 || r.status >= 500 });
    if (j.error) throw Object.assign(new Error(`${method}: ${String(j.error.message).slice(0, 200)}`), { retry: /429|too many|rate/i.test(j.error.message), rpc: j.error });
    return j.result;
  }
  async function call(method, params = []) {
    for (let i = 0; ; i++) {
      try { return await once(method, params); } catch (e) {
        const transport = !e.rpc && !/http 4/.test(e.message);
        if (i >= 6 || !(e.retry || transport)) throw e;
        await sleep(300 * 2 ** i);
      }
    }
  }
  return { call, host: (() => { try { return new URL(url).host; } catch { return "(not a URL)"; } })() };
}

// ------------------------------------------------------------------ transactions

/** Every instruction of a transaction (getTransaction, encoding "json"), top level and inner, in order:
 * { program, keys: [base58], data: Uint8Array, inner: bool, top: index of its top-level instruction }. */
export function instructionsOf(tx) {
  const m = tx.transaction.message;
  const keys = [...m.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey)), ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const one = (ix, inner, top) => ({ program: keys[ix.programIdIndex], keys: ix.accounts.map((a) => keys[a]), data: b58decode(ix.data), inner, top });
  const out = [];
  m.instructions.forEach((ix, i) => {
    out.push(one(ix, false, i));
    for (const g of tx.meta?.innerInstructions ?? []) if (g.index === i) for (const x of g.instructions) out.push(one(x, true, i));
  });
  return { keys, list: out };
}

/** The instant program signs the expected index and expiry as instruction data, then
 * checks both on chain. A successful CPI can use a program-derived signer. Direct
 * submissions still need a transaction signer. Neither path needs log text. */
export function boundSubmits(tx, market) {
  if (!tx || tx.meta?.err !== null || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0) return [];
  const m = tx.transaction.message, required = m.header?.numRequiredSignatures;
  if (!Number.isInteger(required) || required < 1 || required > m.accountKeys.length ||
      tx.transaction.signatures?.length !== required) return [];
  const list = [];
  for (const ix of instructionsOf(tx).list) {
    if (ix.program !== market || ix.data.length !== 45 || ix.data[0] !== 3) continue;
    const data = decodeIx(ix.data,ix.keys);
    if (!data || ix.keys.some(k => !k) || !ix.inner && m.instructions[ix.top].accounts[0] >= required) continue;
    const { prover,bounty,payee } = data.accounts;
    list.push({ bounty,payee,prover,commitment:data.commitment,index:data.expectedIndex,
      expiry:data.expectedExpiry,blockTime:tx.blockTime });
  }
  return list;
}

/** The indices the market's own Submits logged, in order: only lines written while the market is the running
 * program (another program in the same transaction can log the same text). */
function marketSubmitIndices(logs, market) {
  const out = [], stack = [];
  for (const l of logs || []) {
    let x;
    if ((x = /^Program (\w+) invoke \[\d+\]$/.exec(l))) stack.push(x[1]);
    else if (/^Program \w+ (success|failed)/.test(l)) stack.pop();
    else if (stack.at(-1) === market) out.push(...submitIndices([l]));
  }
  return out;
}

/** The market's and treasury's instructions in one transaction, decoded (top level and inner; each carries
 * `market`, the program it was sent to), plus the plain transfers it makes (System transfer, Token-2022
 * transferChecked): money sent to an escrow outside Contribute. Submit indices are paired with the Submits in order. */
export function eventsOf(tx, sig, { market, treasury }) {
  if (!tx || tx.meta?.err) return [];
  const { keys, list } = instructionsOf(tx);
  const base = { sig, slot: tx.slot, time: tx.blockTime ?? null };
  const indices = marketSubmitIndices(tx.meta?.logMessages, market);
  const bal = (k) => { const i = keys.indexOf(k); return i < 0 ? null : { pre: BigInt(tx.meta.preBalances[i]), post: BigInt(tx.meta.postBalances[i]) }; };
  const tok = (k) => {
    const i = keys.indexOf(k), f = (l) => (l || []).find((x) => x.accountIndex === i);
    const a = f(tx.meta?.preTokenBalances), b = f(tx.meta?.postTokenBalances);
    return { pre: BigInt(a?.uiTokenAmount?.amount ?? 0), post: BigInt(b?.uiTokenAmount?.amount ?? 0) };
  };
  const out = [];
  let s = 0;
  for (const ix of list) {
    if (ix.program === market) {
      const d = decodeIx(ix.data, ix.keys);
      if (!d) continue;
      const e = { ...base, ...d, market };
      if (d.name === "Submit") {
        e.index = d.expectedIndex ?? indices[s] ?? null;
        s++;
      }
      if (d.name === "Release" || d.name === "Refund") {
        const b = bal(d.accounts.bounty);
        e.bountyLamports = b ? b.pre.toString() : null;
        e.bountyLeft = b ? b.post.toString() : null; // 0: the bounty account was closed by this instruction
        if (d.accounts.vault) { const t = tok(d.accounts.vault); e.tokens = (t.pre - t.post).toString(); e.vaultBefore = t.pre.toString(); }
        if (d.name === "Release" && !d.accounts.vault) { const w = bal(d.accounts.winner), f = bal(d.accounts.feeVault); e.paid = w ? (w.post - w.pre).toString() : null; e.fee = f ? (f.post - f.pre).toString() : null; }
        if (d.name === "Refund" && !d.accounts.vault) { const w = bal(d.accounts.sponsor); e.paid = w ? (w.post - w.pre).toString() : null; }
      }
      if (d.name === "Contribute") e.amount = d.amount.toString();
      if (d.name === "RefundContribution") {
        // what the contributor got back: tokens out of the vault ($LEAN), or lamports out of the bounty (SOL; a PAID bounty gives none)
        if (d.accounts.vault) e.amount = (() => { const t = tok(d.accounts.vault); return (t.pre - t.post).toString(); })();
        else { const b = bal(d.accounts.bounty); e.amount = b ? (b.pre - b.post).toString() : null; }
      }
      out.push(e);
    } else if (treasury && ix.program === treasury) {
      const d = decodeTreasuryIx(ix.data, ix.keys);
      if (!d) continue;
      const e = { ...base, ...d, treasury: true, amount: d.amount?.toString(), minOut: d.minOut?.toString() };
      if (d.name === "Buyback") { const t = tok(d.accounts.leanAcct); e.received = (t.post - t.pre).toString(); }
      out.push(e);
    } else if (ix.program === SYSTEM && ix.data.length === 12 && ix.data[0] === 2 && !ix.inner) {
      out.push({ ...base, name: "Transfer", from: ix.keys[0], to: ix.keys[1], amount: Buffer.from(ix.data).readBigUInt64LE(4).toString() });
    } else if (ix.program === TOKEN_2022 && ix.data.length === 10 && ix.data[0] === 12 && !ix.inner) {
      out.push({ ...base, name: "TokenTransfer", from: ix.keys[0], mint: ix.keys[1], to: ix.keys[2], amount: Buffer.from(ix.data).readBigUInt64LE(1).toString() });
    }
  }
  return out;
}

// ------------------------------------------------------------------ ed25519

const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex"), SPKI = Buffer.from("302a300506032b6570032100", "hex");
export const publicKeyObject = (pub) => createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(typeof pub === "string" ? b58decode(pub) : pub)]), format: "der", type: "spki" });
/** A signer from a 32-byte seed, or a Solana keypair file (64 numbers: seed ‖ public key). */
export function signer(seedOrFile) {
  const seed = typeof seedOrFile === "string" ? Buffer.from(JSON.parse(readFileSync(seedOrFile, "utf8"))).subarray(0, 32) : Buffer.from(seedOrFile);
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12);
  return { publicKey: b58encode(pub), sign: (msg) => sign(null, Buffer.from(msg), priv) };
}
export function verify58(pub, msg, sig) {
  try { return verify(null, Buffer.from(msg), publicKeyObject(pub), Buffer.from(sig)); } catch { return false; }
}

// ------------------------------------------------------------------ signed records (§3.8)

const PREFIX = { verdict: "lean-proof-market verdict v1\n", receipt: "lean-proof-market receipt v1\n" };
/** What a record's signature covers: 0xff ‖ prefix ‖ sha256(record bytes) (0xff never begins a transaction message). */
export const signedBytes = (hash, kind = "verdict") => Buffer.concat([Buffer.from([0xff]), Buffer.from(PREFIX[kind]), Buffer.from(hash)]);
/** A record (its exact bytes) checked: its hash, and whether `pub` signed it. Signatures as hex or base58. */
export function checkRecord(recordText, signature, pub, kind = "verdict") {
  const hash = sha256(Buffer.from(recordText, "utf8"));
  const sig = /^[0-9a-f]{128}$/i.test(signature || "") ? Buffer.from(signature, "hex") : (() => { try { return Buffer.from(b58decode(signature)); } catch { return Buffer.alloc(0); } })();
  return { hash: hash.toString("hex"), signed: sig.length === 64 && verify58(pub, signedBytes(hash, kind), sig) };
}

// ------------------------------------------------------------------ legacy transactions

const shortvec = (n) => { const out = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };

/** A legacy transaction of `ixs` (market.js shape), fee payer first, signed by `signers` (each { publicKey, sign }). */
export function buildTransaction(ixs, payer, blockhash, signers) {
  const metas = new Map([[payer, { s: true, w: true }]]);
  for (const ix of ixs) {
    for (const k of ix.keys) { const m = metas.get(k.pubkey) || { s: false, w: false }; m.s ||= k.isSigner; m.w ||= k.isWritable; metas.set(k.pubkey, m); }
    if (!metas.has(ix.programId)) metas.set(ix.programId, { s: false, w: false });
  }
  const all = [...metas.entries()], rank = ([k, m]) => (k === payer ? -1 : m.s ? (m.w ? 0 : 1) : m.w ? 2 : 3);
  all.sort((a, b) => rank(a) - rank(b));
  const keys = all.map(([k]) => k), signersN = all.filter(([, m]) => m.s).length;
  const header = Buffer.from([signersN, all.filter(([, m]) => m.s && !m.w).length, all.filter(([, m]) => !m.s && !m.w).length]);
  const body = ixs.map((ix) => Buffer.concat([Buffer.from([keys.indexOf(ix.programId)]), shortvec(ix.keys.length), Buffer.from(ix.keys.map((k) => keys.indexOf(k.pubkey))), shortvec(ix.data.length), Buffer.from(ix.data)]));
  const message = Buffer.concat([header, shortvec(keys.length), ...keys.map((k) => Buffer.from(b58decode(k))), Buffer.from(b58decode(blockhash)), shortvec(ixs.length), ...body]);
  const sigs = keys.slice(0, signersN).map((k) => { const s = signers.find((x) => x.publicKey === k); if (!s) throw new Error(`no signer for ${k}`); return s.sign(message); });
  return { message, bytes: Buffer.concat([shortvec(signersN), ...sigs, message]), signature: b58encode(sigs[0]) };
}
