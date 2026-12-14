// Admission for public, wallet-authored statements. The inaugural vault retains
// its independent release pins. No API input can enroll another environment,
// market, payment policy or uncommitted proof.
import * as M from "../web/src/market.js";
import { FIRST } from "../web/src/firstVault.js";
import { instructionsOf } from "./chain.mjs";

export const MINIMUM = 100_000_000n;
const computeBudget = "ComputeBudget111111111111111111111111111111";
const digest = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && !/^0+$/.test(v);
const address = v => typeof v === "string" && v.length <= 44 && M.isKey(v) && v !== M.SYSTEM;

export function policy(enabled, approved, listing) {
  if (![undefined, "0", "1"].includes(enabled)) throw Error("Invalid public bounty setting.");
  if (enabled !== "1") return false;
  if (!approved?.post || listing !== MINIMUM) throw Error("Public bounties require the enrolled mainnet deployment and listing policy.");
  return true;
}

// Separate liveness signals. Old workers can keep serving the first challenge
// throughout a rolling update but may never lease a new public job.
export function health(open, clock) {
  const seen = new Map();
  return {
    poll(role, version, checker, preflight) {
      if (!["sign", "build"].includes(role)) return;
      if (version !== "1" || (role === "sign" && !address(checker))) seen.delete(role);
      else seen.set(role, { at: clock(), checker, preflight });
    },
    acceptsPreflight() { return seen.get("sign")?.preflight === "1"; },
    available(checker) {
      return open === "1" && address(checker) && seen.get("sign")?.checker === checker &&
        ["sign", "build"].every(role => {
          const elapsed = clock() - seen.get(role)?.at;
          return elapsed >= 0 && elapsed < 120;
        });
    },
  };
}

export function validStatement(st) {
  return st?.meta?.cluster === "mainnet-beta" && st.meta.env === FIRST.environment &&
    address(st.meta.program) && digest(st.statementHash) && st.statementHash !== FIRST.statementHash &&
    digest(st.packageSha256) && (st.buildHash === null || digest(st.buildHash));
}
export function target(p, st) {
  if (!p || !validStatement(st)) return null;
  const spec = { market:p.market, config:p.config, envHash:p.envHash, kind:M.SOL,
    programId:st.meta.program, buildHash:st.buildHash, statementHash:st.statementHash };
  return { ...spec, ...M.canonicalBounty(spec) };
}
export function preflightOK(p, st, record) {
  if (!record?.signed || record.kind !== "preflight" || record.result !== "ok" ||
      record.statement_hash !== st.statementHash) return false;
  const r = JSON.parse(record.text);
  return !r.flags?.some(flag=>/^(TRIVIAL|REFUTED|CHAIN_DIFFERS|CHAIN_NOT_CHECKED)/.test(flag)) &&
    r.cluster === "mainnet-beta" && r.env_hash === p.envHash && r.program === st.meta.program &&
    r.build_hash === (st.buildHash ?? "") && (!st.buildHash || r.chain_match === "match");
}
export function matches(spec, a, addr) {
  return !!spec && addr === spec.address && a?.config === spec.config && a.programId === spec.programId &&
    a.statementHash === spec.statementHash && a.envHash === spec.envHash && a.buildHash === spec.buildHash &&
    a.kind === M.SOL && !a.v1 && !a.v2 && !a.vault && a.delay === 0 && a.sponsor === a.refundOwner &&
    !!a.feeVault && Number.isSafeInteger(a.expiry) && a.expiry > 0 && BigInt(a.base) >= BigInt(M.BOUNTY_RENT);
}

// A valid lifetime begins with one finalized sponsor signature, the exact
// canonical creation and the initial reward in the same transaction. A later
// top-up cannot turn an unrelated or ambiguous Post into an eligible round.
export function funding(tx, spec, sponsor) {
  if (!spec || !address(sponsor) || tx?.meta?.err !== null || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0) return null;
  const { keys, list } = instructionsOf(tx);
  const signer = keys.indexOf(sponsor);
  if (signer !== 0 || tx.transaction.message.header?.numRequiredSignatures !== 1 ||
      list.some(i=>i.inner && i.program !== M.SYSTEM)) return null;
  const guards = list.filter(i=>i.program===M.LIGHTHOUSE);
  if (guards.some(i=>i.inner || !M.fundingAssertion(i.data,i.keys,sponsor,spec.address) ||
      list.some(child=>child.inner && child.top===i.top))) return null;
  const ix = list.filter(i => !i.inner && i.program !== computeBudget && i.program !== M.LIGHTHOUSE);
  if (ix.length !== 3 || ix[2].data.length !== 12) return null;
  const stake = Buffer.from(ix[2].data).readBigUInt64LE(4);
  if (stake < MINIMUM || stake > BigInt(Number.MAX_SAFE_INTEGER - M.BOUNTY_RENT)) return null;
  const expected = M.postCanonical({ ...spec, sponsor }).ixs;
  expected.push(M.transfer({ from:sponsor, to:spec.address, lamports:stake }));
  if (!expected.every((instruction,n) => instruction.programId === ix[n].program &&
      instruction.keys.length === ix[n].keys.length &&
      instruction.keys.every((k,j) => k.pubkey === ix[n].keys[j]) &&
      Buffer.from(instruction.data).equals(Buffer.from(ix[n].data)))) return null;
  return String(stake);
}

export function metadata(p, st, b = null) {
  if (!p || !st?.directory || !validStatement(st) || !Object.keys(st.auth || {}).length) return null;
  const spec = target(p, st);
  if (b) {
    const post = b.post, a = b.account;
    if (b.reposted || b.market !== p.market || !matches(spec,a,b.address) ||
        !post?.stake || !post.sig || post.accounts.sponsor !== a.sponsor || !Object.hasOwn(st.auth,a.sponsor) ||
        post.accounts.bounty !== spec.address || post.accounts.config !== p.config || post.kind !== M.SOL ||
        post.expiry !== 0 || post.programId !== spec.programId || post.envHash !== spec.envHash ||
        post.statementHash !== spec.statementHash || post.buildHash !== spec.buildHash ||
        post.time >= a.expiry || BigInt(post.stake) < MINIMUM) return null;
  }
  return { version:1, program_id:spec.programId, build_hash:spec.buildHash, package_sha256:st.packageSha256,
    post_signature:b?.post.sig ?? null, stake:b?.post.stake ?? null };
}
export function round(p, st, pf, b) {
  return !!b?.live && !b.closed && b.account?.state === M.OPEN && !!metadata(p, st, b) &&
    preflightOK(p, st, pf) && BigInt(b.lamports) - BigInt(b.account.base) >= BigInt(b.post.stake);
}
export function submission(b, s) {
  return !!s && s.bounty === b.address && s.expiry === b.account.expiry && s.slot >= b.post.slot &&
    Number.isInteger(s.index) && s.index >= 0 && s.index < b.account.submissions &&
    Number.isSafeInteger(s.time) && s.time > 0 && s.time < b.account.expiry && !s.conflict;
}
