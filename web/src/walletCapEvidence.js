// A source release alone says nothing about a particular deployment.
export const CAP_SOURCE = {
  revision: "d52ce35330498e51a42bc67ca65b0df5a0a96a2b",
  guide: "https://github.com/Lean-Client/lean-launch/blob/9231d71042cae8c4586c273b9d31e4a84dc074d7/CAPPED.md#mainnet-programs",
  source: "https://github.com/Lean-Client/lean-launch/blob/d52ce35330498e51a42bc67ca65b0df5a0a96a2b/LeanLaunch/Proofs/Capped.lean",
  status: "Lean checks limit validation and storage, the seeded receipt, accepted deposits, running totals and transfer postconditions.",
  assumptions: "The receipt and transfer results rely on the stated account layout and runtime ownership rules. The limit counts gross deposits per wallet in one sale before refunds. A person can control several wallets.",
  limits: "This replay excludes full dispatch, settlement, compiler equivalence and external programs."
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
