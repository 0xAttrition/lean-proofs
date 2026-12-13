// Lean Launch economics, including capped sale previews. All balances are unscaled integer units. Keep settlement in
// launch.js so the preview and transaction builders use the same rounding.
import * as L from './launch.js';
import { netAmount } from './creatorToken.js';

const MAX = (1n << 64n) - 1n;
const min = (a, b) => a < b ? a : b;
const bps = (n, d) => n * 10000n / d;

// Reject a Number that lost precision before reaching this module. The form
// parser supplies BigInts, while decimals, modes and times may be small Numbers.
function uint(x) {
  if (typeof x === 'string' && !/^[0-9]{1,20}$/.test(x)) return null;
  if (typeof x !== 'string' && typeof x !== 'bigint' && !Number.isSafeInteger(x)) return null;
  const n = BigInt(x);
  return n >= 0n && n <= MAX ? n : null;
}

function terms(l) {
  if (!l) return null;
  const a = l.solved;
  const quote = l.quote ?? (uint(l.quoteDecimals ?? l.qd) === 6n ? 1 : 0);
  const d = uint(l.decimals ?? l.m?.decimals), qd = uint(l.quoteDecimals ?? l.qd ?? (quote ? 6 : 9));
  const fill = l.terms?.fill ?? 0, protocol = !!(l.handover ?? l.protocol);
  if (d === null || d > 255n || ![0, 1].includes(quote) || qd !== (quote ? 6n : 9n) || ![0, 1].includes(fill)) return null;
  const soft = uint(l.soft), hard = uint(l.hard), raised = uint(l.raised ?? 0n);
  if (!soft || !hard || soft > hard || raised === null || (fill && raised > hard)) return null;

  // Only a scheduled release can support wallet-limited USDC on mainnet.
  // Drafts model gross deposits in the chosen currency's base units.
  const walletCapBps = l.walletCapBps ?? 0;
  if (!Number.isInteger(walletCapBps) || walletCapBps < 0 || walletCapBps > 10000 ||
      (walletCapBps && (l.venue !== 4 || !L.openingCap(soft,walletCapBps)))) return null;
  const walletCap = walletCapBps ? L.walletCapAt({walletCapBps,raised,soft}) : uint(l.walletCap ?? l.raw?.walletCap ?? 0n);
  if (walletCap === null || (walletCap && ((quote && l.state != null && !l.scheduled) ||
      (!walletCapBps && (walletCap < (quote ? L.MIN_USDC : L.MIN_SOL) || walletCap > hard))))) return null;

  const tPresale = uint(a?.presale ?? l.tPresale), tPool = uint(a?.pool ?? l.tPool);
  const tTeam = uint(a?.team ?? l.tTeam ?? 0n), tProtocol = uint(a?.protocol ?? l.tProtocol ?? 0n);
  const poolBps = uint(l.poolBps ?? l.bps ?? (protocol ? null : 9500n));
  if (!tPresale || !tPool || tTeam === null || tProtocol === null || !poolBps) return null;
  // announceTerms uses the supply after any one-unit burn by solveTable.
  const supply = tPresale + tPool + tTeam + tProtocol;
  const burn = uint(a?.burn ?? 0n);
  const native = l.venue === 4 ? l.terms?.ammV2Fees : null;
  const virtualA = uint(native?.virtualA ?? 0n), virtualB = uint(native?.virtualB ?? 0n);
  const tax = l.transferFee || null, epoch = l.epoch ?? null;
  let netPool;
  try { netPool = netAmount(tPool, tax, epoch); } catch { return null; }
  if (virtualA == null || virtualB == null || virtualA + netPool > MAX ||
      virtualB + L.poolQuote({protocol,poolBps}, hard) > MAX) return null;
  if (burn === null || burn > 1n || supply + burn > MAX ||
      (a?.supply != null && uint(a.supply) !== supply) ||
      (a && l.m?.supply != null && uint(l.netSupply ?? l.m.supply) !== supply + burn) ||
      tPresale < L.MIN_PRESALE || tPool < L.MIN_POOL || tTeam > supply / 10n ||
      poolBps > 9500n || tPool !== tPresale * poolBps / 10000n ||
      (!protocol && (poolBps !== 9500n || tProtocol))) return null;
  if (l.state != null && ![L.ANNOUNCED, L.FINALIZED, L.RECLAIMED].includes(l.state)) return null;
  if (l.state === L.FINALIZED && (raised < soft || uint(l.used) !== min(raised, hard))) return null;
  const valuationSupply = uint(l.grossSupply ?? l.m?.supply ?? supply + burn);
  if (valuationSupply == null || valuationSupply < burn) return null;
  return { soft, hard, raised, fill, protocol, quote, walletCap, walletCapBps, poolBps, supply, burn, tPresale, tPool, tTeam, tProtocol,
    virtualA, virtualB, netPool, tax, epoch, valuationSupply:valuationSupply-burn,
    tokenUnit: 10n ** d, quoteUnit: 10n ** qd, decimals: Number(d), quoteDecimals: Number(qd) };
}

// The sale price is the accepted quote divided by the buyer allocation.
// Value the entire allocation table at that price, including LP and vesting.
// No FX prices or circulating-supply assumptions enter the settlement model.
const valuation=(t,used)=>[used*t.valuationSupply,t.tPresale*t.quoteUnit];

export function launchValuations(l) {
  const t=terms(l);
  if (!t) return null;
  return {soft:valuation(t,t.soft), hard:valuation(t,t.hard),
    current:t.raised>=t.soft ? valuation(t,min(t.raised,t.hard)) : null};
}

// Round the ratio once before converting for JSON or display. Converting
// each raw u64 product to Number first can lose whole base units.
export const quoteAmount=pair=>pair ? Number(formatRatio(pair,15).replaceAll(",","")) : null;
export function quoteValuations(l) {
  const v=launchValuations(l);
  return v && {soft:quoteAmount(v.soft),hard:quoteAmount(v.hard),current:quoteAmount(v.current)};
}

// Estimate the opening pool separately from the sale. Only real reserves
// are funded. Virtual balances change the ratio, and the transfer tax can
// change the number of real tokens deposited. Reprice at the current epoch.
export function openingValuations(l) {
  if (l?.venue !== 4 || !l.terms?.ammV2Fees) return launchValuations(l);
  const t=terms(l);
  if (!t?.netPool) return null;
  const at=used=>scenario(t,used,0n).poolFdv;
  const soft=at(t.soft), hard=at(t.hard);
  return soft && hard && {soft,hard,current:t.raised>=t.soft ? at(min(t.raised,t.hard)) : null};
}

export function quotePoolValuations(l) {
  if (l?.venue !== 4 || !l.terms?.ammV2Fees) return null;
  const v=openingValuations(l);
  return v && {soft:quoteAmount(v.soft),hard:quoteAmount(v.hard),current:quoteAmount(v.current)};
}

function livePhase(l, t, now) {
  if (l.state === L.FINALIZED) return 'claim';
  if (l.state === L.RECLAIMED) return 'reclaimed';
  if (l.state !== L.ANNOUNCED) return 'draft';
  // A partially refunded launch can no longer finalize, even if the caller
  // omitted the chain clock. Never substitute the browser clock for it.
  if (l.paidBack > 0n) return 'refund';
  if (now === null) return 'draft';
  const start = uint(l.start), end = uint(l.end), deadline = uint(l.deadline);
  if (deadline !== null && now >= deadline) return 'refund';
  if (end !== null && now >= end && t.raised < t.soft) return 'refund';
  if (deadline === null) return 'draft';
  const record = { ...t, terms: l.terms, state: l.state, start, end, deadline, scheduled: l.scheduled };
  if (L.full(record) && !l.scheduled) return 'finalize';
  return start === null || end === null ? 'draft' : L.phase(record, now);
}

const spot = (t, quote, tokens) => quote && tokens ? [quote * t.tokenUnit, tokens * t.quoteUnit] : null;

// An explicit raise is total demand, including any receipt being modelled.
// At a strict cap, excess demand never enters the launch. In a proportional
// launch the excess is received and refunded through separately floored claims.
function scenario(t, demand, contribution, phase = 'draft') {
  const raised = t.fill ? min(demand, t.hard) : demand;
  const status = phase === 'claim' ? 'finalized' : phase === 'refund' || phase === 'reclaimed' ? phase :
    raised < t.soft ? 'below-minimum' : phase === 'finalize' ? 'finalizable' : 'preview';
  const settles = status === 'preview' || status === 'finalizable' || status === 'finalized';
  const used = settles ? min(raised, t.hard) : 0n;
  const excess = raised > t.hard ? raised - t.hard : 0n;
  const sold = settles ? t.tPresale : 0n;
  const poolQuote = L.poolQuote(t, used);
  const poolFunded = !!(poolQuote && t.netPool);
  const poolPrice = poolFunded ? spot(t, poolQuote + t.virtualB, t.netPool + t.virtualA) : null;
  // At least this many distinct wallets must have contributed to reach the
  // gross total. It is a lower bound, independent of receipt count or owners.
  // A pro-rata sale can accept more than hard. A strict sale clips first.
  const walletLimit = L.walletCapAt(t,raised);
  const minWallets = walletLimit ? (raised + walletLimit - 1n) / walletLimit : raised ? 1n : 0n;
  const maxWalletAmount = walletLimit ? min(raised, walletLimit) : raised;
  const maxWalletTokens = raised ? sold * maxWalletAmount / raised : 0n;
  const receipt = contribution && contribution <= maxWalletAmount ? {
    amount: contribution,
    ...(settles ? L.shares({ ...t, raised }, contribution, used) :
      { tokens: 0n, back: contribution, used: 0n }),
  } : null;

  return {
    status, demand, raised, used, excess, notTaken: demand - raised, refund: raised - used,
    walletLimit, minWallets, maxWalletAmount, maxWalletTokens,
    fee: L.fee(used), treasury: L.treasuryCut(used), buyback: L.buybackCut(used),
    protocolQuote: L.protocolQuote(t, used), poolQuote, poolTokens: settles ? t.tPool : 0n,
    poolFunded, netPoolTokens: settles ? t.netPool : 0n,
    sold, soldBps: bps(sold, t.supply), receipt,
    // Exact ratios in whole quote units. FDV values the announced supply.
    price: spot(t, used, sold), poolPrice,
    poolFdv: poolPrice ? [poolPrice[0] * t.valuationSupply, poolPrice[1] * t.tokenUnit] : null,
    fdv: sold ? valuation(t, used) : null,
    // These are offers. The venue may leave a small residue. For SOL this
    // remainder goes to buybacks in addition to the base buyback fee.
    maxPoolQuoteDust: t.quote ? poolQuote / 100000n : min(poolQuote, L.SOL_DUST),
    maxPoolTokenDust: settles ? t.tPool / 100000n : 0n,
  };
}

function sample(low, high, steps, project) {
  const count = min(BigInt(steps), high - low);
  if (!count) return [project(low)];
  return Array.from({ length: Number(count) + 1 }, (_, i) => project(low + (high - low) * BigInt(i) / count));
}

/**
 * Accept a decoded launch (or launchverify.view) or a wizard plan with
 * { quote, venue, protocol: handover }. now is the chain time in seconds.
 * Invalid amounts, allocations and incomplete cap pairs return null.
 * walletCap is a per-sale total in quote base units. Zero or omitted means uncapped.
 * minWallets and maxWalletTokens describe the selected aggregate raise.
 * Mint eligibility, venue configuration and rent are separate launch checks.
 * A very small raise can round a declared protocol's pool offer to zero.
 * In that case poolFunded is false and the curve is unavailable.
 *
 * current respects settlement, refund and expiry. An explicit raise, the
 * two caps and all points are hypothetical successful-window scenarios.
 * Below minimum, refund is the gross refund if closed at this raise.
 * sold is the allocation before individual claims round down. contribution
 * is a receipt already included in the total. It can be smaller than the
 * minimum when a stop-at-cap contribution took the last available units.
 */
export function presaleEconomics(l, { raise, contribution, now } = {}) {
  const t = terms(l);
  if (!t) return null;
  const amount = uint(contribution ?? 0n), demand = uint(raise ?? t.raised);
  if (amount === null || demand === null || (now != null && uint(now) === null)) return null;
  const phase = livePhase(l, t, uint(now));
  const current = scenario(t, t.raised, amount, phase);
  const project = raised => scenario(t, raised, amount);
  const mode = l.venue ? ['locked', 'unlocked', 'burned'][l.terms?.lpLock] ?? null : null;
  const network = L.NETS[l.cluster === 'mainnet-beta' ? 'mainnet' : l.cluster];
  return {
    ...t, phase, softCap: t.soft, hardCap: t.hard,
    saleBps: bps(t.tPresale, t.supply), poolSupplyBps: bps(t.tPool, t.supply),
    // A quote preview does not imply that a live build supports it.
    quoteEnabled: !t.quote || !!l.scheduled || (network?.usdcLaunches ?? null),
    mintCanExpand: !!(l.mintMode ?? l.protocol?.mintMode),
    teamBps: bps(t.tTeam, t.supply), protocolBps: bps(t.tProtocol, t.supply),
    minContribution: L.effectiveMinimum(t),
    lp: { mode, pending: l.venue === L.VENUE.cpmm && l.state === L.FINALIZED && !(l.lpDone ?? l.raw?.lpDone) },
    soft: project(t.soft), hard: project(t.hard), current,
    selected: raise == null ? current : project(demand),
    points: sample(t.soft, t.hard, 24, project),
  };
}

/**
 * An illustrative, fee-free XYK reference from the opening offers. Every
 * point is one independent purchase. No chain state or wallet is consulted.
 * Native v2 can use virtual reserves. Real token liquidity bounds every
 * purchase. DAMM v2 has finite bounds and a finalizer-supplied price.
 */
export function poolCurve(l, raise, { steps = 24, maxQuoteIn, now } = {}) {
  const unsupported = reason => ({ supported: false, reason, points: [] });
  if (!Number.isInteger(steps) || steps < 1 || steps > 256) return unsupported('Choose 1 to 256 intervals.');
  const t = terms(l);
  if (!t || uint(raise ?? t.raised) === null || (now != null && uint(now) === null)) {
    return unsupported('Complete the allocation and both caps.');
  }
  if (l.venue === L.VENUE.damm) return unsupported('Meteora DAMM v2 uses a bounded range and a price set at finalization.');
  if (![L.VENUE.amm, L.VENUE.cpmm, 4].includes(l.venue)) return unsupported('Choose a constant-product pool to preview trades.');
  const { poolQuote, netPoolTokens:poolTokens } = scenario(t, uint(raise ?? t.raised), 0n, raise == null ? livePhase(l, t, uint(now)) : 'draft');
  if (!poolQuote || !poolTokens) return unsupported('This scenario funds no pool.');
  const a = poolTokens + t.virtualA, b = poolQuote + t.virtualB;
  const bound = t.virtualA ? (poolTokens * b - 1n) / t.virtualA : MAX;
  const max = uint(maxQuoteIn ?? min(bound, min(poolQuote, MAX - b)));
  if (max > bound) return unsupported('This purchase would exhaust the real token reserve.');
  if (!max || max + b > MAX) return unsupported('The quote reserve would be outside the supported range.');
  return {
    supported: true, reason: null, approximate: true, feeIncluded: false,
    note: 'Illustrative opening pool. Trading fees, deposit rounding and later trades are excluded.',
    points: sample(0n, max, steps, quoteIn => {
      const gross = a * quoteIn / (b + quoteIn);
      const tokensOut = netAmount(gross,t.tax,t.epoch);
      return { quoteIn, tokensOut, price: spot(t, b + quoteIn, a - gross),
        averagePrice: spot(t, quoteIn, tokensOut) };
    }),
  };
}

/** Round a nonnegative rational once to significant figures, without converting balances to floats. */
export function formatRatio(pair, significant = 5) {
  if (typeof pair?.[0] !== 'bigint' || typeof pair[1] !== 'bigint' || pair[1] <= 0n || pair[0] < 0n) return '—';
  if (!Number.isInteger(significant) || significant < 1 || significant > 20) throw new RangeError('Use 1 to 20 significant digits.');
  const [n, d] = pair;
  if (!n) return '0';
  let exponent = n.toString().length - d.toString().length;
  if (exponent >= 0 ? n < d * 10n ** BigInt(exponent) : n * 10n ** BigInt(-exponent) < d) exponent--;
  const scale = significant - exponent - 1;
  const top = n * 10n ** BigInt(Math.max(0, scale)), bottom = d * 10n ** BigInt(Math.max(0, -scale));
  let digits = ((top + bottom / 2n) / bottom).toString();
  if (digits.length > significant) { exponent++; digits = digits.slice(0, significant); }
  const scientific = exponent < -12 || exponent > 18;
  const split = scientific ? 1 : exponent + 1;
  const integer = split <= 0 ? '0' : digits.slice(0, split).padEnd(split, '0');
  const fraction = ('0'.repeat(Math.max(0, -split)) + digits.slice(Math.max(0, split))).replace(/0+$/, '');
  return BigInt(integer).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + (scientific ? 'e' + exponent : '');
}
