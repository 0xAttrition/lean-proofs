import Bounty.LeanAmmV2.Program

open LeanSVM LeanSVM.CPI LeanAmmV2

namespace AmmChallenges.RequireHolder

/-- Compare all 32 bytes of two public keys as four little-endian words. -/
def KeyEq (s : SvmState) (a b : Ptr) : Prop :=
  s.readU64 a = s.readU64 b ∧
  s.readU64 (a + 8) = s.readU64 (b + 8) ∧
  s.readU64 (a + 16) = s.readU64 (b + 16) ∧
  s.readU64 (a + 24) = s.readU64 (b + 24)

/-- The owner field of the NFT account names the classic SPL Token program. -/
def TokenProgram (s : SvmState) (p : Ptr) : Prop :=
  s.readU64 p = TOKEN_PROG_W0 ∧
  s.readU64 (p + 8) = TOKEN_PROG_W1 ∧
  s.readU64 (p + 16) = TOKEN_PROG_W2 ∧
  s.readU64 (p + 24) = TOKEN_PROG_W3

/-- Exact serialized checks in the initial memory, independent of the monadic guards. -/
def HolderFields (s : SvmState) (owner pool pos nft : AccountView) (pid : Ptr) : Prop :=
  let q := AccountView.dataPtr pos
  let n := AccountView.dataPtr nft
  s.readU8 (owner + 1) ≠ 0 ∧
  s.readU8 (pos + 2) ≠ 0 ∧
  KeyEq s (AccountView.ownerPtr pos) pid ∧
  s.readU64 (pos + 80) = 320 ∧
  s.readU64 q = posMagic ∧
  KeyEq s (q + 8) (AccountView.keyPtr pool) ∧
  TokenProgram s (AccountView.ownerPtr nft) ∧
  s.readU64 (nft + 80) = 165 ∧
  KeyEq s n (q + 40) ∧
  KeyEq s (n + 32) (AccountView.keyPtr owner) ∧
  s.readU64 (n + 64) = 1

/-- Success with exactly the original state iff every serialized check holds. -/
def Goal : Prop :=
  ∀ (owner pool pos nft : AccountView) (pid : Ptr) (s s' : SvmState),
    requireHolder owner pool pos nft pid s = .ok () s' ↔
      s' = s ∧ HolderFields s owner pool pos nft pid

end AmmChallenges.RequireHolder
