import LeanSVM

/-!
# Calls to other programs, and account helpers

* `transferX`: Token / Token-2022 `TransferChecked` with any number (up to 8) of extra accounts passed through, so
  that a mint's transfer hook gets the accounts it needs (the client resolves them, as for any Token-2022 transfer:
  the hook's extra accounts, its program, its validation account). Unsigned (the user's tokens, the user signs the
  transaction) or signed for the pool's authority `["auth", pool, bump]`.
* `mintNftSigned`: MintTo of the one token of a position NFT, then SetAuthority (mint tokens) to none: the supply is
  one for ever.
* `derive`: the program address of seeds, to check a pool's authority.
-/

open LeanSVM LeanSVM.CPI

namespace LeanAmmV2

/-- "auth": the first seed of a pool's authority. -/
abbrev tagAuth : UInt32 := 0x68747561

abbrev maxExtras : UInt64 := 8

/-- The account at index `i` of the instruction (`a0` is index 0), walking the entries. -/
def accountAt (cur : Ptr) (i : UInt64) : SolanaM AccountView := do
  if h : i = 0 then
    return cur
  else
    let next ← AccountView.nextCursor cur
    accountAt next (i - 1)
termination_by i.toNat
decreasing_by
  have h1 : (1 : UInt64).toNat = 1 := rfl
  have hpos : 0 < i.toNat := by
    have hne : i.toNat ≠ 0 := fun hz => h (UInt64.toNat_inj.mp (by rw [hz]; rfl))
    omega
  change (i - 1).toNat < i.toNat
  rw [UInt64.toNat_sub_of_le, h1]
  · omega
  · exact UInt64.le_iff_toNat_le.mpr (by rw [h1]; omega)

/-- The entry `n` entries after `cur`. -/
def skipN (cur : Ptr) (n : UInt64) : SolanaM Ptr := accountAt cur n

/-- The account an entry stands for: itself, or the earlier account a duplicate entry names. -/
@[noinline] def resolveAt (cur a0 : Ptr) : SolanaM AccountView := do
  let d ← rawLoadU8 cur
  if d == ABI.nonDupMarker then return cur
  let acc ← accountAt a0 d.toUInt64
  SolanaM.require ((← rawLoadU8 acc) == ABI.nonDupMarker) Err.invalidAccountData
  return acc

/-- One account meta and its account info, for the call's `i`-th account. -/
@[inline] def put (metas infos : Ptr) (i : UInt64) (acc : AccountView) (writable signer : UInt8) : SolanaM Unit := do
  writeMeta (metas + 16 * i) acc writable signer
  writeAccountInfo (infos + 56 * i) acc

/-- The metas and infos of `n` accounts from entry `cur` on, at slots `i`, `i + 1`, … (each as writable as it is in
the instruction, none a signer). -/
def putExtras (metas infos i cur a0 n : UInt64) : SolanaM Unit := do
  if h : n = 0 then
    return ()
  else
    let acc ← resolveAt cur a0
    let wr ← rawLoadU8 (acc + ABI.accIsWritableOffset)
    put metas infos i acc wr 0
    let next ← AccountView.nextCursor cur
    putExtras metas infos (i + 1) next a0 (n - 1)
termination_by n.toNat
decreasing_by
  have h1 : (1 : UInt64).toNat = 1 := rfl
  have hpos : 0 < n.toNat := by
    have hne : n.toNat ≠ 0 := fun hz => h (UInt64.toNat_inj.mp (by rw [hz]; rfl))
    omega
  change (n - 1).toNat < n.toNat
  rw [UInt64.toNat_sub_of_le, h1]
  · omega
  · exact UInt64.le_iff_toNat_le.mpr (by rw [h1]; omega)

/-- The signer seeds `["auth", key at keySeed, bump]` written into the 72 bytes at `sbuf`; the address of the
one-element signer list. -/
@[inline] def authSeeds (sbuf keySeed : Ptr) (bump : UInt8) : SolanaM Ptr := do
  storeU32 sbuf 0 tagAuth
  storeU8 sbuf 4 bump
  storeU64 sbuf 8 sbuf
  storeU64 sbuf 16 4
  storeU64 sbuf 24 keySeed
  storeU64 sbuf 32 32
  storeU64 sbuf 40 (sbuf + 4)
  storeU64 sbuf 48 1
  storeU64 sbuf 56 (sbuf + 8)
  storeU64 sbuf 64 3
  return sbuf + 56

/-- `TransferChecked` of `amount` (with `dec` decimals) from `src` to `dst`, authorized by `auth`, with the `n`
extra accounts from entry `extras` on. `seedKey = 0`: `auth` signed the transaction; otherwise the call is signed
for `["auth", key at seedKey, bump]`. -/
@[noinline] def transferX (prog src mint dst auth : AccountView) (amount : UInt64) (dec : UInt8)
    (extras a0 n seedKey : UInt64) (bump : UInt8) : SolanaM Unit := do
  SolanaM.require (n <= maxExtras) (Err.custom 10)
  -- 40 instruction, 12 metas (192), 12 infos (672), 16 data, 72 seeds
  let buf ← stackAlloc 992
  let metas := buf + 40
  let infos := buf + 232
  let data := buf + 904
  storeU8 data 0 12
  storeU64 data 1 amount
  storeU8 data 9 dec
  put metas infos 0 src 1 0
  put metas infos 1 mint 0 0
  put metas infos 2 dst 1 0
  put metas infos 3 auth 0 1
  putExtras metas infos 4 extras a0 n
  writeInstruction buf (AccountView.keyPtr prog) metas (4 + n) data 10
  let rc ← if seedKey == 0 then sysInvokeSignedC buf infos (4 + n) 0 0
    else do
      let signer ← authSeeds (buf + 920) seedKey bump
      sysInvokeSignedC buf infos (4 + n) signer 1
  SolanaM.require (rc == 0) rc

/-- `MintTo` of one token of `mint` to `dst`, then `SetAuthority` of `mint`'s mint authority to none, both signed for
the authority `auth` (`["auth", key at seedKey, bump]`). -/
@[noinline] def mintNftSigned (tokenProg mint dst auth : AccountView) (seedKey : Ptr) (bump : UInt8) : SolanaM Unit := do
  let buf ← stackAlloc 344
  let metas := buf + 40
  let infos := buf + 88
  let data := buf + 256
  storeU8 data 0 7
  storeU64 data 1 1
  put metas infos 0 mint 1 0
  put metas infos 1 dst 1 0
  put metas infos 2 auth 0 1
  writeInstruction buf (AccountView.keyPtr tokenProg) metas 3 data 9
  let signer ← authSeeds (buf + 272) seedKey bump
  let rc ← sysInvokeSignedC buf infos 3 signer 1
  SolanaM.require (rc == 0) rc
  -- SetAuthority(mint, MintTokens, None)
  storeU8 data 0 6
  storeU8 data 1 0
  storeU8 data 2 0
  put metas infos 0 mint 1 0
  put metas infos 1 auth 0 1
  writeInstruction buf (AccountView.keyPtr tokenProg) metas 2 data 3
  let signer2 ← authSeeds (buf + 272) seedKey bump
  let rc2 ← sysInvokeSignedC buf infos 2 signer2 1
  SolanaM.require (rc2 == 0) rc2

/-- Writes at `out` the program address of `["auth", key at keySeed, bump]` with the program id at `prog`: SHA-256
of the seeds, the bump, the id and "ProgramDerivedAddress". (No curve check: either way nobody holds a key for it,
and only `prog` can sign for an address off the curve.) -/
@[noinline] def deriveAuth (keySeed : Ptr) (bump : UInt8) (prog out : Ptr) : SolanaM Unit := do
  -- five slices (80 bytes), then "ProgramDerivedAddress" (21 bytes at 80), the tag (104) and the bump (108)
  let buf ← stackAlloc 112
  storeU64 buf 80 0x446d6172676f7250
  storeU64 buf 88 0x6441646576697265
  storeU64 buf 96 0x7373657264
  storeU32 buf 104 tagAuth
  storeU8 buf 108 bump
  storeU64 buf 0 (buf + 104)
  storeU64 buf 8 4
  storeU64 buf 16 keySeed
  storeU64 buf 24 32
  storeU64 buf 32 (buf + 108)
  storeU64 buf 40 1
  storeU64 buf 48 prog
  storeU64 buf 56 32
  storeU64 buf 64 (buf + 80)
  storeU64 buf 72 21
  let rc ← sysSha256 buf 5 out
  SolanaM.require (rc == 0) rc

/-- The current point: the slot, or the unix time (`byTime`). -/
@[noinline] def nowPoint (byTime : Bool) : SolanaM UInt64 := do
  let buf ← stackAlloc 40
  let rc ← sysGetClock buf
  SolanaM.require (rc == 0) rc
  if byTime then loadU64 buf 32 else loadU64 buf 0

/-- The current epoch. -/
@[noinline] def nowEpoch : SolanaM UInt64 := do
  let buf ← stackAlloc 40
  let rc ← sysGetClock buf
  SolanaM.require (rc == 0) rc
  loadU64 buf 16

end LeanAmmV2
