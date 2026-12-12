import Bounty.LeanAmmV2.Program

open LeanSVM LeanSVM.CPI LeanAmmV2

namespace AmmChallenges.RefreshVesting

/-- Read a position field at a byte offset and use Nat for schedule arithmetic. -/
def field (s : SvmState) (q : Ptr) (off : UInt64) : Nat :=
  (s.readU64 (q + off)).toNat

/-- Exactly the address, schedule and accounting bounds required of the input. -/
def VestingBounds (s : SvmState) (q : Ptr) : Prop :=
  let u := field s q qUnlocked
  let v := field s q qVested
  let d := field s q qReleased
  let a := field s q qCliffAmt
  let p := field s q qPer
  let n := field s q qPeriods
  q.toNat + 320 < 2 ^ 64 ∧
  (n = 0 ∨ 0 < field s q qFreq) ∧
  v + d = a + p * n ∧
  a + p * n < 2 ^ 64 ∧
  u + v < 2 ^ 64

/-- Cumulative schedule from the initial state. When the period count is zero,
min gives zero periods even if the frequency is zero. -/
def scheduled (s : SvmState) (q : Ptr) (now : UInt64) : Nat :=
  let c := field s q qCliff
  let f := field s q qFreq
  let a := field s q qCliffAmt
  let p := field s q qPer
  let n := field s q qPeriods
  if now.toNat < c then 0 else a + p * min n ((now.toNat - c) / f)

/-- Only newly released liquidity moves out of vesting. A repeated or earlier
timestamp cannot decrease the cumulative release or touch the permanent lock. -/
def VestingOutcome (s s' : SvmState) (q : Ptr) (now : UInt64) : Prop :=
  let d := field s q qReleased
  let d' := field s' q qReleased
  d' = max d (scheduled s q now) ∧
  field s' q qVested + (d' - d) = field s q qVested ∧
  field s' q qUnlocked = field s q qUnlocked + (d' - d) ∧
  field s' q qPerm = field s q qPerm

/-- Prove success and the four post-state conditions for every bounded input. -/
def Goal : Prop :=
  ∀ (q : Ptr) (now : UInt64) (s : SvmState),
    VestingBounds s q →
      ∃ s', refreshVesting q now s = .ok () s' ∧ VestingOutcome s s' q now

end AmmChallenges.RefreshVesting
