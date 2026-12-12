import LeanSVM

/-!
# 128-bit numbers in two 64-bit words

The fee accumulators of a pool are fees per unit of liquidity, scaled by 2^64, kept as 128-bit numbers that may
wrap (only differences between two of them are ever used, as Uniswap and Meteora do). lean-svm has 64-bit words
only, so these helpers work on pairs `(hi, lo)`. `LeanAmmV2.Proofs.Wide` proves each one against `Nat`.

`mul128` is lean-svm's own split of a 64×64 product into 32-bit halves (`LeanSVM.Math.mulDiv128Slow`, Apache-2.0),
here returning both words; `divLoop` is its binary long division (both with `+` where lean-svm has `|||` on bits
that do not overlap, so that their proofs need no SAT solver). `mulDiv` and `mulDivCeil` are the multiply-and-divide
the program's proven arithmetic uses: pure, no memory, refused when the result does not fit.
-/

namespace LeanAmmV2.Wide

/-- The full product `a·b` as `(hi, lo)`: `hi·2^64 + lo = a·b`. -/
@[inline] def mul128 (a b : UInt64) : UInt64 × UInt64 :=
  let mask32 : UInt64 := 0xFFFFFFFF
  let aLo := a &&& mask32
  let aHi := a >>> 32
  let bLo := b &&& mask32
  let bHi := b >>> 32
  let p0 := aLo * bLo
  let p1 := aLo * bHi
  let p2 := aHi * bLo
  let p3 := aHi * bHi
  let mid := (p0 >>> 32) + (p1 &&& mask32) + (p2 &&& mask32)
  let lo := (p0 &&& mask32) + (mid <<< 32)
  let hi := p3 + (p1 >>> 32) + (p2 >>> 32) + (mid >>> 32)
  (hi, lo)

/-- `⌊a·b / 2^64⌋`. -/
@[noinline] def mulHi (a b : UInt64) : UInt64 := (mul128 a b).1

/-- Binary long division of `rem·2^64 + lo` by `d` (with `rem < d`), `steps` bits at a time into `q`. -/
@[noinline] def divLoop (rem lo q d : UInt64) (steps : UInt64) : UInt64 :=
  if h : steps = 0 then
    q
  else
    let topBit := lo >>> 63
    let remCarry := rem >>> 63
    let rem1 := (rem <<< 1) + topBit
    let lo1 := lo <<< 1
    let q1 := q <<< 1
    if remCarry != 0 || rem1 >= d then
      divLoop (rem1 - d) lo1 (q1 + 1) d (steps - 1)
    else
      divLoop rem1 lo1 q1 d (steps - 1)
termination_by steps.toNat
decreasing_by
  all_goals
    have h1 : (1 : UInt64).toNat = 1 := rfl
    have hpos : 0 < steps.toNat := by
      have hne : steps.toNat ≠ 0 := fun hz => h (UInt64.toNat_inj.mp (by rw [hz]; rfl))
      omega
    change (steps - 1).toNat < steps.toNat
    rw [UInt64.toNat_sub_of_le, h1]
    · omega
    · exact UInt64.le_iff_toNat_le.mpr (by rw [h1]; omega)

/-- `⌊x·2^64 / d⌋` as `(hi, lo)`, for `d > 0`: what a fee `x` adds to a per-liquidity accumulator over `d` of
liquidity. -/
@[noinline] def shlDiv (x d : UInt64) : UInt64 × UInt64 :=
  (x / d, divLoop (x % d) 0 0 d 64)

/-- `(ahi, alo) + (bhi, blo)` modulo 2^128. -/
@[inline] def add128 (ahi alo bhi blo : UInt64) : UInt64 × UInt64 :=
  let lo := alo + blo
  let c : UInt64 := if lo < alo then 1 else 0
  (ahi + bhi + c, lo)

/-- `(ahi, alo) − (bhi, blo)` modulo 2^128. -/
@[inline] def sub128 (ahi alo bhi blo : UInt64) : UInt64 × UInt64 :=
  let lo := alo - blo
  let c : UInt64 := if alo < blo then 1 else 0
  (ahi - bhi - c, lo)

/-- `⌊a·b/d⌋` and whether it is defined and fits in 64 bits (`d > 0`, `⌊a·b/d⌋ < 2^64`). -/
@[noinline] def mulDivW (a b d : UInt64) : UInt64 × Bool :=
  let (hi, lo) := mul128 a b
  if d == 0 || hi >= d then (0, false)
  else if hi == 0 then (lo / d, true)
  else (divLoop hi lo 0 d 64, true)

/-- `⌈a·b/d⌉` and whether it is defined and fits. -/
@[noinline] def mulDivCeilW (a b d : UInt64) : UInt64 × Bool :=
  let (q, ok) := mulDivW a b d
  let (ph, pl) := mul128 q d
  let (hi, lo) := mul128 a b
  if !ok then (0, false)
  else if ph == hi && pl == lo then (q, true)
  else if q == 0xFFFFFFFFFFFFFFFF then (0, false)
  else (q + 1, true)

end LeanAmmV2.Wide

namespace LeanAmmV2
open LeanSVM

/-- `⌊a·b/d⌋`, failing when undefined or too large. -/
@[noinline] def mulDiv (a b d : UInt64) : SolanaM UInt64 := do
  let (q, ok) := Wide.mulDivW a b d
  SolanaM.require ok Err.arithmeticOverflow
  return q

/-- `⌈a·b/d⌉`, failing when undefined or too large. -/
@[noinline] def mulDivCeil (a b d : UInt64) : SolanaM UInt64 := do
  let (q, ok) := Wide.mulDivCeilW a b d
  SolanaM.require ok Err.arithmeticOverflow
  return q

end LeanAmmV2
