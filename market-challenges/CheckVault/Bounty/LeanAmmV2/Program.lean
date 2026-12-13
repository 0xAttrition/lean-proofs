import Bounty.LeanAmmV2.Wide
import Bounty.LeanAmmV2.Fees
import Bounty.LeanAmmV2.Calls

/-!
# Lean AMM v2: the program

A pool for any two SPL Token or Token-2022 tokens (any extension: what a mint can do to a pool is recorded in the
pool for every page to show), with Meteora DAMM v2's liquidity model re-made in Lean:

* **One price range per pool, or the full range.** A pool prices as a constant product of its *effective*
  reserves, real plus virtual: `(resA + virtA) · (resB + virtB)`. Virtual reserves of 0 are the full range
  (x · y = k); `virtA = L/√Pmax` and `virtB = L·√Pmin` are concentrated liquidity on `[Pmin, Pmax]`, which is DAMM
  v2's pool-wide range: the price can never leave it, since a swap never pays out more than the real reserve.
* **Positions are NFTs.** Liquidity belongs to positions; a position belongs to whoever holds its NFT (an SPL Token
  mint of supply one, whose mint authority the program gives up after minting). Fees accrue to each position by
  fee-per-liquidity accumulators and are claimed by the holder; liquidity can be locked for ever or vested.
* **Fees.** The pool fee can be flat or decay after activation, with an optional dynamic component. The
  protocol share (`Fees.protocolRate`) comes out of that fee and goes to the destination pinned in this build.
  The rest accrues to positions or compounds into reserves according to the pool settings.
* **Adjustable pools.** A pool opened as adjustable keeps one position, and while none of its liquidity is locked
  the holder of that position can move the pool's price and range (`adjust`): no one else has liquidity in it.
* **What arrives is what counts.** Every transfer into a vault is measured (a transfer fee is the sender's), every
  swap's minimum is checked against what the trader's account received; a swap or deposit is refused while a
  vault holds less than the pool owes from it (a permanent delegate, say, took from it).

DESIGN-v2.md has the design, the threat model, and what is left out. The byte layouts are below (`p…` the pool,
`q…` a position); every number is little-endian.

    0 CreatePool      creator (S), pool (W,S), authority, mint A, mint B, vault A (W), vault B (W),
                      position (W,S), NFT mint (W), creator's NFT account (W), creator's A (W), creator's B (W),
                      SPL Token, token program of A, of B, then the extra accounts of A's transfers, of B's
    1 AddLiquidity    owner (S), pool (W), authority, position (W), owner's NFT account, mint A, mint B,
                      vault A (W), vault B (W), owner's A (W), owner's B (W), token program of A, of B, extras
    2 RemoveLiquidity as AddLiquidity
    3 Swap            user (S), pool (W), authority, mint in, mint out, vault in (W), vault out (W),
                      user's in (W), user's out (W), token program of in, of out, extras of in, of out
    4 ClaimFees       as AddLiquidity
    5 Lock            owner (S), pool (W), position (W), owner's NFT account
    6 ClaimProtocol   pool (W), authority, mint, vault (W), destination (W), token program, extras
    7 Adjust          as AddLiquidity
    8 CreatePosition  owner (S), pool (W), authority, position (W,S), NFT mint (W), owner's NFT account (W), SPL Token
-/

open LeanSVM LeanSVM.Math LeanSVM.CPI

namespace LeanAmmV2

/-! ## Layouts and errors -/

/-- "LEANAMM2", "LEANPOS2". -/
abbrev poolMagic : UInt64 := 0x324d4d414e41454c
abbrev posMagic  : UInt64 := 0x32534f504e41454c
abbrev poolSize  : UInt64 := 1024
abbrev posSize   : UInt64 := 320

abbrev pBump   : UInt64 := 8
abbrev pDecA   : UInt64 := 9
abbrev pDecB   : UInt64 := 10
abbrev pMode   : UInt64 := 11   -- collect fee mode: 0 both tokens (on output), 1 token B only, 2 B only and compounding
abbrev pAdjust : UInt64 := 12   -- 1: adjustable (one position; its holder may move the price while nothing is locked)
abbrev pByTime : UInt64 := 13   -- 1: activation, schedule and vesting points are unix seconds; 0: slots
abbrev pSched  : UInt64 := 14   -- base fee: 0 flat, 1 linear decay, 2 exponential decay
abbrev pDyn    : UInt64 := 15   -- 1: dynamic fee on
abbrev pMintA  : UInt64 := 16
abbrev pMintB  : UInt64 := 48
abbrev pVaultA : UInt64 := 80
abbrev pVaultB : UInt64 := 112
abbrev pAuth   : UInt64 := 144
abbrev pResA   : UInt64 := 176
abbrev pResB   : UInt64 := 184
abbrev pVirtA  : UInt64 := 192
abbrev pVirtB  : UInt64 := 200
abbrev pLiq    : UInt64 := 208  -- the liquidity of all positions
abbrev pPerm   : UInt64 := 216  -- of which locked for ever
abbrev pAccA   : UInt64 := 224  -- LP fees of A per unit of liquidity, ·2^64, 128 bits (lo, hi), wrapping
abbrev pAccB   : UInt64 := 240
abbrev pOwedA  : UInt64 := 256  -- LP fees of A credited to positions and not yet claimed
abbrev pOwedB  : UInt64 := 264
abbrev pProtoA : UInt64 := 272  -- protocol fees of A not yet claimed
abbrev pProtoB : UInt64 := 280
abbrev pCliff  : UInt64 := 288  -- the LP fee (flat), or the starting fee of a schedule, of 10^9
abbrev pPeriods : UInt64 := 296
abbrev pFreq   : UInt64 := 304
abbrev pRed    : UInt64 := 312  -- per period: of 10^9 (linear), of 10^4 (exponential)
abbrev pAct    : UInt64 := 320  -- the activation point: no swap before it
abbrev pComp   : UInt64 := 328  -- u16: compounding share of the LP fee, of 10^4 (mode 2)
abbrev pFilter : UInt64 := 330  -- u16 dynamic fee: filter period (s)
abbrev pDecay  : UInt64 := 332  -- u16: decay period (s)
abbrev pDynRed : UInt64 := 334  -- u16: reduction factor, of 10^4
abbrev pMaxVa  : UInt64 := 336  -- u32: the volatility accumulator's cap
abbrev pVfc    : UInt64 := 340  -- u32: variable fee control
abbrev pLastUp : UInt64 := 344  -- unix time of the last swap that moved the price
abbrev pVa     : UInt64 := 352  -- volatility accumulator
abbrev pVref   : UInt64 := 360  -- volatility reference
abbrev pRefY   : UInt64 := 368  -- price reference: effective B reserve (∝ √price at a given liquidity)
abbrev pRiskA  : UInt64 := 376  -- u32: what mint A can do (bit t: Token-2022 extension t; 29 frozen by default;
abbrev pRiskB  : UInt64 := 380  --   30 an extension this program does not know; 31 a freeze authority)
abbrev pPositions : UInt64 := 384
abbrev pCreator : UInt64 := 392
-- who can move or stop each token in the pool's vaults (zero when nobody), 32 bytes each, A then B:
abbrev pWhoA   : UInt64 := 424  -- +0 permanent delegate, +32 freeze authority, +64 transfer hook program, +96 pause
abbrev pWhoB   : UInt64 := 552  --   authority (Token-2022 extensions 12, 14, 26; the mint's freeze authority)
-- 680..1024: room for later versions (rewards)

abbrev qPool     : UInt64 := 8
abbrev qNft      : UInt64 := 40
abbrev qUnlocked : UInt64 := 72
abbrev qPerm     : UInt64 := 80   -- locked for ever
abbrev qVested   : UInt64 := 88   -- locked until it vests
abbrev qCliff    : UInt64 := 96   -- vesting: cliff point, period length, released at the cliff, per period,
abbrev qFreq     : UInt64 := 104  --   number of periods, released so far
abbrev qCliffAmt : UInt64 := 112
abbrev qPer      : UInt64 := 120
abbrev qPeriods  : UInt64 := 128
abbrev qReleased : UInt64 := 136
abbrev qCkA      : UInt64 := 144  -- the pool's accumulators when this position's fees were last counted
abbrev qCkB      : UInt64 := 160
abbrev qPendA    : UInt64 := 176  -- fees counted and not yet claimed
abbrev qPendB    : UInt64 := 184
-- 192..320: room for later versions (rewards)

namespace E
abbrev badPool     : UInt64 := 1
abbrev badPosition : UInt64 := 2
abbrev notHolder   : UInt64 := 3
abbrev badParams   : UInt64 := 4
abbrev notActive   : UInt64 := 5
abbrev impaired    : UInt64 := 6
abbrev slippage    : UInt64 := 7
abbrev locked      : UInt64 := 8
abbrev notAdjustable : UInt64 := 9
abbrev badMint     : UInt64 := 11
abbrev badVault    : UInt64 := 12
abbrev math        : UInt64 := 13
abbrev badNft      : UInt64 := 14
end E

/-- 31 days, in seconds and in slots: the furthest an activation point may be set. -/
abbrev maxDelaySecs : UInt64 := 2678400
abbrev maxDelaySlots : UInt64 := 6696000
/-- The least liquidity a pool opens with. -/
abbrev minLiquidity : UInt64 := 1000

/-! ## Checks -/

/-- A full, distinct account entry after `acc`. -/
@[noinline] def nextDistinct (acc : AccountView) : SolanaM AccountView := do
  let next ← AccountView.nextCursor acc
  AccountView.requireNonDup next
  return next

/-- A token program slot, which may repeat the one at index `i1` or `i2` (`a1`, `a2`). -/
@[inline] def tokenProgramAt (acc : AccountView) (i1 : UInt8) (a1 : AccountView) (i2 : UInt8) (a2 : AccountView) :
    SolanaM AccountView := do
  let d ← rawLoadU8 acc
  if d == ABI.nonDupMarker then
    checkTokenOr2022Prog acc
    return acc
  if d == i1 then return a1
  SolanaM.require (d == i2) Err.invalidAccountData
  return a2

/-- Is the key at `p` SPL Token's? -/
@[noinline] def isSplToken (p : Ptr) : SolanaM Bool := do
  return (← loadU64 p 0) == TOKEN_PROG_W0 && (← loadU64 p 8) == TOKEN_PROG_W1 &&
    (← loadU64 p 16) == TOKEN_PROG_W2 && (← loadU64 p 24) == TOKEN_PROG_W3

/-- The address a Token-2022 extension of type `t` (its value at `off`, `len` bytes) names as able to move or stop
tokens, copied to its place at `who`: the permanent delegate (12), the transfer hook's program (14), the pause
authority (26). -/
@[noinline] def noteWho (who data off len stop : UInt64) (t : UInt16) : SolanaM Unit := do
  if t == 12 && len >= 32 && off + 32 <= stop then pubkeyCopy who (data + off)
  else if t == 14 && len >= 64 && off + 64 <= stop then pubkeyCopy (who + 64) (data + off + 32)
  else if t == 26 && len >= 32 && off + 32 <= stop then pubkeyCopy (who + 96) (data + off)

/-- What a mint of `tokProg` can do, as the pool records it (bit t: Token-2022 extension t is present; bit 29: new
accounts start frozen; bit 30: an extension of a type above 28; bit 31: it has a freeze authority), its TLV entries
from `off` to `stop` read with at most `fuel` steps; the addresses behind them written at `who` (`noteWho`). -/
def riskBits (data off stop acc who : UInt64) (fuel : UInt64) : SolanaM UInt64 := do
  if h : fuel = 0 then
    return acc
  else
    if off + 4 > stop then return acc
    let t ← loadU16 data off
    if t == 0 then return acc
    let len ← loadU16 data (off + 2)
    let bit : UInt64 := if t.toUInt64 <= 28 then (1 : UInt64) <<< t.toUInt64 else (1 : UInt64) <<< 30
    -- DefaultAccountState (6): its one byte, 2 = frozen
    let st ← if t == 6 && len >= 1 && off + 5 <= stop then loadU8 data (off + 4) else pure 0
    let frozen : UInt64 := if st == 2 then (1 : UInt64) <<< 29 else 0
    noteWho who data (off + 4) len.toUInt64 stop t
    riskBits data (off + 4 + len.toUInt64) stop (acc ||| bit ||| frozen) who (fuel - 1)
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

/-- A mint of `tokProg`, initialized, any extension: its decimals and what it can do (`riskBits`), stored at
`dst` (decimals) and `dst2` (u32 risk). -/
@[noinline] def checkMint (mint tokProg : AccountView) (dDec dRisk who : Ptr) : SolanaM Unit := do
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mint) (AccountView.keyPtr tokProg)) E.badMint
  let len ← AccountView.dataLen mint
  SolanaM.require (len >= 82) E.badMint
  let d := AccountView.dataPtr mint
  SolanaM.require ((← loadU8 d 45) == 1) E.badMint
  let hasFreeze := (← loadU32 d 46) == 1
  let freeze : UInt64 := if hasFreeze then (1 : UInt64) <<< 31 else 0
  if hasFreeze then pubkeyCopy (who + 32) (d + 50)
  let ext ← if len > 82 then do
      SolanaM.require (len >= 166 && (← loadU8 d 165) == 1) E.badMint
      riskBits d 166 len 0 who 64
    else pure 0
  storeU8 dDec 0 (← loadU8 d 44)
  storeU32 dRisk 0 (ext ||| freeze).toUInt32

/-- A vault for `mint`: a token account of `tokProg` belonging to `auth`, empty, no delegate, no close authority,
initialized (Token-2022 accounts may carry their own extensions). -/
@[noinline] def checkVault (vault mint tokProg auth : AccountView) : SolanaM Unit := do
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr vault) (AccountView.keyPtr tokProg)) E.badVault
  SolanaM.require ((← AccountView.dataLen vault) >= 165) E.badVault
  let d := AccountView.dataPtr vault
  SolanaM.require (← pubkeyEq d (AccountView.keyPtr mint)) E.badVault
  SolanaM.require (← pubkeyEq (d + 32) (AccountView.keyPtr auth)) E.badVault
  SolanaM.require ((← loadU64 d 64) == 0) E.badVault
  SolanaM.require ((← loadU32 d 72) == 0) E.badVault
  SolanaM.require ((← loadU8 d 108) != 0) E.badVault
  SolanaM.require ((← loadU32 d 129) == 0) E.badVault

/-- A position NFT's mint before its one token: SPL Token's, no extension possible, no supply, no decimals, no
freeze authority, minted by `auth` alone. -/
@[noinline] def checkNftMint (nftMint auth : AccountView) : SolanaM Unit := do
  SolanaM.require (← isSplToken (AccountView.ownerPtr nftMint)) E.badNft
  SolanaM.require ((← AccountView.dataLen nftMint) == 82) E.badNft
  let d := AccountView.dataPtr nftMint
  SolanaM.require ((← loadU32 d 0) == 1) E.badNft
  SolanaM.require (← pubkeyEq (d + 4) (AccountView.keyPtr auth)) E.badNft
  SolanaM.require ((← loadU64 d 36) == 0) E.badNft
  SolanaM.require ((← loadU8 d 44) == 0) E.badNft
  SolanaM.require ((← loadU8 d 45) == 1) E.badNft
  SolanaM.require ((← loadU32 d 46) == 0) E.badNft

/-- An open pool of this program's, writable. -/
@[noinline] def checkPool (pool : AccountView) (progId : Ptr) : SolanaM Unit := do
  SolanaM.require (← AccountView.isWritable pool) E.badPool
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr pool) progId) E.badPool
  SolanaM.require ((← AccountView.dataLen pool) == poolSize) E.badPool
  SolanaM.require ((← loadU64 (AccountView.dataPtr pool) 0) == poolMagic) E.badPool

/-- That `acc` is the account the pool recorded at `off`. -/
@[noinline] def requireRecorded (pool acc : AccountView) (off : UInt64) (err : UInt64) : SolanaM Unit := do
  SolanaM.require (← pubkeyEq (AccountView.dataPtr pool + off) (AccountView.keyPtr acc)) err

/-- A fresh account of this program's, of `size` zero bytes, signed for (a new keypair) and writable. -/
@[noinline] def checkFresh (acc : AccountView) (progId : Ptr) (size : UInt64) : SolanaM Unit := do
  SolanaM.require (← AccountView.isSigner acc) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable acc) Err.invalidAccountData
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr acc) progId) Err.illegalOwner
  SolanaM.require ((← AccountView.dataLen acc) == size) Err.invalidAccountData
  SolanaM.require ((← loadU64 (AccountView.dataPtr acc) 0) == 0) Err.accountAlreadyInitialized

/-- `owner` holds `position` of `pool`: the position is this program's and the pool's, and `nftAcct` is an SPL Token
account of the position's NFT mint, of `owner` (who signed), holding its one token. -/
@[noinline] def requireHolder (owner pool position nftAcct : AccountView) (progId : Ptr) : SolanaM Unit := do
  SolanaM.require (← AccountView.isSigner owner) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable position) E.badPosition
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr position) progId) E.badPosition
  SolanaM.require ((← AccountView.dataLen position) == posSize) E.badPosition
  let q := AccountView.dataPtr position
  SolanaM.require ((← loadU64 q 0) == posMagic) E.badPosition
  SolanaM.require (← pubkeyEq (q + qPool) (AccountView.keyPtr pool)) E.badPosition
  SolanaM.require (← isSplToken (AccountView.ownerPtr nftAcct)) E.notHolder
  SolanaM.require ((← AccountView.dataLen nftAcct) == 165) E.notHolder
  let n := AccountView.dataPtr nftAcct
  SolanaM.require (← pubkeyEq n (q + qNft)) E.notHolder
  SolanaM.require (← pubkeyEq (n + 32) (AccountView.keyPtr owner)) E.notHolder
  SolanaM.require ((← loadU64 n 64) == 1) E.notHolder

/-- A token account's balance (the account is checked by the token program it is passed to). -/
@[noinline] def amountOf (acc : AccountView) : SolanaM UInt64 := do
  SolanaM.require ((← AccountView.dataLen acc) >= 165) E.badVault
  loadU64 (AccountView.dataPtr acc) 64

/-- The pool's books for one token, `res + owed + proto` at offsets `o1 o2 o3`, are covered by `vault`. -/
@[noinline] def requireCovered (d : Ptr) (o1 o2 o3 : UInt64) (vault : AccountView) : SolanaM Unit := do
  let a ← checkedAdd64 (← loadU64 d o1) (← loadU64 d o2)
  let b ← checkedAdd64 a (← loadU64 d o3)
  SolanaM.require ((← amountOf vault) >= b) E.impaired

@[inline] def requireSolvent (d : Ptr) (vaultA vaultB : AccountView) : SolanaM Unit := do
  requireCovered d pResA pOwedA pProtoA vaultA
  requireCovered d pResB pOwedB pProtoB vaultB

/-! ## Arithmetic

Each amount an instruction moves and each count it writes comes from one of these functions; `LeanAmmV2.Proofs`
proves what they compute. -/

/-- Liquidity of a new pool with effective reserves `a`, `b`: √(a·b) (from √a·√b when a·b does not fit). -/
@[inline] def firstLiquidity (a b : UInt64) : UInt64 :=
  if b <= 0xFFFFFFFFFFFFFFFF / a then isqrt64 (a * b) else isqrt64 a * isqrt64 b

/-- A swap of `netIn` (what reached the vault) into a pool with effective reserves `effIn`, `effOut` (real plus
virtual) and real reserves `resIn`, `resOut`, at the pool's fee `fee` (of 10^9) taken from the input; the protocol's
share `proto` (of 10^9) is carved out of that fee; a share `comp` (of 10^4) of the LPs' part compounds into the
reserves. The trader pays exactly `⌈netIn·fee⌉`; of it the protocol gets `⌈netIn·proto⌉` and the LPs the rest.
Returns what the trader is paid, the real reserves after, the LPs' fee for positions, the protocol's fee. -/
def swapIn (resIn resOut effIn effOut netIn fee proto comp : UInt64) :
    SolanaM (UInt64 × UInt64 × UInt64 × UInt64 × UInt64) := do
  let total ← mulDivCeil netIn fee Fees.den
  let protoFee ← mulDivCeil netIn proto Fees.den
  SolanaM.require (protoFee <= total && total < netIn) E.slippage
  let lpFee := total - protoFee
  let x := netIn - total
  let sum ← checkedAdd64 effIn x
  let out ← mulDiv x effOut sum
  SolanaM.require (out > 0 && out < resOut) E.slippage
  let c ← mulDiv lpFee comp 10000
  let newIn ← checkedAdd64 resIn (x + c)
  return (out, newIn, resOut - out, lpFee - c, protoFee)

/-- As `swapIn`, the fee taken from the output: the trader gets the curve's output less `⌈gross·fee⌉`. -/
def swapOut (resIn resOut effIn effOut netIn fee proto comp : UInt64) :
    SolanaM (UInt64 × UInt64 × UInt64 × UInt64 × UInt64) := do
  let sum ← checkedAdd64 effIn netIn
  let gross ← mulDiv netIn effOut sum
  SolanaM.require (gross > 0 && gross < resOut) E.slippage
  let total ← mulDivCeil gross fee Fees.den
  let protoFee ← mulDivCeil gross proto Fees.den
  SolanaM.require (protoFee <= total && total < gross) E.slippage
  let lpFee := total - protoFee
  let c ← mulDiv lpFee comp 10000
  let newIn ← checkedAdd64 resIn netIn
  return (gross - total, newIn, resOut - gross + c, lpFee - c, protoFee)

/-- A swap: `swapIn` or `swapOut` on the effective reserves (`virtIn`, `virtOut` the virtual ones). -/
def swapStep (resIn resOut virtIn virtOut netIn fee proto comp : UInt64) (feeOnInput : Bool) :
    SolanaM (UInt64 × UInt64 × UInt64 × UInt64 × UInt64) := do
  let effIn ← checkedAdd64 resIn virtIn
  let effOut ← checkedAdd64 resOut virtOut
  SolanaM.require (effIn > 0 && effOut > 0 && comp <= 10000) E.math
  if feeOnInput then swapIn resIn resOut effIn effOut netIn fee proto comp
  else swapOut resIn resOut effIn effOut netIn fee proto comp

/-- The liquidity `n` of a side with reserve `res` pays for (none needed of a side with no reserve). -/
def shareOf (n liq res : UInt64) : SolanaM UInt64 :=
  if res > 0 then mulDiv n liq res else pure 0xFFFFFFFFFFFFFFFF

/-- Liquidity for amounts `nA`, `nB` that reached the vaults, in a pool with reserves `resA`, `resB` and liquidity
`liq`: as much as the scarcer side pays for (a side with no reserve pays nothing), at least `minL`, and what each
side costs, rounded up (never above what arrived). -/
def addStep (nA nB resA resB liq minL : UInt64) : SolanaM (UInt64 × UInt64 × UInt64) := do
  SolanaM.require (liq > 0 && (resA > 0 || resB > 0)) E.math
  let sA ← shareOf nA liq resA
  let sB ← shareOf nB liq resB
  let dl := if sA <= sB then sA else sB
  SolanaM.require (dl > 0 && dl >= minL) E.slippage
  let payA ← mulDivCeil dl resA liq
  let payB ← mulDivCeil dl resB liq
  SolanaM.require (payA <= nA && payB <= nB) E.math
  return (dl, payA, payB)

/-- What `dl` of `liq` liquidity takes from reserves `resA`, `resB`: its share, rounded down, at least `minA`, `minB`. -/
def removeStep (dl resA resB liq minA minB : UInt64) : SolanaM (UInt64 × UInt64) := do
  SolanaM.require (dl > 0 && dl <= liq) E.math
  let outA ← mulDiv dl resA liq
  let outB ← mulDiv dl resB liq
  SolanaM.require (outA >= minA && outB >= minB) E.slippage
  return (outA, outB)

/-- What a position with `l` liquidity earned since its checkpoint `(ckHi, ckLo)` of an accumulator `(hi, lo)`:
`⌊l · (acc − ck) / 2^64⌋`, the difference taken modulo 2^128; at most 2^64 − 1. -/
@[noinline] def earned (hi lo ckHi ckLo l : UInt64) : UInt64 :=
  let (dh, dl) := Wide.sub128 hi lo ckHi ckLo
  let (ph, pl) := Wide.mul128 dh l
  let low := Wide.mulHi dl l
  let s := pl + low
  if ph != 0 || s < pl then 0xFFFFFFFFFFFFFFFF else s

/-- Vesting: how much of `total = cliffAmt + per·periods` is released at point `now`. -/
@[inline] def released (cliff freq cliffAmt per periods now : UInt64) : UInt64 :=
  if now < cliff then 0
  else
    let k := if freq == 0 then periods else (let q := (now - cliff) / freq; if q < periods then q else periods)
    cliffAmt + k * per

/-- A lock of `permAdd` for ever and `vest` to vest, from a position's `unlocked` liquidity (`perm` locked for ever,
`vested` vesting): whether it may happen (something to lock, no more than is unlocked, no second vesting while one
runs, no overflow) and the three amounts after. Locked liquidity only ever comes from unlocked liquidity. -/
@[inline] def lockStep (unlocked perm vested permAdd vest : UInt64) : Bool × UInt64 × UInt64 × UInt64 :=
  let total := permAdd + vest
  let ok := total >= permAdd && total > 0 && total <= unlocked && (vest == 0 || vested == 0) &&
    perm + permAdd >= perm && vested + vest >= vested
  (ok, unlocked - total, perm + permAdd, vested + vest)

/-- Vesting: of `vested` liquidity, with `done` released so far and `r` released by now, what moves to the unlocked
liquidity: (released so far, vesting, unlocked) after. Liquidity locked for ever is not an argument: nothing here
can touch it. -/
@[inline] def vestStep (vested unlocked done r : UInt64) : UInt64 × UInt64 × UInt64 :=
  if r <= done then (done, vested, unlocked)
  else
    let step := if r - done < vested then r - done else vested
    (done + step, vested - step, unlocked + step)

/-- May the holder of a position adjust its pool? Only if the pool was opened adjustable (`flag`), none of its
liquidity is locked for ever (`poolPerm`), none of the position's is locked or vesting, and the position's unlocked
liquidity is all of the pool's (`liq`): then no one else has any. -/
@[inline] def adjustOk (flag : UInt8) (poolPerm qPerm qVested qUnlocked liq : UInt64) : Bool :=
  flag == 1 && poolPerm == 0 && qPerm == 0 && qVested == 0 && qUnlocked == liq

/-! ## Position bookkeeping -/

/-- The fees `position` (its data at `q`) earned up to now, from the pool's accumulators (pool data at `d`), added to
its pending fees; its checkpoints moved to now. Call before its liquidity changes. -/
@[noinline] def settle (d q : Ptr) : SolanaM Unit := do
  let l ← checkedAdd64 (← loadU64 q qUnlocked) (← loadU64 q qPerm)
  let l ← checkedAdd64 l (← loadU64 q qVested)
  let aLo ← loadU64 d pAccA
  let aHi ← loadU64 d (pAccA + 8)
  let bLo ← loadU64 d pAccB
  let bHi ← loadU64 d (pAccB + 8)
  let eA := earned aHi aLo (← loadU64 q (qCkA + 8)) (← loadU64 q qCkA) l
  let eB := earned bHi bLo (← loadU64 q (qCkB + 8)) (← loadU64 q qCkB) l
  let pA := (← loadU64 q qPendA) + eA
  let pB := (← loadU64 q qPendB) + eB
  storeU64 q qPendA (if pA < eA then 0xFFFFFFFFFFFFFFFF else pA)
  storeU64 q qPendB (if pB < eB then 0xFFFFFFFFFFFFFFFF else pB)
  storeU64 q qCkA aLo
  storeU64 q (qCkA + 8) aHi
  storeU64 q qCkB bLo
  storeU64 q (qCkB + 8) bHi

/-- Vesting liquidity released by point `now` moves to the unlocked liquidity. -/
@[noinline] def refreshVesting (q : Ptr) (now : UInt64) : SolanaM Unit := do
  let vested ← loadU64 q qVested
  if vested == 0 then return ()
  let r := released (← loadU64 q qCliff) (← loadU64 q qFreq) (← loadU64 q qCliffAmt) (← loadU64 q qPer)
    (← loadU64 q qPeriods) now
  let (done, vested', unlocked') := vestStep vested (← loadU64 q qUnlocked) (← loadU64 q qReleased) r
  storeU64 q qReleased done
  storeU64 q qVested vested'
  storeU64 q qUnlocked unlocked'

/-- `fee` of one token (accumulator at `accOff`, owed counter at `owedOff`) for the positions of `liq` liquidity. -/
@[noinline] def creditLp (d : Ptr) (accOff owedOff fee liq : UInt64) : SolanaM Unit := do
  if fee == 0 then return ()
  SolanaM.require (liq > 0) E.math
  let (qh, ql) := Wide.shlDiv fee liq
  let (h, l) := Wide.add128 (← loadU64 d (accOff + 8)) (← loadU64 d accOff) qh ql
  storeU64 d accOff l
  storeU64 d (accOff + 8) h
  storeU64 d owedOff (← checkedAdd64 (← loadU64 d owedOff) fee)

/-! ## Moving tokens -/

/-- `amount` from `src` (the signer's) into `vault`, measured: what arrived. -/
@[noinline] def pullIn (prog src mint vault signer : AccountView) (amount : UInt64) (dec : UInt8) (extras a0 n : UInt64) :
    SolanaM UInt64 := do
  if amount == 0 then return 0
  let before ← amountOf vault
  transferX prog src mint vault signer amount dec extras a0 n 0 0
  let after ← amountOf vault
  SolanaM.require (after >= before) E.math
  return after - before

/-- `amount` from `vault` to `dst`, signed for the pool's authority. -/
@[inline] def payOut (prog vault mint dst auth : AccountView) (amount : UInt64) (dec : UInt8) (extras a0 n : UInt64)
    (pool : AccountView) (bump : UInt8) : SolanaM Unit := do
  if amount > 0 then
    transferX prog vault mint dst auth amount dec extras a0 n (AccountView.keyPtr pool) bump

/-! ## Instructions -/

/-- The pool's parameters from CreatePool's data, checked; written to the pool at `d`. -/
@[noinline] def writeParams (d ix : Ptr) (now : UInt64) : SolanaM Unit := do
  let flags ← loadU8 ix 2
  let mode ← loadU8 ix 3
  let sched ← loadU8 ix 4
  let dyn ← loadU8 ix 5
  let cliff ← loadU64 ix 8
  let periods ← loadU64 ix 16
  let freq ← loadU64 ix 24
  let red ← loadU64 ix 32
  let act0 ← loadU64 ix 40
  let comp ← loadU16 ix 80
  SolanaM.require (flags <= 3 && mode <= 2 && sched <= 2 && dyn <= 1) E.badParams
  SolanaM.require (cliff <= Fees.maxLp && periods <= 65535) E.badParams
  SolanaM.require (comp <= 10000 && (mode == 2 || comp == 0)) E.badParams
  if sched == 1 then
    SolanaM.require (freq > 0 && periods > 0 && red > 0 && red <= cliff / periods) E.badParams
  if sched == 2 then
    SolanaM.require (freq > 0 && periods > 0 && red > 0 && red < 10000) E.badParams
  -- the fee is never below 0.05%: neither at the start nor at the end of its schedule
  let last ← Fees.baseFee sched cliff periods freq red 0 0xFFFFFFFFFFFFFFFF
  SolanaM.require (cliff >= Fees.minFee && last >= Fees.minFee) E.badParams
  if dyn == 1 then
    SolanaM.require ((← loadU16 ix 82) < (← loadU16 ix 84) && (← loadU16 ix 86) < 10000 &&
      (← loadU32 ix 88) < 16777216 && (← loadU32 ix 92) < 16777216) E.badParams
  let byTime := flags &&& 2 == 2
  let act := if act0 == 0 then now else act0
  SolanaM.require (act >= now && act - now <= (if byTime then maxDelaySecs else maxDelaySlots)) E.badParams
  storeU8 d pMode mode
  storeU8 d pAdjust (flags &&& 1)
  storeU8 d pByTime (if byTime then 1 else 0)
  storeU8 d pSched sched
  storeU8 d pDyn dyn
  storeU64 d pCliff cliff
  storeU64 d pPeriods periods
  storeU64 d pFreq freq
  storeU64 d pRed red
  storeU64 d pAct act
  storeU16 d pComp comp
  storeU16 d pFilter (← loadU16 ix 82)
  storeU16 d pDecay (← loadU16 ix 84)
  storeU16 d pDynRed (← loadU16 ix 86)
  storeU32 d pMaxVa (← loadU32 ix 88)
  storeU32 d pVfc (← loadU32 ix 92)

/-- A new position of `pool` (data `d`) for the NFT mint `nftMint`: its record, with `liq` unlocked liquidity and
the pool's accumulators as checkpoints; its NFT minted to `nftAcct` and the mint closed to more. -/
@[noinline] def openPosition (pool position nftMint nftAcct auth splToken : AccountView) (liq : UInt64) (bump : UInt8) :
    SolanaM Unit := do
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  storeU64 q 0 posMagic
  pubkeyCopy (q + qPool) (AccountView.keyPtr pool)
  pubkeyCopy (q + qNft) (AccountView.keyPtr nftMint)
  storeU64 q qUnlocked liq
  storeU64 q qCkA (← loadU64 d pAccA)
  storeU64 q (qCkA + 8) (← loadU64 d (pAccA + 8))
  storeU64 q qCkB (← loadU64 d pAccB)
  storeU64 q (qCkB + 8) (← loadU64 d (pAccB + 8))
  storeU64 d pPositions ((← loadU64 d pPositions) + 1)
  mintNftSigned splToken nftMint nftAcct auth (AccountView.keyPtr pool) bump

/-- The authority is `["auth", pool, bump]` of this program, and did not sign. -/
@[noinline] def checkAuth (auth pool : AccountView) (bump : UInt8) (progId : Ptr) : SolanaM Unit := do
  SolanaM.require (!(← AccountView.isSigner auth)) E.badPool
  let out ← stackAlloc 32
  deriveAuth (AccountView.keyPtr pool) bump progId out
  SolanaM.require (← pubkeyEq out (AccountView.keyPtr auth)) E.badPool

/-- The first deposit and the first position of a new pool (its record written but for these). -/
@[noinline] def fundPool (a0 pool creator mintA mintB vaultA vaultB creatorA creatorB progA progB : AccountView)
    (ix : Ptr) (extras : UInt64) : SolanaM UInt64 := do
  let d := AccountView.dataPtr pool
  let nA := (← loadU8 ix 6).toUInt64
  let nB := (← loadU8 ix 7).toUInt64
  let extrasB ← skipN extras nA
  let rA ← pullIn progA creatorA mintA vaultA creator (← loadU64 ix 64) (← loadU8 d pDecA) extras a0 nA
  let rB ← pullIn progB creatorB mintB vaultB creator (← loadU64 ix 72) (← loadU8 d pDecB) extrasB a0 nB
  let vA ← loadU64 ix 48
  let vB ← loadU64 ix 56
  let eA ← checkedAdd64 rA vA
  let eB ← checkedAdd64 rB vB
  SolanaM.require (eA > 0 && eB > 0 && (rA > 0 || rB > 0)) E.badParams
  let liq := firstLiquidity eA eB
  SolanaM.require (liq >= minLiquidity) E.badParams
  storeU64 d pResA rA
  storeU64 d pResB rB
  storeU64 d pVirtA vA
  storeU64 d pVirtB vB
  storeU64 d pLiq liq
  storeU64 d pRefY eB
  return liq

@[noinline] def createPool (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 96) Err.invalidInstructionData
  SolanaM.require (n == 15 + (← loadU8 ix 6).toUInt64 + (← loadU8 ix 7).toUInt64) Err.notEnoughAccountKeys
  let creator := a0
  AccountView.requireNonDup creator
  let pool ← nextDistinct creator
  let auth ← nextDistinct pool
  let mintA ← nextDistinct auth
  let mintB ← nextDistinct mintA
  let vaultA ← nextDistinct mintB
  let vaultB ← nextDistinct vaultA
  let position ← nextDistinct vaultB
  let nftMint ← nextDistinct position
  let nftAcct ← nextDistinct nftMint
  let creatorA ← nextDistinct nftAcct
  let creatorB ← nextDistinct creatorA
  let splToken ← nextDistinct creatorB
  checkTokenProg splToken
  let progA0 ← AccountView.nextCursor splToken
  let progA ← tokenProgramAt progA0 12 splToken 12 splToken
  let progB0 ← AccountView.nextCursor progA0
  let progB ← tokenProgramAt progB0 12 splToken 13 progA
  let extras ← AccountView.nextCursor progB0
  SolanaM.require (← AccountView.isSigner creator) Err.missingRequiredSignature
  checkFresh pool progId poolSize
  checkFresh position progId posSize
  SolanaM.require (!(← pubkeyEq (AccountView.keyPtr mintA) (AccountView.keyPtr mintB))) E.badParams
  let bump ← loadU8 ix 1
  checkAuth auth pool bump progId
  let d := AccountView.dataPtr pool
  checkMint mintA progA (d + pDecA) (d + pRiskA) (d + pWhoA)
  checkMint mintB progB (d + pDecB) (d + pRiskB) (d + pWhoB)
  checkVault vaultA mintA progA auth
  checkVault vaultB mintB progB auth
  checkNftMint nftMint auth
  let byTime := (← loadU8 ix 2) &&& 2 == 2
  let now ← nowPoint byTime
  writeParams d ix now
  storeU64 d 0 poolMagic
  storeU8 d pBump bump
  pubkeyCopy (d + pMintA) (AccountView.keyPtr mintA)
  pubkeyCopy (d + pMintB) (AccountView.keyPtr mintB)
  pubkeyCopy (d + pVaultA) (AccountView.keyPtr vaultA)
  pubkeyCopy (d + pVaultB) (AccountView.keyPtr vaultB)
  pubkeyCopy (d + pAuth) (AccountView.keyPtr auth)
  pubkeyCopy (d + pCreator) (AccountView.keyPtr creator)
  storeU64 d pLastUp (← nowPoint true)
  let liq ← fundPool a0 pool creator mintA mintB vaultA vaultB creatorA creatorB progA progB ix extras
  openPosition pool position nftMint nftAcct auth splToken liq bump

@[noinline] def createPosition (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (n == 7) Err.notEnoughAccountKeys
  let owner := a0
  AccountView.requireNonDup owner
  let pool ← nextDistinct owner
  let auth ← nextDistinct pool
  let position ← nextDistinct auth
  let nftMint ← nextDistinct position
  let nftAcct ← nextDistinct nftMint
  let splToken ← nextDistinct nftAcct
  checkTokenProg splToken
  SolanaM.require (← AccountView.isSigner owner) Err.missingRequiredSignature
  checkPool pool progId
  requireRecorded pool auth pAuth E.badPool
  let d := AccountView.dataPtr pool
  -- an adjustable pool has one position, its first, for good
  SolanaM.require ((← loadU8 d pAdjust) == 0) E.notAdjustable
  checkFresh position progId posSize
  checkNftMint nftMint auth
  openPosition pool position nftMint nftAcct auth splToken 0 (← loadU8 d pBump)

/-- The accounts of AddLiquidity, RemoveLiquidity, ClaimFees and Adjust, checked: the holder's position of the pool,
the pool's mints and vaults. Returns the first extra account's entry. -/
@[noinline] def positionAccounts (a0 : AccountView) (progId : Ptr) (n nExtra : UInt64) : SolanaM AccountView := do
  SolanaM.require (n == 13 + nExtra) Err.notEnoughAccountKeys
  let owner := a0
  AccountView.requireNonDup owner
  let pool ← nextDistinct owner
  let auth ← nextDistinct pool
  let position ← nextDistinct auth
  let nftAcct ← nextDistinct position
  let mintA ← nextDistinct nftAcct
  let mintB ← nextDistinct mintA
  let vaultA ← nextDistinct mintB
  let vaultB ← nextDistinct vaultA
  let userA ← nextDistinct vaultB
  let userB ← nextDistinct userA
  let progA ← nextDistinct userB
  checkTokenOr2022Prog progA
  let progB0 ← AccountView.nextCursor progA
  let progB ← tokenProgramAt progB0 11 progA 11 progA
  checkPool pool progId
  requireRecorded pool auth pAuth E.badPool
  requireRecorded pool mintA pMintA E.badPool
  requireRecorded pool mintB pMintB E.badPool
  requireRecorded pool vaultA pVaultA E.badPool
  requireRecorded pool vaultB pVaultB E.badPool
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mintA) (AccountView.keyPtr progA)) E.badMint
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mintB) (AccountView.keyPtr progB)) E.badMint
  requireHolder owner pool position nftAcct progId
  AccountView.nextCursor progB0

/-- The fixed accounts of a position instruction, at their places (checked by `positionAccounts`). -/
@[inline] def acct (a0 : AccountView) (i : UInt64) : SolanaM AccountView := accountAt a0 i

@[noinline] def addLiquidity (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 27) Err.invalidInstructionData
  let nA := (← loadU8 ix 25).toUInt64
  let nB := (← loadU8 ix 26).toUInt64
  let extras ← positionAccounts a0 progId n (nA + nB)
  let extrasB ← skipN extras nA
  let owner := a0
  let pool ← acct a0 1
  let position ← acct a0 3
  let mintA ← acct a0 5
  let mintB ← acct a0 6
  let vaultA ← acct a0 7
  let vaultB ← acct a0 8
  let progA ← acct a0 11
  let progB ← resolveAt (← acct a0 12) a0
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  requireSolvent d vaultA vaultB
  settle d q
  let rA ← pullIn progA (← acct a0 9) mintA vaultA owner (← loadU64 ix 1) (← loadU8 d pDecA) extras a0 nA
  let rB ← pullIn progB (← acct a0 10) mintB vaultB owner (← loadU64 ix 9) (← loadU8 d pDecB) extrasB a0 nB
  let resA ← loadU64 d pResA
  let resB ← loadU64 d pResB
  let liq ← loadU64 d pLiq
  let (dl, payA, payB) ← addStep rA rB resA resB liq (← loadU64 ix 17)
  let liq' ← checkedAdd64 liq dl
  let newA ← checkedAdd64 resA payA
  let newB ← checkedAdd64 resB payB
  let virtA ← mulDiv64 (← loadU64 d pVirtA) liq' liq
  let virtB ← mulDiv64 (← loadU64 d pVirtB) liq' liq
  -- Check each effective reserve after scaling, before persisting either side.
  let _ ← checkedAdd64 newA virtA
  let _ ← checkedAdd64 newB virtB
  storeU64 d pResA newA
  storeU64 d pResB newB
  storeU64 d pVirtA virtA
  storeU64 d pVirtB virtB
  storeU64 d pRefY (← mulDiv64 (← loadU64 d pRefY) liq' liq)
  storeU64 d pLiq liq'
  storeU64 q qUnlocked (← checkedAdd64 (← loadU64 q qUnlocked) dl)
  -- what arrived beyond the cost goes back
  let bump ← loadU8 d pBump
  let auth ← acct a0 2
  payOut progA vaultA mintA (← acct a0 9) auth (rA - payA) (← loadU8 d pDecA) extras a0 nA pool bump
  payOut progB vaultB mintB (← acct a0 10) auth (rB - payB) (← loadU8 d pDecB) extrasB a0 nB pool bump

@[noinline] def removeLiquidity (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 27) Err.invalidInstructionData
  let nA := (← loadU8 ix 25).toUInt64
  let nB := (← loadU8 ix 26).toUInt64
  let extras ← positionAccounts a0 progId n (nA + nB)
  let extrasB ← skipN extras nA
  let pool ← acct a0 1
  let position ← acct a0 3
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  settle d q
  refreshVesting q (← nowPoint ((← loadU8 d pByTime) == 1))
  let dl ← loadU64 ix 1
  let unlocked ← loadU64 q qUnlocked
  SolanaM.require (dl <= unlocked) E.locked
  let resA ← loadU64 d pResA
  let resB ← loadU64 d pResB
  let liq ← loadU64 d pLiq
  let (outA, outB) ← removeStep dl resA resB liq (← loadU64 ix 9) (← loadU64 ix 17)
  let liq' := liq - dl
  storeU64 d pResA (resA - outA)
  storeU64 d pResB (resB - outB)
  storeU64 d pVirtA (← mulDiv64 (← loadU64 d pVirtA) liq' liq)
  storeU64 d pVirtB (← mulDiv64 (← loadU64 d pVirtB) liq' liq)
  storeU64 d pRefY (← mulDiv64 (← loadU64 d pRefY) liq' liq)
  storeU64 d pLiq liq'
  storeU64 q qUnlocked (unlocked - dl)
  let bump ← loadU8 d pBump
  let auth ← acct a0 2
  payOut (← acct a0 11) (← acct a0 7) (← acct a0 5) (← acct a0 9) auth outA (← loadU8 d pDecA) extras a0 nA pool bump
  payOut (← resolveAt (← acct a0 12) a0) (← acct a0 8) (← acct a0 6) (← acct a0 10) auth outB (← loadU8 d pDecB)
    extrasB a0 nB pool bump

@[noinline] def claimFees (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 3) Err.invalidInstructionData
  let nA := (← loadU8 ix 1).toUInt64
  let nB := (← loadU8 ix 2).toUInt64
  let extras ← positionAccounts a0 progId n (nA + nB)
  let extrasB ← skipN extras nA
  let pool ← acct a0 1
  let position ← acct a0 3
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  settle d q
  let fA ← loadU64 q qPendA
  let fB ← loadU64 q qPendB
  -- never more than the pool credited to positions and holds for them
  storeU64 d pOwedA (← checkedSub64 (← loadU64 d pOwedA) fA E.math)
  storeU64 d pOwedB (← checkedSub64 (← loadU64 d pOwedB) fB E.math)
  storeU64 q qPendA 0
  storeU64 q qPendB 0
  let bump ← loadU8 d pBump
  let auth ← acct a0 2
  payOut (← acct a0 11) (← acct a0 7) (← acct a0 5) (← acct a0 9) auth fA (← loadU8 d pDecA) extras a0 nA pool bump
  payOut (← resolveAt (← acct a0 12) a0) (← acct a0 8) (← acct a0 6) (← acct a0 10) auth fB (← loadU8 d pDecB)
    extrasB a0 nB pool bump

/-- One side of an adjustment: the reserve at `off` becomes `target`, by pulling the difference from the holder
(what arrives counts) or paying it to them. -/
@[noinline] def adjustSide (a0 pool : AccountView) (off target : UInt64) (iMint iVault iUser iProg : UInt64)
    (decOff extras nX : UInt64) : SolanaM Unit := do
  let d := AccountView.dataPtr pool
  let res ← loadU64 d off
  let prog ← resolveAt (← acct a0 iProg) a0
  let mint ← acct a0 iMint
  let vault ← acct a0 iVault
  let user ← acct a0 iUser
  let dec ← loadU8 d decOff
  if target > res then
    let r ← pullIn prog user mint vault a0 (target - res) dec extras a0 nX
    storeU64 d off (← checkedAdd64 res r)
  else
    storeU64 d off target
    payOut prog vault mint user (← acct a0 2) (res - target) dec extras a0 nX pool (← loadU8 d pBump)

@[noinline] def adjust (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 35) Err.invalidInstructionData
  let nA := (← loadU8 ix 33).toUInt64
  let nB := (← loadU8 ix 34).toUInt64
  let extras ← positionAccounts a0 progId n (nA + nB)
  let extrasB ← skipN extras nA
  let pool ← acct a0 1
  let position ← acct a0 3
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  -- only an adjustable pool, only by the holder of all of its liquidity, none of it locked
  SolanaM.require ((← loadU8 d pAdjust) == 1) E.notAdjustable
  SolanaM.require ((← loadU64 d pLiq) > 0) E.badParams
  SolanaM.require (adjustOk (← loadU8 d pAdjust) (← loadU64 d pPerm) (← loadU64 q qPerm) (← loadU64 q qVested)
    (← loadU64 q qUnlocked) (← loadU64 d pLiq)) E.locked
  requireSolvent d (← acct a0 7) (← acct a0 8)
  adjustSide a0 pool pResA (← loadU64 ix 1) 5 7 9 11 pDecA extras nA
  adjustSide a0 pool pResB (← loadU64 ix 9) 6 8 10 12 pDecB extrasB nB
  let vA ← loadU64 ix 17
  let vB ← loadU64 ix 25
  SolanaM.require ((← loadU64 d pResA) > 0 || (← loadU64 d pResB) > 0) E.badParams
  SolanaM.require ((← checkedAdd64 (← loadU64 d pResA) vA) > 0 && (← checkedAdd64 (← loadU64 d pResB) vB) > 0) E.badParams
  storeU64 d pVirtA vA
  storeU64 d pVirtB vB
  storeU64 d pRefY ((← loadU64 d pResB) + vB)
  storeU64 d pVa 0
  storeU64 d pVref 0

@[noinline] def lock (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 49) Err.invalidInstructionData
  SolanaM.require (n == 4) Err.notEnoughAccountKeys
  let owner := a0
  AccountView.requireNonDup owner
  let pool ← nextDistinct owner
  let position ← nextDistinct pool
  let nftAcct ← nextDistinct position
  checkPool pool progId
  requireHolder owner pool position nftAcct progId
  let d := AccountView.dataPtr pool
  let q := AccountView.dataPtr position
  let now ← nowPoint ((← loadU8 d pByTime) == 1)
  refreshVesting q now
  let perm ← loadU64 ix 1
  let cliffAmt ← loadU64 ix 9
  let per ← loadU64 ix 17
  let periods ← loadU64 ix 25
  let cliff0 ← loadU64 ix 33
  let freq ← loadU64 ix 41
  SolanaM.require (periods <= 65535) E.badParams
  let perAll ← mulDiv64 per periods 1
  let vest ← checkedAdd64 cliffAmt perAll
  let unlocked ← loadU64 q qUnlocked
  let (ok, unlocked', perm', vested') := lockStep unlocked (← loadU64 q qPerm) (← loadU64 q qVested) perm vest
  SolanaM.require ok E.locked
  if vest > 0 then
    let cliff := if cliff0 == 0 then now else cliff0
    SolanaM.require (cliff >= now && (periods == 0 || (freq > 0 && per > 0)) && (cliff > now || periods > 0)) E.badParams
    storeU64 q qCliff cliff
    storeU64 q qFreq freq
    storeU64 q qCliffAmt cliffAmt
    storeU64 q qPer per
    storeU64 q qPeriods periods
    storeU64 q qReleased 0
  storeU64 q qVested vested'
  storeU64 q qPerm perm'
  storeU64 d pPerm (← checkedAdd64 (← loadU64 d pPerm) perm)
  storeU64 q qUnlocked unlocked'

/-- ClaimProtocol: the protocol fee of one token (`side` 0: A, 1: B) to the fee destination: a token account of the
mint whose owner is the key `(w0, w1, w2, w3)` this build pins. Anyone may send it. -/
@[noinline] def claimProtocol (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) (w0 w1 w2 w3 : UInt64) :
    SolanaM Unit := do
  SolanaM.require (ixLen >= 3) Err.invalidInstructionData
  let nX := (← loadU8 ix 2).toUInt64
  SolanaM.require (n == 6 + nX) Err.notEnoughAccountKeys
  let pool := a0
  AccountView.requireNonDup pool
  let auth ← nextDistinct pool
  let mint ← nextDistinct auth
  let vault ← nextDistinct mint
  let dest ← nextDistinct vault
  let prog ← nextDistinct dest
  checkTokenOr2022Prog prog
  let extras ← AccountView.nextCursor prog
  checkPool pool progId
  requireRecorded pool auth pAuth E.badPool
  let side ← loadU8 ix 1
  SolanaM.require (side <= 1) E.badParams
  requireRecorded pool mint (if side == 0 then pMintA else pMintB) E.badPool
  requireRecorded pool vault (if side == 0 then pVaultA else pVaultB) E.badPool
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mint) (AccountView.keyPtr prog)) E.badMint
  -- the destination: a token account of this mint owned by the fee destination
  SolanaM.require ((← AccountView.dataLen dest) >= 165) E.badVault
  let t := AccountView.dataPtr dest
  SolanaM.require (← pubkeyEq t (AccountView.keyPtr mint)) E.badVault
  SolanaM.require ((← loadU64 t 32) == w0 && (← loadU64 t 40) == w1 && (← loadU64 t 48) == w2 &&
    (← loadU64 t 56) == w3) E.badVault
  let d := AccountView.dataPtr pool
  let off := if side == 0 then pProtoA else pProtoB
  let amount ← loadU64 d off
  storeU64 d off 0
  payOut prog vault mint dest auth amount (← loadU8 d (if side == 0 then pDecA else pDecB)) extras a0 nX pool
    (← loadU8 d pBump)

/-- The LP fee rate of a swap now, after the dynamic fee's references are brought up to `ts` (unix seconds). -/
@[noinline] def swapRate (d : Ptr) (now ts : UInt64) : SolanaM UInt64 := do
  let base ← Fees.baseFee (← loadU8 d pSched) (← loadU64 d pCliff) (← loadU64 d pPeriods) (← loadU64 d pFreq)
    (← loadU64 d pRed) (← loadU64 d pAct) now
  if (← loadU8 d pDyn) == 0 then return Fees.lpRate base 0
  let last ← loadU64 d pLastUp
  let elapsed := if ts > last then ts - last else 0
  if elapsed >= (← loadU16 d pFilter).toUInt64 then
    storeU64 d pRefY ((← loadU64 d pResB) + (← loadU64 d pVirtB))
    let vref ← if elapsed < (← loadU16 d pDecay).toUInt64 then
        mulDiv64 (← loadU64 d pVa) (← loadU16 d pDynRed).toUInt64 10000
      else pure 0
    storeU64 d pVref vref
  let var ← Fees.variableFee (← loadU64 d pVa) (← loadU32 d pVfc).toUInt64
  return Fees.lpRate base var

/-- Price change between two effective B reserves (√price at a liquidity), in bins of one basis point of price:
`2 · (max/min − 1) · 10^4`, rounded down. -/
@[inline] def deltaBins (x y : UInt64) : SolanaM UInt64 := do
  let hi := if x > y then x else y
  let lo := if x > y then y else x
  if lo == 0 then return 16777215
  mulDiv64 (hi - lo) 20000 lo

/-- After a swap that took the effective B reserve from `yOld` to `yNew`: the volatility accumulator. -/
@[noinline] def swapAfter (d : Ptr) (yOld yNew ts : UInt64) : SolanaM Unit := do
  if (← loadU8 d pDyn) == 0 then return ()
  let db ← deltaBins yNew (← loadU64 d pRefY)
  let maxVa := (← loadU32 d pMaxVa).toUInt64
  let v := (← loadU64 d pVref) + (if db > maxVa then maxVa else db) * 10000
  storeU64 d pVa (if v > maxVa then maxVa else v)
  if (← deltaBins yOld yNew) > 0 then storeU64 d pLastUp ts

/-- The swap's books: the reserves, the LP fee to the fee token's accumulator, the protocol fee. -/
@[noinline] def swapBooks (d : Ptr) (aToB feeOnInput : Bool) (newIn newOut lpFee protoFee : UInt64) : SolanaM Unit := do
  storeU64 d (if aToB then pResA else pResB) newIn
  storeU64 d (if aToB then pResB else pResA) newOut
  let feeIsA := if feeOnInput then aToB else !aToB
  creditLp d (if feeIsA then pAccA else pAccB) (if feeIsA then pOwedA else pOwedB) lpFee (← loadU64 d pLiq)
  let po := if feeIsA then pProtoA else pProtoB
  storeU64 d po (← checkedAdd64 (← loadU64 d po) protoFee)

@[noinline] def swap (a0 : AccountView) (progId ix : Ptr) (ixLen n : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 20) Err.invalidInstructionData
  let nIn := (← loadU8 ix 18).toUInt64
  let nOut := (← loadU8 ix 19).toUInt64
  SolanaM.require (n == 11 + nIn + nOut) Err.notEnoughAccountKeys
  let user := a0
  AccountView.requireNonDup user
  let pool ← nextDistinct user
  let auth ← nextDistinct pool
  let mintIn ← nextDistinct auth
  let mintOut ← nextDistinct mintIn
  let vaultIn ← nextDistinct mintOut
  let vaultOut ← nextDistinct vaultIn
  let userIn ← nextDistinct vaultOut
  let userOut ← nextDistinct userIn
  let progIn ← nextDistinct userOut
  checkTokenOr2022Prog progIn
  let progOut0 ← AccountView.nextCursor progIn
  let progOut ← tokenProgramAt progOut0 9 progIn 9 progIn
  let extras ← AccountView.nextCursor progOut0
  let extrasOut ← skipN extras nIn
  SolanaM.require (← AccountView.isSigner user) Err.missingRequiredSignature
  checkPool pool progId
  requireRecorded pool auth pAuth E.badPool
  let dir ← loadU8 ix 1
  let amountIn ← loadU64 ix 2
  SolanaM.require (amountIn > 0 && dir <= 1) E.badParams
  let aToB := dir == 0
  let d := AccountView.dataPtr pool
  requireRecorded pool mintIn (if aToB then pMintA else pMintB) E.badPool
  requireRecorded pool mintOut (if aToB then pMintB else pMintA) E.badPool
  requireRecorded pool vaultIn (if aToB then pVaultA else pVaultB) E.badPool
  requireRecorded pool vaultOut (if aToB then pVaultB else pVaultA) E.badPool
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mintIn) (AccountView.keyPtr progIn)) E.badMint
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mintOut) (AccountView.keyPtr progOut)) E.badMint
  let now ← nowPoint ((← loadU8 d pByTime) == 1)
  SolanaM.require (now >= (← loadU64 d pAct)) E.notActive
  if aToB then requireSolvent d vaultIn vaultOut else requireSolvent d vaultOut vaultIn
  let ts ← nowPoint true
  let lp ← swapRate d now ts
  let mode ← loadU8 d pMode
  let feeOnInput := mode != 0 && !aToB
  let yOld := (← loadU64 d pResB) + (← loadU64 d pVirtB)
  let netIn ← pullIn progIn userIn mintIn vaultIn user amountIn (← loadU8 d (if aToB then pDecA else pDecB)) extras a0 nIn
  SolanaM.require (netIn > 0) E.slippage
  let (out, newIn, newOut, lpFee, protoFee) ← swapStep (← loadU64 d (if aToB then pResA else pResB))
    (← loadU64 d (if aToB then pResB else pResA)) (← loadU64 d (if aToB then pVirtA else pVirtB))
    (← loadU64 d (if aToB then pVirtB else pVirtA)) netIn lp (Fees.protocolRate lp) (← loadU16 d pComp).toUInt64 feeOnInput
  -- Compounding may increase the effective input beyond the curve denominator.
  let _ ← checkedAdd64 newIn (← loadU64 d (if aToB then pVirtA else pVirtB))
  swapBooks d aToB feeOnInput newIn newOut lpFee protoFee
  let before ← amountOf userOut
  payOut progOut vaultOut mintOut userOut auth out (← loadU8 d (if aToB then pDecB else pDecA)) extrasOut a0 nOut pool
    (← loadU8 d pBump)
  let after ← amountOf userOut
  -- Reject a falling destination balance before unsigned subtraction.
  SolanaM.require (after >= before) E.slippage
  let got := after - before
  SolanaM.require (got >= (← loadU64 ix 10)) E.slippage
  swapAfter d yOld ((← loadU64 d pResB) + (← loadU64 d pVirtB)) ts

/-- The program, with the protocol fee destination `(w0, w1, w2, w3)`. -/
@[inline] def run (w0 w1 w2 w3 : UInt64) (input : Ptr) : SolanaM Unit := do
  let (n, a0, ix, progId) ← Input.parseIxOnly input
  SolanaM.require (ix.len >= 1) Err.invalidInstructionData
  let op ← loadU8 ix.ptr 0
  if op == 0 then createPool a0 progId ix.ptr ix.len n
  else if op == 1 then addLiquidity a0 progId ix.ptr ix.len n
  else if op == 2 then removeLiquidity a0 progId ix.ptr ix.len n
  else if op == 3 then swap a0 progId ix.ptr ix.len n
  else if op == 4 then claimFees a0 progId ix.ptr ix.len n
  else if op == 5 then lock a0 progId ix.ptr ix.len n
  else if op == 6 then claimProtocol a0 progId ix.ptr ix.len n w0 w1 w2 w3
  else if op == 7 then adjust a0 progId ix.ptr ix.len n
  else if op == 8 then createPosition a0 progId ix.ptr ix.len n
  else SolanaM.fail Err.invalidInstructionData

end LeanAmmV2
