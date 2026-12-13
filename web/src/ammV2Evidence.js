// The proof revision and deployed builds are independent of config.js.
const revision = "f861cc04a1f964f4ea0cededbb5a560f5305b136";
const release = `https://github.com/Lean-Client/lean-launch/blob/${revision}/`;
export const nativeSource = {
  revision,
  guide: release + "AMM-V2.md",
  manifest: release + "build/AMM-V2-SHA256SUMS",
  source: release + "LeanLaunch/Proofs/AmmV2Finalize.lean",
  timing: release + "LeanLaunch/Proofs/AmmV2Time.lean",
  statements: ["entrypoints_time", "verifyPool_ok", "finalize_settlement"],
  status: "Both entry points require the recorded close before Finalize can succeed. For SOL and USDC, the source checks cover the accepted amount, 5% fee rounded down, reserves, initial lock and NFT delivery.",
  assumptions: "Timing assumes a parsed Finalize and the close recorded at instruction entry. The quantitative results assume the modeled memory layout, stack, program identity and ownership rules for external calls.",
  limits: "The debit bound allows USDC rounding up to the pool quote divided by 100,000 and rounded down. The handler proof does not establish the full history from announcement, compiler equivalence, external program behavior, future custody or timely settlement."
};
export const nativeBuilds = [
  { venue:4, walletCaps:false, program:"GCck9xGUuG2ywejB7KAcP6uxtosDe5rnJKw6vJyS8JaF",
    size:72304, build:"1f11983aca1dd5f5f9d6f37895419a503fbc12471bc2a3bd6c1ad9d36f618de8", file:"build/lean_launch_amm_v2.so" },
  { venue:4, walletCaps:true, program:"5yWdcV6zERowB67UScWYwjSuv5UxXunZKccfEgHHuLi9",
    size:69040, build:"d06101af759c6aac282c214008d7aee7d1f8f2d49d662a50d6a8ed6b22412a5b", file:"build/lean_launch_amm_v2_capped.so" }
];
export function nativeBuildFor(cluster, prog) {
  if (cluster !== "mainnet-beta" || prog?.scheduled !== true || prog.venue !== 4) return null;
  return nativeBuilds.find(p => p.program === prog.program && p.venue === prog.venue &&
    p.walletCaps === (prog.walletCaps ?? false) && p.size === prog.size && p.build === prog.build) || null;
}
export function nativeSourceFor(cluster, prog, facts) {
  return nativeBuildFor(cluster, prog) && facts?.frozen === true && facts.match === true &&
    !facts.problem && !facts.authority ? nativeSource : null;
}

const creatorRevision = "d7ed451cd299c338b4d07352cdd3ea0e52c588ae";
const creatorRoot = "https://github.com/Lean-Client/lean-launch/blob/" + creatorRevision + "/";
export const creatorSource = {
  revision: creatorRevision, guide: creatorRoot + "CREATOR.md", manifest: creatorRoot + "build/CREATOR-SHA256SUMS",
  source: creatorRoot + "LeanLaunch/Proofs/CreatorCap.lean",
  status: "The capped program has Lean results for allowance arithmetic, cumulative deposits and rounding. At a 2% cap the model needs at least 50 distinct funded wallets to reach the minimum.",
  assumptions: "Assumes the stated guard, successful arithmetic and correct wallet and aggregate balances. One person can control several wallets.",
  limits: "These results apply to cap arithmetic only. They do not establish compiler equivalence, settlement, future custody or external token behavior. The uncapped program has build checks and runtime tests."
};
const creatorPins = [
  ["9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH",71192,"51942d54e228dd26d8830c1903dcfc020640e790e160e7f380a2d62233c2ea61"],
  ["CcTZirMgNUhuwqC8Z8MjUB1LiW6v7cgrUNym9mGvLuyP",73112,"33ab5cf42363ced85e0eb4e3f955463edf531f8361429c9340b8fc8c1f636319"]
];
export function creatorBuildFor(cluster, p) {
  if (cluster!=="mainnet-beta" || !p?.scheduled || !p.configurableFees || p.venue!==4) return null;
  const [program,size,build]=creatorPins[Number(!!p.walletCaps)];
  return p.program===program && p.size===size && p.build===build ?
    {...p,walletCaps:!!p.walletCaps,file:"build/lean_launch_creator"+(p.walletCaps?"_capped":"")+".so"} : null;
}
export function creatorSourceFor(cluster,p,facts) {
  return creatorBuildFor(cluster,p) && facts?.frozen === true && facts.match === true &&
    !facts.authority && !facts.problem ? creatorSource : null;
}
