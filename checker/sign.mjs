#!/usr/bin/env node
// The signer (DESIGN.md §3.4, §3.5 S1-S5, §3.8). It never runs submission code and never loads a submission's
// .olean: it reads archives and packages in memory (common.mjs), and runs the kernels and Compare.lean on exports
// in a sandbox without network (sandbox.sh); the statement's own build for X_S (preflight) also runs there.
//
//   node sign.mjs preflight PACKAGE [JOB.json]            → signed preflight record (and X_S cached by statement hash)
//   node sign.mjs check JOB.json DIR                      → signed verdict record; Award if due (LPM_SEND=1 sends it)
//        JOB.json as /internal/jobs gives it; DIR holds package.tar.gz, archive.tar.gz (absent: lapsed check),
//        solution.ndjson, build.log, rc (the build host's export, log and exit code)
//   node sign.mjs kernels XS.ndjson SOLUTION.ndjson       → S3 only: leanchecker, nanoda, Compare (and con-ron)
//   node sign.mjs verify SIGNED.json                      → checks a signed record or receipt
//   node sign.mjs serve                                   → the loop over /internal/jobs?role=sign (§5.4)
//
// Settings (environment): LPM_KEY (checker keypair file), LPM_CLUSTER (devnet), LPM_RPC, LPM_MARKET, LPM_CONFIG
// (official config), LPM_REVEAL (R, seconds, devnet 600 or mainnet 7200), LPM_ENV (lean-4.36.0-kit-0.2.0), LPM_STATE (state dir: X_S cache,
// record log), LPM_BACKEND_KEY (the backend's receipt key, base58), LPM_CHAIN_FIXTURE (tests: chain reads from a
// JSON file instead of RPC), LPM_API and LPM_TOKEN or LPM_TOKEN_FILE (serve), LPM_SEND=1 (send Award transactions), LPM_ALLOW (the
// allow-list file, or "open"; common.mjs). Under an allow-list a statement is built only if a listed wallet signed
// its upload (the job's statement_auth), and a submission is checked only if a listed wallet signed its Submit; a
// lapsed record (nothing built) is signed for anyone.
// For the instant mainnet deployment only, serve also requires independent
// LPM_INSTANT_MARKET and LPM_INSTANT_CONFIG pins plus LPM_BACKEND_KEY. Only
// LPM_SEND=1 authorizes actual transactions. See instant.mjs for recovery.
// A `refused` record ("the checker gives no verdict on this submission", DESIGN.md: the stalling fix) resolves an
// index like rejected and lapsed do, so that a submission the checker will not or cannot judge does not hold back
// the ones after it. It is signed only on grounds this process establishes itself, and never before
// LPM_REFUSE_AFTER seconds (devnet 600, else 86400; at least R) after the Submit's block time, read at finalized:
// bad-payee (the proof is accepted but Award would refuse its payee: at once, no wait), not-invited (the Submit's
// signer is not in the allow-list file), no-verdict / over-budget (the kernels gave no
// answer in LPM_REFUSE_ATTEMPTS (3) runs of this process at least LPM_REFUSE_GAP seconds (devnet 300, else 3600)
// apart; over-budget when every one of them ran out of time). state/attempts.jsonl is that count.
import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync, mkdtempSync, rmSync, copyFileSync, chmodSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as C from './common.mjs';
import * as I from './instant.mjs';
import * as D from './directory.mjs';
import * as Proof from './proof.mjs';
import * as Off from './offhost.mjs';
import { runKernels } from './kernels.mjs';
import { signerAvailability } from './availability.mjs';
import * as Std from './standards.mjs';
import { chainMatch as chainMatchOf } from '../server/programdata.mjs';

const E = process.env;
if (['serve','check','preflight','kernels'].includes(process.argv[2])) Off.rejectHandoffHost();
const profile = Off.localProfile('sign', E, { service: process.argv[2] === 'serve' });
const cfg = {
  cluster: E.LPM_CLUSTER || 'devnet', rpc: E.LPM_RPC, market: E.LPM_MARKET || '', config: E.LPM_CONFIG || '',
  R: I.revealWindow(E.LPM_CLUSTER || 'devnet', E.LPM_REVEAL), env: E.LPM_ENV || 'lean-4.36.0-kit-0.2.0', state: E.LPM_STATE || join(C.HERE, 'state'),
  refuseAttempts: Number(E.LPM_REFUSE_ATTEMPTS || 3), refuseGap: Number(E.LPM_REFUSE_GAP || ((E.LPM_CLUSTER || 'devnet') === 'devnet' ? 300 : 3600)),
  kernelTimeout: Number(E.LPM_KERNEL_TIMEOUT || 1800), otherCluster: E.LPM_OTHER_CLUSTER || '', otherRpc: E.LPM_OTHER_RPC || '',
};
cfg.refuseAfter = Math.max(cfg.R, Number(E.LPM_REFUSE_AFTER || (cfg.cluster === 'devnet' ? 600 : 86400)));
const ENV = JSON.parse(readFileSync(join(C.HERE, 'envs.json'), 'utf8')).find((e) => e.name === cfg.env) ?? C.fail(`unknown env ${cfg.env}`);
const envHash = ENV.digest.replace(/^sha256:/, '');
const pins = I.instantPolicy(cfg, E, envHash);
const instantContext = api => ({ api, pins, key: C.loadKey(E.LPM_KEY ?? C.fail('LPM_KEY is not set')),
  rpc: (m, p) => C.rpc(cfg.rpc, m, p), records, state: cfg.state, send: E.LPM_SEND === '1' });
let service = null;
const ZERO = '0'.repeat(64);
const now = () => Math.floor(Date.now() / 1000);
// Git substitutes the exact source revision in a role-specific archive.
// A normal checkout still reads its own commit, including for local replay.
const archiveCommit = '$Format:%H$';
const commit = () => /^[0-9a-f]{40}$/.test(archiveCommit) ? archiveCommit :
  spawnSync('git', ['-C', C.HERE, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || 'unknown';
mkdirSync(join(cfg.state, 'xs'), { recursive: true });

// ---- S3: the kernels and the comparison, each in its own sandbox, verdict by exit code ----
export function kernels(xsFile, solFile, pp = true) {
  return runKernels(xsFile, solFile, pp, cfg.kernelTimeout);
}
// the most telling line of a failed build's log
const buildReason = (log) => `build: ${(log.split('\n').find((l) => /^(sandbox: |export: larger)/.test(l)) ||
  log.split('\n').find((l) => /^error: /.test(l)) || lastLine(log) || 'failed').replace(/^error: /, '').slice(0, 300)}`;
const lastLine = (s) => (s.trim().split('\n').filter((l) => l.trim()).pop() || '').slice(0, 300);

// ---- the chain (S1): the bounty account and the Submit of an index; RPC, or a fixture for tests ----
// (the v1 bounty of 448 bytes and the v2 one of 464, DESIGN.md §10.2: the fields read here are where they were)
export function parseBounty(data) {
  if (!((data.length === 448 && data.subarray(0, 8).equals(Buffer.from('LPMBNTY1'))) || (data.length === 464 && data.subarray(0, 8).equals(Buffer.from('LPMBNTY2'))))) C.fail('not a bounty account');
  const k = (o) => C.b58enc(data.subarray(o, o + 32)), h = (o) => C.hex(data.subarray(o, o + 32)), u = (o) => Number(data.readBigUInt64LE(o));
  return { state: data[8], kind: data[9], submissions: data.readUInt32LE(12), config: k(16), sponsor: k(48), expiry: u(184), grace: u(192),
    program_id: h(208), build_hash: h(240), statement_hash: h(272), env_hash: h(304) };
}
async function chain(bounty, index, job) {
  if (pins) return I.checkChain(service ?? instantContext(null), bounty, index, job);
  if (E.LPM_CHAIN_FIXTURE) {
    const f = JSON.parse(readFileSync(E.LPM_CHAIN_FIXTURE, 'utf8'));
    const a = f.accounts[bounty] ?? C.fail('bounty account not found');
    return { now: f.now, owner: a.owner, data: Buffer.from(a.data, 'base64'), submit: f.submits[`${bounty}:${index}`] ?? null };
  }
  if (!cfg.rpc) C.fail('LPM_RPC is not set');
  const r = (m, p) => C.rpc(cfg.rpc, m, p), fin = { commitment: 'finalized' };
  const t = await r('getBlockTime', [await r('getSlot', [fin])]);
  const acc = await r('getAccountInfo', [bounty, { encoding: 'base64', ...fin }]);
  if (!acc?.value) C.fail('bounty account not found');
  const submit = await C.submitOnChain({ rpc: cfg.rpc, market: cfg.market }, bounty, index);
  return { now: t, owner: acc.value.owner, data: Buffer.from(acc.value.data[0], 'base64'), submit };
}
export const findSubmit = (tx, bounty, index) => C.findSubmit(tx, cfg.market, bounty, index);

// ---- records: the log, its chain, signatures ----
const logFile = () => join(cfg.state, 'records.jsonl');
const records = () => existsSync(logFile()) ? readFileSync(logFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
// serve takes the chain's head from the backend before each job (the published chain is the backend's), and takes
// a record back out of the log if the backend did not store it
let head = null;
const prevHash = () => head ?? records().at(-1)?.verdict_hash ?? ZERO;
function publish(rec) {
  const key = service?.key ?? C.loadKey(E.LPM_KEY ?? C.fail('LPM_KEY is not set'));
  const s = C.signRecord(rec, key);
  // The instant loop appends only after the backend acknowledges the staged record.
  if (!pins) appendFileSync(logFile(), JSON.stringify(s) + '\n');
  return { signed: s, key };
}
function unpublish(s) {
  const lines = readFileSync(logFile(), 'utf8').split('\n').filter(Boolean);
  if (lines.length && JSON.parse(lines.at(-1)).verdict_hash === s.verdict_hash) writeFileSync(logFile(), lines.slice(0, -1).map((l) => l + '\n').join(''));
}

// ---- preflight (§3.4) ----
export async function preflight(pkgPath, job = {}) {
  if (job.type === 'proof' || job.proof != null) C.fail('wrong preflight job');
  // the allow-list: this function builds the package, so it is the one place that decides
  if (!C.statementWallet(job, readFileSync(pkgPath), cfg.cluster)) C.fail('not built: no allow-listed wallet signed this package\'s upload');
  const started = now(), flags = [];
  const base = { v: 1, kind: 'preflight', cluster: cfg.cluster, statement_hash: '', env_hash: envHash, build_hash: '', program: '', x_s_sha256: '',
    kernel_print: '', flags, sanity: { satisfiable: false, discriminates: false }, tools: {}, chain_match: 'none', result: 'refused', reason: '' };
  const done = (o) => {
    const r = { ...base, ...o, started, finished: now(), checker_commit: commit(), prev: prevHash() };
    if (job.directory) {
      // Keep untrusted diagnostics comfortably below the record limit. A
      // partial rendering must not be mistaken for the whole proof target.
      r.reason = String(r.reason).slice(0,500);
      if (r.kernel_print.length > 65536) {
        r.kernel_print = '';
        flags.push('KERNEL_PRINT_OMITTED');
      }
    }
    return publish(Object.fromEntries((r.standard ? C.PREFLIGHT_KEYS_STD : C.PREFLIGHT_KEYS).map((k) => [k, r[k]]))).signed;
  };
  let files, bj;
  if (job.directory) {
    ({ files, meta:bj } = D.validatePackage(job,pins,readFileSync(pkgPath)));
    base.build_hash = job.directory.build_hash ?? '';
  } else {
    try { files = C.readPackage(pkgPath); bj = C.bountyJson(files); } catch (e) { return done({ reason: `package: ${e.message}` }); }
  }
  base.statement_hash = C.manifestHash(files);
  base.program = bj.program ?? '';
  if (bj.env !== cfg.env) return done({ reason: `bounty.json env ${bj.env} is not ${cfg.env}` });
  // a statement may be about a program on the other cluster (LPM_OTHER_CLUSTER, read through LPM_OTHER_RPC:
  // account reads only, for the build match); the record's `cluster` stays the market's, where the bounty lives
  if (bj.cluster !== cfg.cluster && !(bj.cluster === cfg.otherCluster && cfg.otherRpc && bj.program)) return done({ reason: `bounty.json cluster ${bj.cluster} is not ${cfg.cluster}` });
  const so = files.find((f) => f.path === 'program.so');
  if (job.directory) {
    if (!D.roomForPreflight(cfg.state)) C.fail('waiting for preflight storage');
    // Transport failures remain retriable. Refuse confirmed mismatches before
    // the statement can run in a sandbox. No proof about bytes is implied.
    const observation = await D.subject(service.rpc,bj.program,so?.data);
    if (observation === 'inactive') return done({reason:'mainnet program is not executable'});
    if (so) {
      base.chain_match = observation;
      if (observation !== 'match') {
        flags.push('CHAIN_DIFFERS');
        return done({reason:'program.so differs from the deployed program'});
      }
    }
  }
  const errs = job.directory ? D.lintPackage(pkgPath) : C.lintFiles(files.filter((f) => !(so && f.path === 'Bounty/Built.lean')));
  base.tools.lint = errs.length ? 'reject' : 'accept';
  if (errs.length) return done({ reason: `lint: ${errs.slice(0, 20).join('; ')}` });
  if (so) {
    base.build_hash = C.hex(C.sha256(so.data));
    try { const s = C.sbpfScan(so.data); if (s.version !== 3) flags.push(`NOT_SBPF_V3:${s.version}`); if (s.unmodelled.length) flags.push(`UNMODELLED_SYSCALL:${s.unmodelled.slice(0,128).join(',')}`); }
    catch { flags.push('BAD_ELF'); }
    if (!job.directory) base.chain_match = await chainMatch(bj.program, so.data, bj.cluster === cfg.cluster ? cfg.rpc : cfg.otherRpc);
    if (base.chain_match === 'differs') flags.push('CHAIN_DIFFERS');
    if (base.chain_match === 'not_checked') flags.push('CHAIN_NOT_CHECKED');
  } else flags.push('MODEL_LEVEL');
  if (!files.some((f) => f.path === 'Bounty/Sanity.lean')) flags.push('NO_SANITY');
  // build Bounty and export X_S in the sandbox
  const out = mkdtempSync(join(tmpdir(), 'lpm-p-'));
  try {
    const b = spawnSync('bash', [join(C.HERE, 'build.sh'), 'statement', pkgPath, out], { encoding: 'utf8' });
    if (profile && (b.error || b.status == null || b.status === 125)) C.fail('statement sandbox unavailable');
    const blog = readFileSync(join(out, 'build.log'), 'utf8');
    base.tools.build = b.status === 0 ? 'ok' : 'failed';
    if (b.status !== 0 || !existsSync(join(out, 'xs.ndjson'))) return done({ reason: buildReason(blog) });
    for (const [p, f] of [['trivial', 'TRIVIAL'], ['refuted', 'REFUTED']]) if (blog.includes(`probe ${p}: proved`)) flags.push(f);
    if (job.directory && (!D.admissibleFlags(flags) || !['trivial','refuted'].every(p=>blog.includes(`probe ${p}: not proved`))))
      return done({reason:'statement is trivial, refuted or missing the required probes'});
    const xs = join(out, 'xs.ndjson'), k = kernels(null, xs);
    Object.assign(base.tools, { leanchecker: k.tools.leanchecker, nanoda: k.tools.nanoda, compare: k.tools.compare, con_ron: k.tools.con_ron });
    base.kernel_print = k.print;
    if (k.result !== 'accept') return done({ reason: k.reason || 'kernels' });
    for (const t of ['satisfiable', 'discriminates']) {
      const f = join(out, `sanity-${t}.ndjson`);
      if (!existsSync(f)) continue;
      const s = kernels(null, f, false); // both kernels, nanoda with the axiom whitelist (Compare's statement mode does not apply)
      base.sanity[t] = s.tools.leanchecker === 'accept' && s.tools.nanoda === 'accept';
    }
    if (flags.includes('NO_SANITY') === false && !base.sanity.satisfiable) flags.push('NO_SATISFIABLE');
    const xsBytes = readFileSync(xs);
    base.x_s_sha256 = C.hex(C.sha256(xsBytes));
    const cache = join(cfg.state, 'xs', `${base.statement_hash}.ndjson`);
    if (job.directory && existsSync(cache) && C.hex(C.sha256(readFileSync(cache))) !== base.x_s_sha256)
      C.fail('public statement export changed');
    writeFileSync(cache + '.tmp', xsBytes, {flush:true,mode:0o600});
    renameSync(cache + '.tmp',cache);
    const tag = standardOf(files, out, xs, !!so);
    if (tag.named && !tag.standard) flags.push('STANDARD_NOT_RECOGNISED');
    return done({ result: 'ok', ...(tag.standard && { standard: tag.standard, slot: tag.slot, level: tag.level, adapter: tag.adapter }) });
  } finally { rmSync(out, { recursive: true, force: true }); }
}
// Program on chain = program.so followed by zeros? (the rule and the reader the backend's directory uses too)
async function chainMatch(program, so, url = cfg.rpc) {
  if (!program || !url || E.LPM_CHAIN_FIXTURE) return 'not_checked';
  return chainMatchOf((m, p) => C.rpc(url, m, p), program, so);
}
// Standard statements (§9.4): { named, standard, slot, level, adapter }. A package gets a slot only if it carries a standard's
// pinned files unchanged (standards.mjs, on the bytes) and Bounty.Target applies the slot's constant as those files
// declare it: read from the built library inside the sandbox (standard.json, which also says which module declares
// the constant), and read again here from the export the kernels just accepted.
function standardOf(files, out, xs, pinsBuild) {
  const { named, carried } = Std.candidates(files);
  if (!carried.length) return { named: named.length > 0 };
  let built = null, exported = null;
  try {
    const path = join(out,'standard.json');
    if (statSync(path).size <= (1 << 20)) built = JSON.parse(readFileSync(path,'utf8'));
  } catch {}
  const d = mkdtempSync(join(tmpdir(), 'lpm-h-'));
  chmodSync(d, 0o755);
  try {
    copyFileSync(xs, join(d, 'xs.ndjson')); chmodSync(join(d, 'xs.ndjson'), 0o644);
    const r = C.sandbox(['lean', '--run', '/checker/Standard.lean', 'export', '/in/e/xs.ndjson'], { input: { e: d }, timeout: 600 });
    if (r.rc === 0) try { exported = JSON.parse(r.out.trim().split('\n').pop()); } catch {}
  } finally { rmSync(d, { recursive: true, force: true }); }
  const all = Std.load();
  for (const id of carried) { const t = Std.slotOf(all[id], built, exported, pinsBuild); if (t) return { named: true, standard: id, slot: t.slot, level: t.level, adapter: Std.adapterHash(all[id], files, built, pinsBuild, t.level) }; }
  return { named: true };
}

// A voluntary publication has no Submit, payment binding, refusal timer or
// award. It requires the signer's own journal and cached preflight export.
async function proof(job, dir) {
  const started = now();
  await Proof.inputs(service,job);
  const xs = join(cfg.state,'xs',job.statement_hash + '.ndjson');
  D.pinnedExport(job,pins,records(),C.b58enc(service.key.pub),readFileSync(xs));
  const bytes = await Proof.buildOutput(service.api,job);
  const sol = join(dir,'solution.ndjson');
  if (bytes) writeFileSync(sol,bytes);
  const {result,reason,tools} = Proof.verdict(bytes ? kernels(xs,sol) : null);
  return publish({
    v:1, kind:'proof', cluster:cfg.cluster, market:cfg.market, config:cfg.config,
    program:job.directory.program_id, prover:job.proof.prover, statement_hash:job.statement_hash,
    env_hash:envHash, build_hash:job.directory.build_hash ?? '', preflight_hash:job.proof.preflight_hash,
    archive_sha256:job.archive_sha256, result, reason, tools,
    export_sha256:job.export_sha256 ?? '', log_sha256:job.log_sha256,
    started, finished:now(), checker_commit:commit(), prev:prevHash()
  }).signed;
}

// ---- the check (§3.5 S1-S5) ----
export async function check(job, dir, { award = true } = {}) {
  if (job.type === 'proof' || job.proof != null) C.fail('wrong submission job');
  const started = now();
  const f = (n) => join(dir, n), has = (n) => existsSync(f(n));
  const rec = { v: 1, kind: 'check', cluster: cfg.cluster, market: cfg.market, config: cfg.config, bounty: job.bounty, index: job.index,
    commitment: '', payee: '', archive_sha256: job.archive_sha256 ?? '', statement_hash: job.statement_hash, env_hash: job.env_hash,
    build_hash: '', result: 'error', reason: '', tools: { leanchecker: '', nanoda: '', compare: '', con_ron: '' },
    export_sha256: '', log_sha256: '', started, finished: 0, checker_commit: commit(), prev: '' };
  let instantVault = false;
  const done = async (result, reason) => {
    Object.assign(rec, { result, reason: String(reason).slice(0, 500), finished: now(), prev: prevHash() });
    if (result === 'error') return { record: rec, signed: null }; // infrastructure fault: retried, not published
    // an index this signer refused stays refused, and one it gave a verdict on is never refused afterwards
    const mine = records().filter(x => x.record.kind === 'check' && x.record.bounty === rec.bounty && x.record.index === rec.index &&
      (!instantVault || x.binding?.value?.expiry === b.expiry)).map(x => x.record.result);
    if (mine.includes('refused') || (result === 'refused' && mine.length) || (pins && instantVault && mine.length))
      return { record: { ...rec, result: 'error', reason: `index already resolved by this signer (${mine.join(', ')})` }, signed: null, waiting: true };
    const { signed, key } = publish(rec);
    // Keep the public signed format exactly as it was. The local binding is
    // written by the service only after this record is published.
    const binding = instantVault ? I.bindSubmit(signed, key, b.expiry, ch.submit, job.directory) : null;
    return { record: rec, signed, binding, award: award && !pins ? await awardIfDue(rec.bounty) : null };
  };
  // S1: the chain, read by the signer itself
  let ch;
  if (job.directory) {
    D.validatePackage(job,pins,readFileSync(f('package.tar.gz')));
    const xs = join(cfg.state, 'xs', job.statement_hash + '.ndjson');
    D.pinnedExport(job,pins,records(),C.b58enc(service.key.pub),readFileSync(xs));
  }
  try { ch = await chain(job.bounty, job.index, job); } catch (e) { return done('error', pins ? 'finalized state unavailable' : `chain: ${e.message}`); }
  let b;
  try { b = parseBounty(ch.data); } catch (e) { return done('rejected', e.message); }
  rec.build_hash = b.build_hash === ZERO ? '' : b.build_hash;
  if (ch.owner !== cfg.market) return done('rejected', 'bounty not owned by the market');
  if (b.config !== cfg.config) return done('rejected', 'bounty of another config');
  if (b.state !== 1) return done('error', 'bounty not OPEN (awarded: retried, in case of a Veto)');
  if (!Number.isSafeInteger(ch.now) || ch.now <= 0) return done('error', 'finalized chain time not available');
  instantVault = pins && ch.data.readBigUInt64LE(200) === 0n;
  if (!(ch.now < b.expiry + b.grace)) return done('rejected', 'past expiry + grace');
  if (b.statement_hash !== job.statement_hash || b.env_hash !== job.env_hash) return done(pins ? 'error' : 'rejected', 'statement or environment differs from the chain');
  if (b.env_hash !== envHash) return done('error', `environment ${b.env_hash} is not this signer's`);
  if (job.index >= b.submissions || !ch.submit) return done('error', 'Submit transaction not found');
  if (!Number.isSafeInteger(ch.submit.blockTime) || ch.submit.blockTime <= 0)
    return done('error', 'finalized Submit time not available');
  rec.commitment = ch.submit.commitment; rec.payee = ch.submit.payee;
  // a refusal: only `late` after the Submit, by the chain's own clock, and only with one of the fixed reasons
  const late = ch.now >= ch.submit.blockTime + cfg.refuseAfter;
  if (!has('archive.tar.gz')) {
    return ch.now > ch.submit.blockTime + cfg.R ? done('lapsed', 'not uploaded within R') : done('error', 'not yet uploaded');
  }
  const arc = readFileSync(f('archive.tar.gz'));
  rec.archive_sha256 = C.hex(C.sha256(arc));
  const receipt = I.receiptVerdict(job.upload_receipt, E.LPM_BACKEND_KEY, rec, ch.submit.blockTime, cfg.R, instantVault);
  if (receipt === 'invalid') return done('error', 'upload receipt missing or invalid');
  if (receipt === 'late') return done('lapsed', 'uploaded after R');
  if (C.commitment(job.bounty, ch.submit.payee, rec.archive_sha256) !== ch.submit.commitment) return done('rejected', 'archive does not match the commitment');
  try { C.archiveFiles(arc); } catch (e) { return done('rejected', `archive: ${e.message}`); }
  // the allow-list: from here on the statement and the submission are built or their exports run through the
  // kernels, so both must come from listed wallets. Not a verdict: nothing is signed, the job waits.
  const wait = (reason) => ({ record: { ...rec, result: 'error', reason }, signed: null, waiting: true });
  const allow = C.allowList();
  if (allow && !allow.has(ch.submit.prover)) return late ? done('refused', 'not-invited') : wait(`not checked: the Submit signer ${ch.submit.prover} is not on the allow-list`);
  // (a job that asks for a refusal carries no build: for a listed wallet it is not a check)
  if (job.refuse) return wait('not refused: the Submit signer is on the allow-list');
  if (allow && !(has('package.tar.gz') && C.statementWallet(job, readFileSync(f('package.tar.gz')), cfg.cluster))) return wait('not checked: no allow-listed wallet signed the statement package\'s upload');
  // S2: X_S, from the preflight cache (built now if missing)
  const xs = join(cfg.state, 'xs', `${b.statement_hash}.ndjson`);
  if (!existsSync(xs)) {
    if (!has('package.tar.gz')) return done('error', 'no X_S and no package');
    if (C.manifestHash(C.packageFiles(readFileSync(f('package.tar.gz')))) !== b.statement_hash) return done('error', 'package does not match statement_hash');
    const p = await preflight(f('package.tar.gz'), job);
    if (p.record.result !== 'ok') return done('error', `preflight: ${p.record.reason}`);
  }
  // the build host's result (untrusted: only the export is used, and re-checked)
  const log = has('build.log') ? readFileSync(f('build.log')) : Buffer.alloc(0);
  rec.log_sha256 = C.hex(C.sha256(log));
  const brc = has('rc') ? readFileSync(f('rc'), 'utf8').trim() : '1';
  if (profile && brc === '125') return done('error', 'build sandbox unavailable');
  if (brc !== '0' || !has('solution.ndjson')) return done('rejected', buildReason(log.toString('utf8')));
  rec.export_sha256 = C.hex(C.sha256(readFileSync(f('solution.ndjson'))));
  // S3
  const k = kernels(xs, f('solution.ndjson'));
  rec.tools = k.tools;
  writeFileSync(join(cfg.state, `${rec.export_sha256}.kernels.log`), k.log);
  if (k.result === 'error') {
    // no answer from the kernels: counted here, at most once per refuseGap; after refuseAttempts of them, refused
    const req = [k.tools.leanchecker, k.tools.nanoda, k.tools.compare], why = req.includes('timeout') && !req.includes('error') && k.reason !== 'the two kernels disagree' ? 'timeout' : 'error';
    if (profile && req.includes('error')) return done('error', 'verification sandbox unavailable');
    const af = join(cfg.state, 'attempts.jsonl'), all = existsSync(af) ? readFileSync(af, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const tries = all.filter((x) => x.bounty === rec.bounty && x.index === rec.index && x.archive_sha256 === rec.archive_sha256);
    if (!tries.length || now() >= tries.at(-1).at + cfg.refuseGap) { tries.push({ bounty: rec.bounty, index: rec.index, archive_sha256: rec.archive_sha256, at: now(), why }); appendFileSync(af, JSON.stringify(tries.at(-1)) + '\n'); }
    if (late && tries.length >= cfg.refuseAttempts) return done('refused', tries.every((x) => x.why === 'timeout') ? 'over-budget' : 'no-verdict');
    return done('error', k.reason);
  }
  if (k.result !== 'accept') return done('rejected', k.reason);
  // the proof is accepted; could its payee be awarded? An index that Award would refuse for its payee (the program's
  // own rules: Market/Program.lean checkPayee) must not be recorded as accepted: it could never be paid and would
  // hold back every submission after it. It gets a final refused record (bad-payee) at once: the ground is on chain
  // for anyone to check, so it does not wait for refuse_after.
  let bad = null;
  try { bad = await payeeRefused(job.bounty, ch.data, rec); } catch (e) { return done('error', pins ? 'payee check unavailable' : `payee check: ${e.message}`); }
  if (bad) { console.error(`job ${job.id}: the payee cannot be awarded: ${bad}`); return done('refused', 'bad-payee'); }
  return done('accepted', '');
}
// Would Award refuse this submission's payee? First by the program's rules (Award names the checker, the config and
// the bounty beside the payee, and refuses any of them as the payee; a SOL bounty's payee is not its sponsor or its
// fee vault either; a $LEAN bounty's is an account the System program owns, or none yet); then by simulating the
// Award itself with this signer's key (which also catches an address the runtime does not let be written). Both are
// the program's error 11, BadPayee; any other outcome of the simulation says nothing about the payee. Answers the
// reason, or null. (The chain's part is not read against a chain fixture: tests.)
async function payeeRefused(bounty, data, rec) {
  if (data.length !== 464) return null;
  const k = (o) => C.b58enc(data.subarray(o, o + 32));
  if (rec.payee === C.b58enc((service?.key ?? C.loadKey(E.LPM_KEY)).pub)) return 'the checker\'s own key, which Award names beside the payee';
  if (rec.payee === bounty || rec.payee === k(16)) return 'the bounty or its config, which Award names beside the payee';
  if (data[9] === 0 && [k(48), k(144)].includes(rec.payee)) return 'a SOL payee that is the bounty\'s sponsor or its fee vault';
  if (!cfg.rpc || E.LPM_CHAIN_FIXTURE) return null;
  const rpc = service?.rpc ?? ((m, p) => C.rpc(cfg.rpc, m, p));
  if (data[9] !== 0) {
    const a = await rpc('getAccountInfo', [rec.payee, { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 0 } }]);
    if (a?.value && a.value.owner !== '11111111111111111111111111111111') return `a $LEAN payee that is not a wallet (its account belongs to ${a.value.owner})`;
  }
  const key = service?.key ?? C.loadKey(E.LPM_KEY);
  const expiry = pins && data.readBigUInt64LE(200) === 0n ? Number(data.readBigUInt64LE(184)) : undefined;
  const tx = I.payeeSimulation(C.b58enc(key.pub), rec, expiry);
  const sim = await rpc('simulateTransaction', [tx.toString('base64'), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]);
  const e = sim?.value?.err?.InstructionError;
  if (pins && sim?.value?.err !== null && !(Array.isArray(e) && e[1]?.Custom === 11)) C.fail('payee simulation inconclusive');
  return Array.isArray(e) && e[1]?.Custom === 11 ? 'the program refuses to award this payee (BadPayee)' : null;
}
// S5: Award the lowest accepted index of a bounty once every lower index is resolved (rejected, lapsed or refused
// by this signer; an index it refused is never awarded). Awards that landed are logged in state/awards.jsonl; this runs only for a bounty the check just read
// OPEN, so an index awarded before was vetoed: it is never awarded again, and counts as resolved.
const awardsFile = () => join(cfg.state, 'awards.jsonl');
// The market config (200 bytes): the checker key in force at time t (a pending checker counts from next_from).
export function checkerAt(data, t) {
  if (!((data.length === 200 && data.subarray(0, 8).equals(Buffer.from('LPMCONF1'))) || (data.length === 224 && data.subarray(0, 8).equals(Buffer.from('LPMCONF2'))) || (data.length === 296 && data.subarray(0, 8).equals(Buffer.from('LPMCONF3'))))) C.fail('not a market config');
  const from = Number(data.readBigUInt64LE(192));
  return C.b58enc(data.subarray(...(from && t >= from ? [160, 192] : [40, 72])));
}
export async function awardIfDue(bounty) {
  const before = existsSync(awardsFile()) ? readFileSync(awardsFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a.bounty === bounty) : [];
  const vetoed = new Set(before.map((a) => a.index));
  const mine = records().filter((x) => x.record.kind === 'check' && x.record.bounty === bounty);
  const refused = new Set(mine.filter((x) => x.record.result === 'refused').map((x) => x.record.index));
  const acc = mine.filter((x) => x.record.result === 'accepted' && !vetoed.has(x.record.index) && !refused.has(x.record.index)).sort((x, y) => x.record.index - y.record.index)[0];
  if (!acc) return null;
  for (let j = 0; j < acc.record.index; j++)
    if (!vetoed.has(j) && !mine.some((x) => x.record.index === j && ['rejected', 'lapsed', 'refused'].includes(x.record.result))) return { status: 'waiting', index: acc.record.index, reason: `index ${j} unresolved` };
  const r = acc.record, key = C.loadKey(E.LPM_KEY), live = cfg.rpc && !E.LPM_CHAIN_FIXTURE, rpc = (m, p) => C.rpc(cfg.rpc, m, p);
  // Never issue a free-standing Award for a zero-delay mainnet account,
  // even when a legacy signer was inadvertently pointed at the new deployment.
  if (live && cfg.cluster === 'mainnet-beta') {
    const account = (await rpc('getAccountInfo', [bounty, { encoding: 'base64', commitment: 'finalized' }]))?.value;
    if (account?.owner !== cfg.market || r.market !== cfg.market || r.config !== cfg.config || r.cluster !== cfg.cluster)
      return { status: 'not sent', reason: 'wrong market' };
    const data = Buffer.from(account.data[0], 'base64'), current = parseBounty(data);
    if (current.config !== cfg.config || current.state !== 1 || data.readBigUInt64LE(200) === 0n)
      return { status: 'not sent', reason: 'not a delayed open bounty' };
  }
  const blockhash = live ? (await rpc('getLatestBlockhash', [{ commitment: 'finalized' }])).value.blockhash : '11111111111111111111111111111111';
  const t = C.awardTx({ key, market: r.market, config: r.config, bounty, payee: r.payee, index: r.index, commitment: r.commitment, verdictHash: acc.verdict_hash, blockhash });
  const out = { status: 'due', index: r.index, verdict_hash: acc.verdict_hash, signature: t.signature, tx: t.tx.toString('base64') };
  if (E.LPM_SEND !== '1' || !live) return out;
  const conf = await rpc('getAccountInfo', [cfg.config, { encoding: 'base64', commitment: 'confirmed' }]);
  const inForce = checkerAt(Buffer.from(conf.value.data[0], 'base64'), await rpc('getBlockTime', [await rpc('getSlot', [{ commitment: 'confirmed' }])]));
  if (inForce !== C.b58enc(key.pub)) return { ...out, status: 'not sent', reason: `the checker in force is ${inForce}` };
  await rpc('sendTransaction', [out.tx, { encoding: 'base64', preflightCommitment: 'confirmed' }]);
  for (let i = 0; i < 60; i++) {
    const st = (await rpc('getSignatureStatuses', [[t.signature]])).value[0];
    if (st?.err) return { ...out, status: 'failed', reason: JSON.stringify(st.err) };
    if (st && ['confirmed', 'finalized'].includes(st.confirmationStatus)) {
      appendFileSync(awardsFile(), JSON.stringify({ bounty, index: r.index, verdict_hash: acc.verdict_hash, signature: t.signature }) + '\n');
      return { ...out, status: 'sent' };
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  return { ...out, status: 'unconfirmed' };
}

// ---- serve: the signer's side of §5.4 ----
async function serve() {
  const A = profile ? await Off.connect(profile, E) : C.api(E.LPM_API ?? C.fail('LPM_API'), C.apiToken());
  C.allowList(); // (stops here when LPM_ALLOW is not set)
  service = pins ? instantContext(A) : null;
  const queue = service && I.payoutQueue(service, (bounty, a) => {
    console.log(`payout ${bounty}: ${a.status}${a.index != null ? ' index ' + a.index : ''}${a.status === 'paid' ? ' ' + a.signature : ''}${a.reason ? ' (' + a.reason + ')' : ''}`);
  });
  let nextCheck = 0;
  for (;;) {
    if (service && now() >= nextCheck) {
      await queue.run(); // also on a fresh start or an empty jobs page
      nextCheck = now() + 10;
    }
    let jobs = [], directory = false, free = false;
    try {
      if (service) {
        const remote = await I.checkService(service);
        directory = D.enabled(pins,remote);
        free = D.freeEnabled(pins,remote);
        if (remote.checker !== C.b58enc(service.key.pub)) C.fail('inactive external checker');
        const recovered = await I.publishResult(service);
        if (recovered?.record.kind === 'check' && recovered.binding) {
          queue.include(recovered);
          await queue.run(recovered.record.bounty);
        } else if (recovered?.record.kind === 'check') await awardIfDue(recovered.record.bounty);
      }
      await C.syncAllow(A);
      // Signal readiness only with sends enabled, the right deployed code and
      // sufficient confirmed fee balance. A missing signal still allows reveals.
      let health = service?.send ? await signerAvailability(service) : null;
      if (directory && service.send)
        health = health ? {...health, directory:true} : await signerAvailability(service,true);
      if (health?.directory) {
        health.preflight = D.roomForPreflight(cfg.state);
        health.free = free;
      }
      jobs = await A.jobs('sign', 1, health);
    } catch (e) { console.error(service ? 'instant signer awaiting backend or finalized state' : e.message); }
    for (const job of jobs) {
      if (job.type === 'proof') {
        if (!profile || !service || !free) continue;
      } else if (job.proof != null) continue;
      else if (service) {
        try {
          if (job.directory && !directory) C.fail('public admission disabled');
          I.checkJob(job,pins);
        } catch { console.error('job outside the enrolled market'); continue; }
      }
      const dir = mkdtempSync(join(tmpdir(), 'lpm-s-'));
      let signed = null;
      // a record reaches the backend before any Award that names it
      const post = async (s, binding) => {
        if (service) {
          const entry = await I.publishResult(service, { id: job.id, signed: s, binding });
          if (entry.record.kind === 'check') queue.include(entry);
        } else { signed = s; await A.postResult(job.id, s); signed = null; }
      };
      try {
        head = (await A.last()) ?? ZERO;
        let out;
        if (job.type === 'proof') {
          await I.publishResult(service, {id:job.id, signed:await proof(job,dir)});
        } else if (job.type === 'preflight') {
          writeFileSync(join(dir, 'package.tar.gz'), await A.file(job.statement_file));
          await post(await preflight(join(dir, 'package.tar.gz'), job));
        } else {
          if (job.archive_sha256) writeFileSync(join(dir, 'archive.tar.gz'), await A.file(job.archive_sha256));
          if (job.statement_file) writeFileSync(join(dir, 'package.tar.gz'), await A.file(job.statement_file));
          for (const [n, h] of [['solution.ndjson', job.export_sha256], ['build.log', job.log_sha256]]) if (h) writeFileSync(join(dir, n), await A.file(h));
          writeFileSync(join(dir, 'rc'), String(job.exit_code ?? 1));
          // an infrastructure fault (RPC, the Submit not finalized yet) is tried again here, 5 times, 20 s apart,
          // rather than after the job's lease
          for (let i = 0; ; i++) {
            out = await check(job, dir, { award: false });
            if (out.record.result !== 'error' || out.waiting || i >= 4) break;
            console.log(`job ${job.id} (${job.bounty} #${job.index}): ${out.record.reason}; again in 20 s`);
            await new Promise((ok) => setTimeout(ok, 20000));
          }
          if (!out.signed) console.log(`job ${job.id}: ${out.waiting ? '' : 'error, not published: '}${out.record.reason}`);
          if (out.signed) {
            await post(out.signed, out.binding);
            if (out.binding) { await queue.run(out.record.bounty); continue; }
            const a = await awardIfDue(out.record.bounty);
            if (a) console.log(`award ${out.record.bounty}: ${a.status}${a.index != null ? ` index ${a.index}` : ''}${a.reason ? ` (${a.reason})` : ''}${a.signature && a.status === 'sent' ? ` ${a.signature}` : ''}`);
          }
        }
      } catch (e) { if (signed) unpublish(signed); console.error(service ? 'instant signer job pending recheck' : `job ${job.id}: ${e.message}`); }
      finally { rmSync(dir, { recursive: true, force: true }); head = null; }
    }
    if (E.LPM_ONCE && (service || jobs.length)) return; // tests: one batch of jobs, then exit
    await new Promise((r) => setTimeout(r, jobs.length ? 1000 : 10000));
  }
}

// ---- CLI ----
const [cmd, a, b] = process.argv.slice(2);
try {
  if (cmd === 'preflight') console.log(JSON.stringify(await preflight(a, b ? JSON.parse(readFileSync(b, 'utf8')) : {}), null, 1));
  else if (cmd === 'check') { const r = await check(JSON.parse(readFileSync(a, 'utf8')), b); console.log(JSON.stringify({ record: r.record, signed: r.signed, award: r.award }, null, 1)); process.exit(r.record.result === 'accepted' ? 0 : 1); }
  else if (cmd === 'kernels') { const k = kernels(a, b); console.log(k.log); console.log(JSON.stringify({ result: k.result, reason: k.reason, tools: k.tools })); process.exit(k.result === 'accept' ? 0 : 1); }
  else if (cmd === 'verify') {
    const s = JSON.parse(readFileSync(a, 'utf8'));
    const ok = s.receipt ? C.verifyReceipt(s, s.signer) : C.verifySigned(s);
    console.log(ok ? 'valid' : 'INVALID'); process.exit(ok ? 0 : 1);
  } else if (cmd === 'serve') await serve();
  else { console.error('usage: node sign.mjs preflight PACKAGE [JOB.json] | check JOB.json DIR | kernels XS SOLUTION | verify SIGNED.json | serve'); process.exit(2); }
} catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
