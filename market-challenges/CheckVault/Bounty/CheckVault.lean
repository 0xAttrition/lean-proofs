import Bounty.LeanAmmV2.Program

open LeanSVM LeanSVM.CPI LeanAmmV2

namespace AmmChallenges.CheckVault

/-- Compare the four little-endian words of each public key in the initial state. -/
def KeyEq (s : SvmState) (a b : Ptr) : Prop :=
  s.readU64 a = s.readU64 b ∧
  s.readU64 (a + 8) = s.readU64 (b + 8) ∧
  s.readU64 (a + 16) = s.readU64 (b + 16) ∧
  s.readU64 (a + 24) = s.readU64 (b + 24)

/-- Header offsets are relative to each account view. Token fields start at byte 88. -/
def VaultFields (s : SvmState) (vault mint tokProg auth : AccountView) : Prop :=
  let d := vault + 88
  KeyEq s (vault + 40) (tokProg + 8) ∧
  s.readU64 (vault + 80) ≥ 165 ∧
  KeyEq s d (mint + 8) ∧
  KeyEq s (d + 32) (auth + 8) ∧
  s.readU64 (d + 64) = 0 ∧
  s.readU32 (d + 72) = 0 ∧
  s.readU8 (d + 108) ≠ 0 ∧
  s.readU32 (d + 129) = 0

/-- Success is equivalent to all eight field checks and an unchanged state. -/
def Goal : Prop :=
  ∀ (vault mint tokProg auth : AccountView) (s s' : SvmState),
    checkVault vault mint tokProg auth s = .ok () s' ↔
      s' = s ∧ VaultFields s vault mint tokProg auth

end AmmChallenges.CheckVault
