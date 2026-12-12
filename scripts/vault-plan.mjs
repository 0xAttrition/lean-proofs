// Pure construction for a single sponsored SOL vault. No network, wallet,
// signing, broadcast or deployment interface. Read current config rent separately.
import * as M from "../web/src/market.js";
import { FIRST } from "../web/src/firstVault.js";
import { admission } from "../server/vault.mjs";
import { postTx } from "../web/src/verify.js";

function requirePlan(ok,reason) { if (!ok) throw new Error(reason); }
const usable=k=>typeof k==="string" && k.length<=44 && M.isKey(k) && k!==M.SYSTEM;
const positive=n=>Number.isSafeInteger(n) && n>0;

export function vaultPlan({market,config,admin,checker,feeVault,sponsor,envHash,configRent,term,grace,minSol}) {
  const ids=[market,config,admin,checker,feeVault,FIRST.leanMint,FIRST.programId];
  requirePlan(ids.every(usable) && new Set(ids).size===ids.length && usable(sponsor) &&
    (!ids.includes(sponsor) || sponsor===admin), "Use distinct public roles. Only admin and sponsor may coincide.");
  requirePlan(positive(configRent) && positive(term) && term<=M.TWO_YEARS && positive(grace) &&
    grace>86400 && grace<=7776000 && positive(minSol), "Supply live config rent, a term, grace longer than refusal and the contribution minimum.");
  const p=admission(market,config,[{name:FIRST.environment,env_hash:envHash,digest:"sha256:"+envHash}]);
  const init=[M.createAccount({ from:admin,to:config,space:M.CONFIG_SIZE,owner:market,lamports:configRent }),
    M.initConfig({ market,config,admin,checker,feeVault,leanMint:FIRST.leanMint,delay:172800,grace,minSol,minLean:0,term })];
  const post=M.postCanonical({...p,sponsor});
  const fund=[...post.ixs,M.transfer({from:sponsor,to:p.address,lamports:FIRST.gross})];
  const {winner,fee}=M.solPayout(BigInt(M.BOUNTY_RENT)+FIRST.gross,{base:BigInt(M.BOUNTY_RENT)});
  requirePlan(post.bounty===p.address && winner===950000000n && fee===50000000n, "Vault address or distribution changed.");
  return { p,init,fund,terms:{admin,sponsor,checker,feeVault,grace,term,minSol},
    balances:{ reward:FIRST.gross,fee,winner,refundableBase:BigInt(M.BOUNTY_RENT),configRent:BigInt(configRent) } };
}

// Second check against a caller-supplied read of finalized state. The existing
// browser builder must derive the same account, amounts, signer and program.
export async function checkFunding(plan,read) {
  const {p,terms:t}=plan;
  const pin={market:p.market,config:p.config,mint:FIRST.leanMint};
  const built=await postTx({read,pin,sponsor:t.sponsor,kind:M.SOL,canonical:true,statement:p,stake:FIRST.gross});
  const c=built.config;
  requirePlan(c.admin===t.admin && c.checker===t.checker && c.feeVault===t.feeVault &&
    c.canonBase===p.base && c.canonBump===p.baseBump && c.delay===172800 && c.grace===t.grace &&
    c.term===t.term && c.minSol===BigInt(t.minSol) && !c.nextChecker && !c.nextAdmin,
    "The finalized config differs from the reviewed terms.");
  requirePlan(built.bounty===p.address && JSON.stringify(plan.fund)===JSON.stringify(built.ixs),
    "Funding instruction mismatch.");
  return built.ixs;
}
