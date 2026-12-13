// Independent of site configuration. Bind each published address and file to
// SCHEDULED.md and build/SCHEDULED-SHA256SUMS in the same release.
export const scheduledRevision = "6f8f0a182a1b03d8c583072de223c29ae28e1874";
const release = `https://github.com/Lean-Client/lean-launch/blob/${scheduledRevision}/`;
export const scheduledSource = {
  scheduled: true,
  revision: scheduledRevision,
  guide: release + "SCHEDULED.md",
  manifest: release + "build/SCHEDULED-SHA256SUMS",
  source: release + "LeanLaunch/Proofs/Scheduled.lean",
  statements: ["entrypoints_time", "at_close", "deposit_window", "full_waits"],
  status: "Lean checks that a successful Finalize at any of the six source entry points requires the chain clock to reach the recorded close. The shared deposit check limits first-come deposits to the remaining room and rejects them once full.",
  assumptions: "The timing result assumes a parsed Finalize instruction and the stated stack conditions. It uses the close recorded at instruction entry. Equality passes the time check. Other finalizer checks still apply.",
  limits: "These results do not prove preservation of the original announcement across account histories, compiled equivalence, successful external calls or timely settlement."
};
export const scheduledBuilds = [
  { venue:1, walletCaps:false, program:"AAkKydMUJ2yYQ2dp2Tog4rjFzFVUokvDeZCBgZC2XHBM",
    size:68184, build:"6a4b47d2820abeea3ad229e418f13f42ee68df11d352df5f53a3d73c788869a1", file:"build/lean_launch_amm_scheduled.so" },
  { venue:1, walletCaps:true, program:"H8dEFBTsKrrSBcxUwi41XUKaMnm4DYvmTsinxtRX6xZe",
    size:64920, build:"aad54598bc4e766a93839184bb20fd17e164a8265afa4aaf3075a9177886006f", file:"build/lean_launch_amm_scheduled_capped.so" },
  { venue:2, walletCaps:false, program:"Dux8qZcmKKnuwZ2Jkvo9Q11Qzm9HLVopgmUzUiqDGX87",
    size:73888, build:"0e456244dccd0d51b3e2b385d8ebb920374b8a0e597d46ec4db1678fed324869", file:"build/lean_launch_cpmm_scheduled.so" },
  { venue:2, walletCaps:true, program:"8KDmVqCoA5XdPvr47KvAuLNkKk5mBjAQ7PCrYRj5aas9",
    size:70608, build:"0fd66b9bcf3ed6696673fe08049dc58bee0ef71ab86020d2655fdf32acf98c72", file:"build/lean_launch_cpmm_scheduled_capped.so" },
  { venue:3, walletCaps:false, program:"72djvBXHUyKVocCWVBXY1FXheruWignF3tUD9NDVyWcV",
    size:70904, build:"d65ff14b37ccc002ac1ed3fb8e376147219cf84aaf64ea97c4b9cfcb15099886", file:"build/lean_launch_damm_scheduled.so" },
  { venue:3, walletCaps:true, program:"2VVacvTkd2up2KryCvdzcv4PVgnVgqnF3ZFvYukR94Y7",
    size:67640, build:"3da2c7c3598d4760effdd5653644944b4a3f4c7977033a0c2e9accf43d9696cd", file:"build/lean_launch_damm_scheduled_capped.so" }
];

// A release pin selects which bytes to compare. It is not a live chain check.
export function scheduledBuildFor(cluster, prog) {
  if (cluster !== "mainnet-beta" || prog?.scheduled !== true) return null;
  return scheduledBuilds.find(p => p.program === prog.program && p.venue === prog.venue &&
    p.walletCaps === (prog.walletCaps ?? false) && p.size === prog.size && p.build === prog.build) || null;
}
export function scheduledSourceFor(cluster, prog, facts) {
  return scheduledBuildFor(cluster, prog) && facts?.frozen === true && facts.match === true &&
    !facts.problem && !facts.authority ? scheduledSource : null;
}
