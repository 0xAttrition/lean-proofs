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
