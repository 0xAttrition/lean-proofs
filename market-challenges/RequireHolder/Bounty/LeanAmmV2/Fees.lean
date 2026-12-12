import LeanSVM

/-!
# Fees

Every rate is a number of parts in 10^9 (Meteora DAMM v2's unit: 10,000,000 = 1%).

* `protocolRate`: the Lean AMM's share of a swap's fee, carved out of it, as a function of the pool's fee rate in
  force alone (the owner's rule, 2026-12-11/12): half of it below 0.5%; 0.25% from 0.5% to 1%; above 1%, 0.25% plus a
  tenth of the fee above 1% (linear). The two lower rules meet at 0.5% (both 0.25%). The trader pays exactly the
  pool's fee; the protocol's share comes out of it and the LPs keep the rest.
* `baseFee`: the pool's LP fee before the dynamic part: flat, or decaying from a starting ("cliff") fee after the
  pool's activation point, linearly or exponentially, period by period (DAMM v2's fee time scheduler).
* `variableFee`: the dynamic (volatility) part, DAMM v2's formula with a bin step of one basis point.

`LeanAmmV2.Proofs.Fees` proves what each computes.
-/

open LeanSVM LeanSVM.Math

namespace LeanAmmV2.Fees

/-- Parts per 10^9. -/
abbrev den : UInt64 := 1000000000
/-- 0.25%: the protocol's share from a fee of 0.5% to 1%. -/
abbrev protoBase : UInt64 := 2500000
/-- 0.5%: below it the protocol takes half the fee. -/
abbrev protoHalf : UInt64 := 5000000
/-- 1%: the fee above which the protocol's share grows by a tenth of the excess. -/
abbrev protoKnee : UInt64 := 10000000
/-- The highest fee a swap pays: 89%. -/
abbrev maxLp : UInt64 := 890000000
/-- The lowest fee a pool may charge, at any point of its schedule: 0.05%. -/
abbrev minFee : UInt64 := 500000

/-- The protocol's share (a rate of 10^9, carved out of the fee) for a pool fee rate `fee`: half of it below 0.5%,
0.25% up to 1%, then 0.25% plus a tenth of the fee above 1%. -/
@[inline] def protocolRate (fee : UInt64) : UInt64 :=
  if fee < protoHalf then fee / 2
  else if fee <= protoKnee then protoBase
  else protoBase + (fee - protoKnee) / 10

/-- `x` raised to the `p`-th power where `x` is a fraction of 10^18 (`x ≤ 10^18`), by squaring; rounded down at
each step. -/
def powFrac (x p acc : UInt64) (fuel : UInt64) : SolanaM UInt64 := do
  if h : fuel = 0 then
    return acc
  else
    if p == 0 then return acc
    let acc' ← if p &&& 1 == 1 then mulDiv64 acc x 1000000000000000000 else pure acc
    let x' ← mulDiv64 x x 1000000000000000000
    powFrac x' (p >>> 1) acc' (fuel - 1)
termination_by fuel.toNat
decreasing_by
  have h1 : (1 : UInt64).toNat = 1 := rfl
  have hpos : 0 < fuel.toNat := by
    have hne : fuel.toNat ≠ 0 := fun hz => h (UInt64.toNat_inj.mp (by rw [hz]; rfl))
    omega
  change (fuel - 1).toNat < fuel.toNat
  rw [UInt64.toNat_sub_of_le, h1]
  · omega
  · exact UInt64.le_iff_toNat_le.mpr (by rw [h1]; omega)

/-- The LP fee's base part at point `now` (a slot or a second, as the pool counts): `cliff` before the schedule
starts and when there is none (`mode` 0, or a period of 0); otherwise, after `k = min(periods, (now − activation) /
freq)` whole periods since activation (all of them before activation, as DAMM v2), `cliff − k·reduction` (`mode` 1)
or `cliff·(1 − reduction/10000)^k` (`mode` 2). Pool creation checks `k·reduction ≤ cliff` for the linear mode. -/
@[noinline] def baseFee (mode : UInt8) (cliff periods freq reduction activation now : UInt64) : SolanaM UInt64 := do
  if mode == 0 || freq == 0 then return cliff
  let k := if now < activation then periods
    else (let q := (now - activation) / freq; if q < periods then q else periods)
  if mode == 1 then
    return cliff - k * reduction
  let f ← powFrac ((10000 - reduction) * 100000000000000) k 1000000000000000000 64
  mulDiv64 cliff f 1000000000000000000

/-- The dynamic part of the LP fee for a volatility accumulator `va` (at most 2^24 − 1) and a variable fee control
`vfc` (at most 2^24 − 1): ⌈(va · 1)^2 · vfc / 10^11⌉ (DAMM v2, its bin step of one basis point). -/
@[inline] def variableFee (va vfc : UInt64) : SolanaM UInt64 := mulDiv64Ceil (va * va) vfc 100000000000

/-- The fee rate a swap pays (the trader's whole fee, the protocol's share carved out of it): base plus dynamic
part, at most `maxLp`. -/
@[inline] def lpRate (base var : UInt64) : UInt64 :=
  let t := base + var
  if t > maxLp then maxLp else t

end LeanAmmV2.Fees
