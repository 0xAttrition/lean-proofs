/** Read-only inspection of a finalized venue-4 Fair Launch. The caller
 * supplies a single finalized snapshot for the loader pin and every account.
 * All balances and liquidity units returned to clients are decimal strings. */
import { PublicKey } from '@solana/web3.js';
import { Buffer } from 'buffer';
import * as L from './launch.js';
import { decodeLaunchV2, V2_AMM, VENUE_V2 } from './ammV2.js';
import { FIXED_V2_FEES, encodeV2Fees, endingV2Fee, protocolV2Rate } from './ammV2Fees.js';

const key = value => new PublicKey(value);
const at = (data, off) => key(data.subarray(off, off + 32));
const check = (ok, error) => { if (!ok) throw new Error(error); };

// Include announced virtual reserves and match the AMM's two integer
// rounding paths when deriving the initial position from the sale terms.
function firstLiquidity(a, b) {
  const sqrt = n => {
    if (n < 2n) return n;
    let x = n, next = (n + 1n) / 2n;
    while (next < x) { x = next; next = (x + n/x) / 2n; }
    return x;
  };
  return a*b < (1n << 64n) ? sqrt(a*b) : sqrt(a)*sqrt(b);
}

function layout(pin, sale, tokenProgram) {
  check(pin && Object.hasOwn(V2_AMM,pin.cluster) && pin.amm === V2_AMM[pin.cluster], 'AMM v2 pin required.');
  check(sale?.key && sale.state === L.FINALIZED && sale.venue === VENUE_V2 &&
    (sale.quote === 0 || sale.quote === 1 && pin.cluster === 'mainnet') &&
    sale.quoteDecimals === (sale.quote ? 6 : 9) &&
    sale.pool && sale.position && sale.lpKey && sale.terms?.lpDest && [0, 1].includes(sale.terms.lpLock),
  'Expected a finalized venue-4 sale.');
  const token = key(tokenProgram);
  check(token.equals(L.TOKEN) || token.equals(L.TOKEN_2022), 'Unsupported sale token program.');
  const [authority, bump] = L.authority(sale.pool, pin.amm);
  const [creator] = L.authority(sale.key, pin.program);
  const quoteMint = sale.quote ? key(L.NETS.mainnet.usdc) : L.NATIVE_MINT;
  const vaultA = L.ata(authority, sale.mint, token), vaultB = L.ata(authority, quoteMint);
  const recipient = sale.terms.lpDest, recipientAta = L.ata(recipient, sale.lpKey);
  const addresses = [sale.key, sale.pool, vaultA, vaultB, sale.position, sale.lpKey, recipientAta].map(key);
  const distinct = [...addresses, authority, creator, sale.mint, quoteMint];
  if (sale.quote) distinct.push(sale.quoteVault);
  check(!distinct.some(k => k.equals(L.SYSTEM)) && new Set(distinct.map(String)).size === distinct.length,
    'Invalid or aliased position addresses.');
  return { addresses, token, authority, bump, creator, vaultA, vaultB, quoteMint, recipient, recipientAta };
}

/** Initial planning only. Include the sale itself to recheck the original
 * links in the same finalized read. Use an explicit null for a missing ATA. */
export function positionAccountsV2(pin, sale, tokenProgram) {
  return layout(pin, sale, tokenProgram).addresses;
}

function owned(raw, program, label) {
  check(raw?.executable === false && raw.data instanceof Uint8Array && key(raw.owner).equals(key(program)),
    'Missing or invalid ' + label + ' account.');
  return Buffer.from(raw.data);
}

function vault(raw, address, program, mint, authority, pool, i, custom = false) {
  const d = owned(raw, program, 'vault');
  const immutable = program.equals(L.TOKEN_2022) && d.length === 170 && d[165] === 2 && d.readUInt32LE(166) === 7;
  const extended = custom && program.equals(L.TOKEN_2022) && d.length >= 166 && d[165] === 2;
  check((d.length === 165 || immutable || extended) && d[108] === 1 && at(d, 0).equals(mint) &&
    at(d, 32).equals(authority) && !d.readUInt32LE(72) && !d.readUInt32LE(129) &&
    !d.readBigUInt64LE(121) && d.readUInt32LE(109) === Number(mint.equals(L.NATIVE_MINT)), 'Unexpected vault layout, mint or custody.');
  const balance = d.readBigUInt64LE(64), reserve = pool.readBigUInt64LE(176 + 8*i);
  const lpFees = pool.readBigUInt64LE(256 + 8*i), protocolFees = pool.readBigUInt64LE(272 + 8*i);
  const owed = reserve + lpFees + protocolFees;
  if (mint.equals(L.NATIVE_MINT)) {
    check((Number.isSafeInteger(raw.lamports) || typeof raw.lamports === 'bigint') &&
      BigInt(raw.lamports) >= d.readBigUInt64LE(113) + balance, 'Inconsistent wrapped SOL backing.');
  }
  return { address:String(address), mint:String(mint), tokenProgram:String(program), decimals:pool[9+i],
    balance:String(balance), reserve:String(reserve), lpFees:String(lpFees), protocolFees:String(protocolFees),
    required:String(owed), margin:String(balance - owed), covered:balance >= owed };
}

function nftStatus(mint, recipient, recipientAta, raw, account) {
  const m = owned(raw, L.TOKEN, 'position mint');
  check(m.length === 82 && m[44] === 0 && m[45] === 1 && !m.readUInt32LE(0) && !m.readUInt32LE(46) &&
    m.readBigUInt64LE(36) <= 1n, 'Invalid position NFT mint, supply or authority.');
  const supply = m.readBigUInt64LE(36);
  let amount = null, authority = null, delegated = false;
  if (account !== null) {
    const d = owned(account, L.TOKEN, 'original recipient ATA');
    check(d.length === 165 && d[108] === 1 && at(d, 0).equals(mint) && !d.readUInt32LE(109) &&
      d.readUInt32LE(72) <= 1 && d.readUInt32LE(129) <= 1 && d.readBigUInt64LE(64) <= supply,
    'Invalid original position NFT account.');
    amount = d.readBigUInt64LE(64);
    authority = at(d, 32);
    delegated = d.readUInt32LE(72) === 1 && d.readBigUInt64LE(121) > 0n;
  }
  // A missing or empty original ATA cannot identify the current holder.
  const status = !supply ? 'burned' : account === null ? 'original_ata_missing' : !amount ? 'original_ata_empty' :
    authority.equals(recipient) ? 'at_original_recipient' : 'ata_authority_changed';
  return { mint:String(mint), supply:String(supply), status, originalRecipient:String(recipient),
    originalAta:String(recipientAta), originalAtaAmount:amount === null ? null : String(amount),
    observedOwner:amount === 1n ? String(authority) : null, delegated };
}

/** No assumptions about the wallet retaining its NFT or current reserves
 * matching the sale. Vesting is stored state, not a clock-adjusted quote. */
export function inspectPositionV2(pin, sale, tokenProgram, accounts) {
  const plan = layout(pin, sale, tokenProgram);
  check(accounts instanceof Map, 'Expected a finalized account map.');
  const read = k => {
    check(accounts.has(String(k)), 'Incomplete position snapshot.');
    return accounts.get(String(k));
  };
  const rawSale = read(sale.key);
  owned(rawSale, pin.program, 'launch');
  const fresh = decodeLaunchV2(pin, sale.key, rawSale);
  const { addresses, authority, creator, bump, token, vaultA, vaultB, quoteMint, recipient, recipientAta } =
    layout(pin, fresh, tokenProgram);
  check(addresses.every((p, i) => p.equals(plan.addresses[i])) &&
    fresh.terms.lpLock === sale.terms.lpLock && recipient.equals(plan.recipient) &&
    (!fresh.quote || fresh.quoteVault.equals(sale.quoteVault)),
    'Launch links changed. Refresh the sale and position accounts.');
  const { key:launch, pool, position, mint, lpKey, used, tPool } = fresh;
  check(used >= fresh.soft && used === (fresh.raised < fresh.hard ? fresh.raised : fresh.hard) &&
    tPool > 0n && fresh.poolBps > 0n && fresh.poolBps <= 9500n &&
    (fresh.protocol || fresh.poolBps === 9500n) && tPool === fresh.tPresale * fresh.poolBps / 10000n,
  'Inconsistent finalized presale amounts.');
  const fees = fresh.terms.ammV2Fees ?? FIXED_V2_FEES;
  check(Buffer.from(encodeV2Fees(fees)).equals(Buffer.from(encodeV2Fees(sale.terms.ammV2Fees ?? FIXED_V2_FEES))) &&
    sale.customToken === fresh.customToken && sale.mintMode === fresh.mintMode, 'Launch policy changed.');
  // The token's current transfer tax cannot reconstruct its tax at settlement.
  const openingQuote = L.poolQuote(fresh), openingUnits = fresh.customToken ? null :
    firstLiquidity(tPool + fees.virtualA, openingQuote + fees.virtualB);
  check(openingUnits === null || openingUnits >= 1000n, 'Initial liquidity below venue minimum.');
  const p = owned(read(pool), pin.amm, 'pool'), q = owned(read(position), pin.amm, 'position');
  check(p.length === 1024 && p.toString('latin1', 0, 8) === 'LEANAMM2' && p[8] === bump &&
    p[9] === fresh.decimals && p[10] === fresh.quoteDecimals && at(p, 16).equals(mint) && at(p, 48).equals(quoteMint) &&
    at(p, 80).equals(vaultA) && at(p, 112).equals(vaultB) && at(p, 144).equals(authority) &&
    at(p, 392).equals(creator), 'Invalid pool identity, mints, vaults or authority.');
  // Virtual reserves can scale with liquidity, or change on an unlocked
  // adjustable position. Fee parameters stay fixed by the opening terms.
  check(p[11] === fees.mode && p[12] === Number(fees.adjustable) && p[13] === Number(fees.byTime) &&
    p[14] === fees.schedule && p[15] === Number(fees.dynamic) &&
    (fees.adjustable || ((fees.virtualA || !p.readBigUInt64LE(192)) && (fees.virtualB || !p.readBigUInt64LE(200)))) &&
    p.readBigUInt64LE(288) === fees.cliff && p.readBigUInt64LE(296) === fees.periods &&
    p.readBigUInt64LE(304) === fees.frequency && p.readBigUInt64LE(312) === fees.reduction &&
    p.readUInt16LE(328) === fees.compound && p.readUInt16LE(330) === fees.filter &&
    p.readUInt16LE(332) === fees.decay && p.readUInt16LE(334) === fees.dynamicReduction &&
    p.readUInt32LE(336) === fees.maxVolatility && p.readUInt32LE(340) === fees.control,
    'Unexpected pool fee or curve.');
  check(q.length === 320 && q.toString('latin1', 0, 8) === 'LEANPOS2' &&
    at(q, 8).equals(pool) && at(q, 40).equals(lpKey), 'Invalid position identity or NFT link.');
  const total = p.readBigUInt64LE(208), poolPermanent = p.readBigUInt64LE(216), positions = p.readBigUInt64LE(384);
  const unlocked = q.readBigUInt64LE(72), permanent = q.readBigUInt64LE(80), vesting = q.readBigUInt64LE(88);
  check(positions > 0n && permanent <= poolPermanent && poolPermanent + unlocked + vesting <= total,
    'Inconsistent position or pool liquidity.');
  const a = vault(read(vaultA), vaultA, token, mint, authority, p, 0, fresh.customToken);
  const b = vault(read(vaultB), vaultB, L.TOKEN, quoteMint, authority, p, 1);
  return { cluster:pin.cluster, slot:pin.slot, launch:String(launch), pool:String(pool), position:String(position),
    authority:String(authority),
    ...(fees.schedule || fees.dynamic ? {feeBps:null,protocolFeeBps:null} :
      {feeBps:Number(fees.cliff)/100000, protocolFeeBps:Number(protocolV2Rate(fees.cliff))/100000}),
    ...(fresh.terms.ammV2Fees ? {
      openingFeePpb:String(fees.cliff), endingBaseFeePpb:String(endingV2Fee(fees)), dynamic:fees.dynamic,
      activation:String(p.readBigUInt64LE(320)), byTime:fees.byTime,
      virtualA:String(p.readBigUInt64LE(192)),virtualB:String(p.readBigUInt64LE(200)),
    } : {}),
    original:{ currency:fresh.quote?'USDC':'SOL', decimals:fresh.quoteDecimals, used:String(used), fee:String(L.fee(used)),
      poolQuote:String(openingQuote), protocolQuote:String(L.protocolQuote(fresh)), poolTokens:String(tPool),
      ...fresh.quote?{}:{ usedLamports:String(used), feeLamports:String(L.fee(used)),
        poolLamports:String(openingQuote), protocolLamports:String(L.protocolQuote(fresh)) },
      liquidity:openingUnits === null ? null : String(openingUnits),
      lock:fresh.terms.lpLock === 0 ? 'permanent' : 'unlocked' },
    liquidity:{ poolTotal:String(total), poolPermanent:String(poolPermanent), positions:String(positions),
      total:String(unlocked + permanent + vesting), unlocked:String(unlocked), permanent:String(permanent),
      vesting:String(vesting), locked:String(permanent + vesting),
      permanentFloorMet:fresh.terms.lpLock === 0 && openingUnits !== null ? permanent >= openingUnits : null },
    nft:nftStatus(lpKey, recipient, recipientAta, read(lpKey), read(recipientAta)),
    vaultA:a, vaultB:b, covered:a.covered && b.covered };
}
