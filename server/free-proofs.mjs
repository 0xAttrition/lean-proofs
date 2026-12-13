// Public, unpaid proofs use a separate record kind and queue. They never create a
// submission index, on-chain commitment, reward, upload receipt or award request.
import { proofMessage, proofConsent, PROOF_KEYS } from "../checker/common.mjs";
import * as M from "../web/src/market.js";
import { sha256, checkRecord } from "./chain.mjs";
import * as Directory from "./directory-vault.mjs";

const digest = h => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const fail = (status,message) => { throw Object.assign(new Error(message),{status,visitor:true}); };

export function consent(program, statementHash, archiveHash, prover, signature) {
  if (typeof prover !== "string" || prover.length > 44 || prover === M.SYSTEM ||
      !M.isKey(prover) || typeof signature !== "string" || signature.length > 88)
    fail(403,"Sign this proof upload with your wallet.");
  const message = proofMessage(program,statementHash,archiveHash);
  if (proofConsent(prover,signature,program,statementHash,archiveHash))
    return sha256(Buffer.concat([Buffer.from(message),Buffer.from(prover,"utf8")])).toString("hex");
  fail(403,"The proof signature does not match the author, program, statement and solution.");
}

export function matches(job, st, r, pins) {
  return job.type === "proof" && !job.bounty && job.index == null && !job.upload_receipt &&
    !job.refuse && !job.lapsed && job.role === "sign" && job.proof?.version === 1 &&
    job.package_sha256 === st.packageSha256 && job.proof.preflight_hash === st.preflight &&
    r.kind === "proof" && r.v === 1 && Object.keys(r).join() === PROOF_KEYS.join() &&
    r.market === pins.market && r.config === pins.config && r.cluster === "mainnet-beta" &&
    r.program === st.meta.program && r.prover === job.proof.prover &&
    r.statement_hash === job.statement_hash && r.env_hash === pins.envHash &&
    r.build_hash === (st.buildHash ?? "") && r.preflight_hash === st.preflight &&
    r.archive_sha256 === job.archive_sha256 && r.log_sha256 === job.log_sha256 &&
    r.export_sha256 === (job.export_sha256 ?? "") &&
    (r.result === "rejected" ||
      (r.result === "accepted" && job.exit_code === 0 && digest(job.export_sha256)));
}

export function publicProofs(ctx) {
  const {S, pins, now, recordView, allowed, available, attempt, store, enqueue} = ctx;
  const ids = new Map(), byProgram = new Map();
  // Rebuild these indexes from the same journal as job transitions.
  function apply(job) {
    if (job.type !== "proof") return;
    ids.set(job.proof_id,job.id);
    if (job.state === "done") {
      const r=S.recordBy.get(job.verdict);
      if (r?.signed && r.kind === "proof" && r.result === "accepted") {
        const addr=S.statements.get(job.statement_hash).meta.program;
        if (!byProgram.has(addr)) byProgram.set(addr,new Set());
        byProgram.get(addr).add(job.proof_id);
      }
    }
  }
  function get(id) {
    const j=S.jobs.get(ids.get(id));
    if (!j) return null;
    const st=S.statements.get(j.statement_hash);
    const verdict=S.recordBy.get(j.verdict);
    const state=verdict?.result ?? (j.role==="sign" ? "checking" : j.state==="taken" ? "building" : "queued");
    return {id,program:st.meta.program,prover:j.proof.prover,statement_hash:j.statement_hash,env_hash:j.env_hash,
      archive_sha256:j.archive_sha256,preflight_hash:j.proof.preflight_hash,build_hash:st.buildHash,
      created:j.created,state,title:st.title,verdict:verdict ? recordView(verdict) : null};
  }
  function accepted(program) {
    return Array.from(byProgram.get(program) ?? [],get).reverse();
  }
  function ready(st) {
    if (!st?.directory || !Directory.metadata(pins,st) || !S.config) return false;
    const pf=S.recordBy.get(st.preflight);
    return Directory.preflightOK(pins,st,pf) && pf.hash===st.preflight &&
      checkRecord(pf.text,pf.signature,M.checkerAt(S.config,now())).signed;
  }
  function canLease(j,st) {
    return j.proof?.version===1 && ids.get(j.proof_id)===j.id && allowed(j.proof.prover) &&
      j.env_hash===pins.envHash && !j.bounty && j.index==null && !j.upload_receipt &&
      !j.refuse && !j.lapsed && j.package_sha256===st.packageSha256 &&
      j.proof.preflight_hash===st.preflight && ready(st);
  }
  async function submit(hash,prover,signature,bytes) {
    const st=S.statements.get(hash);
    if (!st?.directory) fail(404,"Use a public Directory statement. The original AMM challenge has its own submission path.");
    const archive=sha256(bytes).toString("hex");
    const id=consent(st.meta.program,hash,archive,prover,signature);
    const found=get(id);
    if (found) return found;
    if (!allowed(prover)) fail(403,"That wallet is not eligible.");
    if (!ready(st)) fail(409,"Wait for the signed statement preflight to pass before uploading.");
    function checkCapacity() {
      if (!available()) fail(503,"Free proofs are temporarily paused. Please try again shortly.");
      const target=Directory.target(pins,st);
      const bounty=S.bounties.get(target.address);
      if (bounty && !bounty.closed && (bounty.account || bounty.post))
        fail(409,"This statement has an active vault. Use its bounty page to commit before revealing a solution.");
      const pending=[...ids.values()].map(key=>S.jobs.get(key)).filter(j=>j.state!=="done");
      if (pending.length>=4 || pending.some(j=>j.proof.prover===prover))
        fail(429,"The free proof queue is busy. Let pending work finish before retrying.");
    }
    checkCapacity();
    if (!attempt("free:"+prover,4) || !attempt("free:all",12))
      fail(429,"Too many free proofs in the last ten minutes. Please try again later.");
    ctx.validate(bytes);
    // Directory statements are auto-listed on upload. No asynchronous gap
    // between checking capacity, persisting bytes and reserving the queue slot.
    if (store(bytes)!==archive) fail(500,"Could not persist this solution.");
    enqueue({type:"proof", role:"build", proof_id:id, statement_hash:hash,
      package_sha256:st.packageSha256, archive_sha256:archive, env_hash:pins.envHash,
      proof:{version:1,prover,signature,preflight_hash:st.preflight}});
    return get(id);
  }
  return {apply,get,accepted,canLease,submit,ready};
}
