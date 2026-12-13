// Off-host admission for voluntary publications. Both roles authenticate the
// author, the exact solution and statement, and the active checker's signed
// preflight. Only the signer has access to its journal and cached export.
import * as C from './common.mjs';
import * as D from './directory.mjs';
import { checkService, marketSnapshot } from './instant.mjs';

const requireThat = (ok, why) => { if (!ok) throw Error('proof: ' + why); };
const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s) && !/^0+$/.test(s);
const accepted = tools => ['leanchecker','nanoda','compare'].every(k => tools?.[k] === 'accept');

// Treat even the public verdict endpoint as untrusted. The deployment's
// finalized configuration establishes the key. Verify the exact record bytes.
function verifyPreflight(copy, checker, hash, v) {
  try {
    if (copy?.signed !== true || copy.hash !== hash || typeof copy.record !== 'string' ||
        copy.record.length > (1 << 20) || typeof copy.signature !== 'string' || copy.signature.length > 88) return false;
    const r = JSON.parse(copy.record);
    return r?.v === 1 && r.kind === 'preflight' && r.cluster === 'mainnet-beta' && r.result === 'ok' &&
      r.program === v.programId && r.statement_hash === v.statementHash && r.env_hash === v.envHash &&
      r.build_hash === (v.buildHash ?? '') && r.chain_match === (v.buildHash ? 'match' : 'none') &&
      digest(r.x_s_sha256) && D.admissibleFlags(r.flags) && r.tools?.lint === 'accept' &&
      r.tools.build === 'ok' && accepted(r.tools) && JSON.stringify(r) === copy.record &&
      C.verifySigned({record:r, checker, signature:copy.signature, verdict_hash:hash});
  } catch { return false; }
}

async function file(api, hash, maxBytes) {
  requireThat(digest(hash), 'invalid file hash');
  const bytes = await api.file(hash,maxBytes);
  requireThat(bytes.length <= maxBytes && C.hex(C.sha256(bytes)) === hash, 'invalid file');
  return bytes;
}

export async function inputs(ctx, job) {
  const {api,pins,rpc} = ctx;
  const v = D.validateProof(job,pins);
  const remote = await checkService(ctx);
  requireThat(D.freeEnabled(pins,remote), 'free publications disabled');
  await marketSnapshot({pins,rpc,key:{pub:C.b58dec(remote.checker)}});
  const hash = job.proof.preflight_hash;
  requireThat(verifyPreflight(await api.verdict(hash),remote.checker,hash,v), 'invalid signed preflight');
  const pkg = await file(api,v.packageHash,5 << 20);
  const arc = await file(api,job.archive_sha256,2 << 20);
  let so;
  try {
    ({so} = D.validatePackage(job,pins,pkg));
    C.archiveFiles(arc);
  } catch { C.fail('proof: invalid statement or solution archive'); }
  const allow = C.allowList();
  requireThat((!allow || allow.has(job.proof.prover)) && C.statementWallet(job,pkg,pins.cluster),
    'wallet admission failed');
  const observed = await D.subject(rpc,v.programId,so);
  requireThat(observed === (so ? 'match' : 'model'), 'program unavailable or changed');
  return {arc,pkg};
}

// Unavailable sandboxes and indeterminate kernels leave the lease retriable.
// Keep build logs, paths and raw tool diagnostics out of public records.
export async function buildOutput(api, job) {
  requireThat(Number.isInteger(job.exit_code) && job.exit_code >= 0 && job.exit_code <= 255 &&
    job.exit_code !== 125, 'build unavailable');
  await file(api,job.log_sha256,8 << 20);
  if (job.export_sha256 == null) return null;
  const bytes = await file(api,job.export_sha256,256 << 20);
  requireThat(bytes.length > 0, 'empty export');
  return job.exit_code === 0 ? bytes : null;
}

export function verdict(k) {
  if (!k) return { result:'rejected', reason:'solution build failed',
    tools:{leanchecker:'',nanoda:'',compare:'',con_ron:''} };
  if (k.result === 'accept' && accepted(k.tools))
    return { result:'accepted', reason:'', tools:k.tools };
  requireThat(k.result === 'reject', 'verification unavailable');
  return { result:'rejected', reason:k.tools.compare === 'reject'
    ? 'statement comparison failed' : 'solution rejected by the checker', tools:k.tools };
}
