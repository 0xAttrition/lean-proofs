/** Unsigned builders only. Launch venue 4 has separate program IDs and
 * intentionally no defaults. Supply finalized loader accounts, trust the
 * cluster and release address independently, and recheck before signing. */
import { PublicKey, TransactionInstruction, SYSVAR_CLOCK_PUBKEY, AddressLookupTableAccount,
  AddressLookupTableProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import * as L from './launch.js';
import { hookKeys, resolveHook, appendHook } from './creatorHook.js';
import { inspectCreatorMint, netAmount } from './creatorToken.js';

export const VENUE_V2 = 4;
export const V2_AMM = Object.freeze({
  mainnet: 'E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs',
  devnet: 'E89Ehoojf4R2fVANATZP1Vt1GmcRXbSdmicY87BfswjC',
});
export const V2_GENESIS = Object.freeze({
  mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
});
const authorities = {
  mainnet: 'FPgQsNzM9kyPYP9bVM5513mDJNbqKGLkAtirSGC9h37F',
  devnet: 'GS9oLBwqu8FQg6Jcq3EVHYUfXRspguijXy2m8bpYPHq8',
};
const builds = {
  mainnet: {
    regular: [72304, '1f11983aca1dd5f5f9d6f37895419a503fbc12471bc2a3bd6c1ad9d36f618de8'],
    capped: [69040, 'd06101af759c6aac282c214008d7aee7d1f8f2d49d662a50d6a8ed6b22412a5b'],
    venue: [44616, '487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640'],
  },
  devnet: {
    regular: [67112, 'd365f913df6e7d46e3c5cc7bb79f29787c42a9fbdd5935007bcd8d9be6d37850'],
    capped: [66008, '96ec9fe3b11d32f46b5cecb604670cdaa6028b43a6241db7fbe5dbd1b4963513'],
    venue: [44616, '2743a223337093ddd076404cb75660448477358ec594899788a81b74e5304719'],
  },
};

// These are build identities, never program addresses. Mainnet callers must
// also pin release IDs and confirm the executable has no upgrade authority.
const feeBuilds = {
  mainnet: {
    regular: [71192, '51942d54e228dd26d8830c1903dcfc020640e790e160e7f380a2d62233c2ea61'],
    capped: [73112, '33ab5cf42363ced85e0eb4e3f955463edf531f8361429c9340b8fc8c1f636319'],
  },
  devnet: {
    regular: [71072, '7ff42b41038f281c37a65a39fecf71ac864d36eb1c70b529028ed33e964912a5'],
    capped: [72648, 'f013e598584e35dfa852358b16b3b1bc16a62b68a01b41be5985947bb4023dfb'],
  },
};
export function isV2FeeBuild(cluster, {build,size,walletCaps}) {
  const pair = feeBuilds[cluster]?.[walletCaps ? 'capped' : 'regular'];
  return !!pair && pair[0] === size && pair[1] === build;
}
const P = k => new PublicKey(k);
const pins = new WeakSet();
const requirePin = pin => {
  if (!pins.has(pin)) throw new Error('Verify the two v2 deployments first.');
};
const forbidden = new Set([
  ...Object.values(L.PROGRAM_IDS).flatMap(Object.values), ...Object.values(V2_AMM),
  ...Object.values(L.NETS).map(n => n.amm), String(L.SYSTEM),
  '3dpY9YvXzBcJSJyd5WVVZTuGb62JAx8jrzeEXh5gjzsx', '4zVjC5y2gbwCwyHGy4kJGDukTEESamkP32VuMpjmn1iS',
]);

// snapshot = { program, executable, programData }, where executable and
// programData are account infos fetched together at program and L.programData(program).
async function checkLoader({ program, executable, programData }, [size, sha], slot, cluster, venue) {
  if (!(executable?.data instanceof Uint8Array) || !(programData?.data instanceof Uint8Array))
    throw new Error('Missing the program or its data at the pinned address.');
  const header = Buffer.from(executable.data), data = Buffer.from(programData.data);
  if (!P(executable.owner).equals(L.LOADER_UPG) || !P(programData.owner).equals(L.LOADER_UPG) ||
      executable.executable !== true || programData.executable !== false || header.length !== 36 || header.readUInt32LE() !== 2 ||
      !L.programData(program).equals(P(header.subarray(4))) || data.length < size + 45 || data.readUInt32LE() !== 3 ||
      !data.readBigUInt64LE(4) || data.readBigUInt64LE(4) >= slot || data[12] > 1)
    throw new Error('Wrong loader, program link or deployment slot.');
  if (cluster === 'mainnet' && !venue && data[12]) throw new Error('Mainnet Launch program must be frozen.');
  if (data[12] && !P(data.subarray(13, 45)).equals(P(authorities[cluster])))
    throw new Error('Unexpected v2 upgrade authority.');
  const tail = data.length - 45 - size;
  if ((venue && (cluster === 'mainnet' ? tail !== size : tail > 65536 || tail % 8)) ||
      (!venue && tail > size) || data.subarray(45 + size).some(Boolean) ||
      Buffer.from(await crypto.subtle.digest('SHA-256', data.subarray(45, 45 + size))).toString('hex') !== sha)
    throw new Error('Wrong v2 program bytes, variant or allocation.');
  return data[12] === 0;
}

/** Both snapshots must come from the same finalized slot on the requested cluster.
 * The AMM is currently upgradeable. Return its actual status to the caller. */
export async function verifyV2({ cluster, genesisHash, walletCaps, slot, launch, venue, configurableFees = false }) {
  if (typeof cluster !== 'string' || !Object.hasOwn(builds, cluster) || genesisHash !== V2_GENESIS[cluster] || typeof walletCaps !== 'boolean' || !Number.isSafeInteger(slot) || slot <= 0)
    throw new Error('Expected genesis, explicit cluster, cap variant and finalized slot required.');
  const program = String(P(launch.program)), amm = V2_AMM[cluster];
  if (forbidden.has(program) || !P(venue.program).equals(P(amm))) throw new Error('Wrong v2 program address.');
  const build = builds[cluster];
  const variant = (configurableFees ? feeBuilds[cluster] : build)[walletCaps ? 'capped' : 'regular'];
  if (typeof configurableFees !== 'boolean' || !variant) throw new Error('Unsupported native fee release.');
  const launchFrozen = await checkLoader(launch, variant, slot, cluster, false);
  const venueFrozen = await checkLoader(venue, build.venue, slot, cluster, true);
  const pin = Object.freeze({ cluster, program, amm, walletCaps, slot, launchFrozen, venueFrozen,
    ...(configurableFees ? { configurableFees } : {}) });
  pins.add(pin);
  return pin;
}

function checkSale(pin, sale) {
  requirePin(pin);
  if (!(sale.quote === 0 || sale.quote === 1 && pin.cluster === 'mainnet') || sale.venue !== VENUE_V2 ||
      BigInt(sale.soft) < (sale.quote ? L.MIN_USDC : L.MIN_SOL) ||
      !!(BigInt(sale.walletCap ?? 0) || sale.walletCapBps) !== pin.walletCaps)
    throw new Error('Expected venue 4, soft cap ≥0.01 SOL or ≥1 mainnet USDC and matching wallet limit.');
  const t = sale.terms;
  if (!t || ![0, 1].includes(t.lpLock) || ![0, 1].includes(t.fill ?? 0) || L.checkPoolTerms(VENUE_V2, t) ||
      P(t.lpDest).equals(L.SYSTEM))
    throw new Error('Specify a real LP recipient, locked or unlocked and valid fee terms.');
  return L.checkV2Sale(sale, pin.configurableFees === true);
}

function quoteAccounts(cluster, quote) {
  const net = L.NETS[cluster];
  if (!quote) return { mint:L.NATIVE_MINT, treasury:net.treasury, buyback:net.buyback };
  const {usdc, treasuryUsdc, buybackUsdc} = L.scheduledNet();
  return { mint:P(usdc), treasury:treasuryUsdc, buyback:buybackUsdc };
}

// Mirror finBody's account walker. The runtime encodes a duplicate by
// pointing to its FIRST occurrence. Three pairs may repeat, nothing else.
// Run once with the addresses known at Announce and again before Prepare.
function checkFinalizeAccounts(slots) {
  const first = new Map();
  for (const [i, value] of slots.entries()) {
    if (value == null) continue;
    const k = String(P(value)), prev = first.get(k);
    if (prev === undefined) { first.set(k, i); continue; }
    if ((i === 8 && prev === 5) || (i === 20 && prev === 1) || (i === 26 && prev === 20)) continue;
    throw new Error('Conflicting settlement accounts at slots ' + prev + ' and ' + i + '. Choose distinct addresses before funding.');
  }
}
function checkAnnouncedAccounts(pin, sale) {
  const q = quoteAccounts(pin.cluster,sale.quote), tp = P(sale.tokenProgram ?? L.TOKEN);
  if (!tp.equals(L.TOKEN) && !tp.equals(L.TOKEN_2022)) throw new Error('Wrong token program.');
  checkLpRecipient(pin,sale.terms.lpDest);
  const [auth] = L.authority(sale.launch, pin.program);
  if (sale.quote && (!sale.usdc || !P(sale.usdc).equals(q.mint))) throw new Error('Expected the mainnet USDC mint.');
  const slots = [sale.launch, null, auth, sale.vault ?? L.ata(auth, sale.mint, tp),
    sale.mint, tp, sale.quote ? sale.quoteVault ?? L.ata(auth,q.mint) : null, q.mint, L.TOKEN, L.SYSTEM, q.treasury, q.buyback, pin.amm];
  slots[20] = sale.terms.lpDest;
  slots[22] = L.programData(pin.amm);
  slots[23] = SYSVAR_CLOCK_PUBKEY;
  if (sale.protocol) {
    const p = sale.protocol, destination = L.destination(p.seed, p.bump, p.program);
    slots.push(p.program, L.programData(p.program), destination,
      destination && L.ata(destination, sale.mint, tp), sale.quote ? destination && L.ata(destination,q.mint) : L.RENT_SYSVAR);
  }
  checkFinalizeAccounts(slots);
}

export function announceV2(pin, sale) {
  const mode = checkSale(pin, sale);
  if (sale.program != null && !P(sale.program).equals(P(pin.program))) throw new Error('Wrong v2 launch program.');
  checkAnnouncedAccounts(pin, sale);
  const { venue, terms, mintMode, customToken, protocol, walletCapBps, ...args } = sale;
  if (walletCapBps && (BigInt(sale.walletCap ?? 0) || !L.openingCap(sale.soft,walletCapBps)))
    throw new Error('Choose a fixed wallet limit or a percentage, never both.');
  const instruction = L.announce({ ...args, program:pin.program,
    terms:{ lpLock:terms.lpLock, lpDest:terms.lpDest, fill:terms.fill },
    protocol:protocol && { ...protocol, mintMode:0 } });
  instruction.data[42] = mode;
  instruction.data[43] = Number(customToken ?? false);
  instruction.data.set(L.encodeTerms(terms),196);
  if (walletCapBps) {
    const data = Buffer.alloc(314);
    data.set(instruction.data);
    data.writeUInt16LE(walletCapBps,312);
    instruction.data = data;
  }
  return instruction;
}

export function decodeLaunchV2(pin, key, account) {
  requirePin(pin);
  const sale = L.decodeLaunch(account.data, key);
  if (!P(account.owner).equals(P(pin.program)) || !sale) throw new Error('Wrong v2 launch owner or layout.');
  checkSale(pin, sale);
  if (sale.bump !== L.authority(key, pin.program)[1]) throw new Error('Unexpected launch authority bump.');
  if (sale.position?.equals(L.SYSTEM) || sale.quoteVault?.equals(L.SYSTEM) || sale.position?.equals(sale.quoteVault ?? L.SYSTEM))
    throw new Error('Missing or conflicting position or quote vault.');
  return { ...sale, scheduled:pin.cluster === 'mainnet' };
}

const ro = k => ({ pubkey: P(k), isSigner: false, isWritable: false });
const w = k => ({ ...ro(k), isWritable: true });
const ws = k => ({ ...w(k), isSigner: true });
const ix = (program, keys, data) => new TransactionInstruction({ programId: P(program), keys, data: Buffer.from(data) });

/** Low-level layout builder for offline construction and the devnet harness.
 * It does not establish timing, funding or account freshness. A wallet must
 * use preflightSettlementV2 for every stage, including retries.
 * Compile prepare and finalize separately as v0 with the checked frozen ALT.
 * Retain the two pool state signers until settlement. Only Prepare requires
 * NFT and (for SOL) wrapped-account signatures. Keep funded accounts on retries. */
export function creatorAddresses() {
  const n = L.scheduledNet(), amm = P(V2_AMM.mainnet);
  return [L.TOKEN,L.TOKEN_2022,L.SYSTEM,L.ATA,L.RENT_SYSVAR,L.NATIVE_MINT,n.usdc,n.treasury,n.buyback,
    n.treasuryUsdc,n.buybackUsdc,amm,L.programData(amm),SYSVAR_CLOCK_PUBKEY].map(P);
}
// Only the creator release uses this table. The earlier adapters retain their original frozen table.
export const CREATOR_TABLE = 'A16cxxaB4QvmUtPhDGH1caZyrxTKwBSXvL8NuRGQMwVw';
const tableFor = release => release.configurableFees && release.cluster === 'mainnet' ? CREATOR_TABLE : L.ALTS[release.cluster];
const validTable = (release,table) => {
  if (!table || String(table.key)!==tableFor(release) || table.state.authority!==undefined ||
      table.state.deactivationSlot!==2n**64n-1n) return false;
  const expected = release.configurableFees && release.cluster==='mainnet'
    ? creatorAddresses() : L.altAddresses(L.NETS[release.cluster]);
  return table.state.addresses.map(String).join()===expected.map(String).join();
};
export function settlementV2(pin, { launch, account, payer, pool, position, nft, wsol, tokenProgram, rent, table, mintAccount, hookRead }) {
  const sale = decodeLaunchV2(pin, launch, account);
  const net = L.NETS[pin.cluster], tp = P(tokenProgram);
  if (sale.state !== L.ANNOUNCED || sale.raised < sale.soft || sale.paidBack) throw new Error('Sale cannot settle.');
  if (!tp.equals(L.TOKEN) && !tp.equals(L.TOKEN_2022)) throw new Error('Wrong token program.');
  if (!validTable(pin, table)) throw new Error('Wrong frozen lookup table.');
  if (new Set([pool, position, nft, wsol, payer, launch, sale.mint, sale.vault].map(k => String(P(k)))).size !== 8)
    throw new Error('Fresh and distinct accounts required.');
  const [auth] = L.authority(launch, pin.program), [ammAuth, bump] = L.authority(pool, pin.amm);
  const { mint, protocol, terms: { lpDest } } = sale;
  const q = quoteAccounts(pin.cluster,sale.quote);
  const create = (account, space, program) => L.createAccount({ from: payer, account, space, program, lamports: rent(space) });
  const ata = (owner, mint, token = L.TOKEN) => ix(L.ATA, [
    ws(payer), w(L.ata(owner, mint, token)), ro(owner), ro(mint), ro(L.SYSTEM), ro(token),
  ], [1]);
  const prepare = [
    ...L.computeBudget(), create(pool, 1024, pin.amm), create(position, 320, pin.amm),
    create(nft, 82, L.TOKEN), ix(L.TOKEN, [w(nft)], [20, 0, ...ammAuth.toBytes(), 0]),
    ...sale.quote ? [] : [create(wsol, 165, L.TOKEN), ix(L.TOKEN, [w(wsol), ro(L.NATIVE_MINT)], [18, ...auth.toBytes()])],
    ata(auth, nft), ata(lpDest, nft),
  ];
  const keys = [
    w(launch), ws(payer), w(auth), w(sale.vault), protocol?.mintMode === 1 ? w(mint) : ro(mint), ro(tp),
    w(sale.quote ? sale.quoteVault : wsol), ro(q.mint), ro(L.TOKEN), ro(L.SYSTEM), w(q.treasury), w(q.buyback), ro(pin.amm),
    ws(pool), ro(ammAuth), w(L.ata(ammAuth, mint, tp)), w(L.ata(ammAuth, q.mint)),
    ws(position), w(nft), w(L.ata(auth, nft)), ro(lpDest), w(L.ata(lpDest, nft)),
    ro(L.programData(pin.amm)), ro(SYSVAR_CLOCK_PUBKEY),
  ];
  const finalize = [...L.computeBudget()];
  // USDC protocol settlements need three ATAs prepared early to fit the
  // frozen ALT's 1,232-byte limit. Keep the externally fundable pool
  // quote vault in Finalize, created atomically with pool initialization.
  const setup = sale.quote && protocol ? prepare : finalize;
  setup.push(ata(ammAuth, mint, tp));
  finalize.push(ata(ammAuth, q.mint));
  if (protocol) {
    const dst = protocol.destination;
    setup.push(ata(dst, mint, tp));
    if (sale.quote) setup.push(ata(dst, q.mint));
    keys.push(ro(protocol.program), ro(L.programData(protocol.program)), w(dst), w(L.ata(dst, mint, tp)),
      sale.quote ? w(L.ata(dst, q.mint)) : ro(L.RENT_SYSVAR));
  }
  checkFinalizeAccounts(keys.map(k => k.pubkey));
  let toPool=[], toProtocol=[];
  if (sale.customToken) {
    const {transferHook:hook}=inspectCreatorMint(accountData(mintAccount,tp,'custom mint'));
    if (hook) {
      check(typeof hookRead==='function', 'Recheck the transfer hook and its account list.');
      const transfer={hook,source:sale.vault,mint,authority:auth,read:hookRead};
      toPool=resolveHook({...transfer,destination:L.ata(ammAuth,mint,tp),amount:sale.tPool});
      if (protocol) toProtocol=resolveHook({...transfer,destination:L.ata(protocol.destination,mint,tp),amount:sale.tProtocol});
    }
  }
  const call=ix(pin.program, keys, toPool.length ? [4,bump,toPool.length] : [4,bump]);
  finalize.push(appendHook(call,toPool,toProtocol));
  return { prepare, finalize };
}

// ----- One-stage, read-only settlement preflight for wallet clients -----
// The host supplies a trusted release and a single finalized account read.
// None of these APIs signs, sends, stores signing material or chooses a network.
const SYSVAR = P('Sysvar1111111111111111111111111111111111111');
const check = (value, message) => { if (!value) throw new Error(message); };
const same = (a, b) => P(a).equals(P(b));
const publicAddress = k => {
  check(typeof k === 'string' || k instanceof PublicKey, 'Expected a public address.');
  return P(P(k).toBytes());
};
const digest = async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
const u64 = x => (typeof x === 'bigint' || Number.isSafeInteger(x)) && x >= 0 && BigInt(x) < 1n << 64n;
const funds = a => {
  check(u64(a?.lamports), 'Missing or inexact lamport balance.');
  return BigInt(a.lamports);
};
const accountData = (account, owner, label) => {
  check(account && account.executable === false && same(account.owner, owner) &&
    account.data instanceof Uint8Array, 'Wrong owner or missing ' + label + '.');
  return Buffer.from(account.data);
};
const roles = ['launch', 'payer', 'pool', 'position', 'nft', 'wsol', 'tokenProgram'];

function releaseInfo({ cluster, walletCaps, program, configurableFees = false }) {
  check(typeof cluster === 'string' && Object.hasOwn(builds, cluster) && typeof walletCaps === 'boolean',
    'A trusted network and release variant are required.');
  program = String(publicAddress(program));
  check(!forbidden.has(program), 'Wrong v2 release address.');
  check(typeof configurableFees === 'boolean', 'Invalid Lean AMM v2 fee release.');
  return { cluster, walletCaps, program, amm: V2_AMM[cluster], configurableFees };
}

function layout(release, args, account) {
  const { cluster, program, amm } = releaseInfo(release);
  check((args.program == null || same(args.program,program)) && (args.venue == null || args.venue === VENUE_V2),
    'Wrong release program or settlement venue.');
  const keys = Object.fromEntries(roles.map(r => [r, publicAddress(args[r])]));
  const { launch, payer, pool, position, nft, wsol, tokenProgram: tp } = keys;
  const raw = accountData(account, program, 'Launch record');
  const sale = L.decodeLaunch(raw, launch);
  check(sale && sale.venue === VENUE_V2 && (sale.quote === 0 || sale.quote === 1 && cluster === 'mainnet'),
    'Expected a venue 4 sale on the selected network.');
  L.checkV2Sale(sale, release.configurableFees ?? false);
  const q = quoteAccounts(cluster,sale.quote);
  check(tp.equals(L.TOKEN) || tp.equals(L.TOKEN_2022), 'Wrong token program.');
  const [auth] = L.authority(launch, program), [ammAuth] = L.authority(pool, amm);
  const { mint, vault, terms: { lpDest }, protocol } = sale;
  check(lpDest && !lpDest.equals(L.SYSTEM), 'Missing LP recipient.');
  const fresh = sale.quote ? [pool,position,nft] : [pool,position,nft,wsol];
  const setup = [...fresh, L.ata(auth, nft), L.ata(lpDest, nft)];
  const vaultA = L.ata(ammAuth, mint, tp), vaultB = L.ata(ammAuth, q.mint);
  const table = P(tableFor(release));
  const addresses = [program, L.programData(program), amm, L.programData(amm), table, SYSVAR_CLOCK_PUBKEY,
    launch, mint, vault, auth, payer, q.treasury, q.buyback, lpDest, ...setup, vaultA, vaultB];
  if (sale.quote) addresses.push(q.mint, sale.quoteVault);
  if (sale.customToken && args.hookHint) addresses.push(...hookKeys(args.hookHint,mint));
  if (protocol) addresses.push(protocol.program, L.programData(protocol.program), protocol.destination,
    L.ata(protocol.destination, mint, tp));
  if (protocol && sale.quote) addresses.push(L.ata(protocol.destination,q.mint));
  return { keys, auth, ammAuth, setup, fresh, vaultA, vaultB, table, sale,
    addresses: [...new Set(addresses.map(String))].map(P) };
}

/** Plan the keys for getMultipleAccountsInfoAndContext using an initial Launch
 * account hint only. Supply an explicit Map entry (null for an absent account)
 * for every returned key. Preflight derives them again from the fresh record. */
export function settlementAccountsV2(release, args) {
  return layout(release, args, args.account).addresses;
}

function checkMint(raw, tp, decimals, supply, authority) {
  const data = accountData(raw, tp, 'mint');
  check(data.length >= 82 && data[45] === 1 && data[44] === decimals && data.readBigUInt64LE(36) === supply &&
    data.readUInt32LE(46) === 0 && data.readUInt32LE(0) === (authority ? 1 : 0) &&
    (!authority || P(data.subarray(4, 36)).equals(authority)), 'Wrong mint supply, decimals or authority.');
  if (data.length === 82) return;
  check(tp.equals(L.TOKEN_2022) && data.length >= 166 && data[165] === 1, 'Unexpected mint extension layout.');
  const seen = new Set();
  for (let at = 166; at < data.length;) {
    if (!data.subarray(at).some(Boolean)) break;
    check(at + 4 <= data.length, 'Truncated mint extension.');
    const kind = data.readUInt16LE(at), len = data.readUInt16LE(at + 2);
    check((kind === 18 && len === 64 || kind === 19 && len >= 80) && !seen.has(kind) &&
      at + 4 + len <= data.length, 'Only metadata extensions are allowed.');
    seen.add(kind);
    at += 4 + len;
  }
}

function checkToken(raw, tp, mint, owner, amount, native = false, custom = false) {
  const data = accountData(raw, tp, 'token account');
  const immutable = tp.equals(L.TOKEN_2022) && data.length === 170 && data[165] === 2 && data.readUInt32LE(166) === 7;
  const extended = custom && tp.equals(L.TOKEN_2022) && data.length >= 166 && data[165] === 2;
  check((data.length === 165 || immutable || extended) && data[108] === 1 &&
    P(data.subarray(0, 32)).equals(mint) && P(data.subarray(32, 64)).equals(owner) &&
    data.readUInt32LE(72) === 0 && data.readUInt32LE(129) === 0 &&
    data.readUInt32LE(109) === (native ? 1 : 0) && (amount === null || data.readBigUInt64LE(64) === amount) &&
    (!native || data.readBigUInt64LE(113) === funds(raw)), 'Wrong token mint, custody, amount or native reserve.');
  return data.readBigUInt64LE(64);
}

function checkClock(accounts, slot, now) {
  const data = accountData(accounts.get(String(SYSVAR_CLOCK_PUBKEY)), SYSVAR, 'Clock sysvar');
  check(data.length === 40 && data.readBigUInt64LE(0) === BigInt(slot), 'Clock and snapshot slots differ.');
  const time = data.readBigInt64LE(32);
  check(Number.isSafeInteger(now) && now > 0 && time > 0n && time >= BigInt(now) - 120n &&
    time <= BigInt(now) + 30n, 'Stale or future finalized clock.');
  return time;
}

function checkWindow(sale, time, now, net, data) {
  check(sale.state === L.ANNOUNCED, 'Sale is already finalized or reclaimed. Do not prepare again.');
  check(!sale.paidBack && !sale.used && !sale.opened && !sale.claimed && !sale.teamClaimed &&
    !sale.pool && !sale.lpKey && !sale.lpDone && (sale.quote || !data.subarray(80,112).some(Boolean)),
    'Sale has refunds, claims or prior settlement state.');
  check(sale.quoteDecimals === (sale.quote ? 6 : 9) &&
    sale.deadline === sale.end + net.window &&
    (sale.walletCapBps || !sale.walletCap || sale.walletCap >= (sale.quote ? L.MIN_USDC : L.MIN_SOL) && sale.walletCap <= sale.hard) &&
    (!sale.terms.fill || sale.raised <= sale.hard), 'Inconsistent deadline, quote or cap.');
  check(time < sale.deadline && BigInt(now) < sale.deadline && sale.raised >= sale.soft,
    'Settlement expired or soft cap missed. Check refund eligibility.');
  check(sale.open > 0n && L.phase(sale, time) === 'finalize', 'Wait for the announced close.');
  const totals = [0n, 0n, 0n, 0n, 0n];
  for (let i = 0; i < 6; i++) {
    const kind = data[352 + 16*i], amount = data.readBigUInt64LE(360 + 16*i);
    check(kind <= 4 && (kind || !amount), 'Malformed allocation table.');
    totals[kind] += amount;
  }
  const supply = sale.tPresale + sale.tPool + sale.tTeam + sale.tProtocol;
  check(totals[1] === sale.tPresale && totals[2] === sale.tPool && totals[3] === sale.tTeam &&
    totals[4] === sale.tProtocol && !L.checkTerms({ ...sale, now: sale.announced, notice: net.notice, supply,
      table: sale.table.map(({kind, amount}) => [kind, amount]) }), 'Inconsistent allocation or sale terms.');
  return supply;
}

async function checkProtocol(protocol, read, slot, tokenProgram, mint, custom) {
  const { program, destination, seed, destBump, mintMode, hash } = protocol;
  check([0,1,2].includes(mintMode) && seed.length <= 32 &&
    L.destination(seed, destBump, program)?.equals(destination), 'Wrong protocol destination or mint mode.');
  const executable = read(program), pd = L.programData(program);
  const data = accountData(read(pd), L.LOADER_UPG, 'protocol program data');
  const header = executable?.data;
  check(executable?.executable === true && same(executable.owner, L.LOADER_UPG) && header.length === 36 &&
    header.readUInt32LE() === 2 && pd.equals(P(header.subarray(4))) &&
    data.length > 45 && data.length <= L.MAX_PROTO + 45 && data.readUInt32LE() === 3 &&
    data.readBigUInt64LE(4) > 0n && data.readBigUInt64LE(4) < slot && data[12] === 0 &&
    await digest(data.subarray(45)) === Buffer.from(hash).toString('hex'), 'Protocol is not frozen at the announced hash.');
  const dst = read(destination);
  check(dst === null || dst.executable === false, 'Invalid protocol recipient.');
  const token = read(L.ata(destination, mint, tokenProgram));
  if (token) checkToken(token, tokenProgram, mint, destination, 0n, false, custom);
  return !!token;
}

function checkLpRecipient(pin, address) {
  const reserved = [pin.program, L.programData(pin.program), L.ATA, tableFor(pin), SYSVAR,
    L.COMPUTE_BUDGET, L.TOKEN_2022, L.RENT_SYSVAR, L.LOADER_UPG, AddressLookupTableProgram.programId];
  check(!reserved.some(a=>same(address,a)), 'Conflicting settlement accounts. Invalid LP recipient.');
}

function preparedStage(view, read, rent) {
  const { setup, keys, auth, ammAuth, sale } = view;
  const entries = setup.map(read);
  const [pool, position, nft] = entries;
  const [receipt, recipient] = entries.slice(-2);
  if (entries.every(a=>a===null)) return 'prepare';
  check(entries.every(Boolean),
    'Partial preparation. Keep the original signers and reconcile the accounts before retrying.');
  for (const [account, size] of [[pool,1024], [position,320]]) {
    const data = accountData(account, view.amm, 'prepared pool or position');
    check(data.length === size && !data.some(Boolean), 'Prepared pool or position is already in use.');
  }
  checkMint(nft, L.TOKEN, 0, 0n, ammAuth);
  if (!sale.quote) checkToken(read(keys.wsol), L.TOKEN, L.NATIVE_MINT, auth, 0n, true);
  checkToken(receipt, L.TOKEN, keys.nft, auth, 0n);
  checkToken(recipient, L.TOKEN, keys.nft, sale.terms.lpDest, 0n);
  for (const account of entries)
    check(funds(account) >= rent(account.data.length), 'Prepared account is underfunded.');
  return 'finalize';
}

function snapshotAccounts(snapshot, addresses) {
  const copy = new Map();
  for (const address of addresses) {
    const k = String(address), a = snapshot.accounts.get(k);
    check(a === null || a?.data instanceof Uint8Array, 'Incomplete account snapshot.');
    copy.set(k, a === null ? null : { owner: publicAddress(a.owner), data: Buffer.from(a.data),
      executable: a.executable, lamports: a.lamports });
  }
  return k => {
    check(copy.has(String(k)), 'Missing settlement account.');
    return copy.get(String(k));
  };
}

function checkLifetime({ commitment, slot, blockHeight, blockhash, lastValidBlockHeight, accounts }) {
  check(commitment === 'finalized' && accounts instanceof Map && Number.isSafeInteger(slot) && slot > 0 &&
    Number.isSafeInteger(blockHeight) && blockHeight > 0 && Number.isSafeInteger(lastValidBlockHeight) &&
    lastValidBlockHeight > blockHeight && typeof blockhash === 'string' && String(P(blockhash)) === blockhash &&
    !same(blockhash, L.SYSTEM), 'Expected finalized accounts, slot and a current blockhash.');
}

async function recoveryRecord(pin, keys, account, stage, snapshot, previous) {
  const { slot, blockhash, blockHeight, lastValidBlockHeight } = snapshot;
  const identity = { version:1, cluster:pin.cluster, program:pin.program, walletCaps:pin.walletCaps,
    ...Object.fromEntries(roles.map(r => [r, String(keys[r])])), saleHash: await digest(account.data) };
  // Detect torn or miscopied local records, including a changed expiry.
  // The checksum is not an authentication mechanism. The caller protects
  // its journal and reconciles any persisted signature before retrying.
  const checksum = ({ stage, slot, blockhash, blockHeight, lastValidBlockHeight }) =>
    digest(Buffer.from(JSON.stringify({ ...identity, stage, slot, blockhash, blockHeight, lastValidBlockHeight })));
  if (previous === null) {
    check(stage === 'prepare', 'Existing preparation requires the original recovery record.');
  } else {
    check(previous && Object.entries(identity).every(([k,v])=>previous[k] === v) &&
      ['prepare','finalize'].includes(previous.stage) && Number.isSafeInteger(previous.slot) &&
      previous.slot > 0 && previous.slot <= slot && Number.isSafeInteger(previous.lastValidBlockHeight) &&
      Number.isSafeInteger(previous.blockHeight) && previous.blockHeight > 0 && previous.blockHeight <= blockHeight &&
      previous.lastValidBlockHeight > previous.blockHeight && typeof previous.blockhash === 'string' &&
      String(P(previous.blockhash)) === previous.blockhash && !same(previous.blockhash,L.SYSTEM),
      'Recovery record does not match the sale, network, release or signers.');
    check(await checksum(previous) === previous.checksum, 'Corrupt settlement recovery record.');
    check(previous.stage !== 'finalize' || stage !== 'prepare',
      'Prepared accounts disappeared. Do not recreate or fund them again.');
    // A fully prepared set in the finalized snapshot proves that phase has
    // landed. Otherwise, only a new blockhash beyond the previous transaction's
    // expiry may be used. A timeout alone cannot establish a failed send.
    if (stage !== previous.stage) check(slot > previous.slot, 'Recheck the prepared accounts at a later finalized slot.');
    else check(blockHeight > previous.lastValidBlockHeight && previous.blockhash !== blockhash && slot > previous.slot,
      'Previous transaction may still land. Reconcile the signature and wait for finalized expiry.');
  }
  const next = { ...identity, stage, slot, blockhash, blockHeight, lastValidBlockHeight };
  return Object.freeze({ ...next, checksum:await checksum(next) });
}

/** Read-only, exactly one stage. The release comes from trusted configuration,
 * never the Launch account or a URL. The host reads genesis, blockhash, height
 * and one finalized snapshot from the same cluster. Use settlementAccountsV2
 * to gather all accounts, including Clock and the pinned frozen lookup table.
 * args.rent(size) returns integer lamports. args.maxRentLamports caps both
 * stages' gross account costs, excluding network fees. Pass recovery:null on
 * the first attempt only. Before signing, persist the returned recovery record
 * and retain the original signers separately. Record the signature before send.
 * After interruption, reread the same addresses and pass the persisted record.
 * Never retry a signed transaction from this function without a new preflight.
 * simulate receives an unsigned versioned transaction and simulation options,
 * and returns the RPC-shaped {context:{slot},value:{err}}. No transport here. */
export async function preflightSettlementV2({ release, args, snapshot, recovery, simulate,
  now = Math.floor(Date.now()/1000) }) {
  const fixed = releaseInfo(release), { cluster, program, amm } = fixed, net = L.NETS[cluster];
  snapshot = { ...snapshot };
  recovery = recovery == null ? recovery : { ...recovery };
  checkLifetime(snapshot);
  check(typeof simulate === 'function', 'Simulation is required.');
  const { slot, genesisHash, blockhash } = snapshot;
  const view = layout(fixed, args, snapshot.accounts.get(String(publicAddress(args.launch))));
  const { keys, auth, fresh, vaultA, vaultB, addresses } = view;
  const { launch, payer, tokenProgram: tp } = keys;
  const read = snapshotAccounts(snapshot, addresses);
  const account = read(launch);
  const time = checkClock(snapshot.accounts,slot,now);
  const table = new AddressLookupTableAccount({ key:view.table, state:AddressLookupTableAccount.deserialize(
    accountData(read(view.table), AddressLookupTableProgram.programId, 'lookup table')) });
  check(table.state.lastExtendedSlot < slot && table.isActive() && validTable(fixed,table),
    'Expected the active frozen lookup table with exact addresses.');
  const rents = new Map();
  for (const size of [0,82,165,170,320,1024]) {
    const value = args.rent(size);
    check(u64(value) && value > 0, 'Invalid rent quote.');
    rents.set(size, BigInt(value));
  }
  const rent = size => rents.get(size);
  const maxRent = args.maxRentLamports;
  const loader = program => ({ program, executable:read(program), programData:read(L.programData(program)) });
  const pin = await verifyV2({ ...fixed, slot, genesisHash, launch:loader(program), venue:loader(amm) });
  const sale = decodeLaunchV2(pin, launch, account);
  const supply = checkWindow(sale, time, now, net, account.data);
  const q = quoteAccounts(cluster,sale.quote);
  if (sale.quote) {
    const usdc = accountData(read(q.mint), L.TOKEN, 'USDC mint');
    check(usdc.length === 82 && usdc[44] === 6 && usdc[45] === 1, 'Invalid USDC mint.');
    // Permissionless transfers to the sale vault must not block settlement.
    check(sale.base === 0n && checkToken(read(sale.quoteVault), L.TOKEN, q.mint, auth, null) >= sale.raised,
      'USDC vault cannot cover its recorded deposits.');
  } else check(funds(account) >= sale.base + sale.raised && sale.base > 0n, 'Sale cannot cover its recorded deposits.');
  const { mint, terms:{lpDest,lpLock}, protocol } = sale;
  const { prepare, finalize } = settlementV2(pin, { ...keys, account, rent, table, mintAccount:read(mint), hookRead:read });
  const recipient = read(lpDest);
  checkLpRecipient(pin,lpDest);
  check(recipient === null || recipient.executable === false, 'Invalid LP recipient.');
  check([payer, ...fresh].every(k=>PublicKey.isOnCurve(k.toBytes())),
    'Payer and preparation signers must be ordinary wallet addresses.');
  let poolCredit = sale.tPool;
  if (sale.customToken) {
    const bytes = accountData(read(mint), tp, 'mint');
    const creatorMint = inspectCreatorMint(bytes);
    // A retained authority can change circulating supply after announcement.
    // The spendable vault balance must still cover the full allocation.
    check((tp.equals(L.TOKEN_2022) || bytes.length === 82) && creatorMint.decimals === sale.decimals &&
      (sale.mintMode === 2 ? creatorMint.mintAuthority !== String(auth) :
        creatorMint.mintAuthority === (sale.mintMode === 1 ? String(auth) : null)),
      'Custom mint or authority changed.');
    const clock = accountData(read(SYSVAR_CLOCK_PUBKEY), SYSVAR, 'Clock sysvar');
    poolCredit = netAmount(sale.tPool, creatorMint.transferFee, clock.readBigUInt64LE(16));
    const f = sale.terms.ammV2Fees;
    check(poolCredit > 0n && (poolCredit + f.virtualA) * (L.poolQuote(sale) + f.virtualB) >= 1_000_000n,
      'Net pool credit is too small to open a Lean AMM v2 pool.');
  } else checkMint(read(mint), tp, sale.decimals, supply, protocol?.mintMode === 1 ? auth : null);
  check(checkToken(read(sale.vault), tp, mint, auth, pin.configurableFees ? null : supply, false, sale.customToken) >= supply,
    'Token vault cannot cover its allocations.');
  check(read(auth) === null || !accountData(read(auth), L.SYSTEM, 'Launch authority').length,
    'Unexpected Launch authority data.');
  for (const key of [net.treasury, net.buyback]) {
    if (sale.quote) {
      checkToken(read(L.ata(key,q.mint)), L.TOKEN, q.mint, P(key), null);
    } else check(!accountData(read(key), L.SYSTEM, 'fee recipient').length && funds(read(key)) >= rent(0),
      'Fee recipient is not prefunded.');
  }
  const existingProtocolAta = protocol && await checkProtocol(protocol, read, slot, tp, mint, sale.customToken);
  const stage = preparedStage({ ...view, amm }, read, rent);
  const earlyAtas = !!(protocol && sale.quote);
  let existingQuoteAta = false;
  if (earlyAtas) {
    const quoteAta = read(L.ata(protocol.destination,q.mint));
    if (quoteAta) checkToken(quoteAta,L.TOKEN,q.mint,protocol.destination,null);
    existingQuoteAta = !!quoteAta;
  }
  if (earlyAtas && stage === 'finalize') {
    check(existingQuoteAta && existingProtocolAta, 'Prepared protocol accounts missing.');
    checkToken(read(vaultA),tp,mint,view.ammAuth,0n,false,sale.customToken);
  } else check(read(vaultA) === null, 'Pool vault already exists. Reconcile the previous settlement first.');
  check(read(vaultB) === null, 'Pool vault already exists. Reconcile the previous settlement first.');
  // Reserve the rehearsal's one-minute margin for the second transaction.
  // An already prepared sale can continue right up to the program's deadline.
  if (stage === 'prepare') check(time + 60n < sale.deadline && BigInt(now) + 60n < sale.deadline,
    'Too little time to prepare and finalize before the refund deadline.');
  // A Token-2022 ATA can require additional transfer-fee or hook extensions.
  // Use the already created sale vault's size for the same mint.
  const size = tp.equals(L.TOKEN) ? 165 : sale.customToken ? Math.max(170,read(sale.vault).data.length) : 170;
  const tokenRent = rent(size) ?? args.rent(size);
  check(typeof tokenRent === 'bigint' && u64(tokenRent) && tokenRent > 0n, 'Invalid token account rent quote.');
  const extraRent = tokenRent + (protocol && !existingProtocolAta ? tokenRent : 0n) +
    (earlyAtas && !existingQuoteAta ? rent(165) : 0n);
  const prepareRent = rent(1024) + rent(320) + rent(82) + (sale.quote ? 2n : 3n)*rent(165) +
    (earlyAtas ? extraRent : 0n);
  const finalizeRent = rent(165) + (earlyAtas ? 0n : extraRent);
  check(u64(maxRent) && prepareRent + finalizeRent <= BigInt(maxRent), 'Settlement exceeds approved rent budget.');
  check(!accountData(read(payer), L.SYSTEM, 'payer').length &&
    funds(read(payer)) > finalizeRent + (stage === 'prepare' ? prepareRent : 0n),
    'Insufficient payer balance for settlement rent and fees.');
  const used = L.usedOf(sale);
  const quote = Object.freeze({ currency:sale.quote ? 'USDC' : 'SOL', decimals:sale.quoteDecimals,
    used, fee:L.fee(used), poolQuote:L.poolQuote(sale), poolTokens:sale.tPool,
    ...(sale.terms.ammV2Fees ? {ammV2Fees:sale.terms.ammV2Fees,poolCredit} : {}),
    protocolQuote:L.protocolQuote(sale), excess:sale.raised-used, lpDest:String(lpDest), lpLock,
    treasury:L.treasuryCut(used), buyback:L.buybackCut(used), prepareRent, finalizeRent });
  if (!sale.quote && protocol && quote.protocolQuote && !read(protocol.destination))
    check(quote.protocolQuote >= rent(0), 'Protocol recipient needs prefunding.');
  const record = await recoveryRecord(pin, keys, account, stage, snapshot, recovery);
  function compile(instructions, expected) {
    const message = new TransactionMessage({ payerKey:payer, instructions, recentBlockhash:blockhash }).compileToV0Message([table]);
    const signers = Object.freeze(message.staticAccountKeys.slice(0, message.header.numRequiredSignatures).map(String));
    check(signers.length === expected.length && expected.every(key=>signers.includes(String(key))), 'Unexpected signer set.');
    const bytes = new VersionedTransaction(message).serialize();
    check(bytes.length <= 1232, 'Settlement does not fit a v0 transaction.');
    return { bytes, signers };
  }
  // Ensure both messages fit before spending Prepare rent. Simulate only
  // against the corresponding account state, with no blockhash replacement.
  const finish = compile(finalize, [payer,keys.pool,keys.position]);
  const { bytes, signers } = stage === 'prepare' ? compile(prepare,[payer,...fresh]) : finish;
  const probe = VersionedTransaction.deserialize(bytes);
  let simulated;
  try {
    simulated = await simulate(probe, {
      commitment:'finalized', minContextSlot:slot, sigVerify:false, replaceRecentBlockhash:false,
    });
  } catch { throw new Error('Settlement simulation unavailable. Retry with a new finalized snapshot.'); }
  check(Buffer.from(bytes).equals(Buffer.from(probe.serialize())), 'The transaction changed during simulation.');
  check(Number.isSafeInteger(simulated?.context?.slot) && simulated.context.slot >= slot && simulated.value?.err === null &&
    !simulated.value.replacementBlockhash,
    'Settlement simulation failed or was stale. Recheck the sale and all accounts.');
  return { stage, transaction:VersionedTransaction.deserialize(bytes), signers, recovery:record, pin, quote };
}
