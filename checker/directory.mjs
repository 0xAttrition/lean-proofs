// Optional Directory admission for the off-site workers. All checks here run
// before an untrusted package is handed to a sandbox. Never follow a URL from
// a package. The original release enrollment cannot use this admission path.
import { spawnSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { join } from 'node:path';
import * as C from './common.mjs';
import * as M from '../web/src/market.js';
import { FIRST } from '../web/src/firstVault.js';
import { UPGRADEABLE, PROGRAMDATA_HEADER, V4_HEADER, factsOf, bytesMatch } from '../server/programdata.mjs';

export const MINIMUM = 100_000_000n;
const requireThat = (ok, message) => { if (!ok) throw Error('directory: ' + message); };
const key = s => typeof s === 'string' && s.length <= 44 && s !== M.SYSTEM && M.isKey(s);
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && !/^0+$/.test(s);
const signature = s => {
  try { return typeof s === 'string' && s.length <= 88 && C.b58dec(s,64).some(Boolean); }
  catch { return false; }
};
const hash = bytes => C.hex(C.sha256(bytes));

export function enabled(pins, service) {
  return pins?.directory === true && !!pins.post && pins.cluster === 'mainnet-beta' &&
    service?.directory?.version === 1 && service.directory.minimum_sol === MINIMUM.toString();
}

export function freeEnabled(pins, service) {
  return enabled(pins, service) && service.directory.free_version === 1;
}

function statement(pins, d, statementHash) {
  requireThat(pins?.directory === true && pins.cluster === 'mainnet-beta' && signature(pins.post) &&
    d?.version === 1 && key(d.program_id) && digest(d.package_sha256) && digest(statementHash) &&
    digest(pins.envHash) && statementHash !== FIRST.statementHash && d.package_sha256 !== FIRST.archiveSha256 &&
    (d.build_hash === null || digest(d.build_hash)), 'invalid public statement');
  return { programId:d.program_id, buildHash:d.build_hash, statementHash, envHash:pins.envHash };
}

// The posting information in a job is only a hint until the controller
// matches it against the canonical account and its finalized funding transaction.
export function derive(pins, d, statementHash, preflight = false) {
  const subject = statement(pins,d,statementHash);
  if (preflight) {
    requireThat(d.post_signature === null && d.stake === null, 'preflight cannot enroll a payment');
  } else {
    requireThat(signature(d.post_signature) && d.post_signature !== pins.post &&
      typeof d.stake === 'string' && /^[1-9][0-9]{0,15}$/.test(d.stake) &&
      BigInt(d.stake) >= MINIMUM && Number.isSafeInteger(Number(d.stake) + M.BOUNTY_RENT), 'invalid sponsor stake');
  }
  const identity = { market:pins.market, config:pins.config, kind:M.SOL, ...subject };
  return Object.freeze({ ...identity, ...M.canonicalBounty(identity), post:d.post_signature,
    stake:preflight ? null : BigInt(d.stake), packageHash:d.package_sha256 });
}

export function signedUpload(auth, statementHash, sponsor = null) {
  const message = C.uploadMessage('mainnet-beta',statementHash);
  return Array.isArray(auth) && auth.length <= 32 && auth.some(v => {
    try { return (!sponsor || v?.wallet === sponsor) && key(v?.wallet) && signature(v.signature) &&
      C.edVerifyRaw(C.b58dec(v.wallet),message,C.b58dec(v.signature,64)); }
    catch { return false; }
  });
}

function authorizeStatement(job, v) {
  requireThat(job.statement_file === v.packageHash && job.env_hash === v.envHash && !job.refuse &&
    signedUpload(job.statement_auth,v.statementHash), 'missing or invalid statement authorization');
}

// A publication has its own wallet signature. It is never a submission to
// the market and never derives a vault address, even for a funded statement.
export function validateProof(job, pins) {
  const d = job?.directory, proof = job?.proof;
  const v = { ...statement(pins,d,job?.statement_hash), packageHash:d.package_sha256 };
  authorizeStatement(job,v);
  requireThat(job.type === 'proof' && typeof job.id === 'string' && /^[0-9a-f]{16}$/.test(job.id) &&
    (job.env == null || job.env === FIRST.environment) && !job.lapsed &&
    d.post_signature === null && d.stake === null && digest(job.archive_sha256) &&
    ['bounty','index','payee','commitment','upload_receipt','stake','post_signature','binding']
      .every(k => job[k] == null) &&
    Object.keys(d).every(k => ['version','program_id','build_hash','package_sha256','post_signature','stake'].includes(k)) &&
    proof?.version === 1 && Object.keys(proof).length === 4 && digest(proof.preflight_hash), 'invalid free proof job');
  requireThat(C.proofConsent(proof.prover,proof.signature,v.programId,v.statementHash,job.archive_sha256),
    'invalid free proof authorization');
  return Object.freeze(v);
}

export function validateJob(job, pins) {
  requireThat(job.proof == null, 'unexpected proof authorization');
  const preflight = job.type === 'preflight';
  const v = derive(pins,job.directory,job.statement_hash,preflight);
  authorizeStatement(job,v);
  if (preflight) {
    requireThat(job.env === FIRST.environment && !job.bounty && !job.archive_sha256 && !job.lapsed,
      'invalid preflight job');
  } else {
    requireThat(job.type === 'check' && job.bounty === v.address &&
      Number.isSafeInteger(job.index) && job.index >= 0 && job.index < 0xffffffff &&
      (job.lapsed ? !job.archive_sha256 : digest(job.archive_sha256)), 'invalid submission job');
  }
  return v;
}

export function validatePackage(job, pins, bytes) {
  const v = job.type === 'proof' ? validateProof(job,pins) : validateJob(job,pins);
  requireThat(hash(bytes) === v.packageHash, 'package digest mismatch');
  const files = C.packageFiles(bytes), meta = C.bountyJson(files);
  const so = files.find(f => f.path === 'program.so')?.data;
  requireThat(C.manifestHash(files) === v.statementHash && meta.program === v.programId &&
    meta.cluster === 'mainnet-beta' && meta.env === FIRST.environment &&
    (so ? hash(so) : null) === v.buildHash, 'metadata or program digest mismatch');
  return { files, meta, so };
}

// The program, its data account and the write slot must refer to one finalized
// bank. A successful comparison means the package carries those exact bytes,
// not that the Lean claim is a theorem about the executable.
export async function subject(rpc, program, so) {
  requireThat(key(program), 'invalid program');
  const [pd] = M.findProgramAddress([M.b58decode(program)], UPGRADEABLE);
  const result = await rpc('getMultipleAccounts', [[program,pd], { commitment:'finalized',
    encoding:'base64', ...(!so && { dataSlice:{offset:0,length:64} }) }]);
  const slot = result?.context?.slot;
  requireThat(Number.isSafeInteger(slot) && slot > 0 && Array.isArray(result.value) &&
    result.value.length === 2, 'missing finalized bank');
  const decode = a => {
    if (a === null) return null;
    requireThat(typeof a?.executable === 'boolean' && Number.isSafeInteger(a.space) &&
      a.space >= 0 && a.space <= 10*1024*1024 && a.data?.[1] === 'base64' &&
      typeof a.data[0] === 'string', 'unknown program layout');
    const data = Buffer.from(a.data[0], 'base64');
    requireThat(data.length === (so ? a.space : Math.min(a.space,64)) &&
      data.toString('base64') === a.data[0], 'truncated program');
    return { data, executable:a.executable, owner:a.owner };
  };
  const account = decode(result.value[0]);
  const dataAccount = account?.owner === UPGRADEABLE ? decode(result.value[1]) : null;
  const info = factsOf(account,dataAccount);
  if (!account?.executable || !info.program ||
      (!['upgradeable','frozen'].includes(info.frozen) && info.loader !== 'native') ||
      (info.loader === 'upgradeable' && (info.programdata !== pd || dataAccount?.executable !== false)) ||
      (info.last_deploy_slot !== null &&
       (!Number.isSafeInteger(info.last_deploy_slot) || info.last_deploy_slot >= slot))) return 'inactive';
  if (!so) return 'model';
  const code = info.loader === 'upgradeable' ? dataAccount.data.subarray(PROGRAMDATA_HEADER)
    : info.loader === 'v4' ? account.data.subarray(V4_HEADER) : account.data;
  return info.loader !== 'native' && so.length > 0 && bytesMatch(code,so) ? 'match' : 'differs';
}

export const admissibleFlags = flags => Array.isArray(flags) &&
  !flags.some(f=>['TRIVIAL','REFUTED','CHAIN_DIFFERS','CHAIN_NOT_CHECKED'].includes(f));

// A solver is checked against the exact export that passed the preflight,
// even when a sponsor's original program is later upgraded or closed.
export function pinnedExport(job, pins, records, checker, xs) {
  const free = job.type === 'proof';
  const v = free ? validateProof(job,pins) : validateJob(job,pins);
  const found = records.filter(s => s.record?.kind === 'preflight' &&
    s.record.statement_hash === v.statementHash && s.record.env_hash === v.envHash &&
    s.record.cluster === pins.cluster && s.record.result === 'ok' && s.checker === checker);
  const digest = hash(xs);
  if (free) requireThat(found.some(s => s.verdict_hash === job.proof.preflight_hash),
    'missing signed preflight in the local journal');
  requireThat(found.length && found.every(s => C.verifySigned(s) && s.record.program === v.programId &&
    s.record.build_hash === (v.buildHash ?? '') && (!v.buildHash || s.record.chain_match === 'match') &&
    admissibleFlags(s.record.flags) && s.record.x_s_sha256 === digest), 'missing or changed approved statement export');
}

// Leave space for in-flight entitlements, payment reconciliation and journal
// writes. This check only controls admission of new, unfunded preflights.
export function roomForPreflight(state, stat = statfsSync) {
  const {bavail,bsize} = stat(state);
  return bavail * bsize >= 2 * 1024 ** 3;
}

// Public statements can contain large arbitrary source text. The isolated
// process here only lexes data, with no service environment. Its inputs never
// become code. All elaboration stays in the existing off-site gVisor sandbox.
export function lintPackage(path, run = spawnSync) {
  const r = run(process.execPath,['--max-old-space-size=384',join(C.HERE,'common.mjs'),'lint-package',path],{
    encoding:'utf8',env:{},timeout:30_000,maxBuffer:16<<10,killSignal:'SIGKILL'
  });
  if (r.error || r.status == null) return ['package exceeded the lint resource limit'];
  return r.status === 0 ? [] : [r.stdout?.trim().slice(0,500) || 'invalid package'];
}
