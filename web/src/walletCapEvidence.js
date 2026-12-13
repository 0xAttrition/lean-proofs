// A source release alone says nothing about a particular deployment.
export const CAP_SOURCE = {
  revision: "3c52029cf1d559b90bc4f4bd186dff4fc678d1c4",
  statements: ["entrypoints_eq", "Settled.verified", "refundSol_live", "trace_slots", "trace_lock_once"],
  guide: "https://github.com/Lean-Client/lean-launch/blob/d1f734fc6d56d65f69fb7c0903a5fdebee45205d/CAPPED.md#what-the-capped-proofs-cover",
  source: "https://github.com/Lean-Client/lean-launch/blob/3c52029cf1d559b90bc4f4bd186dff4fc678d1c4/LeanLaunch/Proofs/CappedHistory.lean",
  status: "Lean checks accepted deposits, limit persistence, parsed settlement on tags 4–11, conditional SOL refunds and LP custody. A second successful CPMM LockLp for one address is excluded in the history model.",
  assumptions: "Assumes valid account layout, runtime ownership rules and a fixed program with an initially empty ledger that loads each latest launch record. LockLp custody requires separate original sale and quote vaults. SOL refund success requires eligible funded receipts and writable accounts.",
  limits: "The history tracks launch records. It excludes full receipt continuity, aggregate solvency, eventual finalization, USDC refund liveness, compiler equivalence and external programs."
};
export const capBuilds = {
  "1": {
    "size": 60400,
    "build": "4500ff8db0573a0e400fae2961ec4a8f567feaf654e575e2c5ec48ee94200f8d"
  },
  "2": {
    "size": 65832,
    "build": "64651b932f30a23f2447896231bee2390c4799eb3d0ba567e6789e09cbae1ce7"
  },
  "3": {
    "size": 63120,
    "build": "16b0e03636eb113a8cf503b1703a6be7e1db602994b1401fef5f64ba158bfe38"
  }
};
export function capBuildMatches(cluster, prog) {
  const expected = capBuilds[prog?.venue];
  return cluster === "mainnet-beta" && prog?.walletCaps === true && !!expected &&
    prog.size === expected.size && prog.build === expected.build;
}
export function capSourceFor(cluster, prog, facts) {
  return capBuildMatches(cluster, prog) && facts?.frozen === true && facts.match === true && !facts.problem
    ? CAP_SOURCE : null;
}
