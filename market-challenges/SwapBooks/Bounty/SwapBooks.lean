import Bounty.LeanAmmV2.Program

open LeanSVM LeanSVM.CPI LeanAmmV2

namespace AmmChallenges.SwapBooks

/-- Convert a pool word to Nat before adding fees or testing for overflow. -/
def field (s : SvmState) (d : Ptr) (off : UInt64) : Nat :=
  (s.readU64 (d + off)).toNat

/-- A pays the fees on an A-to-B input or a B-to-A output. -/
def feeIsA (aToB feeOnInput : Bool) : Bool :=
  aToB == feeOnInput

/-- Only a positive LP fee needs liquidity. Both new balances must fit in 64 bits. -/
def CanBook (s : SvmState) (d : Ptr) (inA : Bool) (lpFee protoFee : UInt64) : Prop :=
  let owed := if inA then pOwedA else pOwedB
  let proto := if inA then pProtoA else pProtoB
  (lpFee = 0 ∨ 0 < field s d pLiq) ∧
  field s d owed + lpFee.toNat < 2 ^ 64 ∧
  field s d proto + protoFee.toNat < 2 ^ 64

/-- The fee token receives both credits. The other token retains its two balances
and both words of its per-liquidity accumulator. -/
def FeeOutcome (s s' : SvmState) (d : Ptr) (inA : Bool) (lpFee protoFee : UInt64) : Prop :=
  let owed := if inA then pOwedA else pOwedB
  let proto := if inA then pProtoA else pProtoB
  let otherOwed := if inA then pOwedB else pOwedA
  let otherProto := if inA then pProtoB else pProtoA
  let otherAcc := if inA then pAccB else pAccA
  field s' d owed = field s d owed + lpFee.toNat ∧
  field s' d proto = field s d proto + protoFee.toNat ∧
  field s' d otherOwed = field s d otherOwed ∧
  field s' d otherProto = field s d otherProto ∧
  field s' d otherAcc = field s d otherAcc ∧
  field s' d (otherAcc + 8) = field s d (otherAcc + 8)

/-- Write the supplied reserves in token order and leave total liquidity unchanged. -/
def BooksOutcome (s s' : SvmState) (d : Ptr) (aToB feeOnInput : Bool)
    (newIn newOut lpFee protoFee : UInt64) : Prop :=
  s'.readU64 (d + pResA) = (if aToB then newIn else newOut) ∧
  s'.readU64 (d + pResB) = (if aToB then newOut else newIn) ∧
  field s' d pLiq = field s d pLiq ∧
  FeeOutcome s s' d (feeIsA aToB feeOnInput) lpFee protoFee

/-- Give exact success conditions and account for every successful result. -/
def Goal : Prop :=
  ∀ (d : Ptr) (aToB feeOnInput : Bool) (newIn newOut lpFee protoFee : UInt64) (s : SvmState),
    d.toNat + 1024 < 2 ^ 64 →
      ((∃ s', swapBooks d aToB feeOnInput newIn newOut lpFee protoFee s = .ok () s') ↔
        CanBook s d (feeIsA aToB feeOnInput) lpFee protoFee) ∧
      (∀ s', swapBooks d aToB feeOnInput newIn newOut lpFee protoFee s = .ok () s' →
        BooksOutcome s s' d aToB feeOnInput newIn newOut lpFee protoFee)

end AmmChallenges.SwapBooks
