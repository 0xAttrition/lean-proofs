// Offline launch calculations. Run with node web/test/presaleEconomics.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/launch.js';
import * as LV from '../src/launchverify.js';
import { presaleView } from '../src/presaleView.js';
import { quoteRate, dollarRange, valuationText } from '../src/launchUsd.js';
import { presaleEconomics, poolCurve, formatRatio, quoteValuations, launchValuations } from '../src/presaleEconomics.js';

const SOL = 1_000_000_000n, USDC = 1_000_000n, MAX = (1n << 64n) - 1n;
const presale = 100_000_000n * 1_000_000n, pool = 95_000_000n * 1_000_000n;
const launch = {
  state: L.ANNOUNCED, start: 100, end: 200, deadline: 300,
  decimals: 6, quote: LV.SOL, quoteDecimals: 9, venue: LV.AMM,
  tPresale: presale, tPool: pool, tTeam: 5_000_000n * 1_000_000n, tProtocol: 0n,
  terms: { fill: 0, lpLock: L.LP.burned }, poolBps: 9500n, protocol: null,
  soft: 10n * SOL, hard: 100n * SOL, raised: 12n * SOL, used: 0n,
};
const preview = (overrides = {}, options = {}) => presaleEconomics({ ...launch, ...overrides }, { now: 150, ...options });

test('soft and hard caps sell the same fixed allocation at different prices', () => {
  const m = preview();
  assert.equal(m.supply, 200_000_000_000_000n);
  assert.deepEqual([m.saleBps, m.poolSupplyBps, m.teamBps, m.protocolBps], [5000n, 4750n, 250n, 0n]);
  assert.equal(m.poolBps, 9500n);
  assert.equal(m.lp.mode, 'burned');
  assert.equal(m.minContribution, SOL / 100n);
  assert.equal(m.phase, 'open');
  assert.equal(m.current.status, 'preview');
  assert.equal(m.selected, m.current);
  assert.equal(m.soft.sold, presale);
  assert.equal(m.hard.sold, presale);
  assert.equal(m.soft.soldBps, m.hard.soldBps);
  assert.equal(formatRatio(m.soft.price), '0.0000001');
  assert.equal(formatRatio(m.hard.price), '0.000001');
  assert.equal(formatRatio(m.soft.fdv), '20');
  assert.equal(formatRatio(m.hard.fdv), '200');
  assert.equal(formatRatio(m.hard.poolPrice), '0.000001');
  assert.equal(m.hard.poolQuote, 95n * SOL);
  assert.equal(m.hard.poolTokens, pool);
  assert.equal(m.hard.fee, 5n * SOL);
  assert.equal(m.hard.maxPoolQuoteDust, 16n);
  assert.equal(m.points.length, 25);
  assert.deepEqual(m.points.at(0), m.soft);
  assert.deepEqual(m.points.at(-1), m.hard);
  for (let i = 1; i < m.points.length; i++) {
    const a = m.points[i - 1], b = m.points[i];
    assert(a.raised < b.raised);
    assert.equal(a.price[0] * b.used, b.price[0] * a.used);
    assert.equal(a.price[1], b.price[1]);
  }
});

test('the v5 record decoder and page view agree with the preview and receipt', () => {
  const bytes = Buffer.alloc(L.LAUNCH_SIZE);
  bytes.write('LLAUNCH1');
  bytes[10] = LV.AMM;
  bytes[11] = L.ANNOUNCED;
  bytes[12] = 6;
  bytes[13] = 9;
  bytes[601] = L.LP.burned;
  for (const [offset, n] of [[184, 100n], [192, 200n], [200, 300n], [208, launch.soft], [216, launch.hard],
    [224, presale], [232, pool], [240, launch.tTeam], [256, 120n * SOL], [448, 9500n]]) bytes.writeBigUInt64LE(n, offset);
  for (const [i, amount] of [presale, pool, launch.tTeam].entries()) {
    bytes[352 + i * 16] = i + 1;
    bytes.writeBigUInt64LE(amount, 360 + i * 16);
  }
  const raw = L.decodeLaunch(bytes), l = LV.view(raw), opts = { now: 150, contribution: SOL };
  const m = presaleEconomics(l, opts), current = m.current;
  assert.deepEqual(m, presaleEconomics(raw, opts));
  assert.equal(current.raised, 120n * SOL);
  assert.equal(current.used, 100n * SOL);
  assert.equal(current.refund, 20n * SOL);
  assert.equal(current.excess, 20n * SOL);
  assert.equal(current.notTaken, 0n);
  assert.deepEqual(current.price, m.hard.price);
  assert.deepEqual(current.receipt, { amount: SOL, tokens: presale / 120n, back: 166_666_666n, used: 833_333_334n });
  assert.equal(current.receipt.tokens, LV.shareOf(l, SOL).tokens);
  assert.equal(current.poolQuote, LV.split(l).pool);
  assert.equal(m.supply, L.allocations(raw).supply);
});

test('stop-at-cap clips the last contribution before receipt division and can finalize early', () => {
  const l = { ...launch, terms: { fill: 1, lpLock: L.LP.unlocked }, raised: launch.hard - 1n };
  const receipt = L.takes(l, L.MIN_SOL);
  const m = presaleEconomics(l, { now: 150, raise: l.raised + L.MIN_SOL, contribution: receipt });
  assert.equal(receipt, 1n);
  assert.equal(m.phase, 'open');
  assert.equal(m.lp.mode, 'unlocked');
  assert.equal(m.selected.raised, launch.hard);
  assert.equal(m.selected.notTaken, L.MIN_SOL - 1n);
  assert.equal(m.selected.refund, 0n);
  assert.equal(m.selected.excess, 0n);
  assert.equal(m.selected.receipt.tokens, presale / launch.hard);
  assert.equal(m.selected.receipt.back, 0n);
  const full = presaleEconomics({ ...l, raised: launch.hard }, { now: 150 });
  assert.equal(full.phase, 'finalize');
  assert.equal(full.current.status, 'finalizable');
  assert.equal(preview({ raised: launch.hard }).phase, 'open');
  assert.equal(presaleEconomics({ ...l, raised: launch.hard + 1n }), null);
});

test('below minimum, ending, finalization, expiry and reclaim respect chain time', () => {
  const small = { raised: 5n * SOL };
  const low = preview(small, { contribution: SOL });
  assert.equal(low.current.status, 'below-minimum');
  assert.deepEqual(low.current.receipt, { amount: SOL, tokens: 0n, back: SOL, used: 0n });
  for (const k of ['used', 'sold', 'poolQuote', 'fee', 'treasury', 'buyback', 'protocolQuote']) assert.equal(low.current[k], 0n);
  for (const k of ['price', 'poolPrice', 'fdv']) assert.equal(low.current[k], null);
  assert.equal(low.current.refund, small.raised);
  assert.equal(preview({ raised: 0n }, { now: 99 }).phase, 'notice');
  assert.equal(preview(small, { now: 199 }).phase, 'open');
  assert.equal(preview(small, { now: 200 }).phase, 'refund');
  assert.equal(preview({ ...small, start: null, deadline: null }, { now: 200 }).phase, 'refund');
  assert.equal(preview({ start: null, end: null }, { now: 300 }).phase, 'refund');
  assert.equal(preview({}, { now: 200 }).current.status, 'finalizable');
  assert.equal(preview({}, { now: 299 }).phase, 'finalize');
  const expired = preview({}, { now: 300, raise: launch.soft });
  assert.equal(expired.current.status, 'refund');
  assert.equal(expired.current.refund, launch.raised);
  assert.equal(expired.current.price, null);
  assert.deepEqual(expired.selected, expired.soft);
  assert.equal(poolCurve(launch, undefined, { now: 300 }).supported, false);
  assert.equal(preview({ paidBack: 1n }).phase, 'refund');
  assert.equal(preview({ state: L.RECLAIMED }).current.status, 'reclaimed');
  const done = preview({ state: L.FINALIZED, used: launch.raised, venue: LV.CPMM,
    terms: { fill: 0, lpLock: L.LP.locked }, lpDone: 0 }, { now: 301 });
  assert.equal(done.current.status, 'finalized');
  assert.equal(done.phase, 'claim');
  assert.equal(done.lp.pending, true);
  assert.equal(done.lp.mode, 'locked');
  assert.equal(done.current.used, launch.raised);
  assert.equal(done.hard.used, launch.hard);
});

test('declaring a protocol changes the rounding even at 9500 bps', () => {
  const raise = 1_000_000_019n, caps = { soft: 1n, hard: 2n * SOL };
  const a = preview(caps, { raise }).selected;
  const b = preview({ ...caps, protocol: { mintMode: 1 } }, { raise });
  assert.equal(b.mintCanExpand, true);
  assert.equal(a.poolQuote, 950_000_019n);
  assert.equal(a.protocolQuote, 0n);
  assert.equal(b.selected.poolQuote, 950_000_018n);
  assert.equal(b.selected.protocolQuote, 1n);
  const odd = preview(caps, { raise: 101n }).selected;
  assert.deepEqual([odd.fee, odd.treasury, odd.buyback], [5n, 2n, 3n]);
  assert.equal(b.soft.poolQuote, 0n);
  assert.equal(b.soft.poolFunded, false);
  assert.equal(b.soft.poolPrice, null);
});

test('draft plans use post-burn supply and provisional handover before the protocol is pinned', () => {
  const supply = 1_950_000_002n, solved = LV.solveTable(supply, 0n, 0n, 9500);
  const plan = { supply, m: { decimals: 0, supply }, soft: SOL, hard: 10n * SOL, solved, qd: 9, bps: 9500 };
  const m = presaleEconomics(plan, { raise: plan.soft });
  assert.equal(m.phase, 'draft');
  assert.equal(m.current.price, null);
  assert.deepEqual(m.selected, m.soft);
  assert.equal(solved.burn, 1n);
  assert.equal(m.burn, 1n);
  assert.equal(presaleEconomics({ ...plan, m: { decimals: 0, supply: supply + 1n } }), null);
  assert.equal(m.supply, supply - 1n);
  assert.equal(m.lp.mode, null);
  const custom = presaleEconomics({ ...plan, supply: 3_000_000_000n, m: { decimals: 0, supply: 3_000_000_000n },
    solved: LV.solveTable(3_000_000_000n, 0n, 1_000_000_000n, 6000),
    bps: 6000, protocol: true, venue: LV.CPMM });
  assert.equal(custom.hard.protocolQuote, 3_500_000_000n);
  assert.equal(custom.hard.poolQuote, 6n * SOL);
  assert.equal(custom.tProtocol, 1_000_000_000n);
});

test('USDC uses six decimals and a distinct minimum and rounding allowance', () => {
  const l = { quote: LV.USDC, quoteDecimals: 6, soft: USDC, hard: 100n * USDC,
    raised: USDC, decimals: 0, tPresale: 100_000_000n, tPool: 95_000_000n, tTeam: 0n };
  const m = preview({ ...l, cluster: 'devnet' });
  assert.equal(m.quoteEnabled, true);
  assert.equal(preview({ ...l, cluster: 'mainnet-beta' }).quoteEnabled, LV.usdcOn('mainnet-beta'));
  assert.equal(m.minContribution, USDC);
  assert.equal(formatRatio(m.current.price), '0.00000001');
  assert.equal(m.current.maxPoolQuoteDust, 9n);
  assert.equal(m.current.maxPoolTokenDust, 950n);
  assert.equal(formatRatio(m.current.fdv), '1.95');
});

test('wallet-limited USDC drafts use exact base units and scheduled fills wait for the announced end', () => {
  const t = { state: undefined, cluster: 'mainnet-beta', quote: LV.USDC, quoteDecimals: 6,
    terms: {fill: 1}, soft: 5n * USDC, hard: 10n * USDC + 1n, raised: 0n, walletCap: USDC };
  const draft = preview(t);
  assert.equal(draft.quoteEnabled, false);
  assert.equal(draft.hard.minWallets, 11n);
  assert.equal(draft.hard.fee, 500000n);
  assert.equal(preview({...t, walletCap: USDC-1n}), null);
  assert.equal(preview({...t, walletCap: t.hard+1n}), null);
  const full = {...t, scheduled:true, state:L.ANNOUNCED, raised:t.hard};
  assert.equal(preview(full, {now:199}).phase, "filled");
  assert.equal(preview(full, {now:199}).current.status, "preview");
  assert.equal(preview(full, {now:200}).phase, "finalize");
  assert.equal(preview(full, {now:300}).phase, "refund");
  assert.equal(preview({...full, scheduled:false, walletCap:0n}, {now:199}).phase, "finalize");
  const { body } = presaleView({ ...launch, ...full },{key:"filled",now:199,onCap:assert.fail});
  assert.doesNotMatch(body,/ec-apply/);
  assert.match(body,/1 USDC/);
});

test('equal caps and compact ranges have no repeated graph coordinates', () => {
  const m = preview({ hard: launch.soft });
  assert.deepEqual(m.soft, m.hard);
  assert.deepEqual(m.points, [m.soft]);
  assert.deepEqual(preview({ hard: launch.soft + 2n }).points.map(p => p.raised),
    [launch.soft, launch.soft + 1n, launch.soft + 2n]);
});

test('opening XYK illustration is monotonic, rounded down and clearly distinguished from a quote', () => {
  for (const venue of [LV.AMM, LV.CPMM]) {
    const curve = poolCurve({ ...launch, venue }, launch.hard, { steps: 8 });
    assert(curve.supported && curve.approximate && !curve.feeIncluded);
    assert.match(curve.note, /fees/);
    assert.equal(curve.points.length, 9);
    assert.equal(curve.points[0].averagePrice, null);
    assert.equal(curve.points[0].quoteIn, 0n);
    assert.equal(curve.points.at(-1).quoteIn, 95n * SOL);
    assert.equal(curve.points.at(-1).tokensOut, pool / 2n);
    assert.equal(formatRatio(curve.points.at(-1).price), '0.000004');
    assert.equal(formatRatio(curve.points.at(-1).averagePrice), '0.000002');
    for (let i = 1; i < curve.points.length; i++) {
      const { quoteIn, tokensOut, price } = curve.points[i], prev = curve.points[i - 1];
      assert.equal(tokensOut, pool * quoteIn / (95n * SOL + quoteIn));
      assert((pool - tokensOut) * (95n * SOL + quoteIn) >= pool * 95n * SOL);
      assert(price[0] * prev.price[1] > price[1] * prev.price[0]);
    }
  }
  assert.match(poolCurve({ ...launch, venue: LV.DAMM }, launch.soft).reason, /bounded/);
  assert.equal(poolCurve({ ...launch, venue: null }, launch.soft).supported, false);
  assert.equal(poolCurve(launch, launch.soft - 1n).supported, false);
  assert.equal(poolCurve(launch, launch.soft, { steps: 0 }).supported, false);
  assert.equal(poolCurve(launch, launch.soft, { maxQuoteIn: MAX }).supported, false);
});

test('invalid drafts and unsupported integer ranges never become prices', () => {
  for (const bad of [{ hard: null }, { hard: 0n }, { hard: launch.soft - 1n }, { soft: 0n },
    { soft: -1 }, { raised: Number.MAX_SAFE_INTEGER + 1 }, { hard: MAX + 1n }, { tPresale: MAX },
    { tTeam: presale }, { tProtocol: 1n }, { poolBps: 9501 }, { tPool: pool + 1n },
    { tPresale: 999999n, tPool: 949999n }, { decimals: 256 }, { quote: 8 }, { quoteDecimals: 8 },
    { state: 255 }, { state: L.FINALIZED, used: 1n }, { terms: { fill: 3 } }]) assert.equal(preview(bad), null);
  for (const raise of [-1n, MAX + 1n, '1.15', '   ', '1,000', NaN, Infinity, 4.5]) assert.equal(preview({}, { raise }), null);
  assert.equal(preview({}, { contribution: launch.raised + 1n }).current.receipt, null);
});

test('formatter uses integer significant-digit rounding at extremes', () => {
  assert.equal(formatRatio(null), '—');
  assert.equal(formatRatio([1n, 0n]), '—');
  assert.equal(formatRatio([0n, 8n]), '0');
  assert.equal(formatRatio([1n, 3n]), '0.33333');
  assert.equal(formatRatio([199999n, 20000n]), '10');
  assert.equal(formatRatio([123455n, 1n]), '123,460');
  assert.equal(formatRatio([1n, 10n ** 19n]), '1e-19');
  assert.equal(formatRatio([MAX, 1n], 20), '1.8446744073709551615e19');
  assert.equal(formatRatio([9_007_199_254_740_993n, 1n], 17), '9,007,199,254,740,993');
  assert.equal(formatRatio(preview({ decimals: 255 }).hard.price), '1e243');
  assert.throws(() => formatRatio([1n, 2n], 0), RangeError);
});

test('independent integer settlement checks across 250 allocations and u64-sized raises', () => {
  let seed = 23n;
  function random() {
    seed = (6364136223846793005n * seed + 1442695040888963407n) & MAX;
    return seed;
  }
  for (let i = 0; i < 250; i++) {
    const protocol = i % 3 !== 0, bps = protocol ? 1n + random() % 9500n : 9500n;
    const sale = 1_000_000_000n + random() % (MAX / 3n);
    const hard = random() || 1n, soft = 1n + random() % hard, raised = random();
    const amount = 1n + random() % raised;
    const m = preview({ protocol, poolBps: bps, hard, soft, raised, tPresale: sale,
      tPool: sale * bps / 10000n, tTeam: 0n, tProtocol: protocol ? sale / 20n : 0n }, { contribution: amount });
    const s = m.current, used = raised < soft ? 0n : raised > hard ? hard : raised;
    assert.equal(s.used, used);
    assert.equal(s.fee, used / 20n);
    assert.equal(s.poolQuote, protocol ? used * bps / 10000n : used - used / 20n);
    assert.equal(s.treasury, used / 40n);
    assert.equal(s.buyback, used / 20n - used / 40n);
    assert.equal(s.poolQuote + s.treasury + s.buyback + s.protocolQuote + s.refund, raised);
    assert.equal(s.receipt.tokens, used ? amount * sale / raised : 0n);
    assert.equal(s.receipt.back, amount * (raised - used) / raised);
    assert.equal(s.receipt.used + s.receipt.back, amount);
    if (used) assert.equal(s.price[0] * sale * SOL, used * 1_000_000n * s.price[1]);
  }
});

test('a cap is cumulative per wallet and denominated in SOL, with exact bounds', () => {
  assert.equal(preview().walletCap, 0n);
  assert.equal(preview({ walletCap: 0n }).hard.minWallets, 1n);
  assert.equal(preview({ walletCap: 0n }).hard.maxWalletTokens, presale);
  assert.equal(preview({ walletCap: L.MIN_SOL }).walletCap, 10_000_000n);
  assert.equal(preview({ walletCap: launch.hard }).hard.minWallets, 1n);
  assert.equal(preview({ raw: { walletCap: 2n * SOL } }).soft.minWallets, 5n);
  for (const walletCap of [-1n, 1n, L.MIN_SOL - 1n, launch.hard + 1n, MAX + 1n, '1.2', NaN]) {
    assert.equal(preview({ walletCap }), null);
  }
  assert.equal(preview({ quote: LV.USDC, quoteDecimals: 6, walletCap: SOL }), null);
});

test('one more lamport beyond a wallet multiple requires another wallet', () => {
  const walletCap = 3n * SOL, inputs = { walletCap };
  const m = preview(inputs);
  assert.deepEqual([m.soft.minWallets, m.hard.minWallets], [4n, 34n]);
  assert.equal(m.current.minWallets, 4n);
  assert.equal(preview(inputs, { raise: launch.raised + 1n }).selected.minWallets, 5n);
  const low = preview(inputs, { raise: SOL }).selected;
  assert.deepEqual([low.minWallets, low.maxWalletAmount, low.maxWalletTokens], [1n, SOL, 0n]);
  const empty = preview(inputs, { raise: 0n }).selected;
  assert.deepEqual([empty.minWallets, empty.maxWalletAmount, empty.maxWalletTokens], [0n, 0n, 0n]);
  assert.equal(m.soft.maxWalletTokens, presale * 3n / 10n);
  assert.equal(m.hard.maxWalletTokens, presale * 3n / 100n);
  for (const p of m.points) {
    assert((p.minWallets - 1n) * walletCap < p.raised);
    assert(p.minWallets * walletCap >= p.raised);
    assert.equal(p.maxWalletTokens, p.sold * walletCap / p.raised);
  }
});

test('wallet limits use accepted deposits before refunds, and global clipping comes first', () => {
  const walletCap = 3n * SOL, raise = 120n * SOL;
  const open = preview({ walletCap }, { raise, contribution: walletCap }).selected;
  const strict = preview({ walletCap, terms: { fill: 1 } }, { raise, contribution: walletCap }).selected;
  assert.equal(open.minWallets, 40n);
  assert.equal(strict.minWallets, 34n);
  assert.deepEqual(open.price, strict.price);
  assert.equal(open.fee, 5n * SOL);
  assert.equal(strict.fee, 5n * SOL);
  assert.equal(open.refund, 20n * SOL);
  assert.equal(strict.notTaken, 20n * SOL);
  assert.equal(open.receipt.back, SOL / 2n);
  assert.equal(open.maxWalletTokens, presale / 40n);
  assert.equal(strict.maxWalletTokens, presale * 3n / 100n);
  assert.equal(open.receipt.tokens, open.maxWalletTokens);
  assert.equal(strict.receipt.tokens, strict.maxWalletTokens);
  // contribution is an already accepted receipt. Never silently clip an
  // over-limit receipt, and allow a valid last remainder under the minimum.
  assert.equal(preview({ walletCap }, { contribution: walletCap + 1n }).current.receipt, null);
  const last = preview({ walletCap, terms: { fill: 1 } }, { raise, contribution: 1n }).selected;
  assert.equal(last.receipt.amount, 1n);
});

test('wallet-count arithmetic stays exact near the u64 ceiling', () => {
  const walletCap = 10_000_003n;
  const m = preview({ walletCap, hard: MAX, raised: MAX });
  assert.equal(m.hard.minWallets, MAX / walletCap + (MAX % walletCap ? 1n : 0n));
  assert.equal(m.hard.maxWalletTokens, presale * walletCap / MAX);
  assert.equal(m.hard.fee, MAX / 20n);
});

test('capped draft explains fees, liquidity and wallet counts without promising live terms', () => {
  const input = { ...launch, state: undefined, walletCap: 3n * SOL, raised: 0n };
  const { body } = presaleView(input, { key: 'draft-cap-test' });
  assert.match(body, /Fair Launch preview/);
  assert.match(body, /5% of accepted SOL/);
  assert.match(body, /Wallet cap<\/span><strong>3 SOL/);
  assert.match(body, /No launch tokens go to fees/);
  assert.match(body, /Pool tokens provide liquidity/);
  assert.match(body, /Deposits from the same wallet count together before refunds/);
  assert.match(body, /At least 4 wallets/);
  assert.match(body, /At least 34 wallets/);
  assert.match(body, /planned supply/);
  assert.doesNotMatch(body, /Raised so far|Final raise|per person/i);
  const example = presaleView({ ...input, walletCap: launch.hard }, { key: 'draft-example', example: true });
  assert.match(example.body, /Example caps/);
  assert.match(example.body, /At least 1 wallet</);
});

test('uncapped historical sales preserve their own quote and show no wallet forecast', () => {
  const { body } = presaleView({ ...launch, quote: LV.USDC, quoteDecimals: 6 }, { key: 'historic', now: 150 });
  assert.match(body, /5% of accepted USDC/);
  assert.match(body, /No limit/);
  assert.doesNotMatch(body, /ec-count|5% of accepted SOL/);
});

test('starting valuation uses full allocations and only accepted funds', () => {
  const standard={...launch,tTeam:0n,raised:1n*SOL};
  assert.deepEqual(quoteValuations(standard),{soft:19.5,hard:195,current:null});
  assert.deepEqual(quoteValuations({...standard,raised:250n*SOL}),{soft:19.5,hard:195,current:195});
  assert.deepEqual(quoteValuations(launch),{soft:20,hard:200,current:24});
  const protocol={...launch,protocol:true,poolBps:9000,tPool:90_000_000n*1_000_000n,tProtocol:10_000_000n*1_000_000n};
  assert.deepEqual(quoteValuations(protocol),{soft:20.5,hard:205,current:24.6});
  assert.equal(quoteValuations({...launch,tPresale:0n}),null);
  const vals=launchValuations(launch);
  for(const k of ['soft','hard','current']) assert.deepEqual(vals[k],preview()[k].fdv);
  assert.equal(valuationText("SOL","devnet",vals.soft,vals.hard),"20 – 200 SOL");
});
test('USD estimates require the timestamp, mint and unit scale of the chosen quote', () => {
  const now=1893456000000,sol="So11111111111111111111111111111111111111112",usdc=L.NETS.mainnet.usdc;
  const data={observed:now-1000,quotes:{[sol]:{usd:100,decimals:9},[usdc]:{usd:0.98,decimals:6}}};
  assert.equal(quoteRate(data,"SOL",now),100);
  assert.equal(quoteRate(data,"USDC",now),0.98);
  for(const observed of [now-180000,now+30001,String(now),null,Infinity]) {
    assert.equal(quoteRate({...data,observed},"SOL",now),null);
  }
  for(const item of [{usd:1,decimals:6},{usd:null,decimals:9},{usd:0,decimals:9},{usd:Infinity,decimals:9},{usd:"2",decimals:9}]) {
    assert.equal(quoteRate({...data,quotes:{[sol]:item}},"SOL",now),null);
  }
  assert.equal(quoteRate({...data,quotes:{}},"USDC",now),null);
  assert.equal(dollarRange(9.75,19.5,100),"≈ $975 – $1,950");
  assert.equal(dollarRange(19.5,19.5,0.98),"≈ $19.11");
  assert.equal(dollarRange(19.5,19.5,null),null);
  assert.equal(dollarRange(1,1,0.0001),"≈ <$0.01");
});
