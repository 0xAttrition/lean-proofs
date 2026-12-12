// Admission policy for the first mainnet vault. Open to every solver,
// scoped to one reviewed challenge and one confirmed funding transaction.
import * as M from "../web/src/market.js";
import { FIRST, firstVault, matchesVault } from "../web/src/firstVault.js";

const LOCAL_IMAGE = "9266e94ff451852663e4c70400ead57910aed9d19ec289784c7f5ed116c8648a";
const validSignature = s => {
  try { return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s) && M.b58decode(s).length === 64 && M.b58decode(s).some(Boolean); }
  catch { return false; }
};

export function admission(market,config,envs,post) {
  const entries=envs.filter(e => e.name===FIRST.environment);
  const e=entries[0];
  if (entries.length!==1 || e.digest!=="sha256:"+e.env_hash || e.env_hash===LOCAL_IMAGE)
    throw Error("The vault requires one published checker image digest.");
  if (post && !validSignature(post)) throw Error("Invalid public vault funding signature.");
  return Object.freeze({...firstVault(market,config,e.env_hash),post:post||null});
}

export function approvedStatement(p,s) {
  return !!s && s.statementHash===p.statementHash && s.packageSha256===FIRST.archiveSha256 &&
    !s.buildHash && s.meta?.env===FIRST.environment && s.meta.program===FIRST.programId && s.meta.cluster==="mainnet-beta";
}

export function approvedRound(p,b) {
  return !!p.post && b?.live && !b.closed && !b.reposted && b.market===p.market &&
    b.post?.sig===p.post && b.post?.accounts?.config===p.config && b.post?.accounts?.sponsor===b.account?.sponsor &&
    b.post?.accounts?.bounty===p.address && b.post?.kind===M.SOL && b.post?.expiry===0 &&
    b.post?.statementHash===p.statementHash && b.post.envHash===p.envHash && b.post.programId===FIRST.programId &&
    b.post.buildHash===null && matchesVault(p,b.account) && b.account.state===M.OPEN &&
    b.account.refundOwner===b.account.sponsor && b.account.feeVault &&
    BigInt(b.account.base)>=BigInt(M.BOUNTY_RENT) && BigInt(b.lamports)-BigInt(b.account.base)>=FIRST.gross;
}

export function approvedSubmission(p,b,s) {
  return !!s && approvedRound(p,b) && s.bounty===p.address && s.expiry===b.account.expiry &&
    s.slot>=b.post.slot && Number.isInteger(s.index) && s.index>=0 && s.index<b.account.submissions &&
    Number.isSafeInteger(s.time) && s.time>0 && !s.conflict;
}

// Short-lived worker availability for new commitments only. A prolonged
// build or a silent signer pauses new work without cutting off reveals.
// The role credentials authenticate this operational signal. It is not
// proof of where a service runs or a substitute for host enrollment.
export function workerHealth(p,open,clock=()=>Math.floor(Date.now()/1000)) {
  if (![undefined,"0","1"].includes(open) || (open==="1" && !p.post))
    throw Error("Explicit enrollment is required before opening new submissions.");
  const recent=new Map();
  return {
    poll(role,post,checker) {
      if (!["build","sign"].includes(role)) return;
      if (post!==p.post || !p.post || (role==="sign" && (!checker || !M.isKey(checker)))) {
        recent.delete(role);
        return;
      }
      recent.set(role,{at:clock(),checker});
    },
    available(checker) {
      if (open!=="1" || !checker || recent.get("sign")?.checker!==checker) return false;
      const now=clock();
      return ["build","sign"].every(name=>{
        const at=recent.get(name)?.at;
        return Number.isSafeInteger(at) && now>=at && now-at<120;
      });
    }
  };
}

export function publicStatus(p,ready,reveals) {
  return { statement_hash:p.statementHash,program_id:p.programId,package_sha256:FIRST.archiveSha256,
    market_sha256:FIRST.marketSha256,bounty:p.address,env_hash:p.envHash,post_signature:p.post,
    submission_enabled:!!p.post && !!ready, reveal_enabled:!!p.post && !!reveals };
}

// Finalized reads for this controller only. A missing transaction is retried on
// the next index pass. Advancing past it could hide an earlier submission.
export function finalized(rpc) {
  return { call(method, params) {
    if (method==="getAccountInfo" || method==="getMultipleAccounts" || method==="getProgramAccounts" ||
        method==="getSignaturesForAddress" || method==="getTransaction") {
      const [arg,opt]=params;
      return rpc.call(method,[arg,{...opt,commitment:"finalized"}]);
    }
    throw Error("Unrecognized vault index read.");
  }};
}
export function requireTransaction(row,tx) {
  if (!tx || tx.meta?.err!==null || tx.transaction?.signatures?.[0]!==row.signature || tx.slot!==row.slot ||
      !Number.isSafeInteger(tx.blockTime) || tx.blockTime<=0 || !Array.isArray(tx.meta.innerInstructions))
    throw Error("Incomplete finalized transaction, retrying.");
}
