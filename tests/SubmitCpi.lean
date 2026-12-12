import Kit

/-! LiteSVM-only fixture. The outer instruction is a one-byte PDA bump followed
by one 45-byte Submit. This program can invoke only the synthetic test market.
Its prover is derived from the bump alone and does not sign the transaction. -/

open LeanSVM Kit LeanSVM.CPI

namespace SubmitCpi

@[inline] def next (a : AccountView) : SolanaM AccountView := do
  let b ← AccountView.nextCursor a
  AccountView.requireNonDup b
  return b

def entrypoint (input : Ptr) : SolanaM Unit := do
  let (n, prover, ix, _) ← Input.parseIxOnly input
  SolanaM.require (n == 4) Err.notEnoughAccountKeys
  SolanaM.require (ix.len == 46) Err.invalidInstructionData
  SolanaM.require ((← loadU8 ix.ptr 1) == 3) Err.invalidInstructionData
  AccountView.requireNonDup prover
  SolanaM.require (!(← AccountView.isSigner prover)) Err.invalidAccountData
  let bounty ← next prover
  let payee ← next bounty
  let market ← next payee
  let word : UInt64 := 0x7171717171717171
  SolanaM.require ((← loadU64 market.keyPtr 0) == word && (← loadU64 market.keyPtr 8) == word &&
    (← loadU64 market.keyPtr 16) == word && (← loadU64 market.keyPtr 24) == word) Err.incorrectProgramId
  requireOwner bounty market.keyPtr

  -- Instruction (40), three metas (48), three account infos (168),
  -- a single seed slice (16) and a single signer (16).
  let buf ← stackAlloc 288
  let metas := buf + 40
  let infos := buf + 88
  let seed := buf + 256
  let signer := buf + 272
  writeMeta metas prover 0 1
  writeMeta (metas + 16) bounty 1 0
  writeMeta (metas + 32) payee 1 0
  writeAccountInfo infos prover
  writeAccountInfo (infos + 56) bounty
  writeAccountInfo (infos + 112) payee
  writeInstruction buf market.keyPtr metas 3 (ix.ptr + 1) 45
  storeU64 seed 0 ix.ptr
  storeU64 seed 8 1
  storeU64 signer 0 seed
  storeU64 signer 8 1
  let rc ← sysInvokeSignedC buf infos 3 signer 1
  SolanaM.require (rc == 0) rc

end SubmitCpi
