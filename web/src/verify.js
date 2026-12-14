// What the page checks for itself, and every transaction it builds (DESIGN.md §10.11). The backend is an index:
// convenient, and not trusted where a wallet signs. A backend that lies could show the page of a hard statement over
// a bounty whose statement on chain is a trivial one, name a program of its own for a Refund, or a mint and a winner
// of its own for an account the visitor pays for. So nothing the wallet signs is built from what the backend said:
//   * the anchors are in the site's own config.js: per cluster the market program, its config and the $LEAN mint
//     (`markets`), and the nodes the page asks directly, not through the backend's relay (`verify`);
//   * every account is read from at least two of those nodes, which must give the same bytes (`rpcReader`);
//   * each action below reads the config and the bounty itself, requires them to be the pinned program's, and builds
//     its instructions from that read alone: the program id, the config, the mint, the sponsor, the winner, the vault
//     and every token account come from the pins and the chain. What the backend showed (`claim`) is only compared:
//     on a difference nothing is built.
// The page pays the rent of a token account only for the connected wallet itself, or for the vault of a bounty it
// posts. No dependencies beyond market.js, standard.js and @noble/curves (the checker's signature); the chain reader
// and fetch are parameters (web/test/verify.mjs).
import { ed25519 } from '@noble/curves/ed25519';
import * as M from './market.js';
import { descriptorHash, descriptor } from './standard.js';

const b64 = (s) => (typeof atob === 'function' ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : Uint8Array.from(Buffer.from(s, 'base64')));
const fail = (m) => { throw new Error(m); };
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the chain, read directly

/** One node's accounts at `addresses`, asked ten at a time (publicnode refuses getMultipleAccounts of more than about
 * fifteen with a 403: found 2026-12-11, reading Raydium's 26 fee tiers). */
async function ask(url, addresses, fetchFn, commitment) {
  const out = [];
  for (let i = 0; i < addresses.length; i += ASK_MAX) out.push(...(await askSome(url, addresses.slice(i, i + ASK_MAX), fetchFn, commitment)));
  return out;
}
const ASK_MAX = 10;
async function askSome(url, addresses, fetchFn, commitment) {
  const r = await fetchFn(url, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [addresses, { encoding: 'base64', commitment }] }) });
  if (r.ok === false) throw new Error(`the node answered ${r.status}`);
  const j = await r.json();
  if (j.error || !Array.isArray(j.result?.value) || j.result.value.length !== addresses.length) throw new Error("the node returned an incomplete account read");
  return j.result.value.map((v) => v && { owner: v.owner, lamports: BigInt(v.lamports), data: b64(v.data[0]), executable: !!v.executable });
}
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
/** The Clock sysvar changes every slot and nodes are a slot or two apart: two reads of it agree if both are the
 * sysvar's and their slots are within 150 and their times within 60 s (the first node's is used). */
const clockClose = (a, b) => { const v = (c) => new DataView(c.data.buffer, c.data.byteOffset, c.data.byteLength), s = (c) => v(c).getBigUint64(0, true), t = (c) => v(c).getBigInt64(32, true);
  return a.data.length === 40 && b.data.length === 40 && (s(a) > s(b) ? s(a) - s(b) : s(b) - s(a)) <= 150n && (t(a) > t(b) ? t(a) - t(b) : t(b) - t(a)) <= 60n; };
const agree = (x, y, addresses = []) => x.every((a, i) => (a === null) === (y[i] === null) && (a === null || (a.owner === y[i].owner && a.lamports === y[i].lamports && a.executable === y[i].executable
  && (sameBytes(a.data, y[i].data) || (addresses[i] === CLOCK && clockClose(a, y[i]))))));

/** A chain reader over nodes asked directly: read(addresses) → for each, { owner, lamports, data } or null. Every
 * node is asked; at least `min` (default 2) must answer, and all that answer must give the same owner, lamports and bytes for
 * every account (asked again after `retryMs`, then twice and three times that, if too few answer or they differ: public nodes limit bursts, and an account may have changed between two reads).
 * Otherwise it throws, and nothing is built: the check fails closed. `read.last`: { asked, answered } of the last read. */
export function rpcReader(urls, fetchFn = fetch, { min = 2, retryMs = 1500 } = {}) {
  const list = [...new Set(urls || [])];
  if (!(Number.isInteger(min) && min >= 1)) min = 2; // (a setting that is not a count is the safe one)
  const query = async (addresses, commitment) => {
    if (!list.length) fail('no node is configured for this page\'s own check of the chain');
    let why = '';
    for (let attempt = 0; attempt < 4; attempt++) { // public nodes limit bursts (429): wait longer each time
      if (attempt) await sleep(retryMs * attempt);
      const got = await Promise.allSettled(list.map((u) => ask(u, addresses, fetchFn, commitment)));
      const ok = got.map((g, i) => ({ g, u: list[i] })).filter((x) => x.g.status === 'fulfilled');
      read.last = { asked: list.length, answered: ok.map((x) => x.u) };
      if (ok.length < min) {
        why = ok.length ? `only ${ok.length} of the ${list.length} nodes this page asks answered (${got.find((g) => g.status === 'rejected')?.reason?.message || 'no answer'}), and ${min} must agree`
          : `none of the nodes this page asks answered (${got[0]?.reason?.message || 'no answer'})`;
        if (attempt && got.some(g=>g.status==="rejected" && g.reason?.name==="TimeoutError")) break;
        continue;
      }
      if (ok.every((x) => agree(ok[0].g.value, x.g.value, addresses))) return ok[0].g.value;
      why = 'the nodes this page asks gave different answers for the same account';
    }
    fail(`the chain could not be read for certain (${why}): nothing is sent without that check`);
  };
  const read = addresses => query(addresses, 'confirmed');
  read.finalized = addresses => query(addresses, 'finalized');
  read.genesisHash = async () => {
    const results = await Promise.allSettled(list.map(async url => {
      const result = await fetchFn(url, { method:'POST', headers:{ 'content-type':'application/json' },
        body:JSON.stringify({ jsonrpc:'2.0', id:1, method:'getGenesisHash', params:[] }) });
      const body = await result.json();
      if (body?.error || typeof body?.result !== 'string') fail('Missing genesis hash.');
      return body.result;
    }));
    const hashes = results.filter(x => x.status === 'fulfilled').map(x => x.value);
    if (hashes.length < min || new Set(hashes).size !== 1) fail('Could not confirm this network with the configured nodes.');
    return hashes[0];
  };
  return read;
}

// ---------------------------------------------------------------- the pins

/** The market the page uses on a cluster: { market, config, mint } as pinned in the site's config (config.js
 * `markets[cluster]`: { program, config, mint }), never the backend's word. `problem`: the backend names another
 * one. A cluster with no pin has no market (not deployed there): market null. */
export function pinnedMarket(pins, cluster, api) {
  const p = pins?.[cluster] || null;
  if (!p || !M.isKey(p.program) || !M.isKey(p.config) || !M.isKey(p.mint)) return { market: null, config: null, mint: null, problem: null };
  const named = api?.markets?.[cluster] ?? (api?.cluster === cluster && api?.market_program ? { market_program: api.market_program, config: api.config } : null);
  const mintNamed = api?.cluster === cluster ? api?.lean_mint : null;
  const problem = named && (named.market_program !== p.program || named.config !== p.config)
    ? `the backend names the market ${named.market_program} (config ${named.config}); this site is pinned to ${p.program} (config ${p.config})`
    : mintNamed && mintNamed !== p.mint ? `the backend names the $LEAN mint ${mintNamed}; this site is pinned to ${p.mint}` : null;
  return { market: p.program, config: p.config, mint: p.mint, problem };
}
const needPin = (pin) => (pin?.market && pin.config && pin.mint ? pin : fail('no market is pinned for this cluster: nothing can be sent'));

/** The pinned config as it is on chain: the pinned program's, of today's layout, naming the pinned mint. */
export function checkConfig(pin, account) {
  needPin(pin);
  if (!account) fail('the market\'s config is not on chain');
  if (account.owner !== pin.market) fail(`the config account belongs to ${account.owner}, not to the pinned market program`);
  const c = M.decodeConfig(account.data);
  if (!c || c.old) fail('the config account is not a config of the pinned market program');
  if (c.leanMint !== pin.mint) fail(`the config on chain names the $LEAN mint ${c.leanMint}; this site is pinned to ${pin.mint}`);
  if (c.canonBase !== M.canonBase(pin.config, pin.market)[0]) fail('the config on chain does not record its own canonical base');
  return c;
}

// ---------------------------------------------------------------- a bounty, as read

const same = (a, b) => (a ?? null) === (b ?? null);
/** One bounty account, as read, against the pinned market and what the backend claimed (its bounty view: kind
 * "sol"/"lean", sponsor, program_id, build_hash, statement_hash, env_hash, expiry, grace, delay, canonical; a field
 * left out is not compared). → { ok, problems, onchain, canonical }: `onchain` is the decoded account (null if it is
 * not a bounty of the market), `canonical` whether the address is the one its own fields derive. What changes while
 * a bounty lives (its state, its receipts, what is in it) is not compared: the page shows the chain's. */
export function checkBounty({ market, config, address, account, claim = {} }) {
  const problems = [];
  if (!market || !config) return { ok: false, problems: ['no market is pinned for this cluster'], onchain: null, canonical: false };
  if (!account) return { ok: false, problems: ['there is no account at this address on chain'], onchain: null, canonical: false };
  if (account.owner !== market) return { ok: false, problems: [`the account belongs to ${account.owner}, not to the market program ${market}`], onchain: null, canonical: false };
  const b = M.decodeBounty(account.data, address);
  if (!b || b.v1) return { ok: false, problems: ['the account is not a bounty of the market program'], onchain: null, canonical: false };
  if (b.config !== config) problems.push(`the bounty is under the config ${b.config}, not the market's ${config}`);
  const canonical = M.isCanonical(market, address, b);
  const diff = (what, shown, real) => { if (shown !== undefined && !same(shown, real)) problems.push(`${what}: the backend shows ${shown ?? 'none'}, the chain has ${real ?? 'none'}`); };
  diff('token', claim.kind, b.kind === M.LEAN ? 'lean' : 'sol');
  diff('sponsor', claim.sponsor, b.sponsor);
  diff('program', claim.program_id, b.programId);
  diff('build hash', claim.build_hash, b.buildHash);
  diff('statement hash', claim.statement_hash, b.statementHash);
  diff('environment hash', claim.env_hash, b.envHash);
  // the terms a contributor reads before funding: when it ends, how long after that the refunds open, the veto window
  diff('expiry', claim.expiry == null ? claim.expiry : Number(claim.expiry), b.expiry);
  diff('grace (seconds after expiry until refunds)', claim.grace == null ? claim.grace : Number(claim.grace), b.grace);
  diff('veto window (seconds)', claim.delay == null ? claim.delay : Number(claim.delay), b.delay);
  if (claim.canonical && !canonical) problems.push(`the backend calls it the statement's canonical vault; the address its on-chain statement derives is ${M.canonicalBounty({ market, config: b.config, kind: b.kind, programId: b.programId, buildHash: b.buildHash, statementHash: b.statementHash, envHash: b.envHash }).address}`);
  return { ok: problems.length === 0, problems, onchain: { ...b, lamports: account.lamports }, canonical };
}

/** Several bounties in one read: Map(address → checkBounty's answer). `items`: [{ address, claim }]. */
export async function verifyBounties({ read, market, config, items }) {
  const out = new Map();
  if (!items.length) return out;
  const accounts = await read(items.map((x) => x.address));
  items.forEach((x, i) => out.set(x.address, checkBounty({ market, config, address: x.address, account: accounts[i], claim: x.claim })));
  return out;
}

/** The statement's files as the page shows them, against the bounty on chain: every file whose text is shown hashes
 * to its own sha256, the manifest of all files ("<sha256>  <path>" lines, in the package's order) hashes to the
 * statement hash on chain, and a `program.so` is the build pinned on chain. → { ok, problems, meta }: `meta` is the
 * package's own bounty.json (its title, its campaign), which the statement hash covers. */
export function checkStatementFiles(files, onchain) {
  const problems = [], enc = new TextEncoder();
  if (!Array.isArray(files) || !files.length) return { ok: false, problems: ['the backend gave no files for this statement'], meta: null };
  // (a path is one line of the manifest: one with a line break or a control character could stand for several)
  for (const f of files) if (typeof f.path !== 'string' || !f.path || /[\u0000-\u001f\u007f]/.test(f.path) || !/^[0-9a-f]{64}$/.test(f.sha256 || '')) problems.push(`a file entry is not one file (${JSON.stringify(String(f.path)).slice(0, 60)})`);
  // the statement itself must be shown: a package whose Bounty.lean is withheld is not one a contributor can read
  if (!files.some((f) => f.path === 'Bounty.lean' && typeof f.text === 'string')) problems.push('the statement itself (Bounty.lean) is not shown');
  for (const f of files) if (f.text != null && M.hex(M.sha256(enc.encode(f.text))) !== f.sha256) problems.push(`${f.path}: the text shown is not the file the statement hash covers`);
  const manifest = files.map((f) => `${f.sha256}  ${f.path}\n`).join('');
  if (M.hex(M.sha256(enc.encode(manifest))) !== onchain.statementHash) problems.push('the files shown are not the statement of this bounty: their hash is not the statement hash on chain');
  const so = files.find((f) => f.path === 'program.so');
  if (!same(so ? so.sha256 : null, onchain.buildHash)) problems.push('the pinned build of the files shown is not the build hash on chain');
  let meta = null;
  if (!problems.length) { try { const j = JSON.parse(files.find((f) => f.path === 'bounty.json')?.text ?? 'null'); if (j && typeof j === 'object') meta = j; } catch { /* no usable bounty.json: no title of the package's own */ } }
  return { ok: problems.length === 0, problems, meta };
}

/** A record of the checker (its exact text and signature, base58 or hex) against the checker key in force of the
 * config on chain (`checkerAt`: a pending key is not in force yet), of the `kind` asked for ("preflight": a check
 * verdict is no preflight), about the statement hash of the bounty on chain, and, given the bounty (`onchain`) and
 * the site's cluster, of its environment, its build and that cluster. → { ok, record (parsed), why }. Only then are
 * the kernel's print, the flags and the sanity results it carries the checker's word; otherwise the backend's. */
export function checkRecord({ text, signature, config, statementHash = null, kind = null, onchain = null, cluster = null, now = Math.floor(Date.now() / 1000) }) {
  try {
    const sig = /^[0-9a-f]{128}$/i.test(signature || '') ? Uint8Array.from(signature.match(/../g), (h) => parseInt(h, 16)) : M.b58decode(signature || '');
    if (sig.length !== 64) return { ok: false, record: null, why: 'no signature' };
    const hash = M.sha256(new TextEncoder().encode(text));
    const msg = Uint8Array.from([0xff, ...new TextEncoder().encode('lean-proof-market verdict v1\n'), ...hash]);
    const k = M.checkerAt(config, now);
    if (!k || !(() => { try { return ed25519.verify(sig, msg, M.key(k)); } catch { return false; } })()) return { ok: false, record: null, why: 'not signed by the checker key in force of the config on chain' };
    const record = JSON.parse(text);
    if (kind && record.kind !== kind) return { ok: false, record: null, why: `the record is a ${record.kind} record, not a ${kind}` };
    if (statementHash && record.statement_hash !== statementHash) return { ok: false, record: null, why: 'the record is about another statement' };
    if (onchain && record.env_hash !== onchain.envHash) return { ok: false, record: null, why: 'the record is about another environment than the bounty\'s' };
    if (onchain && (record.build_hash || null) !== (onchain.buildHash || null)) return { ok: false, record: null, why: 'the record is about another build than the bounty pins' };
    if (cluster && record.cluster !== cluster) return { ok: false, record: null, why: `the record is of ${record.cluster}, not ${cluster}` };
    return { ok: true, record, why: null };
  } catch (e) { return { ok: false, record: null, why: e.message }; }
}

/** Is the bounty on chain the standard slot the descriptor says (standard.js: the standard's own text of a slot
 * statement)? The statement hash is recomputed from the descriptor; its program and code hash must be the bounty's
 * program id and build hash. → { standard, slot, adapter } or { problem }: no label on a difference. */
export function verifiedSlot(onchain, d) {
  let c;
  try { c = descriptor(d); } catch (e) { return { problem: `not a standard statement: ${e.message}` }; }
  if (descriptorHash(c) !== onchain.statementHash) return { problem: 'the statement hash on chain is not this standard slot\'s' };
  if (c.program !== onchain.programId) return { problem: 'the standard statement is about another program than the bounty names' };
  if (c.code_sha256 !== onchain.buildHash) return { problem: 'the standard statement is about other code than the bounty pins' };
  return { standard: c.standard, slot: c.slot, adapter: c.adapter, cluster: c.cluster };
}

// ---------------------------------------------------------------- what the wallet signs: built from the chain alone

const token = (acct, mint, owner) => !!acct && acct.owner === M.TOKEN_2022 && acct.data.length >= 165 && M.b58encode(acct.data.slice(0, 32)) === mint && acct.data[108] === 1
  && (owner == null || M.b58encode(acct.data.slice(32, 64)) === owner);
const amountOf = (acct) => new DataView(Uint8Array.from(acct.data.slice(64, 72)).buffer).getBigUint64(0, true);
const vaultAuthOf = (pin, address, b) => M.createProgramAddress([Uint8Array.from('vlt1', (c) => c.charCodeAt(0)), M.key(address), [b.vaultBump]], pin.market);

/** The config and one bounty, read together and checked; throws with every difference from `claim`. `more`:
 * further addresses to read in the same call (returned in `rest`, in order). */
export async function readBounty({ read, pin, address, claim = {}, more = [] }) {
  needPin(pin);
  if (!M.isKey(address)) fail('not an address');
  const [c, a, ...rest] = await read([pin.config, address, ...more]);
  const cfg = checkConfig(pin, c);
  const v = checkBounty({ market: pin.market, config: pin.config, address, account: a, claim });
  if (!v.ok) fail(`This bounty is not what the page showed; nothing was sent. ${v.problems.join('; ')}`);
  if (v.onchain.kind === M.LEAN && !v.onchain.vault) fail('the bounty on chain has no vault');
  return { cfg, b: v.onchain, canonical: v.canonical, rest };
}

/** Where a $LEAN amount owed to `owner` goes: its associated token account. If that is not there, the page makes it
 * only when `owner` is the connected wallet (`me`), which then pays its rent: never for anyone else. When nothing is
 * owed (`owed` 0) the program does not look at the destination: the address is passed as it is. → { to, pre }. */
function leanDest({ pin, owner, me, ata, owed, what }) {
  const to = M.ataAddress(owner, pin.mint);
  if (owed === 0n || token(ata, pin.mint, owner)) return { to, pre: [] };
  if (ata) fail(`the account at ${to} is not a $LEAN account of ${owner}`);
  if (owner !== me) fail(`${what} is paid into a $LEAN account of ${owner}, which has none. Only that wallet makes one from here (it pays that account's rent, about 0.002 SOL, and owns it): connect it and press again.`);
  return { to, pre: [M.createAta({ payer: me, owner: me, mint: pin.mint })] };
}

/** Contribute: { ixs, newReceipt, onchain, canonical }. The bounty must be what the page showed (`claim`), OPEN and
 * not expired; the amount at least the config's minimum; `existing` (the wallet's earlier receipt, as the backend
 * names it) must be this bounty's and this wallet's on chain, else `receipt` (a new address, which must sign) is
 * made; $LEAN comes from the wallet's own associated account, which must hold the amount. */
export async function fundTx({ read, pin, address, claim, contributor, receipt, existing = null, amount, now = Math.floor(Date.now() / 1000) }) {
  const from = M.ataAddress(contributor, needPin(pin).mint);
  const { cfg, b, canonical, rest: [ex, src] } = await readBounty({ read, pin, address, claim, more: [existing || M.SYSTEM, from] });
  if (b.state !== M.OPEN || now >= b.expiry) fail('This vault takes no more contributions (on chain it is not open, or its submissions have closed).');
  const amt = BigInt(amount), least = b.kind === M.LEAN ? cfg.minLean : cfg.minSol;
  if (amt <= 0n || amt < least) fail(`One contribution is at least ${least} (in the token's smallest unit).`);
  if (existing) {
    const r = ex && ex.owner === pin.market ? M.decodeReceipt(ex.data, existing) : null;
    if (!r || r.bounty !== address || r.contributor !== contributor) fail('The receipt the backend names is not this wallet\'s receipt for this bounty; nothing was sent.');
  }
  if (b.kind === M.LEAN && !(token(src, pin.mint, contributor) && amountOf(src) >= amt)) fail('Your $LEAN account does not hold that much.');
  const r = existing || receipt;
  const pre = existing ? [] : [M.createAccount({ from: contributor, to: receipt, space: M.RECEIPT_SIZE, owner: pin.market })];
  const ix = b.kind === M.SOL ? M.contributeSol({ market: pin.market, contributor, bounty: address, receipt: r, config: pin.config, amount: amt })
    : M.contributeLean({ market: pin.market, contributor, bounty: address, receipt: r, config: pin.config, from, vault: b.vault, mint: pin.mint, amount: amt });
  return { ixs: [...pre, ix], newReceipt: !existing, onchain: b, canonical };
}

/** Release of an awarded bounty whose veto window is over (anyone): { ixs, onchain, topUp }. A SOL payout (or fee)
 * below the rent of an empty account, into an account that holds nothing, is refused by the runtime: the sender's
 * wallet (`me`) then adds what is missing in the same transaction (`topUp`, lamports; the crank does not for small
 * payouts: the third red team's M4). */
export async function releaseTx({ read, pin, address, me, now = Math.floor(Date.now() / 1000) }) {
  const { b } = await readBounty({ read, pin, address });
  if (b.state !== M.AWARDED) fail('On chain this bounty is not awarded.');
  if (now < b.awardTime + b.delay) fail('The veto window is not over yet.');
  if (b.kind === M.SOL) {
    const [wa, fa] = await read([b.winner, b.feeVault]);
    const a = BigInt(b.lamports) - BigInt(b.base), fee = a / 20n, pay = a - fee, min0 = M.rent(0), ups = [];
    const empty = (x) => !x || BigInt(x.lamports) === 0n;
    if (pay > 0n && pay < min0 && empty(wa)) ups.push({ to: b.winner, lamports: min0 - pay });
    if (fee > 0n && fee < min0 && empty(fa)) ups.push({ to: b.feeVault, lamports: min0 - fee });
    if (ups.length && !M.isKey(me)) fail('This payout needs a top-up from the wallet that sends it: connect a wallet.');
    return { ixs: [...ups.map((u) => M.transfer({ from: me, to: u.to, lamports: u.lamports })), M.releaseSol({ market: pin.market, bounty: address, winner: b.winner, feeVault: b.feeVault, sponsor: b.sponsor })],
      onchain: b, topUp: ups.reduce((n, u) => n + u.lamports, 0n) };
  }
  const [vault, ata] = await read([b.vault, M.ataAddress(b.winner, pin.mint)]);
  if (!token(vault, pin.mint)) fail('the bounty\'s vault is not a $LEAN account');
  const d = leanDest({ pin, owner: b.winner, me, ata, owed: amountOf(vault), what: 'The payout' });
  return { ixs: [...d.pre, M.releaseLean({ market: pin.market, bounty: address, to: d.to, sponsor: b.sponsor, vault: b.vault, vaultAuth: vaultAuthOf(pin, address, b), mint: pin.mint })], onchain: b };
}

/** The sponsor's Refund, the close, or (with `cancel`) the sponsor's cancel: { ixs, onchain }. */
export async function refundTx({ read, pin, address, me, cancel = false, now = Math.floor(Date.now() / 1000) }) {
  const { b } = await readBounty({ read, pin, address });
  if (cancel) {
    if (b.sponsor !== me) fail('Only the sponsor cancels a bounty.');
    if (b.state !== M.OPEN || b.submissions !== 0 || b.receipts !== 0) fail('On chain this bounty has a submission or a contributor (or is not open): it cannot be cancelled.');
  } else if (!M.refundDue(b, now)) fail('On chain this bounty cannot be refunded yet.');
  if (b.kind === M.SOL) return { ixs: [M.refundSol({ market: pin.market, bounty: address, sponsor: b.sponsor, sponsorSigns: cancel })], onchain: b };
  const [vault, ata] = await read([b.vault, M.ataAddress(b.refundOwner, pin.mint)]);
  if (!token(vault, pin.mint)) fail('the bounty\'s vault is not a $LEAN account');
  const owed = amountOf(vault) - (b.state === M.PAID ? 0n : b.contributed);
  const d = leanDest({ pin, owner: b.refundOwner, me, ata, owed: owed > 0n ? owed : 0n, what: 'The sponsor\'s part' });
  return { ixs: [...d.pre, M.refundLean({ market: pin.market, bounty: address, sponsor: b.sponsor, to: d.to, vault: b.vault, vaultAuth: vaultAuthOf(pin, address, b), mint: pin.mint, sponsorSigns: cancel })], onchain: b };
}

/** RefundContribution of one receipt (anyone): { ixs, onchain, receipt, paid } (`paid`: the bounty was paid out, so
 * only the receipt's rent comes back). The receipt must be the market's and name this bounty. */
export async function receiptTx({ read, pin, address, receipt, me, now = Math.floor(Date.now() / 1000) }) {
  const { b, rest: [ra] } = await readBounty({ read, pin, address, more: [receipt] });
  const r = ra && ra.owner === pin.market ? M.decodeReceipt(ra.data, receipt) : null;
  if (!r || r.bounty !== address) fail('That is not a receipt of this bounty on chain.');
  if (!M.receiptDue(b, now)) fail('On chain this bounty\'s receipts cannot be settled yet.');
  if (b.kind === M.SOL || b.state === M.PAID) return { ixs: [M.refundContributionSol({ market: pin.market, bounty: address, receipt, contributor: r.contributor })], onchain: b, receipt: r, paid: b.state === M.PAID };
  const [ata] = await read([M.ataAddress(r.contributor, pin.mint)]);
  const d = leanDest({ pin, owner: r.contributor, me, ata, owed: r.amount, what: 'The refund' });
  return { ixs: [...d.pre, M.refundContributionLean({ market: pin.market, bounty: address, receipt, contributor: r.contributor, to: d.to, vault: b.vault, vaultAuth: vaultAuthOf(pin, address, b), mint: pin.mint })], onchain: b, receipt: r, paid: false };
}

/** Submit (the commitment of an archive to a payee): { ixs, commitment (hex), onchain }. The payee is refused here
 * as the program refuses it: of a SOL bounty, the bounty, its sponsor or its fee vault; of a $LEAN bounty, anything
 * but a wallet (an account the System program owns, or none yet): a token account or a program's account as the
 * winner would own a $LEAN account nobody can sign for. */
export async function submitTx({ read, pin, address, claim = {}, prover, payee, archiveSha256, now = Math.floor(Date.now() / 1000) }) {
  if (!M.isKey(payee)) fail('The payee is not an address.');
  const { b, cfg, canonical, rest: [p] } = await readBounty({ read, pin, address, claim, more: [payee] });
  if (b.state !== M.OPEN || now >= b.expiry) fail('On chain this bounty takes no more submissions.');
  if (b.kind === M.SOL && [address, b.sponsor, b.feeVault].includes(payee)) fail('That payee is refused: the bounty, its sponsor and the fee vault cannot be paid.');
  if (b.kind === M.LEAN && p && p.owner !== M.SYSTEM) fail('The payee of a $LEAN bounty is a wallet (the wallet whose $LEAN account is paid), not a token account or a program\'s account: name your wallet.');
  const c = M.commitment(address, payee, archiveSha256);
  // Bind the slot in the queue to the same chain read as the terms. A racing
  // transaction gets a retry instead of silently moving to another index.
  const binding = canonical && b.kind === M.SOL && b.delay === 0
    ? { expectedIndex: b.submissions, expectedExpiry: b.expiry } : {};
  return { ixs: [M.submit({ market: pin.market, prover, bounty: address, payee, commitment: c, ...binding })],
    commitment: M.hex(c), onchain: b, cfg, ...binding };
}

/** Post: { ixs, bounty, vault, canonical }. `statement`: { programId, buildHash, statementHash, envHash } of the
 * package the visitor chose (hashed in the browser). Canonical: the statement's own address under the pinned config
 * (refused if a bounty is there already); else `bounty` is a new address, which must sign, with `expiry`. `stake`
 * goes in by a plain transfer (the sponsor's part); a $LEAN stake comes from the sponsor's associated account, and
 * the vault (the associated account of the bounty's authority) is made by the sponsor, who gets its rent back. */
export async function postTx({ read, pin, sponsor, kind, statement, canonical, bounty = null, expiry = 0, stake = 0n, now = Math.floor(Date.now() / 1000) }) {
  needPin(pin);
  const lean = Number(kind) === M.LEAN, st = { programId: statement.programId ?? null, buildHash: statement.buildHash ?? null, statementHash: statement.statementHash, envHash: statement.envHash };
  const address = canonical ? M.canonicalBounty({ market: pin.market, config: pin.config, kind, ...st }).address : bounty;
  if (!M.isKey(address)) fail('no bounty address');
  const mine = M.ataAddress(sponsor, pin.mint);
  const [c, at, src] = await read([pin.config, address, mine]);
  const cfg = checkConfig(pin, c);
  // (lamports sent to the address beforehand do not matter; nor does the emptied account of a closed canonical bounty)
  const emptied = at && canonical && at.owner === pin.market && at.data.length === M.BOUNTY_SIZE && at.data.every((x) => x === 0);
  if (at && !emptied && (at.owner !== M.SYSTEM || at.data.length)) {
    const b = at.owner === pin.market ? M.decodeBounty(at.data, address) : null;
    fail(b ? 'This statement\'s vault is open already: fund it instead.' : 'There is an account at the bounty\'s address already.');
  }
  if (!canonical && !(Number(expiry) > now && Number(expiry) <= now + M.TWO_YEARS)) fail('The expiry is not within two years from now.');
  const amt = BigInt(stake);
  if (lean && amt > 0n && !(token(src, pin.mint, sponsor) && amountOf(src) >= amt)) fail('Your $LEAN account does not hold that much.');
  const ixs = [canonical ? M.transfer({ from: sponsor, to: address, lamports: M.BOUNTY_RENT }) : M.createAccount({ from: sponsor, to: address, space: M.BOUNTY_SIZE, owner: pin.market })];
  let vault = null, auth = null, bump = 0;
  if (lean) { [auth, bump] = M.vaultAuth(address, pin.market); vault = M.ataAddress(auth, pin.mint); ixs.push(M.createAta({ payer: sponsor, owner: auth, mint: pin.mint })); }
  ixs.push(M.post({ market: pin.market, sponsor, bounty: address, config: pin.config, kind, expiry: canonical ? 0 : expiry, ...st, vault, vaultAuth: auth, bump, canonical: !!canonical }));
  if (amt > 0n) ixs.push(lean ? M.transferChecked({ source: mine, mint: pin.mint, dest: vault, owner: sponsor, amount: amt, decimals: cfg.leanDecimals }) : M.transfer({ from: sponsor, to: address, lamports: amt }));
  return { ixs, bounty: address, vault, canonical: !!canonical, config: cfg };
}
