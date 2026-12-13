// Copy of lean-launch/web/launch.js. Edit the original and copy it here.
// Lean Launch for a front end: the program's instructions, its two records, and every figure a page shows, as the
// program computes them (LeanLaunch/Program.lean; web/INTERFACE.md says the same in prose). One dependency,
// @solana/web3.js 1.x (PublicKey, TransactionInstruction). Amounts are BigInt in what the decoders return; builders
// take numbers, BigInts or decimal strings. web/test/launch.mjs checks this file against the LiteSVM run of the builds.
import { PublicKey, Keypair, TransactionInstruction, AddressLookupTableProgram, SystemProgram } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { decodeV2Fees, encodeV2Fees, validateV2Fees, validateV2Reserves } from './ammV2Fees.js';

const P = (k) => (k instanceof PublicKey ? k : new PublicKey(k));
export const TOKEN = P('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022 = P('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const SYSTEM = P('11111111111111111111111111111111');
export const ATA = P('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NATIVE_MINT = P('So11111111111111111111111111111111111111112');
export const RENT_SYSVAR = P('SysvarRent111111111111111111111111111111111');
export const COMPUTE_BUDGET = P('ComputeBudget111111111111111111111111111111');
export const LOADER_UPG = P('BPFLoaderUpgradeab1e11111111111111111111111');

export const LAUNCH_SIZE = 744, RECEIPT_SIZE = 80, VEST = 15768000n, MIN_SOL = 10000000n, MIN_USDC = 1000000n;
/** Announce's bounds: least tokens for the contributors and the pool; the window opens within MAX_DELAY seconds and
 * lasts at most MAX_LEN; the protocol's data account has at most MAX_PROTO bytes after its 45-byte header. */
export const MIN_PRESALE = 1000000n, MIN_POOL = 10000n, MAX_DELAY = 2592000n, MAX_LEN = 2592000n, MAX_PROTO = 1048576;
/** What a SOL Finalize lets the venue leave of the pool's share (lamports); it goes to the buyback address. */
export const SOL_DUST = 16n;
/** What each mainnet fee address must hold before the first Finalize (a part below the rent-exempt minimum to an
 * empty address fails). */
export const FEE_PREFUND = 1000000n;
export const ANNOUNCED = 1, FINALIZED = 2, RECLAIMED = 3;
export const KIND = { presale: 1, pool: 2, team: 3, protocol: 4 };
export const VENUE = { amm: 1, cpmm: 2, damm: 3 };
/** How the LP leaves at Finalize (`terms.lpLock`): locked for ever with its fee rights at the destination (CPMM, DAMM
 * v2), sent unlocked to the destination, or burned (the Lean AMM). */
export const LP = { locked: 0, unlocked: 1, burned: 2 };
/** Raydium's liquidity locking program (Burn & Earn) per cluster with its authority, and Metaplex. */
export const METAPLEX = P('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
export const MEMO = P('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
/** DAMM v2's fee bounds Announce takes (of 10^9): a base fee from 0.01% to 10%, a schedule starting at most at 50%
 * and lasting at most a day; the dynamic fee's fixed bin step. */
export const DAMM_FEE = { min: 100000n, max: 100000000n, maxStart: 500000000n, maxSpan: 86400n, denom: 1000000000n };
/** The lamports a CPMM or DAMM v2 Finalize lends the authority for the venue's rent and pool fee (the rest comes back); a cluster's
 * `NETS[...].lend` when it differs (devnet CPMM's pool fee is 1 SOL). */
export const LEND = 1000000000n;

/** Each build's addresses (LeanLaunch/Keys.lean, written from scripts/keys.mjs; make web-test checks they agree). */
export const NETS = {
  mainnet: {
    notice: 86400n, window: 172800n, usdc: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    // the fee: the two addresses the owner controls (scripts/keys.mjs MAINNET), treasury share and buyback share;
    // no USDC launches yet (turning them on: the two addresses' associated USDC accounts, and usdcLaunches true)
    treasury: '5nz2dksxmDg2wwbbTEdQuYsn6KgwWmgMxog4xeYqC61F', buyback: '5PHS2HPbzMHQ5PVWMJMdABqhUNoZdKvLjqDfybHdySk8',
    treasuryUsdc: '11111111111111111111111111111111', buybackUsdc: '11111111111111111111111111111111', usdcLaunches: false,
    amm: 'BgUcdcjV71LtCFMa8cKqa2EitBgVVuSsffxC9cs57ptN', cpmm: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
    cpmmConfig: 'D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2', cpmmAuth: 'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL',
    cpmmFee: 'DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8', damm: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
    dammAuth: 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC', dammEvent: '3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet',
    lock: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', lockAuth: '3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH',
    // Raydium CPMM's fee tiers (AmmConfig accounts) as of 2026-12-11: a page reads these, rather than scanning CPMM's
    // accounts (too many for a node to answer), and offers those that are, on chain, CPMM configs open to new pools
    cpmmTiers: ['LNmHRmMvk9kmtepfTSr98kqGLThd61kH1DPWf2cVRaC', 'vzuWpAaK5JxW5nuL5n6AsKJwcNb6KBKD7GGgXJEZNoB', '2LUhdN19zFJU7fUjWyRB5CfHmGSsA32NhL7qHmNj2rnB', '2fGXL8uhqxJ4tpgtosHZXT4zcQap6j62z3bMDxdkMvy5', '2vYYfNHJqfWMFNJThADkXPWTsLBcLjihAp9maaXpfMpa', '52MZUkNsRYzP4gn2mCaLTVtJQy2tpoF79hp5K1HhAxxX', '61GwTFRpjM3emvpnNoMT54oKnmjrQF6m1UQxmZRZQFRZ', '627Jx6eN61TrdgMFSQt1QxvAmYWHXmzVA8M9FsKFtdkX', '9UQpPzgjju8DhHGcdnGDuXck4VGnHzGhRxT2NmEr6aS8', '9bVov41zAY4L81MkFzqPYirqyh2jDktxys2RdDd6Y4vq', 'B5u5x9S5pyaJdonf7bXUiEnBfEXsJWhNxXfLGAbRFtg2', 'BgxH5ifebqHDuiADWKhLjXGP5hWZeZLoCdmeWJLkRqLP', 'BhH6HphjBKXu2PkUc2aw3xEMdUvK14NXxE5LbNWZNZAA', 'Bq9YmSkZ6f13L4rPsx9MxSXuyPfKCBbvrbvarKti1LdG', 'C7Cx2pMLtjybS3mDKSfsBj4zQ3PRZGkKt7RCYTTbCSx2', 'CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ', 'D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2', 'DDjMX8BNVQjprycffhhPFgWaL1SVx6nB8wBVrkcPaskt', 'ESLj2Rzmvn3RhDo4Z18hY1wYmGyC9xM4ZtRXhvoFkDAi', 'EUZHCdd8H7nueb2wLpxUqyuemdbe8TUxfCWcxVfARvgw', 'EwJc3KbDCfJyvCtTpLd58PMPkNBUMHnPioRLKHL3sQh1', 'FMmwToGqT9iwDgsqvzLg65vcKSzKme4szbWqX1kyCBCJ', 'G95xxie3XbkCqtE39GgQ9Ggc7xBC8Uceve7HFDEFApkc', 'GtdipqAcw8eAYxGcANs3vpN7UaN7UH7u89Kd8wPqLThd', 'GwHmAEmoVeF1UAhNcMsbGsEURUTvS4S1b2ZCr1CbAvP7', 'J8i7womMuz77H2TayV9bQ1FoxnD7nSDkaBNf5vjoBHjU'],
  },
  devnet: {
    notice: 60n, window: 600n, usdc: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    treasury: '9eGyw8gbxfdL4fCcoWZp5GpQ6Ls2QjEPk6ixqGj9msQ4', buyback: 'Gj2uVn22iZsiAUf5iB9LFg98xn8UWcyJ9VBeAZJit1QG',
    treasuryUsdc: 'GuQycsetax8ZkewGsTfa2dUegAJV98uj7ZwUQTdzSSFL', buybackUsdc: 'AACH4Mm9BAiGWY6QmGNd6bwYQH2WqHWSsDnti1eKGMPD', usdcLaunches: true,
    amm: 'HahrVLi2i6VpjhdfxMPhgbMTrfZqcosMGmov3YQ5qTLQ', cpmm: 'CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW',
    cpmmConfig: '9zSzfkYy6awexsHvmggeH36pfVUdDGyCcwmjT3AQPBj6', cpmmAuth: '7rQ1QFNosMkUCuh7Z7fPbTHvh73b68sQYdirycEzJVuw',
    cpmmFee: 'G11FKBRaAkHAKuLCgLM6K6NUc9rTjPAznRCjZifrTQe2', lend: 1200000000n, damm: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
    dammAuth: 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC', dammEvent: '3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet',
    lock: 'DLockwT7X7sxtLmGH9g5kmfcjaBtncdbUmi738m5bvQC', lockAuth: '7AFUeLVRjBfzqK3tTGw8hN48KLQWSk6DTE8xprWdPqix',
    cpmmTiers: ['9zSzfkYy6awexsHvmggeH36pfVUdDGyCcwmjT3AQPBj6'],
  },
};
/** The six program ids (the keypairs DEPLOY.md generated; deployed per DEPLOY.md). */
export const PROGRAM_IDS = {
  mainnet: { amm: 'FgaGBnR2mw3Yjqifmb78JXBpDXHH2FkxbCxutHBdx44N', cpmm: 'Hg6wmthzWZcsZAK2iq4kRSxYxVKLpyCgQGsfhbd3XLgd', damm: 'C6ajA8V37cYSuDwxaiegExSAZ5CZNghs2ToXQwDLYFsj' },
  devnet: { amm: 'BWrehXKKiqkMo3hdeBRZG5Y6ycDyd6br5H6myBzftsdz', cpmm: '13uzgVZ3NRvEVkLjioR7aVtPSaQ6Gz5PFfGLc6K53bz', damm: 'MtzDSP86sqUBHzSFayUE23MG6PfgoGYYE2ZvgF9v5dK' },
};
/** The cluster's address lookup table of `altAddresses(net)`, made and frozen once (DEPLOY.md); null until then. */
// (the v4 tables, mainnet AJEm4911… and devnet 9T4ks5mB…, lack the locking program and Metaplex)
export const ALTS = { mainnet: 'zUuxR62oX9oAEewDyX8ZgkwCcWsBt5o4hZR5Ch9BXqR', devnet: '5au8bW9zybU2DE9W1t4BLMKcdypJirRWbcUrh6o2exkR' };

/** The program's custom errors. */
export const ERRORS = {
  1: 'an account is not this launch\'s', 2: 'the receipt is another contributor\'s, or not open',
  3: 'the terms are out of the rules', 4: 'the mint has a mint or freeze authority, or an extension other than metadata',
  5: 'a token account the launch must hold is not plain, empty or its own, or (after the calls) a vault has a delegate or close authority', 6: 'the launch\'s authority signed',
  7: 'not open at this time or in this state', 8: 'under the minimum contribution (0.01 SOL, 1 USDC)',
  9: 'the other quote currency, or a USDC launch on a build that takes none (mainnet)', 10: 'the token account is not the payee\'s', 11: 'a venue account or fee destination is not the build\'s, or the pool is not fresh',
  12: 'the venue took less than offered (SOL: beyond 16 lamports)', 13: 'the LP, its fee key or the position NFT is not where the launch recorded, or not locked as recorded', 14: 'the vault does not hold the whole supply',
  15: 'a call did not move exactly what was asked', 16: 'the allocation table is not the whole supply, the team gets over 10%, or the contributors get under 10^6 base units or the pool under 10^4',
  17: 'the protocol program is not the upgradeable loader\'s, can still be upgraded, is over 1 MiB, or is not the pinned one', 18: 'the protocol program\'s bytes are not the pinned ones',
  19: 'a protocol account, or the LP\'s destination or its account, is not the recorded one', 20: 'the counters would pay back more than the launch holds',
  21: 'this launch stops at its hard cap, and it is full', 22: 'the pool or LP terms are out of the rules (Announce), or the recorded CPMM fee tier is not CPMM\'s or is closed to new pools (Finalize)',
  23: 'this deposit exceeds the remaining contribution limit for this wallet',
};

// ---------------------------------------------------------------- bytes

const enc = new TextEncoder();
const concat = (...ps) => { const o = new Uint8Array(ps.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of ps) { o.set(p, i); i += p.length; } return o; };
const u8 = (v) => Uint8Array.of(Number(v));
const uN = (v, n) => { const b = new Uint8Array(n); let x = BigInt(v); for (let i = 0; i < n; i++) { b[i] = Number(x & 255n); x >>= 8n; } if (x) throw new RangeError(`${v} does not fit ${n} bytes`); return b; };
const u64 = (v) => uN(v, 8);
const rd = (d, o, n = 8) => { let x = 0n; for (let i = n - 1; i >= 0; i--) x = (x << 8n) | BigInt(d[o + i]); return x; };
const key = (d, o) => new PublicKey(d.slice(o, o + 32));
const cmp = (a, b) => { for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
const zero = (d, o) => d.slice(o, o + 32).every((x) => x === 0);
const ix = (programId, keys, ...data) => new TransactionInstruction({ programId: P(programId),
  keys: keys.map(([k, isSigner, isWritable]) => ({ pubkey: P(k), isSigner: !!isSigner, isWritable: !!isWritable })), data: Buffer.from(concat(...data)) });

// ---------------------------------------------------------------- addresses

/** The launch's authority ["auth", launch] and its bump. */
export const authority = (launch, program) => PublicKey.findProgramAddressSync([enc.encode('auth'), P(launch).toBytes()], P(program));
/** The associated token account of `owner` for `mint` under `tokenProgram`. */
export const ata = (owner, mint, tokenProgram = TOKEN) => PublicKey.findProgramAddressSync([P(owner).toBytes(), P(tokenProgram).toBytes(), P(mint).toBytes()], ATA)[0];
/** Scheduled programs keep the same venues and use the treasury and buyback
 * recipients' canonical USDC accounts. Use the legacy net for the existing
 * frozen lookup table and this one for scheduled instructions only. */
export function scheduledNet() {
  const net = NETS.mainnet;
  return { ...net, usdcLaunches:true,
    treasuryUsdc:ata(net.treasury, net.usdc).toBase58(),
    buybackUsdc:ata(net.buyback, net.usdc).toBase58() };
}
/** A protocol's destination: [seed, [bump]] under the protocol program (null if those seeds give a point on the curve,
 * which the program does not test; read it from the record then). */
export const destination = (seed, bump, protocolProgram) => {
  try { return PublicKey.createProgramAddressSync([Uint8Array.from(seed), Uint8Array.of(bump)], P(protocolProgram)); } catch { return null; }
};
// a seed is a label (a short string) or a key
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' && s.length < 32 ? enc.encode(s) : P(s).toBytes())), P(prog))[0];

/** One seeded receipt for a capped sale. Its base signs every deposit, including setup.
 * The seed is exactly 32 ASCII bytes. Each byte keeps six bits of the launch address. */
export const walletSeed = (launch) => String.fromCharCode(...P(launch).toBytes().map((b) => 48 + (b & 63)));
export const walletReceipt = (launch, contributor, program) => PublicKey.createWithSeed(P(contributor), walletSeed(launch), P(program));

/** AllocateWithSeed assigns the account to the program as well. Fund just its rent shortfall.
 * A third party sending lamports to the address in advance does not prevent setup. */
export async function prepareWalletReceipt({ program, launch, contributor, rent, balance = 0n }) {
  const basePubkey = P(contributor), accountPubkey = await walletReceipt(launch, contributor, program);
  if (BigInt(rent) <= 0n || BigInt(balance) < 0n) throw new RangeError('Invalid receipt funding');
  const shortfall = BigInt(rent) - BigInt(balance);
  const ixs = shortfall > 0n ? [SystemProgram.transfer({ fromPubkey: basePubkey, toPubkey: accountPubkey, lamports: shortfall })] : [];
  ixs.push(SystemProgram.allocate({ accountPubkey, basePubkey, seed: walletSeed(launch), space: RECEIPT_SIZE, programId: P(program) }));
  return { receipt: accountPubkey, ixs };
}

// Public project profiles for existing tokens. Without a protocol, the unused hash and seed
// hold a tagged, zero-padded locator. There is no host or user-controlled URL in the record.
// LLP1 uses a presale image, LLD1 keeps the token image. See INTERFACE.md.
const PROFILE = /^LL[PD]1:(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58}|m\/[a-f0-9]{16})$/;
export function encodeProfile(ref) {
  const out = new Uint8Array(64);
  if (ref == null) return out;
  if (typeof ref !== 'string' || !PROFILE.test(ref)) throw new Error('Invalid presale profile reference.');
  out.set(enc.encode(ref));
  return out;
}
function profileOf(d) {
  if (d[504] !== 76 || d[505] !== 76 || d[466] || d[467] || !zero(d, 536)) return null;
  const bytes = concat(d.slice(504, 536), d.slice(568, 600));
  const ref = String.fromCharCode(...bytes).replace(/\0+$/, '');
  return PROFILE.test(ref) ? ref : null;
}

// ---------------------------------------------------------------- records

const MAGIC_L = 0x3148434e55414c4cn, MAGIC_R = 0x3130545043524c4cn;
/** A launch record (744 bytes), or null. `key` (optional) is kept as `key`. */
export function decodeLaunch(data, k = null) {
  const d = Uint8Array.from(data);
  if (d.length !== LAUNCH_SIZE || rd(d, 0) !== MAGIC_L) return null;
  const table = [];
  for (let i = 0; i < 6; i++) { const kind = d[352 + 16 * i]; if (kind) table.push({ kind, amount: rd(d, 360 + 16 * i) }); }
  const hasProto = !zero(d, 472);
  const walletCapBps = d[10] === 4 ? Number(rd(d,14,2)) : 0;
  const storedCap = rd(d,356,4) | (rd(d,372,4) << 32n);
  const soft = rd(d,208), raised = rd(d,256);
  if (walletCapBps && (walletCapBps > 10000 || !storedCap || storedCap !== openingCap(soft,walletCapBps))) return null;
  const terms = decodeTerms(d.slice(600, 708));
  if (d[10] === 4) {
    // The last Announce slice becomes the USDC position after settlement.
    // Persistent curve terms use spare allocation table and seed padding.
    const bytes = concat(d.slice(602,644), ...[388,404,420,436,468].map(i=>d.slice(i,i+4)), new Uint8Array(12));
    if (d[465] > 1) return null;
    if (bytes.some(Boolean)) {
      try { terms.ammV2Fees = decodeV2Fees(bytes); } catch { return null; }
      for (const name of dammFields) delete terms[name];
    }
  }
  // Venue 4 keeps the position separate from the USDC vault used for claims.
  const settledV2 = d[10] === 4 && d[11] === FINALIZED;
  if (settledV2 && d[9] === 1) terms.config = null;
  return {
    key: k && P(k), bump: d[8], quote: d[9], venue: d[10], state: d[11], decimals: d[12], quoteDecimals: d[13],
    mint: key(d, 16), vault: key(d, 48), quoteVault: d[9] ? key(d, 80) : null, launcher: key(d, 112), team: key(d, 144),
    announced: rd(d, 176), start: rd(d, 184), end: rd(d, 192), deadline: rd(d, 200), soft: rd(d, 208), hard: rd(d, 216),
    walletCap: walletCapBps ? openingCap(raised > soft ? raised : soft,walletCapBps) : storedCap,
    ...(d[10] === 4 ? {walletCapBps} : {}), projectRef: hasProto ? null : profileOf(d),
    tPresale: rd(d, 224), tPool: rd(d, 232), tTeam: rd(d, 240), vest: rd(d, 248), raised: rd(d, 256), open: rd(d, 264),
    used: rd(d, 272), opened: rd(d, 280), paidBack: rd(d, 288), claimed: rd(d, 296), teamClaimed: rd(d, 304), base: rd(d, 312),
    pool: zero(d, 320) ? null : key(d, 320), table, poolBps: rd(d, 448), tProtocol: rd(d, 456),
    protocol: hasProto ? { program: key(d, 472), hash: d.slice(504, 536), destination: key(d, 536), seed: d.slice(568, 568 + d[466]),
      destBump: d[467], mintMode: d[464] } : null,
    terms, lpDone: d[708],
    ...(d[10] === 4 ? { position: settledV2 ? key(d, d[9] ? 676 : 80) : null, mintMode:d[464], customToken:!!d[465] } : {}),
    // where the LP's fee rights are once out: the position NFT's mint (DAMM v2), the fee key's (CPMM, locked), the LP mint
    lpKey: zero(d, 712) ? null : key(d, 712),
  };
}
/** The pool and LP terms (Announce's data 196–304, the record's 600–708). */
export function decodeTerms(t, venue) {
  const d = Uint8Array.from(t);
  if (venue === 4) {
    if (d.length !== 108) throw new Error('Expected 108 bytes of pool terms.');
    const bytes = concat(d.slice(2,44),d.slice(76));
    return { fill:d[0], lpLock:d[1], lpDest:zero(d,44) ? null : key(d,44),
      ...bytes.some(Boolean) ? { ammV2Fees:decodeV2Fees(bytes) } : {} };
  }
  return { fill: d[0], lpLock: d[1], collect: d[2], dynamicFee: d[3], periods: Number(rd(d, 4, 2)), cliff: rd(d, 6), period: rd(d, 14), reduction: rd(d, 22),
    filter: Number(rd(d, 30, 2)), decay: Number(rd(d, 32, 2)), dynReduction: Number(rd(d, 34, 2)), maxVolatility: Number(rd(d, 36, 4)), variableFeeControl: Number(rd(d, 40, 4)),
    lpDest: zero(d, 44) ? null : key(d, 44), config: zero(d, 76) ? null : key(d, 76) };
}
/** The terms' 108 bytes. `t`: { fill, lpLock, lpDest, config, collect, dynamicFee, periods, cliff, period, reduction,
 * filter, decay, dynReduction, maxVolatility, variableFeeControl } (absent: 0 / none). */
export function encodeTerms(t = {}) {
  const k = (v) => (v ? P(v).toBytes() : new Uint8Array(32));
  if (Object.hasOwn(t,'ammV2Fees')) {
    if (checkPoolTerms(4,t)) throw new Error('Invalid or conflicting Lean AMM v2 terms.');
    const b = encodeV2Fees(t.ammV2Fees);
    return concat(u8(t.fill ?? 0), u8(t.lpLock ?? 0), b.slice(0,42), k(t.lpDest), b.slice(42));
  }
  return concat(u8(t.fill ?? 0), u8(t.lpLock ?? 0), u8(t.collect ?? 0), u8(t.dynamicFee ?? 0), uN(t.periods ?? 0, 2), u64(t.cliff ?? 0), u64(t.period ?? 0),
    u64(t.reduction ?? 0), uN(t.filter ?? 0, 2), uN(t.decay ?? 0, 2), uN(t.dynReduction ?? 0, 2), uN(t.maxVolatility ?? 0, 4), uN(t.variableFeeControl ?? 0, 4),
    k(t.lpDest), k(t.config));
}
/** Meteora's recommended dynamic fee terms for a base fee (of 10^9), as its SDK's getDynamicFeeParams: the
 * variable fee at most a fifth of the base fee at a 15% price move. */
export function dynamicFeeTerms(baseNumerator) {
  const ONE = 1n << 64n, BIN = 1844674407370955n;
  const sqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  const sqrtRatio = sqrt((11500n * ONE * ONE) / 10000n); // sqrt(1.15) in Q64
  const maxVolatility = ((sqrtRatio - ONE) / BIN) * 2n * 10000n;
  const square = (maxVolatility * 1n) ** 2n;
  const maxDyn = (B(baseNumerator) * 20n) / 100n;
  const vFee = maxDyn * 100000000000n - 99999999999n;
  return { filter: 10, decay: 120, dynReduction: 5000, maxVolatility: Number(maxVolatility), variableFeeControl: Number(vFee / square) };
}
const dammFields = ['collect','dynamicFee','periods','cliff','period','reduction','filter','decay','dynReduction','maxVolatility','variableFeeControl'];
const nativeFields = new Set(['fill','lpLock','lpDest','config','ammV2Fees',...dammFields]);
/** Announce's rules on the pool and LP terms for a venue (null when they pass, else 22), as `poolTerms`. */
export function checkPoolTerms(venue, t = {}) {
  if (Object.hasOwn(t,'ammV2Fees')) {
    if (venue !== 4) return 22;
    try { validateV2Fees(t.ammV2Fees); } catch { return 22; }
  }
  if (venue === 4 && (Object.keys(t).some(k => !nativeFields.has(k)) ||
      ![0,1].includes(t.fill ?? 0) || ![0,1].includes(t.lpLock ?? 0))) return 22;
  const lock = t.lpLock ?? 0, cliff = B(t.cliff ?? 0), periods = B(t.periods ?? 0), period = B(t.period ?? 0), red = B(t.reduction ?? 0);
  if ((t.fill ?? 0) > 1) return 22;
  if (venue === 1 ? !(lock === 1 || lock === 2) : lock > 1) return 22;
  if ((lock === 2) !== !t.lpDest) return 22;
  if ((venue === 2) !== !!t.config) return 22;
  if (venue !== 3) return dammFields.some(k => t[k] && B(t[k]) !== 0n) ? 22 : null;
  if ((t.collect ?? 0) > 1 || (t.dynamicFee ?? 0) > 1 || cliff < DAMM_FEE.min || cliff > DAMM_FEE.maxStart) return 22;
  if (periods === 0n && period === 0n && red === 0n) { if (cliff > DAMM_FEE.max) return 22; }
  else {
    if (!(periods && period && period <= DAMM_FEE.maxSpan && red && red < cliff) || periods * period > DAMM_FEE.maxSpan || red * periods >= cliff) return 22;
    const last = cliff - red * periods;
    if (last < DAMM_FEE.min || last > DAMM_FEE.max) return 22;
  }
  const dyn = [t.filter ?? 0, t.decay ?? 0, t.dynReduction ?? 0, t.maxVolatility ?? 0, t.variableFeeControl ?? 0];
  if (t.dynamicFee) { if (!(dyn[0] < dyn[1] && dyn[2] < 10000 && dyn[3] <= 0xffffff && dyn[4] <= 0xffffff)) return 22; }
  else if (dyn.some((x) => x !== 0)) return 22;
  return null;
}
/** The DAMM v2 pool's base fee (of 10^9) `secs` seconds after it opens, under the terms' linear schedule. */
export const dammFeeAt = (t, secs) => { const c = B(t.cliff); if (!t.periods || !t.period) return c; const n = B(secs) / B(t.period); return c - B(t.reduction) * (n < B(t.periods) ? n : B(t.periods)); };
/** A receipt (80 bytes), or null. */
export function decodeReceipt(data, k = null) {
  const d = Uint8Array.from(data);
  if (d.length !== RECEIPT_SIZE || rd(d, 0) !== MAGIC_R) return null;
  return { key: k && P(k), launch: key(d, 8), contributor: key(d, 40), amount: rd(d, 72) };
}
/** Filters for getProgramAccounts: every announced launch, and a contributor's receipts of a launch. */
export const launchFilters = () => [{ dataSize: LAUNCH_SIZE }, { memcmp: { offset: 0, bytes: 'DmBj7UCX2BA' /* base58 "LLAUNCH1" */ } }];
export const receiptFilters = (launch, contributor) => [{ dataSize: RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: P(launch).toBase58() } },
  ...(contributor ? [{ memcmp: { offset: 40, bytes: P(contributor).toBase58() } }] : [])];

// ---------------------------------------------------------------- figures

const B = (v) => BigInt(v);
const min = (a, b) => (a < b ? a : b);
export const usedOf = (L) => (L.state === FINALIZED ? L.used : min(L.raised, L.hard));
export const fee = (used) => B(used) / 20n;
export const treasuryCut = (used) => fee(used) / 2n;
export const buybackCut = (used) => fee(used) - treasuryCut(used);
/** The pool's quote, and the protocol's, from `used`. */
export const poolQuote = (L, used = usedOf(L)) => (L.protocol ? (B(used) * L.poolBps) / 10000n : B(used) - fee(used));
export const protocolQuote = (L, used = usedOf(L)) => B(used) - fee(used) - poolQuote(L, used);
/** What a receipt of `amount` gets at Claim: tokens and quote back (the part above the hard cap, pro rata). */
export function shares(L, amount, used = usedOf(L)) {
  const a = B(amount);
  if (L.raised === 0n) return { tokens: 0n, back: 0n, used: 0n };
  const tokens = (a * L.tPresale) / L.raised, back = (a * (L.raised - B(used))) / L.raised;
  return { tokens, back, used: a - back };
}
/** The team's vested tokens at `now`, and what is claimable. */
export function vested(L, now) {
  const el = B(now) <= L.opened ? 0n : B(now) - L.opened;
  const v = L.state === FINALIZED ? (L.tTeam * min(el, L.vest)) / L.vest : 0n;
  return { vested: v, claimable: v > L.teamClaimed ? v - L.teamClaimed : 0n, fullAt: L.opened + L.vest };
}
export const refundable = (L, now) => L.state !== FINALIZED && ((B(now) >= L.end && L.raised < L.soft) || B(now) >= L.deadline);
/** Is a launch that stops at its hard cap full (no more contributions)? */
export const full = (L) => L.terms?.fill === 1 && L.raised >= L.hard;
/** What a contribution of `amount` takes: all of it, or (stopping at the hard cap) at most what is left under it. */
export const takes = (L, amount) => (L.terms?.fill === 1 ? min(B(amount), L.hard > L.raised ? L.hard - L.raised : 0n) : B(amount));
/** The launch's phase at `now`: notice, open, finalize, refund, claim or reclaimed (a launch that stops at its hard
 * cap is in finalize as soon as it is full on legacy releases). Set scheduled from the verified launch program, never from user-supplied metadata. */
export function phase(L, now) {
  const t = B(now);
  if (L.state === FINALIZED) return 'claim';
  if (L.state === RECLAIMED) return 'reclaimed';
  if (t < L.start) return 'notice';
  if (t < L.end && !full(L)) return 'open';
  if (t < L.end && L.scheduled === true) return 'filled';
  return refundable(L, t) ? 'refund' : 'finalize';
}
/** The contributors' price, in quote base units per token base unit, as [numerator, denominator]; and the pool's. */
export const price = (L, used = usedOf(L)) => ({ presale: [B(used), L.tPresale], pool: [poolQuote(L, used), L.tPool] });
/** A proportional limit uses gross deposits before the current contribution,
 * with the soft cap as a floor. Its opening value also bounds the minimum. */
export function openingCap(soft, bps) {
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000) throw new RangeError('Wallet share must be 1 to 10,000 basis points.');
  const base = B(soft);
  if (base < 0n || base >= 1n << 64n) throw new RangeError('Invalid wallet limit base.');
  return base * BigInt(bps) / 10000n;
}
export function effectiveMinimum(l) {
  const minimum = l.quote ? MIN_USDC : MIN_SOL;
  return l.walletCapBps ? min(minimum,openingCap(l.soft,l.walletCapBps)) : minimum;
}
export function walletCapAt(l, raised = l.raised) {
  return l.walletCapBps ? openingCap(B(raised) > B(l.soft) ? raised : l.soft,l.walletCapBps) : B(l.walletCap ?? 0n);
}
/** Preview the amount accepted into one wallet's receipt. Limits apply to gross deposits
 * after any global hard-cap clipping and before settlement or refunds. */
export function contribution(L, request, previous = 0n) {
  const amount = B(request), old = B(previous), cap = walletCapAt(L);
  const minimum = effectiveMinimum(L);
  const remaining = cap ? (cap > old ? cap - old : 0n) : null;
  const accepted = takes(L, amount);
  const error = amount <= 0n || amount >= 2n ** 64n || old < 0n ? 3 :
    remaining === 0n ? 23 : amount < minimum && amount !== remaining ? 8 :
    accepted <= 0n ? 21 : remaining !== null && accepted > remaining ? 23 :
    old + accepted >= 2n ** 64n || L.raised + accepted >= 2n ** 64n ? 3 : null;
  const after = error ? 0n : accepted;
  return { amount, previous: old, accepted: after, remaining,
    remainingAfter: remaining === null ? null : error ? remaining : walletCapAt(L,L.raised + after) - old - after, error };
}

/** The supply and each allocation's share of it, in basis points (rounded down). */
export function allocations(L) {
  const supply = L.tPresale + L.tPool + L.tTeam + L.tProtocol;
  return { supply, entries: L.table.map((e) => ({ ...e, bps: supply ? (e.amount * 10000n) / supply : 0n })) };
}
/** Announce's rules on the terms, as the program checks them (null when they pass, else the error code). */
export function checkTerms({ now, notice, start, end, soft, hard, poolBps, table, supply, protocol, protocolDataLen }) {
  const t = { 1: 0n, 2: 0n, 3: 0n, 4: 0n };
  for (const [k, n] of table) { if (k === 0) { if (B(n) !== 0n) return 16; } else if (k > 4) return 16; else t[k] += B(n); }
  if (protocol && protocolDataLen !== undefined && (protocolDataLen < 45 || protocolDataLen - 45 > MAX_PROTO)) return 17;
  if (!(B(start) >= B(now) + B(notice) && B(end) > B(start) && B(start) - B(now) <= MAX_DELAY && B(end) - B(start) <= MAX_LEN)
    || !(B(soft) > 0n && B(soft) <= B(hard))) return 3;
  if (!(t[1] >= MIN_PRESALE && t[2] >= MIN_POOL) || t[1] + t[2] + t[3] + t[4] !== B(supply) || t[3] > B(supply) / 10n) return 16;
  if (!(B(poolBps) > 0n && B(poolBps) <= 9500n && t[2] === (t[1] * B(poolBps)) / 10000n)) return 3;
  if (!protocol && (t[4] !== 0n || B(poolBps) !== 9500n)) return 16;
  return null;
}

// ---------------------------------------------------------------- instructions

/** SystemProgram.createAccount for the launch (744 bytes) or a receipt (80), owned by the program. */
export const createAccount = ({ from, account, space, program, lamports }) =>
  ix(SYSTEM, [[from, 1, 1], [account, 1, 1]], Uint8Array.of(0, 0, 0, 0), u64(lamports), u64(space), P(program).toBytes());
/** ComputeBudget: a heap frame and a unit limit (Finalize wants 256 KB and 1,400,000). */
export const computeBudget = (units = 1400000, heap = 262144) => [ix(COMPUTE_BUDGET, [], u8(1), uN(heap, 4)), ix(COMPUTE_BUDGET, [], u8(2), uN(units, 4))];

/** Announce. `table`: up to six [kind, amount]; `terms`: the pool and LP terms (`encodeTerms`); `protocol`: { program,
 * hash (32 bytes), seed (≤ 32 bytes), bump, mintMode, programData? } or null (the program must be the upgradeable loader's, frozen, of those bytes:
 * Announce checks it). The vault and the USDC quote vault default to the authority's associated accounts. A launch
 * with no team share may name the launcher as `team`. */
export function announce(a) {
  if (a.venue != null && !Object.values(VENUE).includes(a.venue)) throw new Error('Use a supported venue or announceV2.');
  if (Object.hasOwn(a.terms ?? {},'ammV2Fees') || a.customToken || a.walletCapBps || a.mintMode === 2 || a.protocol?.mintMode === 2)
    throw new Error('Custom pool and token terms require a verified announceV2 release.');
  const cap = B(a.walletCap ?? 0n);
  if (cap && (cap < (a.quote ? MIN_USDC : MIN_SOL) || cap > B(a.hard))) throw new RangeError('Wallet limit outside the sale bounds.');
  if (a.protocol && a.projectRef != null) throw new Error('A protocol launch uses its token metadata.');
  const profile = encodeProfile(a.projectRef);
  const [auth, bump] = authority(a.launch, a.program);
  const tp = P(a.tokenProgram ?? TOKEN), x = a.protocol;
  const vault = a.vault ?? ata(auth, a.mint, tp);
  const table = [...a.table]; while (table.length < 6) table.push([0, 0]);
  if (table.length > 6) throw new RangeError('six allocations at most');
  const seed = profile.slice(32); if (x) seed.set(x.seed);
  const data = concat(u8(a.quote ? 1 : 0), u8(a.bump ?? bump), u64(a.start), u64(a.end), u64(a.soft), u64(a.hard), u64(a.poolBps ?? 9500),
    u8(x ? x.mintMode ?? 0 : 0), u8(0), u8(x ? x.seed.length : 0), u8(x ? x.bump : 0),
    ...table.map(([k, n]) => concat(u8(k), u64(n))), x ? P(x.program).toBytes() : new Uint8Array(32), x ? Uint8Array.from(x.hash) : profile.slice(0, 32), seed,
    encodeTerms(a.terms), cap ? u64(cap) : new Uint8Array());
  const keys = [[a.launch, 1, 1], [a.launcher, 1, 0], [a.launcherToken, 0, 1], [vault, 0, 1], [a.mint, 0, 0], [auth, 0, 0], [tp, 0, 0], [a.team, 0, 0]];
  if (a.quote) keys.push([a.quoteVault ?? ata(auth, a.usdc), 0, 1], [a.usdc, 0, 0]);
  // CPMM: the fee tier the terms name (only CPMM's terms name one), which Announce checks
  if (a.terms?.config) keys.push([a.terms.config, 0, 0]);
  if (x) keys.push([x.program, 0, 0], [x.programData ?? programData(x.program), 0, 0]);
  return ix(a.program, keys, data);
}

/** Both record reads and instruction construction check terms against the
 * selected release. Never substitute a 1% pool for a requested schedule. */
export function checkV2Sale(sale, configurableFees) {
  // A typo on the outer object must not turn a creator's intended
  // schedule into the deployed program's fixed rate.
  const misplaced = Object.keys(sale).find(k => /^(?:ammV2Fees|fee|feeBps|lpFee.*|swapFee.*|tradingFee.*|dynamicFee.*|feeRate.*|feeSchedule.*|feePct|amm_v2_fees|fee_bps|lp_fee.*|swap_fee.*|trading_fee.*|dynamic_fee.*)$/i.test(k));
  if (misplaced) throw new Error('Move ' + misplaced + ' into terms.ammV2Fees using the native fee schema.');
  const bps = sale.walletCapBps ?? 0;
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000 || (bps && !configurableFees))
    throw new Error('Wallet share does not match the Fair Launch program.');
  const fees = sale.terms?.ammV2Fees;
  if (typeof configurableFees !== 'boolean' || !!fees !== configurableFees ||
      Object.hasOwn(sale.terms ?? {},'ammV2Fees') !== configurableFees || checkPoolTerms(4,sale.terms))
    throw new Error('Fee terms do not match this Lean AMM v2 Fair Launch program.');
  const mintMode = sale.mintMode ?? sale.protocol?.mintMode ?? 0;
  if (![0,1,2].includes(mintMode) || (mintMode === 1 && !sale.protocol) || (mintMode === 2 && !sale.customToken) ||
      (sale.protocol?.mintMode != null && sale.protocol.mintMode !== mintMode) ||
      (sale.customToken !== undefined && typeof sale.customToken !== 'boolean') ||
      (!configurableFees && (mintMode === 2 || sale.customToken)))
    throw new Error('Mint authority or token options do not match the Fair Launch program.');
  if (fees) {
    const pool = sale.tPool ?? sale.table.reduce((n,[k,v]) => n + (k === 2 ? B(v) : 0n),0n);
    validateV2Reserves(fees, pool, B(sale.hard), B(sale.poolBps ?? 9500), !!sale.protocol);
  }
  return mintMode;
}
/** The program-data account of an upgradeable program. */
export const programData = (program) => pda([program], LOADER_UPG);
const authOf = (L, program) => PublicKey.createProgramAddressSync([enc.encode('auth'), L.key.toBytes(), Uint8Array.of(L.bump)], P(program));
/** Contribute `amount` (SOL: lamports; USDC: base units from `contributorUsdc`). A fresh v5 receipt signs. A seeded receipt has no extra signer. */
export const contribute = ({ program, L, receipt, contributor, amount, newReceipt = false, contributorUsdc, usdc }) =>
  L.quote === 0 ? ix(program, [[L.key, 0, 1], [receipt, newReceipt, 1], [contributor, 1, 1], [SYSTEM, 0, 0]], u8(2), u64(amount))
    : ix(program, [[L.key, 0, 1], [receipt, newReceipt, 1], [contributor, 1, 0], [contributorUsdc, 0, 1], [L.quoteVault, 0, 1], [usdc, 0, 0], [TOKEN, 0, 0]], u8(3), u64(amount));
/** Claim a receipt's tokens (to `tokenAccount`, the contributor's) and the quote above the hard cap. */
export function claim({ program, L, receipt, contributor, tokenAccount, tokenProgram = TOKEN, contributorUsdc, usdc }) {
  const keys = [[L.key, 0, 1], [receipt, 0, 1], [contributor, 0, 1], [tokenAccount, 0, 1], [L.vault, 0, 1], [L.mint, 0, 0], [authOf(L, program), 0, 0], [tokenProgram, 0, 0]];
  if (L.quote) keys.push([contributorUsdc, 0, 1], [L.quoteVault, 0, 1], [usdc, 0, 0], [TOKEN, 0, 0]);
  return ix(program, keys, u8(L.quote ? 6 : 5));
}
/** Refund a receipt in full (refundable launches). */
export const refund = ({ program, L, receipt, contributor, contributorUsdc, usdc }) =>
  L.quote === 0 ? ix(program, [[L.key, 0, 1], [receipt, 0, 1], [contributor, 0, 1]], u8(7))
    : ix(program, [[L.key, 0, 1], [receipt, 0, 1], [contributor, 0, 1], [contributorUsdc, 0, 1], [L.quoteVault, 0, 1], [usdc, 0, 0], [authOf(L, program), 0, 0], [TOKEN, 0, 0]], u8(8));
/** The launcher takes the supply back (before the window, or when refundable). */
export const reclaim = ({ program, L, launcherToken, tokenProgram = TOKEN }) =>
  ix(program, [[L.key, 0, 1], [L.launcher, 1, 0], [launcherToken, 0, 1], [L.vault, 0, 1], [L.mint, 0, 0], [authOf(L, program), 0, 0], [tokenProgram, 0, 0]], u8(9));
/** Pays the team what has vested, to `teamToken` (a token account of the team recipient). */
export const teamClaim = ({ program, L, teamToken, tokenProgram = TOKEN }) =>
  ix(program, [[L.key, 0, 1], [teamToken, 0, 1], [L.vault, 0, 1], [L.mint, 0, 0], [authOf(L, program), 0, 0], [tokenProgram, 0, 0]], u8(10));

// ---------------------------------------------------------------- Finalize

/** The Lean AMM's six accounts of a pool its OpenPool made; `quoteFirst` when the pool's mint A is the quote. */
export const ammVenue = ({ pool, ammAuthority, vaultA, vaultB, lpMint, lpAccount, quoteFirst, lpDest, lpOut }) =>
  ({ quoteFirst, lpMint, keys: [[pool, 0, 1], [ammAuthority, 0, 0], [vaultA, 0, 1], [vaultB, 0, 1], [lpMint, 0, 1], [lpAccount, 0, 1], [lpDest, 0, 1], [lpOut, 0, 1]] });
/** Raydium CPMM's eleven accounts, all derived. */
export function cpmmVenue({ net, L, program, quoteMint }) {
  const prog = P(net.cpmm), q = P(quoteMint), auth = authOf(L, program);
  const quoteFirst = cmp(q.toBytes(), L.mint.toBytes()) < 0;
  const [m0, m1] = quoteFirst ? [q, L.mint] : [L.mint, q];
  const config = L.terms?.config ?? P(net.cpmmConfig);
  const pool = pda(['pool', config, m0, m1], prog), lpMint = pda(['pool_lp_mint', pool], prog);
  return { quoteFirst, lpMint, pool, m0, m1, keys: [[config, 0, 0], [net.cpmmAuth, 0, 0], [pool, 0, 1], [lpMint, 0, 1], [ata(auth, lpMint), 0, 1],
    [pda(['pool_vault', pool, m0], prog), 0, 1], [pda(['pool_vault', pool, m1], prog), 0, 1], [net.cpmmFee, 0, 1], [pda(['observation', pool], prog), 0, 1], [ATA, 0, 0], [RENT_SYSVAR, 0, 0]] };
}
/** Meteora DAMM v2's nine accounts for a fresh position NFT mint (a keypair that signs); A = the token, B = the quote;
 * then the LP's three: the destination, its associated account of the NFT (Token-2022) and the ATA program. */
export function dammVenue({ net, L, quoteMint, nftMint, lpDest }) {
  const prog = P(net.damm), q = P(quoteMint), nft = P(nftMint), dest = P(lpDest ?? L.terms.lpDest);
  const [hi, lo] = cmp(L.mint.toBytes(), q.toBytes()) > 0 ? [L.mint, q] : [q, L.mint];
  const pool = pda(['cpool', hi, lo], prog), position = pda(['position', nft], prog);
  return { quoteFirst: false, pool, position, nftOut: ata(dest, nft, TOKEN_2022), keys: [[nft, 1, 1], [pda(['position_nft_account', nft], prog), 0, 1], [net.dammAuth, 0, 0], [pool, 0, 1],
    [position, 0, 1], [pda(['token_vault', L.mint, pool], prog), 0, 1], [pda(['token_vault', q, pool], prog), 0, 1], [TOKEN_2022, 0, 0], [net.dammEvent, 0, 0],
    [dest, 0, 1], [ata(dest, nft, TOKEN_2022), 0, 1], [ATA, 0, 0]] };
}
/** CPMM's LockLp, after a Finalize (the same transaction, or later): the LP the authority holds locked through Raydium's
 * locking program, its fee key NFT (`nftMint`, a new keypair that signs) to the destination's associated account; or
 * (unlocked) the destination's associated LP account made, then the whole LP sent to it. Paid by `payer`. Answers
 * the instructions and the signers' public keys beyond the payer. */
export function lockLp({ program, net, L, payer, nftMint, unused }) {
  if (L.venue === 4) throw new Error('AMM v2 locks the position inside settlementV2.');
  const v = cpmmVenue({ net, L, program, quoteMint: L.quote ? P(net.usdc) : NATIVE_MINT });
  const prog = P(net.cpmm), dest = L.terms.lpDest, auth = authOf(L, program), locked = L.terms.lpLock === 0;
  const nft = locked ? P(nftMint) : P(nftMint ?? unused?.[0] ?? Keypair.generate().publicKey);
  const lockAuth = P(net.lockAuth), lock = P(net.lock);
  const out = locked ? ata(dest, nft) : ata(dest, v.lpMint);
  const pre = locked ? [] : [ix(ATA, [[payer, 1, 1], [out, 0, 1], [dest, 0, 0], [v.lpMint, 0, 0], [SYSTEM, 0, 0], [TOKEN, 0, 0]], u8(1))];
  // unlocked: the locking program's four slots are unused (any distinct accounts)
  const spare = unused ?? [0, 1, 2, 3].map(() => Keypair.generate().publicKey);
  const filler = ((i) => () => P(spare[++i]))(0);
  const keys = [[L.key, 0, 1], [payer, 1, 1], [auth, 0, 1], [prog, 0, 0], [v.pool, 0, 0], [v.lpMint, 0, 1], [ata(auth, v.lpMint), 0, 1],
    [pda(['pool_vault', v.pool, v.m0], prog), 0, 1], [pda(['pool_vault', v.pool, v.m1], prog), 0, 1], [TOKEN, 0, 0], [SYSTEM, 0, 0], [ATA, 0, 0], [RENT_SYSVAR, 0, 0],
    [dest, 0, 1], [out, 0, 1], [lock, 0, 0], [lockAuth, 0, 0], [nft, locked, 1],
    [locked ? pda(['locked_liquidity', nft], lock) : filler(), 0, 1], [locked ? ata(lockAuth, v.lpMint) : filler(), 0, 1],
    [locked ? pda(['metadata', METAPLEX, nft], METAPLEX) : filler(), 0, 1], [METAPLEX, 0, 0]];
  const step = ix(program, keys, u8(11));
  // V5History.reachable_slots uses SeparateVaults for this instruction alone.
  // Check every supplied key, even if it would be read-only. Finalize, which
  // may share the transaction, legitimately uses the original sale vaults.
  const sale = P(L.vault), quote = L.quote ? P(L.quoteVault) : null;
  if (step.keys.some(({ pubkey }) => pubkey.equals(sale) || (quote && pubkey.equals(quote)))) {
    throw new Error('LockLp cannot include the original sale or quote vault. Check the launch and LP destination.');
  }
  return { instructions: [...pre, step], signers: locked ? [nft] : [], feeKey: locked ? nft : null, out };
}
/** Finalize: the common accounts, the venue's (`venue` from ammVenue / cpmmVenue / dammVenue, the LP's accounts
 * included), and with a protocol its five (`protocol`: { programData, token, quote }; unused ones any distinct
 * accounts). On CPMM, `lockLp` follows in the same transaction. `quoteSource`: SOL, the
 * fresh wSOL account of the authority; USDC, omitted (the quote vault). */
export function finalize({ program, net, L, finalizer, tokenProgram = TOKEN, quoteSource, venue, protocol, liquidity, sqrtPrice }) {
  if (!Object.values(VENUE).includes(L.venue)) throw new Error('Use a supported venue or settlementV2.');
  const auth = authOf(L, program), q = L.quote ? P(net.usdc) : NATIVE_MINT;
  const mm = L.protocol?.mintMode === 1;
  const vprog = L.venue === 1 ? net.amm : L.venue === 2 ? net.cpmm : net.damm;
  const keys = [[L.key, 0, 1], [finalizer, 1, 1], [auth, 0, 1], [L.vault, 0, 1], [L.mint, 0, mm], [tokenProgram, 0, 0], [L.quote ? L.quoteVault : quoteSource, 0, 1],
    [q, 0, 0], [TOKEN, 0, 0], [SYSTEM, 0, 0], [L.quote ? net.treasuryUsdc : net.treasury, 0, 1], [L.quote ? net.buybackUsdc : net.buyback, 0, 1], [vprog, 0, 0], ...venue.keys];
  if (L.protocol) keys.push([L.protocol.program, 0, 0], [protocol.programData, 0, 0], [L.protocol.destination, 0, 1], [protocol.token, 0, 1], [protocol.quote, 0, 1]);
  let data = concat(u8(4), u8(venue.quoteFirst ? 1 : 0));
  if (L.venue === 3) {
    if (liquidity === undefined) ({ liquidity, sqrtPrice } = dammLiquidity(L.tPool, poolQuote(L)));
    data = concat(data, uN(liquidity, 16), uN(sqrtPrice, 16));
  }
  return ix(program, keys, data);
}
/** What a SOL Finalize sends before it: the authority's empty wSOL account (`wsol`, a new keypair), and on CPMM and
 * DAMM v2 the lent lamports. `rent165`: the rent-exempt minimum of 165 bytes. */
export function finalizePrelude({ program, L, finalizer, wsol, rent165, lend = LEND }) {
  if (!Object.values(VENUE).includes(L.venue)) throw new Error('Use a supported venue or settlementV2.');
  const auth = authOf(L, program), out = [];
  if (L.quote === 0) out.push(createAccount({ from: finalizer, account: wsol, space: 165, program: TOKEN, lamports: rent165 }),
    ix(TOKEN, [[wsol, 0, 1], [NATIVE_MINT, 0, 0]], u8(18), auth.toBytes()));
  if (L.venue !== 1) out.push(ix(SYSTEM, [[finalizer, 1, 1], [auth, 0, 1]], uN(2, 4), u64(lend)));
  return out;
}

// ---------------------------------------------------------------- the fees of a launched pool

const disc = (name) => { // Anchor's instruction discriminators the two venues' fee instructions use
  const known = { collect_cp_fees: [8, 30, 51, 199, 209, 184, 247, 133], claim_position_fee: [180, 38, 154, 17, 133, 33, 162, 211] };
  return Uint8Array.from(known[name]);
};
/** CPMM: the fee key's holder (`owner`, who signs) collects the locked LP's share of the pool's fees, through Raydium's
 * locking program, into its associated accounts of the two mints (made first, idempotently). `feeKey`: the fee key's
 * mint (the locked-liquidity record's, `cpmmFeeKey`). */
export function cpmmCollectFees({ net, L, program, owner, feeKey, tokenProgram = TOKEN }) {
  const v = cpmmVenue({ net, L, program, quoteMint: L.quote ? P(net.usdc) : NATIVE_MINT }), prog = P(net.cpmm), lock = P(net.lock), lockAuth = P(net.lockAuth);
  const tp = (m) => (P(m).equals(L.mint) ? P(tokenProgram) : TOKEN);
  const r0 = ata(owner, v.m0, tp(v.m0)), r1 = ata(owner, v.m1, tp(v.m1));
  const ataIx = (acct, mint) => ix(ATA, [[owner, 1, 1], [acct, 0, 1], [owner, 0, 0], [mint, 0, 0], [SYSTEM, 0, 0], [tp(mint), 0, 0]], u8(1));
  return [ataIx(r0, v.m0), ataIx(r1, v.m1), ix(lock, [[lockAuth, 0, 0], [owner, 1, 0], [ata(owner, feeKey), 0, 0], [pda(['locked_liquidity', feeKey], lock), 0, 1],
    [prog, 0, 0], [net.cpmmAuth, 0, 0], [v.pool, 0, 1], [v.lpMint, 0, 1], [r0, 0, 1], [r1, 0, 1], [pda(['pool_vault', v.pool, v.m0], prog), 0, 1],
    [pda(['pool_vault', v.pool, v.m1], prog), 0, 1], [v.m0, 0, 0], [v.m1, 0, 0], [ata(lockAuth, v.lpMint), 0, 1], [TOKEN, 0, 0], [TOKEN_2022, 0, 0], [MEMO, 0, 0]],
    disc('collect_cp_fees'), u64(18446744073709551615n))];
}
/** Filters for the CPMM locked-liquidity record of a pool (Raydium's locking program): its fee key's mint is at 96. */
export const cpmmLockedFilters = (pool) => [{ memcmp: { offset: 64, bytes: P(pool).toBase58() } }];
/** DAMM v2: the position NFT's holder (`owner`, who signs) claims the position's fees into its associated accounts of
 * the two mints (made first). `nftMint`: the position's NFT (`dammPositionFilters`). */
export function dammClaimFees({ net, L, owner, nftMint, tokenProgram = TOKEN }) {
  const prog = P(net.damm), q = L.quote ? P(net.usdc) : NATIVE_MINT, nft = P(nftMint), pool = L.pool;
  const ra = ata(owner, L.mint, tokenProgram), rb = ata(owner, q, TOKEN);
  const ataIx = (acct, mint, tp) => ix(ATA, [[owner, 1, 1], [acct, 0, 1], [owner, 0, 0], [mint, 0, 0], [SYSTEM, 0, 0], [tp, 0, 0]], u8(1));
  return [ataIx(ra, L.mint, tokenProgram), ataIx(rb, q, TOKEN), ix(prog, [[net.dammAuth, 0, 0], [pool, 0, 0], [pda(['position', nft], prog), 0, 1], [ra, 0, 1], [rb, 0, 1],
    [pda(['token_vault', L.mint, pool], prog), 0, 1], [pda(['token_vault', q, pool], prog), 0, 1], [L.mint, 0, 0], [q, 0, 0], [ata(owner, nft, TOKEN_2022), 0, 0],
    [owner, 1, 0], [tokenProgram, 0, 0], [TOKEN, 0, 0], [net.dammEvent, 0, 0], [prog, 0, 0]], disc('claim_position_fee'))];
}
/** Filters for a DAMM v2 pool's positions (its record names the pool at 8; the NFT's mint is at 40). */
export const dammPositionFilters = (pool) => [{ memcmp: { offset: 8, bytes: P(pool).toBase58() } }];

// ---------------------------------------------------------------- the Lean AMM's pool, opened before Finalize

const AMM_FEE = 100, POOL_SIZE = 256, MINT_SIZE = 82;
/** The transaction before a Lean AMM Finalize: a fresh pool (`pool`, a new keypair) of fee 1% opened for the token
 * (mint A) and the quote (mint B), its two vaults (the AMM pool authority's associated accounts), its LP mint
 * (`lpMint`, a new keypair; mint authority the AMM pool authority), the launch authority's associated LP account and,
 * when the launch hands its LP over, the destination's. Signers: `payer`, `pool`, `lpMint`. `rent(n)`: the rent-exempt minimum of n bytes. Answers the instructions and the venue
 * (for `finalize`). Nobody can deposit into the pool before Finalize (the whole supply is in the vault) and Finalize
 * requires it empty, so the two transactions need not be one. */
export function ammPrepare({ program, net, L, payer, pool, lpMint, rent, tokenProgram = TOKEN }) {
  if (L.venue != null && L.venue !== VENUE.amm) throw new Error('Use a supported venue or settlementV2.');
  const amm = P(net.amm), q = L.quote ? P(net.usdc) : NATIVE_MINT;
  const [ammAuth, bump] = PublicKey.findProgramAddressSync([enc.encode('auth'), P(pool).toBytes()], amm);
  const vA = ata(ammAuth, L.mint, tokenProgram), vB = ata(ammAuth, q, TOKEN);
  const ataIx = (owner, mint, tp) => ix(ATA, [[payer, 1, 1], [ata(owner, mint, tp), 0, 1], [owner, 0, 0], [mint, 0, 0], [SYSTEM, 0, 0], [tp, 0, 0]], u8(1));
  const lpAccount = ata(authOf(L, program), lpMint), sent = L.terms?.lpLock === 1;
  const instructions = [
    createAccount({ from: payer, account: pool, space: POOL_SIZE, program: amm, lamports: rent(POOL_SIZE) }),
    ataIx(ammAuth, L.mint, tokenProgram), ataIx(ammAuth, q, TOKEN),
    createAccount({ from: payer, account: lpMint, space: MINT_SIZE, program: TOKEN, lamports: rent(MINT_SIZE) }),
    ix(TOKEN, [[lpMint, 0, 1]], u8(20), u8(9), ammAuth.toBytes(), u8(0)),
    ix(amm, [[pool, 1, 1], [ammAuth, 0, 1], [L.mint, 0, 0], [q, 0, 0], [vA, 0, 0], [vB, 0, 0], [lpMint, 0, 0], [SYSTEM, 0, 0], [TOKEN, 0, 0],
      [tokenProgram, 0, 0], [TOKEN, 0, 0]], u8(0), u8(bump), uN(AMM_FEE, 2)),
    ataIx(authOf(L, program), lpMint, TOKEN),
    ...(sent ? [ataIx(L.terms.lpDest, lpMint, TOKEN)] : []),
  ];
  // burned: the LP's two slots are unused (any fresh accounts: the record's zero would repeat the System program)
  const lpDest = sent ? L.terms.lpDest : Keypair.generate().publicKey, lpOut = sent ? ata(L.terms.lpDest, lpMint) : Keypair.generate().publicKey;
  return { instructions, venue: ammVenue({ pool, ammAuthority: ammAuth, vaultA: vA, vaultB: vB, lpMint, lpAccount, quoteFirst: false, lpDest, lpOut }) };
}

// ---------------------------------------------------------------- the address lookup table

/** The fixed addresses of the cluster's builds, which a Finalize names: with them in a lookup table, every venue's
 * Finalize (with a protocol, its prelude and the compute budget) fits a transaction. */
export const altAddresses = (net) => [...new Set([TOKEN, TOKEN_2022, SYSTEM, ATA, RENT_SYSVAR, NATIVE_MINT, net.usdc, net.treasury, net.buyback,
  net.treasuryUsdc, net.buybackUsdc, net.amm, net.cpmm, net.cpmmConfig, net.cpmmAuth, net.cpmmFee, net.damm, net.dammAuth, net.dammEvent,
  net.lock, net.lockAuth, METAPLEX].map(String))].map(P);
/** Make, fill and freeze the lookup table (three transactions: create, extend, freeze one slot later). Anyone may
 * make one; a page uses the cluster's (`ALTS`) after checking it holds exactly `altAddresses(net)` and is frozen.
 * A table only shortens the message: the accounts are the same, and the program checks each of them. */
export function altInstructions({ authority, payer, recentSlot, net }) {
  const [create, address] = AddressLookupTableProgram.createLookupTable({ authority: P(authority), payer: P(payer), recentSlot });
  const extend = AddressLookupTableProgram.extendLookupTable({ lookupTable: address, authority: P(authority), payer: P(payer), addresses: altAddresses(net) });
  const freeze = AddressLookupTableProgram.freezeLookupTable({ lookupTable: address, authority: P(authority) });
  return { address, create, extend, freeze };
}
/** A fetched table (`getAddressLookupTable(...).value`) is the cluster's: frozen, and exactly the fixed addresses. */
export const altOk = (table, net) => !!table && table.state.authority === undefined &&
  table.state.addresses.map((k) => k.toBase58()).join() === altAddresses(net).map((k) => k.toBase58()).join();

// ---------------------------------------------------------------- DAMM v2's liquidity (as tests/src/venues.rs)

const SMIN = 4295048016n, SMAX = 79226673521066979257578248091n, TWO128 = 1n << 128n;
const ceilDiv = (a, b) => (a + b - 1n) / b;
const amountA = (l, sp) => ceilDiv(l * (SMAX - sp), sp * SMAX);
const amountB = (l, sp) => ceilDiv(l * (sp - SMIN), TWO128);
/** The liquidity and Q64.64 square-root price of a whole-range position holding `xa` tokens and `xb` quote (both
 * u128): the price at which its quote/token ratio is xb/xa (both ends of the range counted), by bisection, then the
 * largest liquidity that fits both. */
export function dammLiquidity(xa, xb) {
  const a = B(xa), b = B(xb);
  let lo = SMIN + 1n, hi = SMAX - 1n;
  while (hi - lo > 1n) { const m = lo + (hi - lo) / 2n; if ((m - SMIN) * m * SMAX * a < b * (SMAX - m) * TWO128) lo = m; else hi = m; }
  const la = a * lo * SMAX / (SMAX - lo), lb = b * TWO128 / (lo - SMIN);
  let l = la < lb ? la : lb;
  if (l >= TWO128) l = TWO128 - 1n;
  while (amountA(l, lo) > a || amountB(l, lo) > b) l -= 1n + l / 1000000000000000n;
  return { liquidity: l, sqrtPrice: lo };
}
