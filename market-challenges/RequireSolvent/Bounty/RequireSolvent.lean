import Bounty.LeanAmmV2.Program

open LeanSVM LeanSVM.CPI LeanAmmV2

namespace AmmChallenges.RequireSolvent

/-- Unsigned value at a byte address. The additions of book values below use Nat. -/
def amount (s : SvmState) (addr : Ptr) : Nat :=
  (s.readU64 addr).toNat

/-- One supplied vault covers the reserve, unpaid LP fees and protocol fees.
The amount field is one UInt64, so a sum of at least 2^64 cannot be covered. -/
def Covered (s : SvmState) (d : Ptr) (v : AccountView)
    (reserve owed protocol : UInt64) : Prop :=
  amount s (v + 80) ≥ 165 ∧
  amount s (d + reserve) + amount s (d + owed) + amount s (d + protocol) ≤
    amount s (AccountView.dataPtr v + 64)

/-- Both directions, including short vaults and overflow in either checked addition. -/
def Goal : Prop :=
  ∀ (d : Ptr) (a b : AccountView) (s s' : SvmState),
    requireSolvent d a b s = .ok () s' ↔
      s' = s ∧
      Covered s d a pResA pOwedA pProtoA ∧
      Covered s d b pResB pOwedB pProtoB

end AmmChallenges.RequireSolvent
