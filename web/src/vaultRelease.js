// The first challenge, the market and all service identities stay pinned.
// Additional vaults can supply only the fields of a canonical SOL statement.
import { FIRST, firstVault, matchesVault } from "./firstVault.js";
import * as M from "./market.js";

export const ACTIVE_VAULT = Object.freeze({
  api: "https://vault-api-production-0901df16.up.railway.app",
  cluster: "mainnet-beta",
  market: "AE7m5Xh5aSFEBLsxV2Jukm87yswsC7QnNAt8iSvLkJEj",
  config: "FoLVhzvueKk3xpR9VbmbfhmkVwzEYwh1Y17s11ADEPVW",
  checker: "9k2DGopvP37JuN5BEhZgzR6j19QH2xPW8ENJi1LPLiRC",
  receipt: "7AQD1iiPw8JeoWAkqhmDWcbfoSUHcHKuqByfYVVjw1pu",
  envHash: "2b3627611d0984189b16cce3d4f8d73b5dab4292b07a54ca729686cb32330c85",
  post: "4DXg4Eyh76ySj24AmVqGRmonbS1hvkgson6PdGSDBvbQviyqCwFswr6uDL6agcG8zdCUztnxvkCmdJHdPSExsAKN"
});

export function resolveVault(value,archiveApi) {
  if (value===null) return null;
  const invalid=()=>{ throw Error("Invalid external SOL vault release."); };
  if (!value || value.cluster!=="mainnet-beta" ||
    Object.keys(value).sort().join(",")!=="api,checker,cluster,config,envHash,market,post,receipt") invalid();
  const keys=[value.market,value.config,value.receipt,value.checker];
  if (new Set(keys).size!==4 || !keys.every(k=>typeof k==="string" && k.length<=44 && k!==M.SYSTEM && M.isKey(k))) invalid();
  const api=new URL(value.api);
  if (api.protocol!=="https:" || api.origin!==value.api || api.origin===archiveApi || api.port ||
    !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(api.hostname) ||
    /\.(localhost|local|internal|test)$/.test(api.hostname)) invalid();
  if (typeof value.post!=="string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value.post) ||
      M.b58decode(value.post).length!==64 || !M.b58decode(value.post).some(Boolean)) invalid();
  const {address}=firstVault(value.market,value.config,value.envHash);
  return Object.freeze({...value,bounty:address});
}

const digest = h => typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && !/^0+$/.test(h);
const key = k => typeof k === "string" && k.length <= 44 && k !== M.SYSTEM && M.isKey(k);
const positive = n => Number.isSafeInteger(n) && n > 0;
const signature = s => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s) &&
  M.b58decode(s).length === 64 && M.b58decode(s).some(Boolean);
const stake = n => typeof n === "string" && /^[1-9]\d{0,19}$/.test(n) &&
  BigInt(n) >= 100000000n && BigInt(n) <= BigInt(Number.MAX_SAFE_INTEGER - M.BOUNTY_RENT);

// Check the service independently of whether the original vault is still open.
export function directoryConfig(release,c) {
  const i = c?.instant, d = c?.directory;
  return !!release && release.cluster === "mainnet-beta" && c?.cluster === release.cluster &&
    c.market_program === release.market && c.config === release.config && c.lean_mint === FIRST.leanMint &&
    c.checker === release.checker && c.receipt_key === release.receipt &&
    Array.isArray(c.environments) && c.environments.some(e => e?.name === FIRST.environment && e.env_hash === release.envHash) &&
    i?.bounty === release.bounty && i.post_signature === release.post && i.env_hash === release.envHash &&
    i.market_sha256 === FIRST.marketSha256 && i.statement_hash === FIRST.statementHash &&
    i.program_id === FIRST.programId && i.package_sha256 === FIRST.archiveSha256 &&
    d?.version === 1 && d.minimum_sol === "100000000" &&
    ["posting_enabled","submission_enabled","reveal_enabled"].every(k => typeof d[k] === "boolean");
}

// Derive the account from the statement. Never copy API-supplied server,
// checker, signer, config or market addresses into the wallet flow.
export function vaultTerms(release) {
  const {market,config,envHash,bounty,post,directory:d} = release;
  const first = firstVault(market,config,envHash);
  if (release.cluster !== "mainnet-beta" || !signature(post)) return null;
  if (!d) return bounty === first.address
    ? {...first,post,archiveSha256:FIRST.archiveSha256,gross:FIRST.gross} : null;
  if (bounty === first.address || d.version !== 1 || !key(d.programId) || !key(d.sponsor) ||
      (d.buildHash !== null && !digest(d.buildHash)) || !digest(d.statementHash) ||
      d.statementHash === FIRST.statementHash || !digest(d.archiveSha256) ||
      d.archiveSha256 === FIRST.archiveSha256 || !stake(d.stake) || !positive(d.expiry)) return null;
  const spec = {market,config,envHash,kind:M.SOL,programId:d.programId,buildHash:d.buildHash,statementHash:d.statementHash};
  const derived = M.canonicalBounty(spec);
  if (derived.address !== bounty) return null;
  return {...spec,...derived,post,sponsor:d.sponsor,expiry:d.expiry,archiveSha256:d.archiveSha256,gross:BigInt(d.stake)};
}

export function matchesTerms(p,b) {
  if (!p || !b || typeof b.lamports !== "bigint" || typeof b.base !== "bigint" ||
      b.base < BigInt(M.BOUNTY_RENT) || M.solPayout(b.lamports,b).reward < p.gross) return false;
  if (p.statementHash === FIRST.statementHash) return matchesVault(p,b);
  return b.address === p.address && b.config === p.config && b.programId === p.programId &&
    b.buildHash === p.buildHash && b.statementHash === p.statementHash && b.envHash === p.envHash &&
    b.kind === M.SOL && b.delay === 0 && !b.v1 && !b.v2 && b.expiry === p.expiry &&
    b.sponsor === p.sponsor && b.refundOwner === p.sponsor && !b.vault;
}

// Discovery only. Before a signature or upload, the solver independently
// checks the issued statement, posting transaction and current accounts.
export function publicRelease(release,b) {
  if (!release || release.directory || !b || b.market !== release.market || b.superseded ||
      b.env_hash !== release.envHash || b.kind !== "sol" || b.canonical !== true || b.delay !== 0 ||
      !positive(b.expiry) || !positive(b.posted?.slot) || !signature(b.posted.sig)) return null;
  if (b.address === release.bounty) return b.program_id === FIRST.programId && b.build_hash == null &&
    b.statement_hash === FIRST.statementHash && b.posted.sig === release.post ? release : null;
  const d = b.directory;
  if (d?.version !== 1 || !positive(b.posted.time) || b.posted.time >= b.expiry ||
      d.post_signature !== b.posted.sig || d.post_signature === release.post ||
      d.program_id !== b.program_id || d.build_hash !== b.build_hash ||
      b.statement?.cluster !== release.cluster || b.statement.env !== FIRST.environment ||
      b.statement.preflight_result !== "ok" || !digest(b.statement.preflight)) return null;
  const directory = Object.freeze({
    version:1,programId:b.program_id,buildHash:b.build_hash,statementHash:b.statement_hash,
    archiveSha256:d.package_sha256,stake:d.stake,sponsor:b.sponsor,expiry:b.expiry,
    title:typeof b.statement.title === "string" ? b.statement.title.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,140) : ""
  });
  const candidate = Object.freeze({...release,bounty:b.address,post:b.posted.sig,directory});
  return vaultTerms(candidate) ? candidate : null;
}

// The old service is only for standalone, archive-only installations. An
// unknown address on the live product never crosses over to a different chain.
export function routeTools(archive,release,active) {
  return release ? active : archive;
}

export function publicPin(release) {
  return {market:release.market,config:release.config,mint:FIRST.leanMint};
}
