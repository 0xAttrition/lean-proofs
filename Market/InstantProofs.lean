import Market.Proofs

/-!
Source properties of Market.entrypointInstant. These reason about the same handlers
as the instant build, with account views and the unsigned clock supplied by the caller.
They do not model the loader, address derivation, system calls, transaction inclusion,
checker policy, network fees, or compilation. In particular, eligibility at the award
time is a statement about checkDue. Actual payment requires a successful Release.
-/

open LeanSVM Kit LeanSVM.CPI Market Market.Proofs

namespace Market.InstantProofs

/-- Selection of the separate entry point preserves the two-day floor for config changes.
The original mainnet entry point selects the ordinary branch. -/
theorem entrypoint_modes (input : Ptr) :
    entrypointInstant input = runWithMode 172800 true input ∧
    entrypoint input = runWithMode 172800 false input := ⟨rfl, rfl⟩

/-- The instant mode cannot shorten the delay in the config terms themselves. -/
theorem instant_config_floor {d ix : Ptr} {s s' : SvmState}
    (h : storeTerms d ix floorMainnet s = .ok () s') :
    172800 ≤ s.readU64 (ix + 1) := (storeTerms_ok h).1

/-- The precise override after the common Post logic. Both selectors are read before
postCommon may invoke the System program. The non-signing path still requires
postCommon to succeed, including its canonical creation checks. -/
theorem postInstantSol_iff {sponsor bounty config sysProg base : AccountView}
    {pid ix : Ptr} {now : UInt64} {s t : SvmState} :
    postInstantSol sponsor bounty config sysProg base pid ix now s = .ok () t ↔
    ∃ u, postCommon sponsor bounty config sysProg base pid ix now s = .ok () u ∧
      t = if s.readU8 (bounty + 1) = 0 ∧ s.readU8 (ix + 1) = 0
          then u.writeU64 (bounty + 88 + bDelay) 0 else u := by
  unfold postInstantSol
  cases h : postCommon sponsor bounty config sysProg base pid ix now s with
  | err => simp [AccountView.isSigner, loadU8, bind_apply, pure_apply, rawLoadU8_apply, h]
  | ok v u =>
    cases v
    simp [AccountView.isSigner, ABI.accIsSignerOffset, loadU8, bind_apply, pure_apply,
      rawLoadU8_apply, h, storeU64, AccountView.dataPtr, ABI.accDataOffset]
    split <;> simp [pure_apply, rawStoreU64, eq_comm]

/-- Canonical SOL Post writes a zero delay. Signed SOL post is handled separately below. -/
theorem postInstantSol_zero {sponsor bounty config sysProg base : AccountView}
    {pid ix : Ptr} {now : UInt64} {s t : SvmState}
    (hsig : s.readU8 (bounty + 1) = 0) (hsol : s.readU8 (ix + 1) = 0)
    (h : postInstantSol sponsor bounty config sysProg base pid ix now s = .ok () t) :
    f64 t bounty bDelay = 0 := by
  obtain ⟨_, _, ht⟩ := postInstantSol_iff.mp h
  rw [ite_eq_left ⟨hsig, hsol⟩] at ht
  rw [ht]
  exact Kit.readU64_writeU64_same _ _ _

/-- Signed SOL bounties have exactly the common Post result, with no override. -/
theorem postInstantSol_signed_iff {sponsor bounty config sysProg base : AccountView}
    {pid ix : Ptr} {now : UInt64} {s t : SvmState} (hsig : s.readU8 (bounty + 1) ≠ 0) :
    postInstantSol sponsor bounty config sysProg base pid ix now s = .ok () t ↔
    postCommon sponsor bounty config sysProg base pid ix now s = .ok () t := by
  simp [postInstantSol_iff, hsig]

/-- The extra Submit fields commit the zero-delay SOL instruction to the precise
pre-increment index and the posted expiration, independently of any index logs. -/
def SubmitWire (s : SvmState) (bounty : AccountView) (ix : Ptr) (len : UInt64) : Prop :=
  if f64 s bounty bDelay = 0 then
    len = 45 ∧ f8 s bounty bKind = 0 ∧ s.readU32 (ix + 33) = f32 s bounty bSubs ∧
      s.readU64 (ix + 37) = f64 s bounty bExpiry
  else len = 33

private theorem submit_gate {prover bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState}
    (hb : checkBounty bounty pid s = .ok () s) :
    submitInstant prover bounty payee pid ix len now s = .ok () t ↔
    SubmitWire s bounty ix len ∧ submit prover bounty payee pid now s = .ok () t := by
  simp [submitInstant, SubmitWire, bind_apply, hb, loadU8, loadU32, loadU64, rawLoadU64_apply,
    AccountView.dataPtr, ABI.accDataOffset, f8, f32, f64]
  split
  · by_cases hl : len = 45
    · by_cases hk : s.readU8 (bounty + 88 + bKind) = 0
      · by_cases hi : s.readU32 (ix + 33) = s.readU32 (bounty + 88 + bSubs)
        · by_cases he : s.readU64 (ix + 37) = s.readU64 (bounty + 88 + bExpiry) <;>
            simp [bind_apply, require_apply, rawLoadU8_apply, rawLoadU32, rawLoadU64_apply, hl, hk, hi, he]
        · simp [bind_apply, require_apply, rawLoadU8_apply, rawLoadU32, hl, hk, hi]
      · simp [bind_apply, require_apply, rawLoadU8_apply, hl, hk]
    · simp [bind_apply, require_apply, hl]
  · by_cases hl : len = 33 <;> simp [bind_apply, require_apply, hl]

/-- The new wire guards are necessary and sufficient in addition to the original
Submit. This takes the runtime signer bit as given for both direct and CPI calls.
There is no extra requirement that the prover be the payee or a transaction signer. -/
theorem submitInstant_iff {prover bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} :
    submitInstant prover bounty payee pid ix len now s = .ok () t ↔
    SubmitWire s bounty ix len ∧ submit prover bounty payee pid now s = .ok () t := by
  constructor
  · intro h
    have hw := h
    unfold submitInstant at hw
    obtain ⟨u, r, hb, _⟩ := bind_ok hw
    cases u
    have hr := checkBounty_same _ _ _ _ _ hb
    subst r
    exact (submit_gate hb).mp h
  · intro h
    have hs := h.2
    unfold submit at hs
    obtain ⟨_, r, hsig, hs⟩ := bind_ok hs
    rw [(requireSigner_ok hsig).2] at hs
    obtain ⟨u, v, hb, _⟩ := bind_ok hs
    cases u
    have hv := checkBounty_same _ _ _ _ _ hb
    subst v
    exact (submit_gate hb).mpr h

theorem delayed_submit_iff {prover bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} (hd : f64 s bounty bDelay ≠ 0) :
    submitInstant prover bounty payee pid ix len now s = .ok () t ↔
    len = 33 ∧ submit prover bounty payee pid now s = .ok () t := by
  simp [submitInstant_iff, SubmitWire, hd]

/-- A stale index or stale expiration cannot produce a successful instant Submit. -/
theorem stale_submit_rejected {prover bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} (hz : f64 s bounty bDelay = 0)
    (hstale : s.readU32 (ix + 33) ≠ f32 s bounty bSubs ∨ s.readU64 (ix + 37) ≠ f64 s bounty bExpiry) :
    submitInstant prover bounty payee pid ix len now s ≠ .ok () t := by
  intro h
  have hw := (submitInstant_iff.mp h).1
  simp only [SubmitWire, hz, ↓reduceIte] at hw
  exact hstale.elim (fun hi => hi hw.2.2.1) (fun he => he hw.2.2.2)

/-- On success the guarded index was the next one and the counter increases by
one in natural numbers. The bounty stays open with its original expiration and
zero delay. No memory outside the four-byte counter changes. -/
theorem submitInstant_record {prover bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} (hb : BountyFits bounty)
    (hz : f64 s bounty bDelay = 0)
    (h : submitInstant prover bounty payee pid ix len now s = .ok () t) :
    len = 45 ∧ f8 s bounty bKind = 0 ∧ s.readU8 (prover + 1) ≠ 0 ∧ PayeeOk s payee bounty ∧
    f8 s bounty bState = stOpen ∧ f8 t bounty bState = stOpen ∧
    s.readU32 (ix + 33) = f32 s bounty bSubs ∧
    (f32 t bounty bSubs).toNat = (s.readU32 (ix + 33)).toNat + 1 ∧
    now < s.readU64 (ix + 37) ∧ s.readU64 (ix + 37) = f64 s bounty bExpiry ∧
    s.readU64 (ix + 37) = f64 t bounty bExpiry ∧ f64 t bounty bDelay = 0 ∧
    (∀ x, x < bounty + 88 + 12 ∨ bounty + 88 + 16 ≤ x → t.mem x = s.mem x) := by
  obtain ⟨hw, hs⟩ := submitInstant_iff.mp h
  simp only [SubmitWire, hz, ↓reduceIte] at hw
  obtain ⟨hl, hk, hi, he⟩ := hw
  obtain ⟨hsg, _, _, ho, ht, hp, hn, ho', hm⟩ := submit_ok hb hs
  refine ⟨hl, hk, hsg, hp, ho, ho', hi, ?_, ?_, he, ?_, ?_, hm⟩
  · rw [hi]
    exact hn
  · rw [he]
    exact ht
  · unfold f64
    rw [read64_frame hm (Or.inr (by place)) (by place)]
    exact he
  · unfold f64
    rw [read64_frame hm (Or.inr (by place)) (by place)]
    exact hz

/-- Two consecutive successful instructions on the same vault encode successive
indices with the same expiry, independent of the selected provers and payees. -/
theorem consecutive_submit_indices {p₁ p₂ bounty q₁ q₂ : AccountView}
    {pid ix₁ ix₂ : Ptr} {len₁ len₂ now₁ now₂ : UInt64} {s t u : SvmState}
    (hb : BountyFits bounty) (hz : f64 s bounty bDelay = 0)
    (h₁ : submitInstant p₁ bounty q₁ pid ix₁ len₁ now₁ s = .ok () t)
    (h₂ : submitInstant p₂ bounty q₂ pid ix₂ len₂ now₂ t = .ok () u) :
    (t.readU32 (ix₂ + 33)).toNat = (s.readU32 (ix₁ + 33)).toNat + 1 ∧
    t.readU64 (ix₂ + 37) = s.readU64 (ix₁ + 37) := by
  obtain ⟨_, _, _, _, _, _, _, hn, _, _, he, hz', _⟩ := submitInstant_record hb hz h₁
  have hw := (submitInstant_iff.mp h₂).1
  simp only [SubmitWire, hz', ↓reduceIte] at hw
  rw [hw.2.2.1, hw.2.2.2]
  exact ⟨hn, he.symm⟩

/-- The extra wire-format checks on Award. An instant award binds the expiration
stored on this bounty. A positive-delay award has the original length. -/
def AwardWire (s : SvmState) (bounty : AccountView) (ix : Ptr) (len : UInt64) : Prop :=
  if f64 s bounty bDelay = 0 then
    len = 77 ∧ f8 s bounty bKind = 0 ∧ s.readU64 (ix + 69) = f64 s bounty bExpiry
  else len = 69

private theorem award_gate {checker config bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState}
    (hb : checkBounty bounty pid s = .ok () s) :
    awardInstant checker config bounty payee pid ix len now s = .ok () t ↔
    AwardWire s bounty ix len ∧ award checker config bounty payee pid ix now s = .ok () t := by
  simp [awardInstant, AwardWire, bind_apply, hb, loadU8, loadU64, rawLoadU64_apply,
    AccountView.dataPtr, ABI.accDataOffset, f8, f64]
  split
  · by_cases hl : len = 77
    · by_cases hk : s.readU8 (bounty + 88 + bKind) = 0
      · by_cases he : s.readU64 (ix + 69) = s.readU64 (bounty + 88 + bExpiry) <;>
          simp [bind_apply, require_apply, rawLoadU8_apply, rawLoadU64_apply, hl, hk, he]
      · simp [bind_apply, require_apply, rawLoadU8_apply, hl, hk]
    · simp [bind_apply, require_apply, hl]
  · by_cases hl : len = 69 <;> simp [bind_apply, require_apply, hl]

/-- The instant handler accepts exactly the ordinary successful awards that also
satisfy AwardWire. No prior checkBounty or successful subcall is assumed. -/
theorem awardInstant_iff {checker config bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} :
    awardInstant checker config bounty payee pid ix len now s = .ok () t ↔
    AwardWire s bounty ix len ∧ award checker config bounty payee pid ix now s = .ok () t := by
  constructor
  · intro h
    have hw := h
    unfold awardInstant at hw
    obtain ⟨u, r, hb, _⟩ := bind_ok hw
    cases u
    have hr := checkBounty_same _ _ _ _ _ hb
    subst r
    exact (award_gate hb).mp h
  · intro h
    have ha := h.2
    unfold award at ha
    obtain ⟨_, r, hc, ha⟩ := bind_ok ha
    have hr := checkConfig_same _ _ _ _ _ hc
    subst r
    obtain ⟨u, v, hb, _⟩ := bind_ok ha
    cases u
    have hv := checkBounty_same _ _ _ _ _ hb
    subst v
    exact (award_gate hb).mpr h

/-- A stale expected expiry cannot authorize an instant award. -/
theorem stale_expiry_rejected {checker config bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState}
    (hz : f64 s bounty bDelay = 0) (he : s.readU64 (ix + 69) ≠ f64 s bounty bExpiry) :
    awardInstant checker config bounty payee pid ix len now s ≠ .ok () t := by
  intro h
  have hw := (awardInstant_iff.mp h).1
  simp [AwardWire, hz, he] at hw

private theorem checkBounty_of_fields {b : AccountView} {pid : Ptr} {s : SvmState}
    (hw : s.readU8 (b + 2) ≠ 0) (ho : key s (b + 40) = key s pid)
    (hl : s.readU64 (b + 80) = 464) (hm : s.readU64 (b + 88) = bountyMagic) :
    checkBounty b pid s = .ok () s := by
  simp [checkBounty, requireWritable, requireOwner, AccountView.isWritable, AccountView.ownerPtr,
    AccountView.dataLen, AccountView.readDataU64,
    ABI.accIsWritableOffset, ABI.accOwnerOffset, ABI.accDataLenOffset, ABI.accDataOffset,
    bind_apply, rawLoadU8_apply, rawLoadU64_apply, pubkeyEq_eq, pure_apply, require_apply,
    hw, ho, hl, hm, bountySize]

/-- For a valid, writable SOL bounty already marked awarded with zero delay, the actual
eligibility check succeeds exactly from the stored award time onward. -/
theorem checkDue_instant_iff {b : AccountView} {pid : Ptr} {now : UInt64} {s : SvmState}
    (hb : checkBounty b pid s = .ok () s) (ha : f8 s b bState = stAwarded)
    (hk : f8 s b bKind = 0) (hz : f64 s b bDelay = 0) :
    checkDue b pid now 0 s = .ok () s ↔ f64 s b bAwardTime ≤ now := by
  unfold f8 at ha hk
  unfold f64 at hz ⊢
  have hu := (s.readU64 (b + 88 + bAwardTime)).toNat_lt
  simp [checkDue, bind_apply, hb, loadU8, loadU64, rawLoadU8_apply, rawLoadU64_apply,
    AccountView.dataPtr, ABI.accDataOffset, require_apply, checkedAdd64_eq, ha, hk, hz, hu]

set_option maxHeartbeats 800000 in
/-- Award writes the status byte and the 108-byte block from winner through index.
This tight frame keeps the original kind, delay, expiry, fee vault, base, receipts and
lamports available to Release. It also ties the actual stored timestamp to the clock. -/
theorem award_record {checker config bounty payee : AccountView}
    {pid ix : Ptr} {now : UInt64} {s t : SvmState} (hb : BountyFits bounty)
    (h : award checker config bounty payee pid ix now s = .ok () t) :
    checkBounty bounty pid s = .ok () s ∧ f8 t bounty bState = stAwarded ∧
    f64 t bounty bAwardTime = now ∧ f32 t bounty bAwardIndex = s.readU32 (ix + 1) ∧
    ∀ x, x < bounty + 88 + 8 ∨ bounty + 88 + 9 ≤ x →
      x < bounty + 88 + 336 ∨ bounty + 88 + 444 ≤ x → t.mem x = s.mem x := by
  unfold award storeU8 storeU64 storeU32 loadU8 loadU64 loadU32 AccountView.dataPtr at h
  obtain ⟨_, _, hc, h⟩ := bind_ok h
  rw [checkConfig_same _ _ _ _ _ hc] at h
  obtain ⟨v, r, hb0, h⟩ := bind_ok h
  cases v
  have er := checkBounty_same _ _ _ _ _ hb0
  subst r
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(requireKey_ok h1).2] at h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(requireSigner_ok h1).2] at h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [checkerAt_same _ _ _ _ _ h1] at h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(requireKey_ok h1).2] at h
  have h := load8_ok h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(require_ok h1).2] at h
  have h := load32_ok h
  have h := load32_ok h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(require_ok h1).2] at h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(checkedAdd64_ok h1).2.2] at h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [(require_ok h1).2] at h
  obtain ⟨_, _, h1, h⟩ := bind_ok h
  rw [checkPayee_same _ _ _ _ _ h1] at h
  obtain ⟨_, _, hst, h⟩ := bind_ok h
  rw [store8_ok hst] at h
  have hm := (WritesIn.run (lo := bounty + 88 + 336) (hi := bounty + 88 + 444) h (by writes)).1
  obtain ⟨_, _, _, h⟩ := bind_ok h
  obtain ⟨_, _, _, h⟩ := bind_ok h
  obtain ⟨_, _, _, h⟩ := bind_ok h
  obtain ⟨_, _, htime, hindex⟩ := bind_ok h
  refine ⟨hb0, ?_, ?_, ?_, fun x h1 h2 => ?_⟩
  · show t.mem (bounty + 88 + 8) = _
    rw [hm _ (Or.inl (by place))]
    exact mem_writeU8_same _ _ _
  · rw [store32_ok hindex, store64_ok htime]
    unfold f64
    rw [Kit.readU64_writeU32_outside _ _ _ _ (by place) (by place) (by place)]
    exact Kit.readU64_writeU64_same _ _ _
  · rw [store32_ok hindex]
    exact readU32_writeU32_same _ _ _
  · rw [hm x h2]
    exact mem_writeU8_ne _ _ _ _ (by intro e; subst x; rcases h1 with h1 | h1 <;> revert h1 <;> place)

/-- The program ID is a complete key outside the bounty data region. -/
def ProgramApart (pid : Ptr) (b : AccountView) : Prop :=
  (pid.toNat + 32 ≤ (b + 88).toNat ∨ (b + 88 + 464).toNat ≤ pid.toNat) ∧
  pid.toNat + 32 < 2 ^ 64

set_option maxHeartbeats 800000 in
/-- Successful zero-delay Award implies actual Release eligibility at precisely the
award timestamp and later. No successful veto on that state can occur then or later.
The post-state header checks are derived from Award. Only non-wrapping bounty data
and a disjoint program ID are assumed about the layout. -/
theorem awardInstant_timeline {checker config bounty payee : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t : SvmState} (hb : BountyFits bounty)
    (hp : ProgramApart pid bounty) (hz : f64 s bounty bDelay = 0)
    (h : awardInstant checker config bounty payee pid ix len now s = .ok () t) :
    len = 77 ∧ s.readU64 (ix + 69) = f64 t bounty bExpiry ∧
    f8 t bounty bState = stAwarded ∧ f8 t bounty bKind = 0 ∧
    f64 t bounty bAwardTime = now ∧ f64 t bounty bDelay = 0 ∧
    (∀ τ, checkDue bounty pid τ 0 t = .ok () t ↔ now ≤ τ) ∧
    ∀ admin cfg τ u, now ≤ τ → veto admin cfg bounty pid τ t ≠ .ok () u := by
  obtain ⟨hw, ha⟩ := awardInstant_iff.mp h
  simp only [AwardWire, hz, ↓reduceIte] at hw
  obtain ⟨hl, hk, he⟩ := hw
  obtain ⟨hc, hs, ht, _, hm⟩ := award_record hb ha
  obtain ⟨hw, ho, hn, hmagic, _⟩ := checkBounty_ok hc
  have hprog := (award_writes (checker := checker) (config := config) (payee := payee)
    (progId := pid) (ixPtr := ix) (now := now) hb).run ha
  have hb' : checkBounty bounty pid t = .ok () t := by
    apply checkBounty_of_fields
    · show t.mem (bounty + 2) ≠ 0
      rw [hm _ (Or.inl (by place)) (Or.inl (by place))]
      exact hw
    · rw [key_frame2 hm (Or.inl (by place)) (Or.inl (by place)) (by place),
        key_frame hprog.1 hp.1 hp.2]
      exact ho
    · rw [read64_frame2 hm (Or.inl (by place)) (Or.inl (by place)) (by place)]
      exact hn
    · rw [read64_frame2 hm (Or.inl (by place)) (Or.inl (by place)) (by place)]
      exact hmagic
  have hk' : f8 t bounty bKind = 0 := by
    show t.mem (bounty + 88 + bKind) = 0
    rw [hm _ (Or.inr (by place)) (Or.inl (by place))]
    exact hk
  have hz' : f64 t bounty bDelay = 0 := by
    unfold f64
    rw [read64_frame2 hm (Or.inr (by place)) (Or.inl (by place)) (by place)]
    exact hz
  refine ⟨hl, ?_, hs, hk', ht, hz', fun τ => ?_, ?_⟩
  · unfold f64
    rw [read64_frame2 hm (Or.inr (by place)) (Or.inl (by place)) (by place)]
    exact he
  · rw [checkDue_instant_iff hb' hs hk' hz', ht]
  · intro admin cfg τ u hτ hv
    obtain ⟨_, _, _, _, _, _, hlt, _, _⟩ := veto_ok hb hv
    change τ.toNat < (f64 t bounty bAwardTime).toNat + (f64 t bounty bDelay).toNat at hlt
    rw [ht, hz'] at hlt
    simp only [UInt64.reduceToNat, Nat.add_zero] at hlt
    exact Nat.not_lt_of_ge (UInt64.le_iff_toNat_le.mp hτ) hlt

/-- Net movements for precisely 1 SOL above the recorded base. The base has its own
destination, depending on outstanding receipts. This concerns the four program balances
and excludes unrelated transaction fees. All amounts are in lamports. -/
def OneSolPaid (s t : SvmState) (bounty winner feeVault sponsor : AccountView) : Prop :=
  (bal t winner).toNat = (bal s winner).toNat + 950000000 ∧
  (bal t feeVault).toNat = (bal s feeVault).toNat + 50000000 ∧
  (f64 s bounty bReceipts = 0 → (bal t bounty).toNat = 0 ∧
    (bal t sponsor).toNat = (bal s sponsor).toNat + (f64 s bounty bBase).toNat) ∧
  (f64 s bounty bReceipts ≠ 0 → (bal t bounty).toNat = (f64 s bounty bBase).toNat ∧
    bal t sponsor = bal s sponsor ∧ f8 t bounty bState = stPaid ∧
    f64 t bounty bContributed = 0 ∧ f64 t bounty bReceipts = f64 s bounty bReceipts) ∧
  (bal t bounty).toNat + (bal t winner).toNat + (bal t feeVault).toNat + (bal t sponsor).toNat =
    (bal s bounty).toNat + (bal s winner).toNat + (bal s feeVault).toNat + (bal s sponsor).toNat

/-- Specialize the actual SOL Release balance theorem to 1 SOL gross. -/
theorem releaseSol_one_sol {bounty winner feeVault sponsor : AccountView}
    {pid : Ptr} {now : UInt64} {s t : SvmState} (hl : ReleaseLayout bounty winner feeVault sponsor)
    (hg : (bal s bounty).toNat - (f64 s bounty bBase).toNat = 1000000000)
    (h : releaseSol bounty winner feeVault sponsor pid now s = .ok () t) :
    OneSolPaid s t bounty winner feeVault sponsor := by
  obtain ⟨_, _, _, _, _, _, _, _, hw, hf, he, hr, hc, _⟩ := releaseSol_ok hl h
  unfold bBase at hg
  rw [hg] at hw hf
  exact ⟨hw, hf, he, hr, hc⟩

set_option maxHeartbeats 800000 in
/-- Compose a successful instant Award and successful same-clock SOL Release on a
common account layout. From the pre-award state, the signed checker is the active
checker, recipients match the payee, vault and sponsor, and precisely 1 SOL of gross
funds gives the stated net split. The two calls share the intermediate state here.
This does not establish that a runtime serializes two instructions identically. -/
theorem awardInstant_release_one_sol {checker config bounty payee winner feeVault sponsor : AccountView}
    {pid ix : Ptr} {len now : UInt64} {s t u : SvmState} (hp : KeyApart payee bounty)
    (hl : ReleaseLayout bounty winner feeVault sponsor)
    (hz : f64 s bounty bDelay = 0)
    (hg : (bal s bounty).toNat - (f64 s bounty bBase).toNat = 1000000000)
    (ha : awardInstant checker config bounty payee pid ix len now s = .ok () t)
    (hr : releaseSol bounty winner feeVault sponsor pid now t = .ok () u) :
    len = 77 ∧ s.readU64 (ix + 69) = f64 s bounty bExpiry ∧
    s.readU8 (checker + 1) ≠ 0 ∧ akey s checker = checkerKey s config now ∧
    akey t winner = akey s payee ∧ akey t feeVault = fkey s bounty bFeeVault ∧
    akey t sponsor = fkey s bounty bSponsor ∧ OneSolPaid s u bounty winner feeVault sponsor := by
  obtain ⟨hw, ha⟩ := awardInstant_iff.mp ha
  simp only [AwardWire, hz, ↓reduceIte] at hw
  have hl' := hl
  obtain ⟨hb, _, _, _, _, _, _, ow, ofv, os⟩ := hl
  obtain ⟨_, _, _, hsig, hck, _, _, _, _, _, hpay, hdata⟩ := award_ok hb hp ha
  obtain ⟨_, _, _, _, hm⟩ := award_record hb ha
  have hb0 := bal_self_frame hdata hb
  have hbase : f64 t bounty bBase = f64 s bounty bBase :=
    read64_frame2 hm (Or.inr (by place)) (Or.inl (by place)) (by place)
  have hrc : f64 t bounty bReceipts = f64 s bounty bReceipts :=
    read64_frame2 hm (Or.inr (by place)) (Or.inr (by place)) (by place)
  have hg' : (bal t bounty).toNat - (f64 t bounty bBase).toNat = 1000000000 := by
    rw [hb0, hbase, hg]
  obtain ⟨_, _, _, _, kw, kf, ks, _⟩ := releaseSol_ok hl' hr
  refine ⟨hw.1, hw.2.2, hsig, hck, kw.trans hpay, kf.trans ?_, ks.trans ?_, ?_⟩
  · exact key_frame2 hm (Or.inr (by place)) (Or.inl (by place)) (by place)
  · exact key_frame2 hm (Or.inr (by place)) (Or.inl (by place)) (by place)
  · have hpaid := releaseSol_one_sol hl' hg' hr
    unfold OneSolPaid at hpaid
    rw [hb0, hbase, hrc, bal_data_frame hdata ow hb, bal_data_frame hdata ofv hb,
      bal_data_frame hdata os hb] at hpaid
    exact hpaid

private theorem cleared_first (d : UInt64) (s : SvmState) (n : Nat)
    (hd : d.toNat + 8 * (n + 1) < 2 ^ 64) : (Spec.zw s d 0 (n + 1)).readU64 d = 0 := by
  simp only [Spec.zw]
  refine Eq.trans ?_ (readU64_writeU64_zero s d 0)
  apply readU64_congr
  intro k hk
  have hk' : k.toNat < 8 := UInt64.lt_iff_toNat_lt.mp hk
  refine zw_mem _ _ _ _ _ ?_ (Or.inl ?_) <;> place

private theorem cleared_magic {b : AccountView} {s t : SvmState} (hb : BountyFits b)
    (h : zeroWords (b + 88) 0 58 s = .ok () t) : t.readU64 (b + 88) = 0 := by
  rw [Spec.zeroWords_apply] at h
  cases h
  exact cleared_first (b + 88) s 57 (by place)

/-- The last operations in both branches of SOL Release disable eligibility. With
no outstanding receipts it clears the account magic, otherwise it records PAID. -/
theorem releaseSol_terminal {bounty winner feeVault sponsor : AccountView}
    {pid : Ptr} {now : UInt64} {s t : SvmState} (hb : BountyFits bounty)
    (h : releaseSol bounty winner feeVault sponsor pid now s = .ok () t) :
    t.readU64 (bounty + 88) = 0 ∨ f8 t bounty bState = stPaid := by
  unfold releaseSol storeU8 storeU64 AccountView.dataPtr at h
  -- Due and the three keys, then base, balance and checked subtraction.
  iterate 7 obtain ⟨_, _, _, h⟩ := bind_ok h
  -- The winner and fee transfers, then the receipt count.
  iterate 3 obtain ⟨_, _, _, h⟩ := bind_ok h
  split at h
  · obtain ⟨_, _, _, h⟩ := bind_ok h
    exact Or.inl (cleared_magic hb h)
  · obtain ⟨_, _, hs, h⟩ := bind_ok h
    right
    rw [store64_ok h, store8_ok hs]
    exact (mem_writeU64_outside _ (bounty + 88 + bContributed) (bounty + 88 + bState) 0
      (by place) (by place)).trans (mem_writeU8_same _ _ _)

/-- No subsequent SOL Release can succeed on the unchanged post-state. This does
not preclude funding and posting a distinct future bounty at the same address. -/
theorem releaseSol_no_repeat {bounty winner feeVault sponsor : AccountView}
    {pid : Ptr} {now : UInt64} {s t : SvmState} (hb : BountyFits bounty)
    (h : releaseSol bounty winner feeVault sponsor pid now s = .ok () t) :
    ∀ w f r τ u, releaseSol bounty w f r pid τ t ≠ .ok () u := by
  intro w f r τ u h2
  unfold releaseSol at h2
  obtain ⟨_, _, hd, _⟩ := bind_ok h2
  obtain ⟨_, hm, hs, _⟩ := checkDue_ok hd
  rcases releaseSol_terminal hb h with hz | hp
  · exact (by decide : (0 : UInt64) ≠ bountyMagic) (hz.symm.trans hm)
  · exact (by decide : stPaid ≠ stAwarded) (hp.symm.trans hs)

/-! ## Instant dispatch

The hypotheses below supply the result of parsing, fetching the clock and walking
distinct account views. The returned SvmStep matches the selected handler on both
success and error. Release is a separate instruction. -/

theorem dispatch_instant_submit {input pid cursor : Ptr} {ix : LeanSVM.ByteSlice}
    {prover bounty payee : AccountView} {now : UInt64} {s p t : SvmState}
    (hp : Input.parseIxOnly input s = .ok (3, prover, ix, pid) p)
    (hl : ix.len ≠ 0) (hop : p.readU8 ix.ptr = 3) (ht : clockNow p = .ok now t)
    (hc : AccountView.requireNonDup prover Err.invalidAccountData t = .ok () t)
    (h1 : nextDistinct prover t = .ok bounty t) (h2 : AccountView.nextCursor bounty t = .ok cursor t)
    (h3 : AccountView.resolveDup cursor 0 prover Err.invalidAccountData t = .ok payee t) :
    entrypointInstant input s = submitInstant prover bounty payee pid ix.ptr ix.len now t := by
  simp [entrypointInstant, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
    hp, hl, hop, ht, hc, h1, h2, h3]

/-- Both original builds still require exactly 33 bytes, for any floor. -/
theorem dispatch_original_submit {input pid cursor : Ptr} {ix : LeanSVM.ByteSlice}
    {prover bounty payee : AccountView} {floor now : UInt64} {s p t : SvmState}
    (hp : Input.parseIxOnly input s = .ok (3, prover, ix, pid) p)
    (hl : ix.len ≠ 0) (hop : p.readU8 ix.ptr = 3) (ht : clockNow p = .ok now t)
    (hc : AccountView.requireNonDup prover Err.invalidAccountData t = .ok () t)
    (h1 : nextDistinct prover t = .ok bounty t) (h2 : AccountView.nextCursor bounty t = .ok cursor t)
    (h3 : AccountView.resolveDup cursor 0 prover Err.invalidAccountData t = .ok payee t) :
    run floor input s = if ix.len = 33 then submit prover bounty payee pid now t
                        else .err Err.invalidInstructionData t := by
  by_cases hw : ix.len = 33
  · simp [run, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
      hp, hw, hop, ht, hc, h1, h2, h3]
  · simp [run, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
      hp, hw, hl, hop, ht, hc]

theorem dispatch_instant_award {input pid : Ptr} {ix : LeanSVM.ByteSlice}
    {checker config bounty payee : AccountView} {now : UInt64} {s p t : SvmState}
    (hp : Input.parseIxOnly input s = .ok (4, checker, ix, pid) p)
    (hl : ix.len ≠ 0) (hop : p.readU8 ix.ptr = 4) (ht : clockNow p = .ok now t)
    (hc : AccountView.requireNonDup checker Err.invalidAccountData t = .ok () t)
    (h1 : nextDistinct checker t = .ok config t) (h2 : nextDistinct config t = .ok bounty t)
    (h3 : AccountView.nextCursor bounty t = .ok payee t)
    (hn : AccountView.requireNonDup payee E.badPayee t = .ok () t) :
    entrypointInstant input s = awardInstant checker config bounty payee pid ix.ptr ix.len now t := by
  simp [entrypointInstant, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
    hp, hl, hop, ht, hc, h1, h2, h3, hn]

theorem dispatch_instant_release {input pid : Ptr} {ix : LeanSVM.ByteSlice}
    {bounty winner feeVault sponsor : AccountView} {now : UInt64} {s p t : SvmState}
    (hp : Input.parseIxOnly input s = .ok (4, bounty, ix, pid) p)
    (hl : ix.len = 1) (hop : p.readU8 ix.ptr = 6) (ht : clockNow p = .ok now t)
    (hb : AccountView.requireNonDup bounty Err.invalidAccountData t = .ok () t)
    (h1 : nextDistinct bounty t = .ok winner t) (h2 : nextDistinct winner t = .ok feeVault t)
    (h3 : nextDistinct feeVault t = .ok sponsor t) :
    entrypointInstant input s = releaseSol bounty winner feeVault sponsor pid now t := by
  simp [entrypointInstant, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
    hp, hl, hop, ht, hb, h1, h2, h3]

theorem dispatch_instant_post {input pid : Ptr} {ix : LeanSVM.ByteSlice}
    {sponsor bounty config sysProg base : AccountView} {now : UInt64} {s p t : SvmState}
    (hp : Input.parseIxOnly input s = .ok (5, sponsor, ix, pid) p)
    (hl : ix.len = 139) (hop : p.readU8 ix.ptr = 2) (ht : clockNow p = .ok now t)
    (hs : AccountView.requireNonDup sponsor Err.invalidAccountData t = .ok () t) (hk : t.readU8 (ix.ptr + 1) = 0)
    (h1 : nextDistinct sponsor t = .ok bounty t) (h2 : nextDistinct bounty t = .ok config t)
    (h3 : nextDistinct config t = .ok sysProg t) (h4 : nextDistinct sysProg t = .ok base t) :
    entrypointInstant input s = postInstantSol sponsor bounty config sysProg base pid ix.ptr now t := by
  simp [entrypointInstant, runWithMode, bind_apply, require_apply, loadU8, rawLoadU8_apply,
    hp, hl, hop, ht, hs, hk, h1, h2, h3, h4]

end Market.InstantProofs
