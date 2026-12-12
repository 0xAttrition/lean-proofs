import Lean.Util.CollectAxioms
import Market.InstantProofs

/-! Check every local theorem including private helpers and generated declarations.
Require the documented results to be theorems in the instant-market module. -/

open Lean Market.InstantProofs

run_cmd do
  let env ← getEnv
  let some idx := env.getModuleIdx? `Market.InstantProofs
    | throwError "Missing instant-market proof module"
  let expected := #[
    ``entrypoint_modes, ``instant_config_floor, ``postInstantSol_iff,
    ``postInstantSol_zero, ``postInstantSol_signed_iff, ``submitInstant_iff,
    ``delayed_submit_iff, ``stale_submit_rejected, ``submitInstant_record,
    ``consecutive_submit_indices, ``dispatch_instant_submit, ``dispatch_original_submit,
    ``awardInstant_iff,
    ``stale_expiry_rejected, ``checkDue_instant_iff, ``award_record,
    ``awardInstant_timeline, ``releaseSol_one_sol, ``awardInstant_release_one_sol,
    ``releaseSol_terminal, ``releaseSol_no_repeat, ``dispatch_instant_award,
    ``dispatch_instant_release, ``dispatch_instant_post]
  for name in expected do
    let some (.thmInfo _) := env.find? name
      | throwError "Missing theorem {name}"
    unless env.getModuleIdxFor? name == some idx do
      throwError "Unexpected module for {name}"
  let mut count := 0
  for c in env.header.moduleData[idx]!.constants do
    if c matches .axiomInfo _ then
      throwError "Unexpected axiom declaration {c.name}"
    if c.isTheorem then
      count := count + 1
      for ax in ← collectAxioms c.name do
        unless #[``propext, ``Classical.choice, ``Quot.sound].contains ax do
          throwError "Unexpected axiom {ax} in {c.name}"
  unless count ≥ expected.size do
    throwError "Incomplete instant-market theorem inventory"
  logInfo m!"Instant market passed. Checked {count} theorem declarations, including {expected.size} named results, with standard axioms only."
