// Shared pieces of the checker (DESIGN.md §3): hashes, base58, the archive and package rules (archives are read in
// memory, never extracted by tar), the statement lint, the commitment, records and their signature, the Award
// transaction, Solana RPC, the internal API client (§5.4) and the sandbox runner. Node, no dependencies.
// CLI: node common.mjs unpack-package|unpack-archive FILE.tar.gz DIR | statement-hash DIR | lint DIR | keygen FILE
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, lstatSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const sha256 = (b) => createHash('sha256').update(b).digest();
export const hex = (b) => Buffer.from(b).toString('hex');
export const fail = (msg) => { throw new Error(msg); };

// ---- base58 ----
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58enc(buf) {
  let n = BigInt('0x' + (hex(buf) || '0')), s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of buf) { if (x) break; s = '1' + s; }
  return s;
}
export function b58dec(s, len = 32) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) fail(`bad base58: ${s}`); n = n * 58n + BigInt(i); }
  let h = n ? n.toString(16) : ''; if (h.length % 2) h = '0' + h;
  let out = Buffer.from(h, 'hex'); let z = 0; for (const c of s) { if (c !== '1') break; z++; }
  out = Buffer.concat([Buffer.alloc(z), out]);
  if (len && out.length !== len) fail(`base58 is not ${len} bytes: ${s}`);
  return out;
}

// ---- tar.gz, read in memory ----
// Returns [{path, data}] for regular files; directories are skipped; any other entry type (links, devices, GNU long
// names) is refused. pax 'x' headers may only rename the next entry; 'g' headers are ignored.
export function readTarGz(buf, { maxPacked, maxUnpacked, maxFiles }) {
  if (buf.length > maxPacked) fail(`archive larger than ${maxPacked} bytes`);
  let tar;
  try { tar = gunzipSync(buf, { maxOutputLength: maxUnpacked }); } catch (e) { fail(`not a gzip archive within ${maxUnpacked} bytes: ${e.code || e.message}`); }
  const files = []; let off = 0, pax = null;
  const str = (o, n) => { const s = tar.subarray(o, o + n); const z = s.indexOf(0); return (z < 0 ? s : s.subarray(0, z)).toString('utf8'); };
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (parseInt(str(off + 148, 8).trim(), 8) !== sum) fail('bad tar header checksum');
    const size = parseInt(str(off + 124, 12).trim() || '0', 8), type = String.fromCharCode(h[156] || 48);
    if (!(size >= 0) || off + 512 + size > tar.length) fail('truncated tar entry');
    const prefix = str(off + 257, 6).startsWith('ustar') ? str(off + 345, 155) : '';
    let path = (prefix ? prefix + '/' : '') + str(off, 100);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { pax = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? null; if (/(?:^|\n)\d+ linkpath=/.test(data.toString('utf8'))) fail('link in archive'); continue; }
    if (type === 'g') continue;
    if (pax !== null) { path = pax; pax = null; }
    path = path.replace(/^(\.\/)+/, '');
    if (type === '5') {
      if (path !== '' && path !== './') files.push({ path: path.replace(/\/$/, ''), dir: true });
      if (files.length > maxFiles) fail(`more than ${maxFiles} entries`);
      continue;
    }
    if (type !== '0') fail(`not a regular file: ${path} (type ${type})`);
    files.push({ path, data: Buffer.from(data) });
    if (files.length > maxFiles) fail(`more than ${maxFiles} entries`);
  }
  return files;
}

// §3.2 submission archive: Solution.lean and Solution/**/*.lean only.
export const archiveFiles = (buf) => checkArchive(readTarGz(buf, { maxPacked: 10 << 20, maxUnpacked: 50 << 20, maxFiles: 500 }));
export function checkArchive(ents) {
  const out = [];
  for (const e of ents) {
    if (e.dir) { if (!/^Solution(\/[A-Za-z0-9_]+)*$/.test(e.path)) fail(`directory not allowed: ${e.path}`); continue; }
    if (!/^Solution(\/[A-Za-z0-9_]+)*\.lean$/.test(e.path)) fail(`file not allowed: ${e.path}`);
    out.push(e);
  }
  if (!out.some((e) => e.path === 'Solution.lean')) fail('no Solution.lean');
  return uniq(out);
}
// §3.2 statement package: Bounty.lean, Bounty/**/*.lean, program.so, README.md, bounty.json (nothing else).
export const packageFiles = (buf) => checkPackage(readTarGz(buf, { maxPacked: 5 << 20, maxUnpacked: 50 << 20, maxFiles: 500 }));
export function checkPackage(ents) {
  const out = [];
  for (const e of ents) {
    if (e.dir) { if (!/^Bounty(\/[A-Za-z0-9_]+)*$/.test(e.path)) fail(`directory not allowed: ${e.path}`); continue; }
    if (!/^(Bounty(\/[A-Za-z0-9_]+)*\.lean|program\.so|README\.md|bounty\.json)$/.test(e.path)) fail(`file not allowed: ${e.path}`);
    out.push(e);
  }
  for (const f of ['Bounty.lean', 'README.md', 'bounty.json']) if (!out.some((e) => e.path === f)) fail(`missing ${f}`);
  bountyJson(out);
  return uniq(out);
}
// A package or archive given as a .tar.gz file or (local-check) a directory.
export const readPackage = (p) => statSync(p).isDirectory() ? checkPackage(dirFiles(p)) : packageFiles(readFileSync(p));
export const readArchive = (p) => statSync(p).isDirectory() ? checkArchive(dirFiles(p)) : archiveFiles(readFileSync(p));
function uniq(files) {
  const seen = new Set();
  for (const f of files) { if (seen.has(f.path)) fail(`duplicate entry: ${f.path}`); seen.add(f.path); }
  return files;
}
export function writeFiles(dir, files) {
  for (const f of files) { mkdirSync(join(dir, dirname(f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.data, { flag: 'wx' }); }
}
// Regular files of a directory (refusing anything else), as [{path, data}].
export function dirFiles(dir, rel = '') {
  const out = [];
  for (const n of readdirSync(join(dir, rel)).sort()) {
    const p = rel ? `${rel}/${n}` : n, st = lstatSync(join(dir, p));
    if (st.isDirectory()) out.push(...dirFiles(dir, p));
    else if (st.isFile()) out.push({ path: p, data: readFileSync(join(dir, p)) });
    else fail(`not a regular file: ${p}`);
  }
  return out;
}
// statement_hash: sha256 of "<sha256 hex>  <path>\n" lines sorted by path bytes.
export function manifestHash(files) {
  const lines = files.map((f) => [Buffer.from(f.path), `${hex(sha256(f.data))}  ${f.path}\n`]);
  lines.sort((a, b) => Buffer.compare(a[0], b[0]));
  return hex(sha256(Buffer.from(lines.map((l) => l[1]).join(''))));
}
export function bountyJson(files) {
  let j; try { j = JSON.parse(files.find((f) => f.path === 'bounty.json').data.toString('utf8')); } catch { fail('bounty.json is not JSON'); }
  const keys = ['version', 'env', 'cluster', 'program', 'verify', 'campaign'];
  if (typeof j !== 'object' || !j || Object.keys(j).some((k) => !keys.includes(k))) fail(`bounty.json keys are ${keys.join(', ')}`);
  if (j.version !== 1 || typeof j.env !== 'string' || !['mainnet-beta', 'devnet'].includes(j.cluster)) fail('bounty.json: version 1, env, cluster mainnet-beta|devnet');
  if (j.program != null) {
    if (typeof j.program !== 'string' || j.program.length > 44) fail('invalid program address');
    b58dec(j.program);
  }
  if (j.verify != null && (typeof j.verify?.repo !== 'string' || typeof j.verify?.commit !== 'string')) fail('bounty.json: verify is {repo, commit} or null');
  if (!(j.campaign == null || typeof j.campaign === 'string')) fail('bounty.json: campaign is a string or null');
  return j;
}

// ---- the statement lint (§3.2), token level ----
const REFUSED = new Set(('axiom axioms opaque unsafe partial sorry admit native_decide native ofReduceBool ofReduceNat trustCompiler ' +
  'macro macro_rules syntax notation infix infixl infixr prefix postfix elab elab_rules term_elab command_elab ' +
  'initialize builtin_initialize run_cmd run_elab run_meta run_tac by_elab attribute declare_syntax_cat extern ' +
  'implemented_by export addDecl addDeclWithoutChecking skipKernelTC debug unsafeCast implementedBy ' +
  'register_option register_builtin_option register_simp_attr register_label_attr add_decl_doc simproc dsimproc ' +
  'simproc_decl builtin_simproc seal unseal prelude meta module evalExpr').split(' '));
// (`init` is not among the refused words: it is an attribute, and an attribute can only be given as @[…], where the
// list below decides, or by the command `attribute`, which is refused; as a word it is also an ordinary name, such
// as a constructor's.)
const ATTRS = new Set('simp reducible irreducible semireducible inline noinline specialize ext grind instance local scoped'.split(' '));
const IMPORTS = /^(Init|Std(\..+)?|Kit(\..+)?|Spec(\..+)?|LeanSVM(\..+)?|Bounty(\..+)?)$/;
const OPTIONS = new Set(['maxHeartbeats', 'maxRecDepth']);
// Comments and string/char literals become spaces (line numbers kept).
function blank(src) {
  let out = '', i = 0, depth = 0;
  const sp = (s) => s.replace(/[^\n]/g, ' ');
  while (i < src.length) {
    if (depth) { if (src.startsWith('-/', i)) { depth--; out += '  '; i += 2; } else if (src.startsWith('/-', i)) { depth++; out += '  '; i += 2; } else { out += src[i] === '\n' ? '\n' : ' '; i++; } continue; }
    if (src.startsWith('/-', i)) { depth = 1; out += '  '; i += 2; continue; }
    if (src.startsWith('--', i)) { const j = src.indexOf('\n', i); const e = j < 0 ? src.length : j; out += sp(src.slice(i, e)); i = e; continue; }
    if (src[i] === '"') { let j = i + 1; while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1; out += ' ' + sp(src.slice(i + 1, j)) + ' '; i = j + 1; continue; }
    const m = /^'(\\.[^']*|[^\\'])'/u.exec(src.slice(i, i + 12));
    if (m && !/[\p{L}\p{N}_'!?.]/u.test(src[i - 1] ?? ' ')) { out += sp(m[0]); i += m[0].length; continue; }
    out += src[i]; i++;
  }
  return out;
}
export function lint(src) {
  const errs = [], s = blank(src);
  const line = (k) => s.slice(0, k).split('\n').length;
  if (/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩​-‏]/.test(src)) errs.push('control or bidirectional characters');
  if (/`/.test(s)) errs.push(`line ${line(s.indexOf('`'))}: quotation or name literal (\`)`);
  for (const m of s.matchAll(/«[^»]*»|#[A-Za-z_][\w]*|[\p{L}_][\p{L}\p{N}_'!?.]*%?/gu)) {
    const t = m[0];
    if (t.startsWith('«')) continue;
    if (t.startsWith('#') || t.endsWith('%')) { errs.push(`line ${line(m.index)}: ${t}`); continue; }
    for (const part of t.split('.')) if (REFUSED.has(part)) errs.push(`line ${line(m.index)}: ${t}`);
  }
  for (const m of s.matchAll(/\bset_option\s+([\w.]+)/g)) if (!OPTIONS.has(m[1])) errs.push(`line ${line(m.index)}: set_option ${m[1]}`);
  for (const m of s.matchAll(/(^|[^\p{L}\p{N}_.])import\s+([^\s]+)/gmu)) if (!IMPORTS.test(m[2])) errs.push(`line ${line(m.index)}: import ${m[2]}`);
  for (const m of s.matchAll(/@\[([^\]]*)\]/g))
    for (const w of m[1].matchAll(/[\p{L}_][\p{L}\p{N}_'!?.]*/gu)) if (!ATTRS.has(w[0])) errs.push(`line ${line(m.index)}: attribute ${w[0]}`);
  return [...new Set(errs)];
}
export function lintFiles(files) {
  const errs = [];
  for (const f of files) if (f.path.endsWith('.lean')) for (const e of lint(f.data.toString('utf8'))) errs.push(`${f.path}: ${e}`);
  return errs;
}

// ---- commitment, records, signatures ----
export const commitment = (bounty, payee, archiveShaHex) =>
  hex(sha256(Buffer.concat([Buffer.from('lpm-commit-v1'), b58dec(bounty), b58dec(payee), Buffer.from(archiveShaHex, 'hex')])));
export const CHECK_KEYS = ['v', 'kind', 'cluster', 'market', 'config', 'bounty', 'index', 'commitment', 'payee', 'archive_sha256',
  'statement_hash', 'env_hash', 'build_hash', 'result', 'reason', 'tools', 'export_sha256', 'log_sha256', 'started', 'finished',
  'checker_commit', 'prev'];
export const PROOF_KEYS = ['v', 'kind', 'cluster', 'market', 'config', 'program', 'prover', 'statement_hash', 'env_hash',
  'build_hash', 'preflight_hash', 'archive_sha256', 'result', 'reason', 'tools', 'export_sha256', 'log_sha256',
  'started', 'finished', 'checker_commit', 'prev'];
export const PREFLIGHT_KEYS = ['v', 'kind', 'cluster', 'statement_hash', 'env_hash', 'build_hash', 'program', 'x_s_sha256',
  'kernel_print', 'flags', 'sanity', 'tools', 'chain_match', 'result', 'reason', 'started', 'finished', 'checker_commit', 'prev'];
// a preflight record of a standard statement (§9.4) carries four more keys, after chain_match: the standard, the
// slot, the level (what the slot is applied to: "bytecode", the pinned build; "source", a Lean source; "model")
// and the hash of the instantiation (the adapter); every other record is as before
export const PREFLIGHT_KEYS_STD = PREFLIGHT_KEYS.flatMap((k) => (k === 'chain_match' ? [k, 'standard', 'slot', 'level', 'adapter'] : [k]));
export function recordBytes(rec) {
  const keys = rec.kind === 'check' ? CHECK_KEYS : rec.kind === 'proof' ? PROOF_KEYS :
    rec.kind === 'preflight' ? ('standard' in rec ? PREFLIGHT_KEYS_STD : PREFLIGHT_KEYS) : fail('record kind');
  const fields = Object.keys(rec);
  if (fields.length !== keys.length || keys.some((k, i) => fields[i] !== k)) fail(`record keys must be, in order: ${keys.join(',')}`);
  return Buffer.from(JSON.stringify(rec), 'utf8');
}
const PREFIX = Buffer.concat([Buffer.from([0xff]), Buffer.from('lean-proof-market verdict v1\n')]);
export const sigMessage = (verdictHash) => Buffer.concat([PREFIX, verdictHash]);
// A Solana keypair file: a JSON array of 64 bytes, seed then public key.
export function loadKey(file) {
  const k = Buffer.from(JSON.parse(readFileSync(file, 'utf8')));
  if (k.length !== 64) fail('keypair file is not 64 bytes');
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), k.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const pub = Buffer.from(createPublicKey(priv).export({ format: 'der', type: 'spki' })).subarray(12);
  if (!pub.equals(k.subarray(32))) fail('keypair file: public key does not match the seed');
  return { priv, pub, sign: (m) => edSign(null, m, priv) };
}
export function edVerifyRaw(pub, msg, sig) {
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]), format: 'der', type: 'spki' });
  return edVerify(null, msg, key, sig);
}
export function signRecord(rec, key) {
  const bytes = recordBytes(rec), h = sha256(bytes);
  return { record: rec, verdict_hash: hex(h), signature: b58enc(key.sign(sigMessage(h))), checker: b58enc(key.pub) };
}
export function verifySigned(s) {
  const h = sha256(recordBytes(s.record));
  return hex(h) === s.verdict_hash && edVerifyRaw(b58dec(s.checker), sigMessage(h), b58dec(s.signature, 64));
}
export function keygen(file) {
  const seed = randomBytes(32);
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const pub = Buffer.from(createPublicKey(priv).export({ format: 'der', type: 'spki' })).subarray(12);
  writeFileSync(file, JSON.stringify([...seed, ...pub]), { flag: 'wx', mode: 0o600 });
  return b58enc(pub);
}

// Upload receipts (§3.5 S1), signed by the backend: {receipt: {v, kind, bounty, index, archive_sha256, uploaded},
// signature, signer}, the signature over 0xff ‖ "lean-proof-market receipt v1\n" ‖ sha256(receipt bytes).
const RPREFIX = Buffer.concat([Buffer.from([0xff]), Buffer.from('lean-proof-market receipt v1\n')]);
const receiptBytes = (r) => Buffer.from(JSON.stringify({ v: 1, kind: 'receipt', bounty: r.bounty, index: r.index, archive_sha256: r.archive_sha256, uploaded: r.uploaded }));
export function signReceipt(r, key) {
  const receipt = JSON.parse(receiptBytes(r));
  return { receipt, signature: b58enc(key.sign(Buffer.concat([RPREFIX, sha256(receiptBytes(r))]))), signer: b58enc(key.pub) };
}
export const verifyReceipt = (s, signer) => s.signer === signer && receiptBytes(s.receipt).equals(Buffer.from(JSON.stringify(s.receipt))) &&
  edVerifyRaw(b58dec(signer), Buffer.concat([RPREFIX, sha256(receiptBytes(s.receipt))]), b58dec(s.signature, 64));

// The pinned build (§3.3): sBPF version (ELF e_flags) and system calls outside the kit's model.
const MODELLED = new Set([0x207559bd, 0x5c2a3178, 0x52ba5096, 0x7ef088ca, 0x717cc4a3, 0x3770fb22, 0x5fdcde31, 0x11f49d86, 0xd56b5fe9, 0xa22b9c85]);
export function sbpfScan(b) {
  const version = b.readUInt32LE(48), headers = b.readUInt16LE(56);
  const ch = b.readUInt32LE(64 + 4) === 4 && headers >= 2 ? 64 + 56 : 64;
  const text = Number(b.readBigUInt64LE(ch + 8)), n = Number(b.readBigUInt64LE(ch + 32)) / 8;
  if (!Number.isSafeInteger(text) || !Number.isSafeInteger(n) || text > b.length ||
      n > (b.length - text) / 8) fail('invalid ELF text section');
  const unmodelled = new Set();
  for (let i = 0; i < n; i++) {
    const o = text + 8 * i;
    if (b[o] === 0x85 && ((b[o + 1] >> 4) & 15) === 0 && !MODELLED.has(b.readUInt32LE(o + 4))) unmodelled.add('0x' + b.readUInt32LE(o + 4).toString(16));
  }
  return { version, unmodelled: [...unmodelled] };
}

// ---- the Award transaction (§3.8), legacy message serialized by hand ----
const shortvec = (n) => { const o = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
export function awardTx({ key, market, config, bounty, payee, index, commitment, verdictHash, blockhash }) {
  // keys: signer-writable, then writable, then read-only: checker, bounty, payee | config, market (the program
  // requires a SOL bounty's payee writable: it is the account Release will credit)
  const keys = [key.pub, b58dec(bounty), b58dec(payee), b58dec(config), b58dec(market)];
  const data = Buffer.alloc(69); data[0] = 4; data.writeUInt32LE(index, 1);
  Buffer.from(commitment, 'hex').copy(data, 5); Buffer.from(verdictHash, 'hex').copy(data, 37);
  const ix = Buffer.concat([Buffer.from([4]), shortvec(4), Buffer.from([0, 3, 1, 2]), shortvec(data.length), data]);
  const msg = Buffer.concat([Buffer.from([1, 0, 2]), shortvec(keys.length), ...keys, b58dec(blockhash), shortvec(1), ix]);
  const sig = key.sign(msg);
  return { tx: Buffer.concat([shortvec(1), sig, msg]), signature: b58enc(sig) };
}

// ---- Solana RPC ----
// JSON-RPC; rate limits (429), server errors and transport failures are tried again, backing off (5 tries at most)
export async function rpc(url, method, params) {
  const scoped = process.env.LPM_PROFILE === 'offhost-mainnet';
  for (let i = 0; ; i++) {
    let j = null, retry;
    try {
      const r = await fetch(url, { method: 'POST', ...(scoped && { redirect: 'error' }), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
      retry = r.status === 429 || r.status >= 500;
      j = await r.json().catch(() => null);
      // Nodes behind one endpoint can reach a finalized bank at different times.
      // Retry the same pinned read. Never lower the slot or retry a send for this error.
      if (j?.error) {
        const min = params?.at(-1)?.minContextSlot;
        // A finalized bank can also appear just before its block time is indexed.
        if (j.error.code === -32016)
          retry = method.startsWith('get') && Number.isSafeInteger(min) && min > 0;
        else if (j.error.code === -32004)
          retry = method === 'getBlockTime' && Number.isSafeInteger(params?.[0]) && params[0] > 0;
        else retry = /429|too many|rate/i.test(j.error.message ?? '');
      }
    } catch { retry = true; }
    if (j && !j.error) return j.result;
    if (!retry || i >= 4) fail(scoped ? 'RPC unavailable' : `rpc ${method}: ${j?.error ? JSON.stringify(j.error) : 'no answer'}`);
    await new Promise((ok) => setTimeout(ok, 500 * 2 ** i));
  }
}

// ---- the allow-list (the devnet beta's rule, DESIGN.md §3.11): whose uploads this checker builds ----
// LPM_ALLOW is a file of addresses, one per line (# starts a comment), read again for every job; or the word "open"
// (no restriction: tests, and a checker on a server of its own). Unset, nothing is built. Before any sandbox starts
// for an upload, the build host and the signer each establish the wallet behind it themselves, trusting the backend
// for nothing: a statement package by the wallet's signature over uploadMessage (its statement hash, recomputed
// here from the package's bytes), a submission by the signer of its Submit transaction, read from the chain.
export function allowList() {
  const f = process.env.LPM_ALLOW;
  if (f === 'open') return null;
  if (!f) fail('LPM_ALLOW is not set (a file of addresses, or "open")');
  return new Set(readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter((l) => { try { return b58dec(l).length === 32; } catch { return false; } }));
}
export const uploadMessage = (cluster, statementHash) =>
  Buffer.from(`Lean Proof Market (${cluster})\nI am uploading this statement package for the checker's preflight.\nstatement: ${statementHash}\n`);
export const proofMessage = (program, statementHash, archiveHash) =>
  Buffer.from(`Lean Proofs (mainnet-beta)\nPublish this proof for free. No transaction or reward.\nprogram: ${program}\nstatement: ${statementHash}\narchive: ${archiveHash}\n`);

// OpenSSL verifies the Ed25519 signature. Also reject noncanonical and
// small-order points explicitly. The encoded y drops the sign bit of x.
// Orders 1, 2 and 4 have y = 1, -1 or 0. An order-8 point doubles to
// y = 0, so x² = -y² and d*y⁴ + 2*y² - 1 = 0, d = -121665/121666.
function proofPoint(bytes) {
  const p = (1n << 255n) - 19n;
  const y = BigInt('0x' + hex(Buffer.from(bytes).reverse())) & ((1n << 255n) - 1n);
  if (y <= 1n || y >= p - 1n) return false;
  const y2 = y*y % p;
  return (121666n*(2n*y2 - 1n) - 121665n*y2*y2) % p !== 0n;
}

export function proofConsent(prover, signature, program, statementHash, archiveHash) {
  try {
    if (![prover,program].every(k => typeof k === 'string' && k.length <= 44) ||
        typeof signature !== 'string' || signature.length > 88 ||
        ![statementHash,archiveHash].every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h) && !/^0+$/.test(h)) ||
        !b58dec(program).some(Boolean)) return false;
    const pub = b58dec(prover), sig = b58dec(signature,64);
    return proofPoint(pub) && proofPoint(sig.subarray(0,32)) &&
      edVerifyRaw(pub,proofMessage(program,statementHash,archiveHash),sig);
  } catch { return false; }
}

/** The allow-listed wallet that signed this package's upload (job.statement_auth: [{wallet, signature}]), or null.
 * "open" when there is no restriction. */
export function statementWallet(job, pkgBytes, cluster) {
  const allow = allowList();
  if (allow === null) return 'open';
  let h; try { h = manifestHash(packageFiles(pkgBytes)); } catch { return null; }
  for (const a of Array.isArray(job.statement_auth) ? job.statement_auth.slice(0, 32) : []) {
    try { if (allow.has(a.wallet) && edVerifyRaw(b58dec(a.wallet), uploadMessage(cluster, h), b58dec(a.signature, 64))) return a.wallet; } catch {}
  }
  return null;
}
/** May this submission's archive be built? Its Submit is read from the chain (confirmed): the commitment must be
 * the archive's, and the transaction's signer (the prover) on the allow-list. Returns { ok, why }. */
export async function submissionAllowed({ rpc: url, market, fixture }, job, archive) {
  const allow = allowList();
  if (allow === null) return { ok: true, why: 'open' };
  const s = await submitOnChain({ rpc: url, market, fixture }, job.bounty, job.index, 'confirmed');
  if (!s) return { ok: false, why: 'Submit transaction not found' };
  if (commitment(job.bounty, s.payee, hex(sha256(archive))) !== s.commitment) return { ok: false, why: 'the archive is not the committed one' };
  return allow.has(s.prover) ? { ok: true, why: s.prover } : { ok: false, why: `the Submit signer ${s.prover} is not on the allow-list` };
}

// ---- the Submit of an index, from the chain ----
// All top-level Submits for this market, matched in order with the index logs the market
// itself wrote (sol_log_64(0x4c504d53, index, 0, 0, 0)). `prover` is the instruction's first account, which the
// market requires to have signed the transaction (and is checked here to be one of its signers).
export function findSubmits(tx, market) {
  const m = tx.transaction.message, keys = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  if (tx.meta?.err) return null;
  const subs = [];
  for (const ix of m.instructions) {
    const d = b58dec(ix.data, 0);
    if (keys[ix.programIdIndex] === market && d.length === 33 && d[0] === 3)
      subs.push({ bounty: keys[ix.accounts[1]], commitment: hex(d.subarray(1)), payee: keys[ix.accounts[2]], blockTime: tx.blockTime,
        prover: ix.accounts[0] < (m.header?.numRequiredSignatures ?? 0) ? keys[ix.accounts[0]] : null });
  }
  const logs = [], stack = [];
  for (const l of tx.meta?.logMessages ?? []) {
    let x;
    if ((x = /^Program (\w+) invoke \[\d+\]$/.exec(l))) stack.push(x[1]);
    else if (/^Program \w+ (success|failed)/.test(l)) stack.pop();
    else if (stack.length === 1 && stack[0] === market && (x = /^Program log: 0x4c504d53, 0x([0-9a-f]+), 0x0, 0x0, 0x0$/.exec(l))) logs.push(parseInt(x[1], 16));
  }
  // Pair before filtering by bounty. A transaction can submit to two bounties,
  // both at index zero. Reject missing, ambiguous or truncated traces.
  if (stack.length || logs.length !== subs.length) return null;
  return subs.map((sub, i) => ({ ...sub, index: logs[i] }));
}
export function findSubmit(tx, market, bounty, index) {
  const matches = findSubmits(tx, market)?.filter(s => s.bounty === bounty && s.index === index);
  if (matches?.length !== 1) return null;
  const { commitment, payee, blockTime, prover } = matches[0];
  return { commitment, payee, blockTime, prover };
}
/** { commitment, payee, prover, blockTime } of (bounty, index), or null: from the bounty's transactions (at most
 * 50,000 signatures), or from a test fixture ({submits: {"bounty:index": …}}). */
export async function submitOnChain({ rpc: url, market, fixture }, bounty, index, level = 'finalized') {
  if (fixture) return JSON.parse(readFileSync(fixture, 'utf8')).submits[`${bounty}:${index}`] ?? null;
  if (!url) fail('LPM_RPC is not set');
  const c = { commitment: level };
  let before;
  for (let page = 0; page < 50; page++) {
    const sigs = await rpc(url, 'getSignaturesForAddress', [bounty, { limit: 1000, before, ...c }]);
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await rpc(url, 'getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, ...c }]);
      const found = tx && findSubmit(tx, market, bounty, index);
      if (found) return found;
    }
    if (sigs.length < 1000) break;
    before = sigs.at(-1).signature;
  }
  return null;
}

// ---- internal API client (§5.4) ----
// The client of the backend's checker API (§5.4), the one format both sides use:
//   GET  /internal/jobs?role=build|sign&limit=n   → {jobs: [...]}
//   GET  /internal/files/:sha256                  → the bytes (re-checked here by hash)
//   POST /internal/jobs/:id/export   application/octet-stream, headers X-Exit-Code and X-Log-Length; the body is the
//        build log (≤ 8 MiB) followed by the export (may be empty) → {ok, log_sha256, export_sha256 (null: none)}
//   POST /internal/jobs/:id/result   JSON: a signed record as signRecord makes it, {record, verdict_hash, signature,
//        checker} → {ok, hash}
//   GET  /api/verdicts?limit=1                   → {last}: the hash the next record must chain onto
//   PUT  /internal/allow             JSON {wallets: [base58]}: the allow-list as this checker reads it (LPM_ALLOW)
// A request that fails in transport (a dropped keep-alive connection) is tried again, three times at most.
/** The bearer token: LPM_TOKEN, or the contents of the file LPM_TOKEN_FILE (so that it sits in no unit file). */
export const apiToken = () => process.env.LPM_TOKEN || (process.env.LPM_TOKEN_FILE ? readFileSync(process.env.LPM_TOKEN_FILE, 'utf8').trim() : '') || fail('LPM_TOKEN (or LPM_TOKEN_FILE) is not set');
export function api(base, token, role = null) {
  const call = async (method, path, body, headers = {}) => {
    const internal = path.startsWith('/internal/');
    if (role) {
      const read = path === '/internal/role' || path === '/internal/jobs?role=' + role + '&limit=1' ||
        /^\/internal\/files\/[0-9a-f]{64}$/.test(path) || path === '/api/config' ||
        /^\/api\/verdicts\/[0-9a-f]{64}$/.test(path) || (role === 'sign' && path === '/api/verdicts?limit=1');
      const post = /^\/internal\/jobs\/[0-9a-f]{16}\/(export|result)$/.exec(path);
      if (!['build', 'sign'].includes(role) || !(method === 'GET' && read ||
          method === 'POST' && post?.[1] === (role === 'build' ? 'export' : 'result'))) fail('wrong worker capability');
    }
    const auth = !role || internal ? { authorization: `Bearer ${token}` } : {};
    for (let i = 0; ; i++) {
      let r;
      try { r = await fetch(base + path, { method, headers: { ...auth, ...headers }, body,
        ...(role && { redirect: 'error' }), signal: AbortSignal.timeout(600000) }); }
      catch (e) { if (i < 3 && e.name !== 'TimeoutError') { await new Promise((ok) => setTimeout(ok, 1000 * (i + 1))); continue; } throw e; }
      if (!r.ok) throw Object.assign(new Error(`${method} ${path}: HTTP ${r.status}`), { status: r.status });
      return r;
    }
  };
  return {
    jobs: async (worker, limit = 1, ready = null) => {
      const headers = role && ready?.post ? { 'x-vault-post': ready.post,
        ...(role === 'sign' && ready.checker && { 'x-vault-checker':ready.checker }) } : {};
      if (role && ready?.directory === true && (role === 'build' || ready.checker)) {
        headers['x-directory-version'] = '1';
        if (ready.free === true) headers['x-free-proof-version'] = '1';
        if (role === 'sign') {
          headers['x-directory-checker'] = ready.checker;
          headers['x-directory-preflight'] = ready.preflight === true ? '1' : '0';
        }
      }
      return (await (await call('GET', `/internal/jobs?role=${worker}&limit=${limit}`, undefined, headers)).json()).jobs;
    },
    file: async (h, limit) => {
      const response = await call('GET', `/internal/files/${h}`);
      let b;
      if (limit == null) b = Buffer.from(await response.arrayBuffer());
      else {
        const parts = [];
        let length = 0;
        for await (const chunk of response.body) {
          length += chunk.length;
          if (length > limit) fail('file exceeds size limit');
          parts.push(chunk);
        }
        b = Buffer.concat(parts, length);
      }
      if (hex(sha256(b)) !== h) fail(`file ${h}: hash mismatch`);
      return b;
    },
    postExport: async (id, { exitCode, log, exp }) => {
      const r = await (await call('POST', `/internal/jobs/${id}/export`, Buffer.concat([log, exp]),
        { 'content-type': 'application/octet-stream', 'x-exit-code': String(exitCode), 'x-log-length': String(log.length) })).json();
      if (r.log_sha256 !== hex(sha256(log)) || r.export_sha256 !== (exp.length ? hex(sha256(exp)) : null)) fail(`export of job ${id}: the backend stored other bytes`);
      return r;
    },
    postResult: async (id, signed) => (await call('POST', `/internal/jobs/${id}/result`, JSON.stringify(signed), { 'content-type': 'application/json' })).json(),
    role: async () => (await call('GET', '/internal/role')).json(),
    config: async () => (await call('GET', '/api/config')).json(),
    verdict: async (hash) => {
      if (!/^[0-9a-f]{64}$/.test(hash)) fail('invalid verdict hash');
      try { return await (await call('GET', '/api/verdicts/' + hash)).json(); }
      catch (e) { if (e.status === 404) return null; throw e; }
    },
    last: async () => (await (await call('GET', '/api/verdicts?limit=1')).json()).last,
    allow: async (wallets) => (await call('PUT', '/internal/allow', JSON.stringify({ wallets }), { 'content-type': 'application/json' })).json(),
  };
}

/** Tells the backend the allow-list whenever it changed (and at the first call), so that it queues no job this
 * checker would refuse. With LPM_ALLOW=open nothing is sent: the backend's own ALLOW_LIST decides. */
let allowSent = null;
export async function syncAllow(A) {
  const allow = allowList();
  if (allow === null) return;
  const text = [...allow].sort().join(',');
  if (text === allowSent) return;
  await A.allow([...allow].sort());
  allowSent = text;
}

// ---- the sandbox (sandbox.sh): run a command in a fresh container; returns {rc, out} with out capped ----
export function sandbox(args, { input = {}, timeout = 3600, mem = process.env.LPM_MEM || '16g', capture = [] } = {}) {
  const a = [join(HERE, 'sandbox.sh'), '-t', String(timeout), '-m', mem];
  for (const [dst, src] of Object.entries(input)) a.push('-i', `${src}:${dst}`);
  for (const c of capture) a.push('-o', c);
  const r = spawnSync('bash', [...a, '--', ...args], { maxBuffer: 64 << 20, encoding: 'buffer' });
  return { rc: r.status ?? 125, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') };
}

// ---- CLI ----
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  // Only this short-lived unpacker creates sandbox inputs under the private
  // mktemp directory. The remapped container UID must be able to read them.
  if (process.env.LPM_PROFILE === 'offhost-mainnet' && ['unpack-archive', 'unpack-package'].includes(cmd))
    process.umask(0o022);
  try {
    if (cmd === 'unpack-archive') writeFiles(b, readArchive(a));
    else if (cmd === 'unpack-package') { const f = readPackage(a); writeFiles(b, f); console.log(manifestHash(f)); }
    else if (cmd === 'statement-hash') console.log(manifestHash(dirFiles(a)));
    else if (cmd === 'lint-package') {
      // Parse data only. The checker runs the public statement lint in its own
      // bounded process so malformed input cannot tie up the signer.
      const files = readPackage(a);
      const so = files.some(f => f.path === 'program.so');
      const errs = lintFiles(files.filter(f => !so || f.path !== 'Bounty/Built.lean'));
      if (errs.length) { console.log(errs.join('; ').slice(0,500)); process.exit(1); }
    }
    else if (cmd === 'lint') { const e = lintFiles(dirFiles(a)); for (const x of e) console.log(x); process.exit(e.length ? 1 : 0); }
    else if (cmd === 'keygen') console.log(keygen(a));
    else { console.error('usage: node common.mjs unpack-archive|unpack-package FILE DIR | statement-hash DIR | lint DIR | keygen FILE'); process.exit(2); }
  } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
}
