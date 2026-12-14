// The Lean Proofs market's on-chain interface (v3: open vaults, DESIGN.md §10) in JavaScript, with no dependencies (browser and Node): the market and
// treasury instructions as { programId, keys: [{ pubkey, isSigner, isWritable }], data: Uint8Array } (keys base58;
// `new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.keys.map(k => ({ ...k, pubkey: new
// PublicKey(k.pubkey) })), data: Buffer.from(i.data) })` for @solana/web3.js), decoders of the three accounts, the
// commitment, program addresses, and the few System / token instructions a page sends with them.
// DESIGN.md §2 and §10 are the reference; tests/market-js.mjs checks this file against the instructions
// and accounts of the LiteSVM tests (web/src/market-fixtures.json, `make fixtures`).
// In what the decoders return, lamport and token amounts are BigInt and times (unix seconds) are numbers; zero keys
// and hashes are null. The builders take numbers, BigInts or decimal strings.

export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const NATIVE_MINT = 'So11111111111111111111111111111111111111112';
export const CONFIG_SIZE = 296, BOUNTY_SIZE = 464, RECEIPT_SIZE = 80, TREASURY_SIZE = 336;
export const OPEN = 1, AWARDED = 2, REFUNDING = 3, PAID = 4, SOL = 0, LEAN = 1;
export const STATES = { 1: 'open', 2: 'awarded', 3: 'refunding', 4: 'paid' };
export const rent = (len) => BigInt((128 + len) * 6960);
export const BOUNTY_RENT = 4_120_320, RECEIPT_RENT = 1_447_680, TWO_YEARS = 63_158_400;
export const CONFIG_MAGIC = 'LPMCONF3', BOUNTY_MAGIC = 'LPMBNTY2', RECEIPT_MAGIC = 'LPMRCPT1';
// the superseded programs' accounts, read only so that their bounties can still be shown and ended: v1 (448-byte
// bounties) and v2 (the bounty of today under a 224-byte config; its canonical address and Post differ)
export const V1 = { CONFIG_SIZE: 200, BOUNTY_SIZE: 448, CONFIG_MAGIC: 'LPMCONF1', BOUNTY_MAGIC: 'LPMBNTY1' };
export const V2 = { CONFIG_SIZE: 224, CONFIG_MAGIC: 'LPMCONF2' };

// (22 on: this round's; the program's header is the reference)
export const MARKET_ERRORS = { 1: 'NotOpen', 2: 'NotAwarded', 3: 'TooLate', 4: 'TooEarly', 5: 'WrongChecker',
  6: 'WrongAdmin', 7: 'WrongAccount', 8: 'BadVault', 9: 'BadKind', 10: 'BadExpiry', 11: 'BadPayee', 12: 'BadIndex',
  13: 'HasSubmissions', 14: 'BadConfig', 18: 'BelowMin', 19: 'BadReceipt', 20: 'BadMint', 21: 'HasContributors' };
export const TREASURY_ERRORS = { 1: 'NotOpen', 4: 'TooEarly', 6: 'WrongAdmin', 7: 'WrongAccount', 8: 'BadVault',
  9: 'BadKind', 14: 'BadConfig', 15: 'BadAmount', 16: 'MinOutNotMet', 17: 'BelowBase' };

// ---------------------------------------------------------------- bytes, base58, sha256

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}
export function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error(`not base58: ${s}`); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
/** A 32-byte key or hash: base58 or 64 hex digits (a string), or bytes. */
export function key(k) {
  const b = typeof k !== 'string' ? Uint8Array.from(k) : /^[0-9a-f]{64}$/i.test(k)
    ? Uint8Array.from(k.match(/../g), (h) => parseInt(h, 16)) : b58decode(k);
  if (b.length !== 32) throw new Error(`not 32 bytes: ${k}`);
  return b;
}
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const K = Uint32Array.from([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
  0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1,
  0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354,
  0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585,
  0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee,
  0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
/** SHA-256 of bytes, synchronous. */
export function sha256(msg) {
  const len = msg.length, n = ((len + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
  m.set(msg); m[len] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(n - 4, len * 8); dv.setUint32(n - 8, Math.floor(len / 0x20000000));
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64), r = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + 4 * i);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = w[i - 16] + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + w[i - 7] + (r(b, 17) ^ r(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = k + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const t2 = (r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
  }
  const out = new Uint8Array(32), ov = new DataView(out.buffer);
  h.forEach((x, i) => ov.setUint32(4 * i, x));
  return out;
}

// ---------------------------------------------------------------- program addresses

const P = 2n ** 255n - 19n;
const pow = (b, e) => { let r = 1n; b %= P; for (; e > 0n; e >>= 1n, b = b * b % P) if (e & 1n) r = r * b % P; return r; };
const D = (P - 121665n) * pow(121666n, P - 2n) % P;
/** Is a 32-byte string an ed25519 point (as curve25519-dalek decompresses it)? */
export function onCurve(b) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
  y %= P;
  const y2 = y * y % P, u = (y2 - 1n + P) % P, v = (D * y2 + 1n) % P;
  const x = u * pow(v, 3n) % P * pow(u * pow(v, 7n), (P - 5n) / 8n) % P;
  const vx2 = v * x % P * x % P;
  return vx2 === u || vx2 === (P - u) % P;
}
export function createProgramAddress(seeds, programId) {
  const h = sha256(concat(...seeds.map((s) => Uint8Array.from(s)), key(programId), ascii('ProgramDerivedAddress')));
  return onCurve(h) ? null : b58encode(h);
}
export function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const a = createProgramAddress([...seeds, [bump]], programId);
    if (a) return [a, bump];
  }
  throw new Error('no program address');
}
/** A bounty's vault authority ["vlt1", bounty] and its bump. */
export const vaultAuth = (bounty, market) => findProgramAddress([ascii('vlt1'), key(bounty)], market);
/** A config's canonical base ["cbs1", config] and its bump: the address every canonical bounty of the config is
 * made from (the config records both: `canonBase`, `canonBump`). */
export const canonBase = (config, market) => findProgramAddress([ascii('cbs1'), key(config)], market);
/** The canonical bounty of a statement under `config`: { address, base, baseBump }. It has no bump of its own, so a
 * statement has exactly one: with seed = sha256([kind] ‖ program_id ‖ build_hash ‖ statement_hash ‖ env_hash), the
 * top bit of each byte cleared, the address is sha256(base ‖ seed ‖ market), System's address of an account made
 * with a seed from `base`, the config's canonical base. Hashes as hex or base58; null is 32 zeros. */
export function canonicalBounty({ market, config, kind, programId, buildHash, statementHash, envHash }) {
  const k32 = (h) => (h == null ? new Uint8Array(32) : key(h));
  const [base, baseBump] = canonBase(config, market);
  const seed = sha256(concat([Number(kind)], k32(programId), k32(buildHash), k32(statementHash), k32(envHash))).map((x) => x & 0x7f);
  return { address: b58encode(sha256(concat(key(base), seed, key(market)))), base, baseBump };
}
/** The treasury's authority ["trs1", treasury config] and its bump. */
export const treasuryAuth = (tconfig, treasury) => findProgramAddress([ascii('trs1'), key(tconfig)], treasury);
/** The associated token account of `owner` for `mint`. */
export const ataAddress = (owner, mint, tokenProgram = TOKEN_2022) =>
  findProgramAddress([key(owner), key(tokenProgram), key(mint)], ATA)[0];
/** sha256("lpm-commit-v1" ‖ bounty ‖ payee ‖ sha256(archive)), the bytes Submit carries. */
export const commitment = (bounty, payee, archiveSha256) =>
  sha256(concat(ascii('lpm-commit-v1'), key(bounty), key(payee), key(archiveSha256)));

// ---------------------------------------------------------------- encoding

const u8 = (v) => Uint8Array.of(Number(v));
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(v), true); return b; };
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const ix = (programId, keys, ...data) => ({
  programId, keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })), data: concat(...data) });

// ---------------------------------------------------------------- market instructions

const terms = ({ delay, grace, minSol = 0, minLean = 0, term }) => [u64(delay), u64(grace), u64(minSol), u64(minLean), u64(term)];
/** delay, grace, term in seconds; minSol (lamports) and minLean (base units): the least amount of one Contribute. */
export function initConfig({ market, admin, config, checker, feeVault, leanMint, ...t }) {
  const [base, bump] = canonBase(config, market);
  return ix(market, [[admin, true, false], [config, true, true], [checker, false, false], [feeVault, false, true],
    [leanMint, false, false], [base, false, true], [SYSTEM, false, false]], u8(0), ...terms(t), u8(bump));
}
/** `newAdmin` may be `admin`. A new checker and a new admin take effect only after the longer of the config's delay
 * before and after the call (DESIGN.md §10.5). */
export const setConfig = ({ market, admin, config, newAdmin, checker, feeVault, ...t }) =>
  ix(market, [[admin, true, false], [config, false, true], [newAdmin, false, false], [checker, false, false],
    [feeVault, false, true]], u8(1), ...terms(t));
/** kind 0 SOL; kind 1 $LEAN, with refundOwner (default: the sponsor), vault, vaultAuth and bump. programId may be
 * null (none). `canonical`: the bounty is the statement's canonical account (`canonicalBounty`), which does not sign
 * and is made by the program from the config's canonical base; the expiry is the program's (`now + term`): 0 is sent. */
export function post({ market, sponsor, bounty, config, kind, expiry = 0, programId, buildHash, statementHash, envHash,
  refundOwner, vault, vaultAuth: auth, bump = 0, canonical = false }) {
  const keys = [[sponsor, true, false], [bounty, !canonical, true], [config, false, false], [SYSTEM, false, false], [canonBase(config, market)[0], false, false]];
  if (Number(kind) === LEAN) keys.push([refundOwner ?? sponsor, false, false], [vault, false, false], [auth, false, true]);
  const k32 = (h) => (h == null ? new Uint8Array(32) : key(h));
  return ix(market, keys, u8(2), u8(kind), u8(Number(kind) === LEAN ? bump : 0), u64(canonical ? 0 : expiry), k32(programId),
    k32(buildHash), k32(statementHash), k32(envHash));
}
/** What a wallet signs (signMessage) when it uploads a statement package: these bytes. The backend and the checker
 * each verify the signature, and build the package only for a wallet on the allow-list (DESIGN.md §3.11). */
export const uploadMessage = (cluster, statementHash) =>
  ascii(`Lean Proof Market (${cluster})\nI am uploading this statement package for the checker's preflight.\nstatement: ${statementHash}\n`);

/** `payee` may be `prover`. It is passed writable: the program refuses here what Award would refuse (a SOL payee
 * that is the bounty, the sponsor or the fee vault, or that the runtime would not let be written; a $LEAN payee,
 * the winner's wallet, that is not a System-owned account). */
export const submit = ({ market, prover, bounty, payee, commitment: c, expectedIndex, expectedExpiry }) => {
  // The new program compares both values before incrementing the submission count.
  // Racing wallets must re-read the vault. An older signature cannot take a new place in the queue.
  const bound = expectedIndex !== undefined || expectedExpiry !== undefined;
  if (bound && (!Number.isSafeInteger(expectedIndex) || expectedIndex < 0 || expectedIndex >= 0xffffffff ||
      !Number.isSafeInteger(expectedExpiry) || expectedExpiry <= 0)) throw new Error('Expected submission index and vault expiry in Unix seconds.');
  return ix(market, [[prover, true, false], [bounty, false, true], [payee, false, true]], u8(3), key(c),
    ...(bound ? [u32(expectedIndex),u64(expectedExpiry)] : []));
};
/** `payee`: a SOL bounty's is the account Release pays (the program requires it writable here: an address the
 * runtime would not let be written is refused); a $LEAN bounty's is the winner's wallet, whose $LEAN accounts
 * Release may pay. For an instant SOL vault pass the expiry read from that vault. The
 * extra u64 binds the award to this posting across expiry, refund and repost. */
export const award = ({ market, checker, config, bounty, payee, index, commitment: c, verdictHash, expectedExpiry }) => {
  if (expectedExpiry !== undefined && (!Number.isSafeInteger(expectedExpiry) || expectedExpiry <= 0)) throw new Error('Expected vault expiry in Unix seconds.');
  return ix(market, [[checker, true, false], [config, false, false], [bounty, false, true], [payee, false, true]],
    u8(4), u32(index), key(c), key(verdictHash), ...(expectedExpiry === undefined ? [] : [u64(expectedExpiry)]));
};
export const veto = ({ market, admin, config, bounty }) =>
  ix(market, [[admin, true, false], [config, false, false], [bounty, false, true]], u8(5));
export const releaseSol = ({ market, bounty, winner, feeVault, sponsor }) =>
  ix(market, [[bounty, false, true], [winner, false, true], [feeVault, false, true], [sponsor, false, true]], u8(6));
/** `to`: any $LEAN token account that the bounty's recorded winner (a wallet) owns. */
export const releaseLean = ({ market, bounty, to, sponsor, vault, vaultAuth: auth, mint }) =>
  ix(market, [[bounty, false, true], [to, false, true], [sponsor, false, true], [vault, false, true],
    [auth, false, false], [mint, false, false], [TOKEN_2022, false, false]], u8(6));
/** The sponsor's refund, and the close once no receipt is left. A cancel when the sponsor signs (no submission and
 * no receipt yet), else after expiry + grace, or on a REFUNDING or PAID bounty (anyone). */
export const refundSol = ({ market, bounty, sponsor, sponsorSigns = false }) =>
  ix(market, [[bounty, false, true], [sponsor, sponsorSigns, true]], u8(7));
/** `to`: any $LEAN account that the bounty's refund_owner owns. */
export const refundLean = ({ market, bounty, sponsor, to, vault, vaultAuth: auth, mint, sponsorSigns = false }) =>
  ix(market, [[bounty, false, true], [sponsor, sponsorSigns, true], [to, false, true], [vault, false, true],
    [auth, false, false], [mint, false, false], [TOKEN_2022, false, false]], u8(7));
/** Adds `amount` lamports to an open SOL bounty; `receipt` is a new 80-byte account of the market (createAccount
 * in the same transaction) or the contributor's earlier receipt for this bounty. */
export const contributeSol = ({ market, contributor, bounty, receipt, config, amount }) =>
  ix(market, [[contributor, true, true], [bounty, false, true], [receipt, false, true], [config, false, false],
    [SYSTEM, false, false]], u8(8), u64(amount));
/** Adds `amount` $LEAN from `from`, the contributor's own token account, to an open $LEAN bounty's vault. */
export const contributeLean = ({ market, contributor, bounty, receipt, config, from, vault, mint, amount }) =>
  ix(market, [[contributor, true, false], [bounty, false, true], [receipt, false, true], [config, false, false],
    [from, false, true], [vault, false, true], [mint, false, false], [TOKEN_2022, false, false]], u8(8), u64(amount));
/** Settles a receipt (anyone): a SOL bounty's, or a PAID bounty's of either kind (the rent alone). */
export const refundContributionSol = ({ market, bounty, receipt, contributor }) =>
  ix(market, [[bounty, false, true], [receipt, false, true], [contributor, false, true]], u8(9));
/** Settles a $LEAN bounty's receipt (anyone); `to`: any $LEAN account the contributor owns. */
export const refundContributionLean = ({ market, bounty, receipt, contributor, to, vault, vaultAuth: auth, mint }) =>
  ix(market, [[bounty, false, true], [receipt, false, true], [contributor, false, true], [to, false, true],
    [vault, false, true], [auth, false, false], [mint, false, false], [TOKEN_2022, false, false]], u8(9));

/** Release of a bounty from its decoded record (`decodeBounty`); `mint` is the config's $LEAN mint. */
export function release(market, bounty, b, mint, to = null) {
  if (b.kind === SOL) return releaseSol({ market, bounty, winner: b.winner, feeVault: b.feeVault, sponsor: b.sponsor });
  const auth = createProgramAddress([ascii('vlt1'), key(bounty), [b.vaultBump]], market);
  // a $LEAN payout goes into `to`, by default the winner's associated token account (make it first if it is not
  // there: createAta is idempotent); a superseded program's winner is the token account itself
  return releaseLean({ market, bounty, to: to ?? (b.v1 ? b.winner : ataAddress(b.winner, mint)), sponsor: b.sponsor, vault: b.vault, vaultAuth: auth, mint });
}
/** Refund (or, with sponsorSigns, cancel) of a bounty from its decoded record; a $LEAN refund goes to `to`, by
 * default the associated token account of the bounty's refund_owner (make it first if it is not there:
 * `createAta({ payer, owner: b.refundOwner, mint })`, which does nothing when it is). */
export function refund(market, bounty, b, mint, sponsorSigns = false, to = null) {
  if (b.kind === SOL) return refundSol({ market, bounty, sponsor: b.sponsor, sponsorSigns });
  const auth = createProgramAddress([ascii('vlt1'), key(bounty), [b.vaultBump]], market);
  return refundLean({ market, bounty, sponsor: b.sponsor, to: to ?? ataAddress(b.refundOwner, mint), vault: b.vault, vaultAuth: auth, mint, sponsorSigns });
}
/** May the sponsor's Refund be sent at `now` (it then pays the sponsor's part; with no receipt left it closes)? */
export const refundDue = (b, now) => b.state === REFUNDING || b.state === PAID || (b.state === OPEN && now >= b.expiry + b.grace);
/** May a receipt of this bounty be settled at `now` (REFUNDING, OPEN past expiry + grace: its amount; PAID: its rent)? */
export const receiptDue = refundDue;
/** Contribute from the bounty's record: { ix, pre }: `pre` are the instructions to send before it in the same
 * transaction (the receipt's account when `receipt` is new: then `receipt` must sign). `existing`: the contributor's
 * receipt for this bounty if it has one (then nothing is created). $LEAN comes from the contributor's associated
 * token account unless `from` is given. */
export function contribute({ market, bounty, b, contributor, receipt, existing = false, amount, mint, from = null }) {
  const pre = existing ? [] : [createAccount({ from: contributor, to: receipt, space: RECEIPT_SIZE, owner: market })];
  const ixn = b.kind === SOL ? contributeSol({ market, contributor, bounty, receipt, config: b.config, amount })
    : contributeLean({ market, contributor, bounty, receipt, config: b.config, from: from ?? ataAddress(contributor, mint), vault: b.vault, mint, amount });
  return { pre, ix: ixn };
}
/** RefundContribution of a receipt (`r` from decodeReceipt, with its address) from the bounty's record: { ix, pre }.
 * For a $LEAN amount `pre` makes the contributor's associated token account if it is not there (`payer` pays). */
export function refundContribution({ market, bounty, b, r, mint, payer = null, to = null }) {
  if (b.kind === SOL || b.state === PAID) return { pre: [], ix: refundContributionSol({ market, bounty, receipt: r.address, contributor: r.contributor }) };
  const auth = createProgramAddress([ascii('vlt1'), key(bounty), [b.vaultBump]], market);
  return { pre: to || !payer ? [] : [createAta({ payer, owner: r.contributor, mint })],
    ix: refundContributionLean({ market, bounty, receipt: r.address, contributor: r.contributor, to: to ?? ataAddress(r.contributor, mint), vault: b.vault, vaultAuth: auth, mint }) };
}
/** The instructions that post a statement's canonical vault: the rent sent to its address, then Post; for $LEAN
 * the vault (the associated token account of its authority) is made first. The poster's own stake is a plain
 * transfer after these, as for any bounty. Returns { bounty, vault, ixs }. */
export function postCanonical({ market, sponsor, config, kind, programId, buildHash, statementHash, envHash, mint, refundOwner }) {
  const { address: bounty } = canonicalBounty({ market, config, kind, programId, buildHash, statementHash, envHash });
  const ixs = [transfer({ from: sponsor, to: bounty, lamports: BOUNTY_RENT })];
  const common = { market, sponsor, bounty, config, kind, programId, buildHash, statementHash, envHash, canonical: true };
  if (Number(kind) === SOL) return { bounty, vault: null, ixs: [...ixs, post(common)] };
  const [auth, bump] = vaultAuth(bounty, market), vault = ataAddress(auth, mint);
  return { bounty, vault, ixs: [...ixs, createAta({ payer: sponsor, owner: auth, mint }), post({ ...common, refundOwner, vault, vaultAuth: auth, bump })] };
}
/** getProgramAccounts filters: the receipts of a bounty, of a contributor, or of both. */
export const receiptFilters = ({ bounty = null, contributor = null } = {}) => [{ dataSize: RECEIPT_SIZE },
  ...(bounty ? [{ memcmp: { offset: 8, bytes: bounty } }] : []), ...(contributor ? [{ memcmp: { offset: 40, bytes: contributor } }] : [])];

// ---------------------------------------------------------------- treasury instructions

export const treasuryInit = ({ treasury, admin, tconfig, auth, wsol, leanAcct, leanMint, marketProgram, marketConfig,
  ammProgram, pool, buybackAuthority, bump, maxIn, interval }) =>
  ix(treasury, [[admin, true, false], [tconfig, true, true], [auth, false, true], [wsol, false, false], [leanAcct, false, false],
    [leanMint, false, false], [marketProgram, false, false], [marketConfig, false, false], [ammProgram, false, false],
    [pool, false, false], [buybackAuthority, false, false], [SYSTEM, false, false]], u8(0), u8(bump), u64(maxIn), u64(interval));
/** `newAdmin` may be `admin`. */
export const treasurySet = ({ treasury, admin, tconfig, newAdmin, buybackAuthority, maxIn, interval }) =>
  ix(treasury, [[admin, true, false], [tconfig, false, true], [newAdmin, false, false], [buybackAuthority, false, false]],
    u8(1), u64(maxIn), u64(interval));
/** vaultIn / vaultOut: the pool's vault A (wSOL) and vault B ($LEAN); ammAuth: the pool's authority. */
export const buyback = ({ treasury, buybackAuthority, tconfig, auth, wsol, leanAcct, ammProgram, pool, ammAuth, leanMint,
  vaultIn, vaultOut, amount, minOut }) =>
  ix(treasury, [[buybackAuthority, true, false], [tconfig, false, true], [auth, false, true], [wsol, false, true],
    [leanAcct, false, true], [ammProgram, false, false], [pool, false, true], [ammAuth, false, false], [NATIVE_MINT, false, false],
    [leanMint, false, false], [vaultIn, false, true], [vaultOut, false, true], [TOKEN, false, false], [TOKEN_2022, false, false],
    [SYSTEM, false, false]], u8(2), u64(amount), u64(minOut));
/** The bounty must name the treasury's authority as its refund_owner. */
export const fund = ({ treasury, admin, tconfig, auth, leanAcct, bounty, vault, leanMint, amount }) =>
  ix(treasury, [[admin, true, false], [tconfig, false, false], [auth, false, false], [leanAcct, false, true], [bounty, false, false],
    [vault, false, true], [leanMint, false, false], [TOKEN_2022, false, false]], u8(3), u64(amount));
/** Anyone: the whole balance of `from`, a Token-2022 account of the treasury's authority, into its $LEAN account. */
export const sweep = ({ treasury, tconfig, auth, from, leanAcct, leanMint }) =>
  ix(treasury, [[tconfig, false, false], [auth, false, false], [from, false, true], [leanAcct, false, true],
    [leanMint, false, false], [TOKEN_2022, false, false]], u8(4));

// ---------------------------------------------------------------- System and token instructions a page sends with them

/** A new account owned by `owner`, rent-exempt for `space` bytes (Post: the bounty, 464 bytes, owner the market). */
export const createAccount = ({ from, to, space, owner, lamports = rent(space) }) =>
  ix(SYSTEM, [[from, true, true], [to, true, true]], u32(0), u64(lamports), u64(space), key(owner));
export const transfer = ({ from, to, lamports }) => ix(SYSTEM, [[from, true, true], [to, false, true]], u32(2), u64(lamports));
export const transferChecked = ({ tokenProgram = TOKEN_2022, source, mint, dest, owner, amount, decimals }) =>
  ix(tokenProgram, [[source, false, true], [mint, false, false], [dest, false, true], [owner, true, false]],
    u8(12), u64(amount), u8(decimals));
export const createAta = ({ payer, owner, mint, tokenProgram = TOKEN_2022 }) =>
  ix(ATA, [[payer, true, true], [ataAddress(owner, mint, tokenProgram), false, true], [owner, false, false], [mint, false, false],
    [SYSTEM, false, false], [tokenProgram, false, false]], u8(1));

// ---------------------------------------------------------------- accounts

const view = (data) => new DataView(Uint8Array.from(data).buffer);
const k58 = (d, o) => b58encode(d.slice(o, o + 32));
const isZero = (d, o) => d.slice(o, o + 32).every((x) => x === 0);
const t64 = (v, o) => Number(v.getBigUint64(o, true)); // a time or a count of seconds
const magic = (s) => new DataView(ascii(s).buffer).getBigUint64(0, true);

/** The market's config (v3), or a superseded program's: v1 (`v1: true`, no minimums and no term) or v2 (`v2: true`,
 * no pending admin and no canonical base). `old` is true of both. */
export function decodeConfig(data) {
  const d = Uint8Array.from(data), v = view(d), is = (size, m) => d.length === size && v.getBigUint64(0, true) === magic(m);
  const v1 = is(V1.CONFIG_SIZE, V1.CONFIG_MAGIC), v2 = is(V2.CONFIG_SIZE, V2.CONFIG_MAGIC);
  if (!v1 && !v2 && !is(CONFIG_SIZE, CONFIG_MAGIC)) return null;
  const c = { admin: k58(d, 8), checker: k58(d, 40), feeVault: k58(d, 72), leanMint: k58(d, 104), leanDecimals: d[136],
    delay: t64(v, 144), grace: t64(v, 152), nextChecker: isZero(d, 160) ? null : k58(d, 160), nextFrom: t64(v, 192) };
  if (v1) return { ...c, v1: true, old: true };
  const c2 = { ...c, minSol: v.getBigUint64(200, true), minLean: v.getBigUint64(208, true), term: t64(v, 216) };
  if (v2) return { ...c2, v2: true, old: true };
  return { ...c2, canonBump: d[137], nextAdmin: isZero(d, 224) ? null : k58(d, 224), adminFrom: t64(v, 256), canonBase: k58(d, 264), hold: v.getUint32(140, true) };
}
/** The key Award accepts at unix time `now`: a pending checker counts from `nextFrom`. */
export const checkerAt = (c, now) => (c.nextFrom && now >= c.nextFrom ? c.nextChecker : c.checker);
/** The key Veto and SetConfig accept at unix time `now`: a pending admin counts from `adminFrom`. */
export const adminAt = (c, now) => (c.adminFrom && now >= c.adminFrom ? c.nextAdmin : c.admin);

/** A bounty's record; `address` (optional) is passed through. `receipts` is the number of receipts not yet settled
 * and `contributed` the sum of their amounts (0 once PAID). A superseded program's record (v1) has `v1: true`, no
 * receipts, and its key at 80 is the refund account itself (`refundOwner` holds it). */
export function decodeBounty(data, address = null) {
  const d = Uint8Array.from(data), v = view(d);
  const v1 = d.length === V1.BOUNTY_SIZE && v.getBigUint64(0, true) === magic(V1.BOUNTY_MAGIC);
  if (!v1 && (d.length !== BOUNTY_SIZE || v.getBigUint64(0, true) !== magic(BOUNTY_MAGIC))) return null;
  const opt = (o) => (isZero(d, o) ? null : k58(d, o)), h = (o) => (isZero(d, o) ? null : hex(d.slice(o, o + 32)));
  return { address, state: d[8], kind: d[9], vaultBump: d[10], submissions: v.getUint32(12, true), config: k58(d, 16),
    sponsor: k58(d, 48), refundOwner: k58(d, 80), vault: opt(112), feeVault: opt(144), base: v.getBigUint64(176, true),
    expiry: t64(v, 184), grace: t64(v, 192), delay: t64(v, 200),
    programId: opt(208), buildHash: h(240), statementHash: hex(d.slice(272, 304)), envHash: hex(d.slice(304, 336)),
    winner: opt(336), commitment: h(368), verdictHash: h(400), awardTime: t64(v, 432), awardIndex: v.getUint32(440, true),
    receipts: v1 ? 0 : t64(v, 448), contributed: v1 ? 0n : v.getBigUint64(456, true), ...(v1 ? { v1: true } : {}) };
}
/** A receipt: what `contributor` put into `bounty` (Contribute), or null. */
export function decodeReceipt(data, address = null) {
  const d = Uint8Array.from(data), v = view(d);
  if (d.length !== RECEIPT_SIZE || v.getBigUint64(0, true) !== magic(RECEIPT_MAGIC)) return null;
  return { address, bounty: k58(d, 8), contributor: k58(d, 40), amount: v.getBigUint64(72, true) };
}
/** Is `address` the canonical account of the bounty's own statement (kind and four hashes) under its config? */
export const isCanonical = (market, address, b) => !b.v1 && canonicalBounty({ market, config: b.config, kind: b.kind,
  programId: b.programId, buildHash: b.buildHash, statementHash: b.statementHash, envHash: b.envHash }).address === address;
/** A vault's parts from its escrow (SOL: the bounty's lamports above `base`; $LEAN: the vault's balance):
 * { total, contributed, sponsor } (the sponsor's part is what the escrow holds above the receipts' total). */
export function vaultParts(escrow, b) {
  const total = BigInt(escrow), c = BigInt(b.contributed ?? 0);
  return { total, contributed: c < total ? c : total, sponsor: total > c ? total - c : 0n };
}
/** A SOL bounty's reward and fee split at payout: a = lamports − base, fee ⌊a/20⌋, winner a − fee. */
export function solPayout(lamports, b) {
  const a = BigInt(lamports) - b.base;
  return { reward: a, fee: a / 20n, winner: a - a / 20n };
}

export function decodeTreasury(data) {
  const d = Uint8Array.from(data), v = view(d);
  if (d.length !== TREASURY_SIZE || v.getBigUint64(0, true) !== 0x31595352544d504cn) return null;
  return { admin: k58(d, 8), buybackAuthority: k58(d, 40), marketProgram: k58(d, 72), ammProgram: k58(d, 104),
    pool: k58(d, 136), wsol: k58(d, 168), leanAcct: k58(d, 200), leanMint: k58(d, 232), authBump: d[264],
    leanDecimals: d[265], base: v.getBigUint64(272, true), maxIn: v.getBigUint64(280, true),
    interval: t64(v, 288), lastBuyback: t64(v, 296), marketConfig: k58(d, 304) };
}

/** The index a Submit's log line gives ("Program log: 0x4c504d53, 0x<index>, 0x0, 0x0, 0x0"), or null. */
export function submitIndex(logLine) {
  const m = /^Program log: 0x4c504d53, 0x([0-9a-f]+), 0x0, 0x0, 0x0$/.exec(logLine);
  return m ? parseInt(m[1], 16) : null;
}
/** The indices the Submits of a transaction logged, in order. */
export const submitIndices = (logs) => (logs || []).map(submitIndex).filter((i) => i != null);

// ---------------------------------------------------------------- instructions read back (indexer, watchdog)

export const TAGS = ['InitConfig', 'SetConfig', 'Post', 'Submit', 'Award', 'Veto', 'Release', 'Refund', 'Contribute', 'RefundContribution'];
export const TREASURY_TAGS = ['Init', 'Set', 'Buyback', 'Fund', 'Sweep'];
const names = (keys, ...ns) => Object.fromEntries(ns.map((n, i) => [n, keys[i] ?? null]));
const LEAN_CLOSE = ['bounty', 'to', 'sponsor', 'vault', 'vaultAuth', 'mint', 'tokenProgram'];

/** A market instruction's data and account keys (base58, in order) read back: { name, ...fields, accounts }, or null
 * if the data is not one of the ten. A superseded program's instructions (v1 lengths) are read too (`v1: true`). */
export function decodeIx(data, keys) {
  const b = Uint8Array.from(data), v = view(b), tag = b[0];
  // v1: 17, 17 and a Post of 139 bytes with 3 or 7 accounts; v2: InitConfig 41, Post 140 with 4 or 7; v3 (today's):
  // InitConfig 42, Post 139 with 5 or 8
  const v1 = b.length === [17, 17, 139][tag] && (tag !== 2 || keys.length === 3 || keys.length === 7);
  const v2 = !v1 && ((tag === 0 && b.length === 41) || (tag === 2 && b.length === 140));
  const instantSubmit = tag === 3 && b.length === 45;
  if (instantSubmit && (keys.length !== 3 || v.getUint32(33, true) === 0xffffffff ||
    !Number.isSafeInteger(t64(v, 37)) || t64(v, 37) <= 0)) return null;
  const instantAward = tag === 4 && b.length === 77;
  if (instantAward && (!Number.isSafeInteger(t64(v, 69)) || t64(v, 69) <= 0)) return null;
  if (!v1 && !v2 && !instantSubmit && !instantAward && b.length !== [42, 41, 139, 33, 69, 1, 1, 1, 9, 1][tag]) return null;
  const name = TAGS[tag], a = (...ns) => names(keys, ...ns), h = (o) => (isZero(b, o) ? null : hex(b.slice(o, o + 32)));
  const terms = () => (v1 ? { delay: t64(v, 1), grace: t64(v, 9), v1: true }
    : { delay: t64(v, 1), grace: t64(v, 9), minSol: v.getBigUint64(17, true), minLean: v.getBigUint64(25, true), term: t64(v, 33) });
  switch (tag) {
    case 0: return { name, ...terms(), ...(v1 || v2 ? {} : { canonBump: b[41] }), accounts: a('admin', 'config', 'checker', 'feeVault', 'leanMint', 'canonBase', 'system') };
    case 1: return { name, ...terms(), accounts: a('admin', 'config', 'newAdmin', 'checker', 'feeVault') };
    case 2: return { name, kind: b[1], bump: b[2], expiry: t64(v, 3), programId: isZero(b, 11) ? null : k58(b, 11),
      buildHash: h(43), statementHash: hex(b.slice(75, 107)), envHash: hex(b.slice(107, 139)), ...(v1 ? { v1: true } : v2 ? { v2: true, bountyBump: b[139] } : {}),
      accounts: v1 ? (b[1] === LEAN ? a('sponsor', 'bounty', 'config', 'refundOwner', 'vault', 'vaultAuth', 'system') : a('sponsor', 'bounty', 'config'))
        : v2 ? (b[1] === LEAN ? a('sponsor', 'bounty', 'config', 'system', 'refundOwner', 'vault', 'vaultAuth') : a('sponsor', 'bounty', 'config', 'system'))
          : b[1] === LEAN ? a('sponsor', 'bounty', 'config', 'system', 'canonBase', 'refundOwner', 'vault', 'vaultAuth') : a('sponsor', 'bounty', 'config', 'system', 'canonBase') };
    case 3: return { name, commitment: hex(b.slice(1, 33)),
      ...(instantSubmit ? { expectedIndex: v.getUint32(33, true), expectedExpiry: t64(v, 37) } : {}),
      accounts: a('prover', 'bounty', 'payee') };
    case 4: return { name, index: v.getUint32(1, true), commitment: hex(b.slice(5, 37)), verdictHash: hex(b.slice(37, 69)),
      ...(instantAward ? { expectedExpiry: t64(v, 69) } : {}), accounts: a('checker', 'config', 'bounty', 'payee') };
    case 5: return { name, accounts: a('admin', 'config', 'bounty') };
    case 6: return { name, accounts: keys.length >= 7 ? a(...LEAN_CLOSE) : a('bounty', 'winner', 'feeVault', 'sponsor') };
    case 7: return { name, accounts: keys.length >= 7 ? a('bounty', 'sponsor', 'to', 'vault', 'vaultAuth', 'mint', 'tokenProgram') : a('bounty', 'sponsor') };
    case 8: return { name, amount: v.getBigUint64(1, true), accounts: keys.length >= 8
      ? a('contributor', 'bounty', 'receipt', 'config', 'from', 'vault', 'mint', 'tokenProgram') : a('contributor', 'bounty', 'receipt', 'config', 'system') };
    case 9: return { name, accounts: keys.length >= 8
      ? a('bounty', 'receipt', 'contributor', 'to', 'vault', 'vaultAuth', 'mint', 'tokenProgram') : a('bounty', 'receipt', 'contributor') };
  }
  return null;
}
/** A treasury instruction read back (Buyback and Fund with their fields; Init and Set by name). */
export function decodeTreasuryIx(data, keys) {
  const b = Uint8Array.from(data), v = view(b), name = TREASURY_TAGS[b[0]];
  if (!name) return null;
  if (b[0] === 2 && b.length === 17) return { name, amount: v.getBigUint64(1, true), minOut: v.getBigUint64(9, true), accounts: names(keys, 'authority', 'tconfig', 'auth', 'wsol', 'leanAcct') };
  if (b[0] === 3 && b.length === 9) return { name, amount: v.getBigUint64(1, true), accounts: { admin: keys[0], bounty: keys[4], vault: keys[5] } };
  if (b[0] === 4 && b.length === 1) return { name, accounts: names(keys, 'tconfig', 'auth', 'from', 'leanAcct') };
  return { name, accounts: {} };
}
/** Is this a base58 32-byte key? */
export const isKey = (s) => { try { return typeof s === 'string' && b58decode(s).length === 32; } catch { return false; } };

// Immutable mainnet Lighthouse. The funding policy permits only account
// data/info checks on the payer or vault and account-free clock assertions.
// Memory writes, closes, unknown variants and new targets are never allowed.
// Keep these instructions in the signed transaction and its simulation.
export const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export function fundingAssertion(data, keys, sponsor, bounty) {
  if (!(data instanceof Uint8Array) || data.length < 4 || data.length > 512 ||
      data[1] > 4 || !Array.isArray(keys)) return false;
  if (data[0] === 15) return keys.length === 0;
  return [2,3,5,6].includes(data[0]) && keys.length === 1 &&
    (keys[0] === sponsor || keys[0] === bounty);
}
