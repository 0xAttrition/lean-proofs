// node web/test/launch.mjs
// The launch pages' own logic without a browser (web/src/launchverify.js on lean-launch's launch.js): a launch record
// written as the program writes it decodes to the page's view; the phase, the shares, the fee split, the vesting and
// the table solver against their definitions (INTERFACE.md §6) and random cases; the pins; the direct read and what it
// refuses; every builder against a fixture chain: what it refuses, and the accounts and bytes it builds.
import * as M from '../src/market.js';
import * as L from '../src/launch.js';
import * as LV from '../src/launchverify.js';
import { newWorld, addr, setProgram, setAccount } from '../../server/test/world.mjs';
import { addLaunch, launchBytes, namedMint } from '../../server/test/launchworld.mjs';
import { tokenAccountBytes } from '../../server/test/farmworld.mjs';

let passed = 0, failed = 0;
const check = (what, ok, detail = '') => { ok ? passed++ : failed++; if (!ok || !process.env.QUIET) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${!ok && detail ? ` (${detail})` : ''}`); };
const throws = async (f, re) => { try { await f(); return false; } catch (e) { return re.test(e.message) || (console.log(`      (${e.message})`), false); } };
const prog = (i) => (i.programId.toBase58 ? i.programId.toBase58() : i.programId);
const pk = (k) => (k.pubkey.toBase58 ? k.pubkey.toBase58() : k.pubkey);
const T = Math.floor(Date.now() / 1000), SOLU = 1_000_000_000n;

// ---- decoding: the page's view of a record as the program writes it ----
const w = newWorld(), P = { amm: addr('l-amm'), cpmm: addr('l-cpmm'), damm: addr('l-damm') }, me = addr('me'), other = addr('someone');
// Raydium CPMM's fee tiers on this chain: the build's config (index 0, 0.25%), a 1% one, one closed to new pools
const ammConfig = ({ index, fee, closed = 0 }) => { const d = Buffer.alloc(236); Buffer.from('daf42168cbcb2b6f', 'hex').copy(d, 0); d[8] = 255; d[9] = closed; d.writeUInt16LE(index, 10); d.writeBigUInt64LE(BigInt(fee), 12); return d; };
setAccount(w, L.NETS.devnet.cpmmConfig, { owner: L.NETS.devnet.cpmm, lamports: 1, data: ammConfig({ index: 0, fee: 2500 }) });
setAccount(w, addr('tier-1'), { owner: L.NETS.devnet.cpmm, lamports: 1, data: ammConfig({ index: 1, fee: 10000 }) });
setAccount(w, addr('tier-closed'), { owner: L.NETS.devnet.cpmm, lamports: 1, data: ammConfig({ index: 9, fee: 5000, closed: 1 }) });
// the Rent sysvar as mainnet and devnet have it since their 2026 rent cut: 2,575 lamports a byte-year, threshold 1.0
setAccount(w, 'SysvarRent111111111111111111111111111111111', { owner: 'Sysvar1111111111111111111111111111111111111', lamports: 1, data: Buffer.from('DwoAAAAAAAAAAAAAAADwPzI=', 'base64') });
const read = async (keys) => keys.map((k) => { const a = w.accounts.get(k); return a ? { owner: a.owner, lamports: a.lamports, data: Uint8Array.from(a.data), executable: !!a.executable } : null; });
const pin = LV.pinnedLaunches({ devnet: { amm: { program: P.amm }, cpmm: { program: P.cpmm }, damm: { program: P.damm } } }, 'devnet');
const table = (s, team = 0n, proto = 0n, bps = 9500) => { const t = LV.solveTable(s, team, proto, bps); return [{ kind: 1, amount: t.presale }, { kind: 2, amount: t.pool }, ...(t.team ? [{ kind: 3, amount: t.team }] : []), ...(t.protocol ? [{ kind: 4, amount: t.protocol }] : [])]; };
check('Finalize funds its wSOL account with the Rent sysvar\'s minimum (754,475 for 165 bytes since the 2026 cut), so it holds no balance', (await LV.rentOf(read, 165)) === 754475n);
const S = 1_000_000_000_000n, base = { announced: T - 90000, start: T - 3600, end: T + 3600, deadline: T + 4200, soft: 10n * SOLU, hard: 100n * SOLU, poolBps: 9500 };
const open = addLaunch(w, { program: P.cpmm, name: 'open', token: { name: 'Orbit', symbol: 'ORB', decimals: 6 }, receipts: [{ contributor: me, amount: 3n * SOLU }, { contributor: other, amount: 7n * SOLU }],
  l: { ...base, venue: 2, raised: 150n * SOLU, table: table(S, S / 20n), team: addr('team') } });
const raw = w.accounts.get(open.launch).data, v = LV.decode(raw, open.launch);
check('a launch record decodes to the view: keys in base58, times as numbers, amounts as BigInt, the table summing to the supply', v.key === open.launch && v.mint === open.mint && v.vault === open.vault && v.start === T - 3600 && v.raised === 150n * SOLU
  && v.table.reduce((n, e) => n + e.amount, 0n) === S && v.tTeam === v.table.find((e) => e.kind === 3).amount && v.vest === L.VEST && v.protocol === null && v.raw.key.toBase58() === open.launch);
check('anything but an announced launch record does not decode', LV.decode(raw.subarray(0, 599)) === null && LV.decode(Buffer.alloc(600)) === null && L.decodeReceipt(raw) === null);
check('a token-2022 mint\'s own name and symbol are read from its metadata extension', JSON.stringify(LV.selfName(namedMint({ name: 'Orbit', symbol: 'ORB', decimals: 6, supply: 1n, mint: open.mint }))) === '{"name":"Orbit","symbol":"ORB"}' && LV.selfName(new Uint8Array(82)) === null);

// ---- the formulas ----
const at = (o) => LV.view({ ...v.raw, ...o });
check('phase by the cluster\'s clock: notice, open, finalize, refund (soft cap missed, or not finalized by the deadline), claim, reclaimed',
  LV.phase(v, T - 4000) === 'notice' && LV.phase(v, T) === 'open' && LV.phase(v, T + 3600) === 'finalize' && LV.phase(v, T + 4200) === 'refund' && LV.phase(at({ raised: 5n * SOLU }), T + 3600) === 'refund'
  && LV.phase(at({ state: 2 }), T + 9e6) === 'claim' && LV.phase(at({ state: 3 }), T) === 'reclaimed' && !LV.refundable(at({ state: 2 }), T + 9e6));
{ // pro rata over the hard cap: one price, the shares never over the totals, the dust under one unit a receipt
  let ok = true, why = '';
  for (let i = 0; i < 300 && ok; i++) {
    const n = 1 + (i % 17), amounts = Array.from({ length: n }, (_, j) => BigInt(1 + ((i * 7919 + j * 104729) % 50_000)) * 10_000_000n), raised = amounts.reduce((a, b) => a + b, 0n), hard = raised / BigInt(1 + (i % 3)) + 1n;
    const l = at({ raised, hard, state: 2, used: raised < hard ? raised : hard }), sh = amounts.map((a) => LV.shareOf(l, a)), tok = sh.reduce((a, s) => a + s.tokens, 0n), back = sh.reduce((a, s) => a + s.back, 0n);
    ok = tok <= l.tPresale && l.tPresale - tok < BigInt(n) && back <= raised - l.used && raised - l.used - back < BigInt(n) && sh.every((s, j) => s.tokens === (amounts[j] * l.tPresale) / raised);
    if (!ok) why = `${i}: ${tok}/${l.tPresale} ${back}/${raised - l.used}`;
  }
  check('shares, 300 random oversubscribed launches: tokens ⌊a·t/raised⌋ (one price), all claims within the contributors\' tokens and the excess, less than one unit a receipt left', ok, why);
}
{ const l = at({ raised: 333n * SOLU + 7n, hard: 300n * SOLU }), s = LV.split(l);
  check('the fee split: ⌊used/20⌋, ⌊fee/2⌋ to the treasury, the rest to the buyback; the pool takes the rest without a protocol', s.used === 300n * SOLU && s.fee === 15n * SOLU && s.treasury + s.buyback === s.fee && s.treasury === s.fee / 2n && s.pool === s.used - s.fee && s.protocol === 0n);
  const lp = at({ raised: 100n * SOLU + 13n, poolBps: 7000n, protocol: { program: M.key(P.amm), hash: new Uint8Array(32), destination: M.key(P.amm), seed: new Uint8Array(0), destBump: 0, mintMode: 0, lpMode: 0 } }), sp = LV.split(lp);
  check('with a protocol: the pool ⌊used·bps/10000⌋, the protocol the rest after the fee; nothing lost', sp.pool === (sp.used * 7000n) / 10000n && sp.fee + sp.pool + sp.protocol === sp.used && sp.protocol > 0n);
  const lv = at({ state: 2, opened: BigInt(T), tTeam: 1_000_000n, teamClaimed: 100_000n });
  check('vesting: nothing before the opening, linear over 182.5 days, all at the end, claimable less what was paid', LV.vested(lv, T - 5).vested === 0n && LV.vested(lv, T + 7_884_000).vested === 500_000n && LV.vested(lv, T + 9e9).vested === 1_000_000n && LV.vested(lv, T + 7_884_000).claimable === 400_000n); }
{ let ok = true, why = '';
  for (let i = 0; i < 2000 && ok; i++) {
    const s = BigInt(1000 + i * 7_777_777) * (i % 2 ? 1_000_000n : 1n), team = (s * BigInt(i % 11)) / 100n, proto = i % 3 ? 0n : (s * BigInt(i % 40)) / 100n, bps = proto ? 1 + ((i * 37) % 9500) : 9500;
    const t = LV.solveTable(s, team, proto, bps);
    ok = !!t && t.presale + t.pool + t.team + t.protocol === s - t.burn && t.pool === (t.presale * BigInt(bps)) / 10000n && t.team - team <= 1n && t.team >= team && (team || !t.team) && t.burn <= 1n
      && L.checkTerms({ now: 0, notice: 0, start: 1, end: 2, soft: 1, hard: 1, poolBps: bps, table: [[1, t.presale], [2, t.pool], [3, t.team], [4, t.protocol]], supply: s - t.burn, protocol: proto ? {} : null }) === (t.team > (s - t.burn) / 10n || t.presale < L.MIN_PRESALE || t.pool < L.MIN_POOL ? 16 : null);
    if (!ok) why = `${s} ${team} ${proto} ${bps} ${JSON.stringify(t, (_, x) => String(x))}`;
  }
  check('the wizard\'s table, 2000 cases: sums to the supply exactly, the pool is the contributors\' share, at most one unit moves to the team, and the program\'s own rule (checkTerms) takes it', ok, why); }
{ const seed = new TextEncoder().encode('treasury'), [pda, bump] = M.findProgramAddress([seed], P.amm);
  check('the protocol destination is the program address of [seed, [bump]], computed as the program does (no curve test)', LV.destination(seed, bump, P.amm) === pda && L.destination(seed, bump, P.amm).toBase58() === pda); }

// ---- the pins ----
check('config.js today pins no launch program: no cluster has launches, nothing can be built', LV.launchClusters({ 'mainnet-beta': { amm: null, cpmm: null, damm: null }, devnet: { amm: null } }).length === 0
  && LV.pinnedLaunches({}, 'devnet').programs.length === 0 && LV.pinnedLaunches({ devnet: { amm: { program: 'nonsense' } } }, 'devnet').programs.length === 0);
check('a pin: the program, its venue and the cluster\'s notice (60 s devnet, a day mainnet); mainnet first', pin.programs.map((p) => p.venue).join() === '1,2,3' && pin.notice === 60 && pin.usdc === L.NETS.devnet.usdc
  && LV.launchClusters({ devnet: { amm: { program: P.amm } }, 'mainnet-beta': { cpmm: { program: P.cpmm } } }).map((k) => `${k.cluster}:${k.notice}`).join() === 'mainnet-beta:86400,devnet:60');

// A future pin alone must not opt an unknown settlement path into any existing builder.
{ const unknown = {...pin, programs:pin.programs.map(p=>({...p,venue:4}))};
  check('read refuses unsupported settlement pins',await throws(()=>LV.readLaunch({read,pin:unknown,address:open.launch}),/Unsupported settlement venue/));
  check('announce refuses unsupported settlement pins',await throws(()=>LV.announceTx({read,pin:unknown,venue:4,t:{}}),/Unsupported settlement venue/)); }

// ---- the direct read, and what it refuses ----
{ const r = await LV.readLaunch({ read, pin, address: open.launch, wallet: me, receipts: [...open.receipts, addr('nothing')] });
  check('readLaunch: the launch, its vault the authority\'s, the wallet\'s own receipt only (another\'s and a missing one dropped)', r.receipts.length === 1 && r.receipts[0].address === open.receipts[0] && r.receipts[0].r.amount === 3n * SOLU && r.auth === LV.authority(open.launch, P.cpmm)[0] && r.venue === 2);
  const evil = addr('evil-program'); setAccount(w, addr('fake'), { owner: evil, lamports: 1, data: raw });
  check('a launch record under a program that is not pinned is refused', await throws(() => LV.readLaunch({ read, pin, address: addr('fake') }), /not to a launch program pinned/));
  setAccount(w, addr('wrong-venue'), { owner: P.amm, lamports: 1, data: raw });
  check('a record whose venue is not its program\'s build is refused', await throws(() => LV.readLaunch({ read, pin, address: addr('wrong-venue') }), /another venue/));
  const bad = Buffer.from(raw); bad.set(M.b58decode(addr('someone-elses-vault')), 48);
  setAccount(w, addr('someone-elses-vault'), { owner: M.TOKEN_2022, lamports: 1, data: tokenAccountBytes({ mint: open.mint, owner: other, amount: S, token2022: true }) });
  setAccount(w, addr('bad-vault'), { owner: P.cpmm, lamports: 1, data: bad });
  check('a record whose vault is not its authority\'s is refused', await throws(() => LV.readLaunch({ read, pin, address: addr('bad-vault') }), /not a token account of the launch's authority/)); }

// ---- the builders ----
setAccount(w, me, { owner: M.SYSTEM, lamports: 50n * SOLU });
{ const kp = addr('new-receipt');
  check('contribute below the minimum, or more than the wallet holds, is refused', await throws(() => LV.contributeTx({ read, pin, address: open.launch, wallet: me, amount: 9_999_999n, existing: open.receipts[0] }), /at least 0\.01 SOL/)
    && await throws(() => LV.contributeTx({ read, pin, address: open.launch, wallet: me, amount: 60n * SOLU, existing: open.receipts[0] }), /does not hold/));
  check('contribute while the window is closed is refused (the cluster\'s clock: the record\'s times)', await throws(() => LV.contributeTx({ read, pin, address: addLaunch(w, { program: P.cpmm, name: 'soon', token: { name: 'S', symbol: 'S', decimals: 6 }, l: { ...base, venue: 2, start: Math.floor(Date.now() / 1000) + 9999, end: Math.floor(Date.now() / 1000) + 99999, table: table(S) } }).launch, wallet: me, amount: SOLU, receipt: kp }), /not open/));
  const now = Math.floor(Date.now() / 1000), live = addLaunch(w, { program: P.cpmm, name: 'live', token: { name: 'L', symbol: 'L', decimals: 6 }, receipts: [{ contributor: me, amount: SOLU }], l: { ...base, venue: 2, start: now - 99, end: now + 9999, deadline: now + 99999, raised: SOLU, table: table(S) } });
  const t1 = await LV.contributeTx({ read, pin, address: live.launch, wallet: me, amount: 2n * SOLU, receipt: kp }), t2 = await LV.contributeTx({ read, pin, address: live.launch, wallet: me, amount: 2n * SOLU, existing: live.receipts[0] });
  const c1 = t1.ixs[1], c2 = t2.ixs[0];
  check('contribute with a new receipt: the receipt\'s account (80 bytes, the program\'s) then ContributeSol, the receipt signing; with the wallet\'s receipt: ContributeSol alone',
    t1.ixs.length === 2 && prog(t1.ixs[0]) === M.SYSTEM && prog(c1) === P.cpmm && c1.data[0] === 2 && c1.data.readBigUInt64LE(1) === 2n * SOLU && c1.keys[1].isSigner && pk(c1.keys[1]) === kp
    && t2.ixs.length === 1 && pk(c2.keys[1]) === live.receipts[0] && !c2.keys[1].isSigner && pk(c2.keys[2]) === me && c2.keys[2].isSigner);
  check('a receipt that is not the wallet\'s is refused', await throws(() => LV.contributeTx({ read, pin, address: open.launch, wallet: other, amount: SOLU, existing: open.receipts[0] }), /not, on chain, this wallet's receipt/)); }
{ const fin = addLaunch(w, { program: P.cpmm, name: 'fin', token: { name: 'F', symbol: 'F', decimals: 6 }, receipts: [{ contributor: me, amount: 30n * SOLU }],
    l: { ...base, venue: 2, state: 2, raised: 150n * SOLU, used: 100n * SOLU, opened: T - 30 * 86400, table: table(S, S / 10n), team: addr('fin-team') } });
  const c = await LV.claimTx({ read, pin, address: fin.launch, wallet: me, receipt: fin.receipts[0] }), ci = c.ixs.at(-1);
  check('claim after Finalize: the wallet\'s own token account first, then ClaimSol paying the wallet; the share is ⌊a·t/raised⌋ and ⌊a·(raised−used)/raised⌋', c.ixs.length === 2 && prog(c.ixs[0]) === M.ATA && ci.data[0] === 5 && pk(ci.keys[2]) === me
    && pk(ci.keys[3]) === M.ataAddress(me, fin.mint, M.TOKEN_2022) && c.share.tokens === (30n * SOLU * LV.decode(w.accounts.get(fin.launch).data).tPresale) / (150n * SOLU) && c.share.back === 10n * SOLU);
  check('refund of a finalized launch is refused; claim of a launch still open is refused', await throws(() => LV.refundTx({ read, pin, address: fin.launch, wallet: me, receipt: fin.receipts[0] }), /cannot be refunded/)
    && await throws(() => LV.claimTx({ read, pin, address: open.launch, wallet: me, receipt: open.receipts[0] }), /not finalized/));
  check('team claim of a team recipient without a token account: refused from another wallet (the page pays rent only for its own)', await throws(() => LV.teamClaimTx({ read, pin, address: fin.launch, wallet: me }), /Only that wallet makes one/));
  const tc = await LV.teamClaimTx({ read, pin, address: fin.launch, wallet: addr('fin-team') });
  check('team claim by the recipient: its account made, TeamClaim of what vested', prog(tc.ixs[0]) === M.ATA && tc.ixs[1].data[0] === 10 && tc.due > 0n); }
{ const now = Math.floor(Date.now() / 1000), rf = addLaunch(w, { program: P.amm, name: 'rf', token: { name: 'R', symbol: 'R', decimals: 6, spl: true }, receipts: [{ contributor: me, amount: 2n * SOLU }], launcher: me,
    l: { ...base, venue: 1, start: now - 9999, end: now - 99, deadline: now + 500, raised: 2n * SOLU, table: table(S) } });
  const r = await LV.refundTx({ read, pin, address: rf.launch, wallet: me, receipt: rf.receipts[0] });
  check('refund when the soft cap was missed: one RefundSol of the whole amount', r.ixs.length === 1 && r.ixs[0].data[0] === 7 && r.amount === 2n * SOLU && prog(r.ixs[0]) === P.amm);
  check('reclaim by anyone but the launcher is refused; by the launcher: Reclaim (its token account made)', await throws(() => LV.reclaimTx({ read, pin, address: rf.launch, wallet: other }), /Only the launcher/)
    && (await LV.reclaimTx({ read, pin, address: rf.launch, wallet: me })).ixs.at(-1).data[0] === 9);
  check('finalize when the soft cap was missed is refused', await throws(() => LV.finalizeTx({ read, pin, address: rf.launch, wallet: me }), /cannot be finalized/)); }
{ // Finalize on each venue, sent with the cluster's lookup table; the Lean AMM in two steps
  const now = Math.floor(Date.now() / 1000), mk = (name, program, venue, extra = {}) => addLaunch(w, { program, name, token: { name, symbol: name, decimals: 6 }, l: { ...base, venue, start: now - 9999, end: now - 99, deadline: now + 500, raised: 50n * SOLU, table: table(S), ...extra } }).launch;
  const LUT = 'AddressLookupTab1e1111111111111111111111111', table0 = (frozen, keys = L.altAddresses(L.NETS.devnet)) => { const d = Buffer.alloc(56 + 32 * keys.length); d.writeUInt32LE(1, 0); d.writeBigUInt64LE(2n ** 64n - 1n, 4); if (!frozen) { d[21] = 1; d.set(M.key(me), 22); } keys.forEach((k, i) => d.set(k.toBytes(), 56 + 32 * i)); return d; };
  setAccount(w, addr('alt'), { owner: LUT, lamports: 1, data: table0(true) }); setAccount(w, addr('alt-open'), { owner: LUT, lamports: 1, data: table0(false) }); setAccount(w, addr('alt-short'), { owner: LUT, lamports: 1, data: table0(true, L.altAddresses(L.NETS.devnet).slice(1)) });
  const alt = await LV.readAlt({ read, pin, address: addr('alt') });
  check('the lookup table is taken only if frozen and exactly the builds\' fixed addresses (launch.js altOk); none pinned: said so', alt.state.addresses.length === 22 && await throws(() => LV.readAlt({ read, pin, address: addr('alt-open') }), /not frozen/)
    && await throws(() => LV.readAlt({ read, pin, address: addr('alt-short') }), /not frozen, or not exactly/) && await throws(() => LV.readAlt({ read, pin: { ...pin, alt: null } }), /no lookup table/));
  const fc = await LV.finalizeTx({ read, pin, address: mk('fc', P.cpmm, 2), wallet: me, alt }), fd = await LV.finalizeTx({ read, pin, address: mk('fd', P.damm, 3), wallet: me, alt });
  const last = (t) => t.ixs.at(-1);
  const finIx = (t) => t.ixs.find((i) => prog(i) === P.cpmm && i.data[0] === 4);
  check(`finalize on CPMM (${fc.size} bytes, then LockLp in the same transaction) and DAMM v2 (${fd.size} bytes) as v0 transactions with the table: the compute budget, the wSOL account, the lent lamports, one Finalize of the pinned program with launch.js's accounts (24, LockLp's 22; DAMM v2 25)`,
    finIx(fc).keys.length === 24 && prog(last(fc)) === P.cpmm && last(fc).data[0] === 11 && last(fc).keys.length === 22 && prog(last(fd)) === P.damm && last(fd).keys.length === 25 && last(fd).data.length === 34 && fc.size <= 1232 && fd.size <= 1232
    && fc.signers.length === 2 && fd.signers.length === 2 && !fc.later && prog(fc.ixs[0]) === 'ComputeBudget111111111111111111111111111111');
  check('the LP is locked with its fee key to the launcher by default (CPMM: a fee key NFT signing LockLp; DAMM v2: the position NFT to the launcher\'s account)',
    pk(last(fc).keys[13]) === LV.decode(w.accounts.get(pk(last(fc).keys[0])).data).launcher && last(fc).keys[17].isSigner
    && pk(last(fd).keys[23]) === M.ataAddress(LV.decode(w.accounts.get(pk(last(fd).keys[0])).data).launcher, pk(last(fd).keys[13]), M.TOKEN_2022));
  check('finalize without the table is refused', await throws(() => LV.finalizeTx({ read, pin, address: mk('fn', P.cpmm, 2), wallet: me }), /lookup table/));
  // the Lean AMM: step 1 opens the pool; step 2 refuses until it is on chain, then builds
  const fa = mk('fa', P.amm, 1), prep = await LV.ammPrepareTx({ read, pin, address: fa, wallet: me });
  check(`the Lean AMM, step 1: one transaction (${LV.txSize(prep.ixs, me)} bytes) making the pool (the frozen Lean AMM's) and its LP mint, signed by both fresh keypairs`, prep.signers.length === 2 && prep.ixs.some((i) => prog(i) === L.NETS.devnet.amm) && LV.txSize(prep.ixs, me) <= 1232);
  check('the Lean AMM, step 2 before the pool is on chain: refused, in words', await throws(() => LV.finalizeTx({ read, pin, address: fa, wallet: me, alt, prep: { pool: prep.pool, lpMint: prep.lpMint } }), /Open the pool first/));
  const auth = LV.authority(fa, P.amm)[0];
  setAccount(w, prep.pool, { owner: L.NETS.devnet.amm, lamports: 1, data: Buffer.alloc(256) }); setAccount(w, prep.lpMint, { owner: M.TOKEN, lamports: 1, data: Buffer.alloc(82) });
  setAccount(w, M.ataAddress(auth, prep.lpMint, M.TOKEN), { owner: M.TOKEN, lamports: 1, data: tokenAccountBytes({ mint: prep.lpMint, owner: auth }) });
  const f2 = await LV.finalizeTx({ read, pin, address: fa, wallet: me, alt, prep: { pool: prep.pool, lpMint: prep.lpMint } });
  check(`the Lean AMM, step 2 once the pool is there (${f2.size} bytes): Finalize of the pinned program naming that pool`, prog(last(f2)) === P.amm && last(f2).keys.length === 21 && pk(last(f2).keys[13]) === prep.pool && f2.size <= 1232);
  // with a protocol frozen and of the pinned bytes: its accounts; an upgradeable one: refused
  const so = Buffer.from('a protocol '.repeat(300)); setProgram(w, addr('proto'), { so, authority: null }); setProgram(w, addr('proto-upg'), { so, authority: other });
  const hash = M.hex(M.sha256(Buffer.concat([so, Buffer.alloc(300)]))), seed = new TextEncoder().encode('t'), [, bump] = M.findProgramAddress([seed], addr('proto'));
  const withP = (name, pr) => mk(name, P.cpmm, 2, { poolBps: 8000, mintMode: 1, lpToProtocol: true, table: table(S, 0n, S / 10n, 8000), protocol: { program: pr, hash, seed, destBump: bump, destination: LV.destination(seed, bump, pr) } });
  const chk = await LV.checkProtocol({ read, program: addr('proto') }), chk2 = await LV.checkProtocol({ read, program: addr('proto-upg') });
  check('the protocol check reads the program as Finalize does: frozen or not, and the SHA-256 of its program data after the header (zeros and all)', chk.frozen && chk.hash === hash && !chk2.frozen && chk2.authority === other && (await LV.checkProtocol({ read, program: me })).problem);
  check('finalize of a launch whose protocol can still be upgraded is refused', await throws(() => LV.finalizeTx({ read, pin, address: withP('fu', addr('proto-upg')), wallet: me, alt }), /not frozen/));
  const fp = await LV.finalizeTx({ read, pin, address: withP('fp', addr('proto')), wallet: me, alt });
  check(`finalize with a protocol on CPMM (the LP sent to it unlocked, the mint authority handed over) fits with the table: ${fp.size} bytes, 29 accounts${fp.later ? '; LockLp then in a second transaction' : ', LockLp in it'}`,
    fp.size <= 1232 && finIx(fp).keys.length === 29 && (fp.later ? fp.later.ixs.at(-1).data[0] === 11 && LV.txSize(fp.later.ixs, me, alt) <= 1232 : last(fp).data[0] === 11));
  const at = LV.altTxs({ pin, wallet: me, recentSlot: 1000 });
  check('making the table: create, fill with the 22 fixed addresses, freeze', at.txs.length === 3 && M.isKey(at.address) && at.txs.every((t) => t.length === 1));
  check('a pinned program not on chain is not used: the page says "not deployed yet"', (await LV.deployed({ read, pin: LV.pinnedLaunches({ devnet: { amm: { program: P.amm }, cpmm: { program: addr('not-deployed') } } }, 'devnet') })).programs.length === 0
    && (setProgram(w, P.amm, { so: Buffer.from('x') }), (await LV.deployed({ read, pin })).programs.map((p) => p.venue).join() === '1')); }
{ // the wizard's Announce
  const mint = addr('nova'), S2 = 1_000_000n * 1_000_000n;
  setAccount(w, mint, { owner: M.TOKEN_2022, lamports: 1, data: namedMint({ name: 'Nova', symbol: 'NOVA', decimals: 6, supply: S2, mint, mintAuthority: me }) });
  setAccount(w, M.ataAddress(me, mint, M.TOKEN_2022), { owner: M.TOKEN_2022, lamports: 1, data: tokenAccountBytes({ mint, owner: me, amount: S2, token2022: true }) });
  const tok = await LV.readToken({ read, mint, launcher: me });
  check('the token step: the wallet holds the supply; its mint authority is to be revoked in the same transaction', tok.problems.length === 0 && tok.fixes.length === 1 && tok.fixes[0].kind === 0 && tok.name.name === 'Nova');
  check('the token step: another wallet that does not hold the supply or the authority is told so', (await LV.readToken({ read, mint, launcher: other })).problems.length === 2);
  const t0 = LV.solveTable(S2, S2 / 20n, 0n, 9500), now = Math.floor(Date.now() / 1000);
  const terms = { quote: 0, start: now + 3600, end: now + 9 * 3600, soft: 10n * SOLU, hard: 50n * SOLU, bps: 9500, table: [[1, t0.presale], [2, t0.pool], [3, t0.team]], team: addr('team-wallet'), protocol: null,
    terms: { lpLock: 0, lpDest: me, config: L.NETS.devnet.cpmmConfig } };
  const a = await LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('new-launch'), mint, t: terms, now }), ai = a.ixs.at(-1);
  check('announce: SetAuthority (revoke), the launch account (744 bytes), the vault, then Announce of the pinned CPMM build: 304 bytes, the pool and LP terms at 196, launch and launcher signing',
    a.ixs.map(prog).join() === [M.TOKEN_2022, M.SYSTEM, M.ATA, P.cpmm].join() && ai.data.length === 304 && M.b58encode(ai.data.slice(240, 272)) === me && M.b58encode(ai.data.slice(272, 304)) === L.NETS.devnet.cpmmConfig && ai.data.readBigUInt64LE(18) === 10n * SOLU && pk(ai.keys[0]) === addr('new-launch') && ai.keys[0].isSigner && ai.keys[1].isSigner
    && pk(ai.keys[3]) === a.vault && a.ixs[0].data.join() === '6,0,0');
  check('announce refuses a window that opens before the notice, a table that is not the supply, a cap order upside down', await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, start: now + 10 }, now }), /out of the program's rules/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, table: [[1, t0.presale], [2, t0.pool]] }, now }), /out of the program's rules/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, soft: 60n * SOLU }, now }), /out of the program's rules/));
  check('announce refuses pool and LP terms out of the rules (CPMM with the LP burned; locked with no destination), and a Raydium fee tier closed to new pools or not CPMM\'s',
    await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, terms: { lpLock: 2, config: L.NETS.devnet.cpmmConfig } }, now }), /pool and LP terms/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, terms: { lpLock: 0, config: L.NETS.devnet.cpmmConfig } }, now }), /pool and LP terms/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, terms: { ...terms.terms, config: addr('tier-closed') } }, now }), /fee tier/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x'), mint, t: { ...terms, terms: { ...terms.terms, config: me } }, now }), /fee tier/));
  const tiers = await LV.cpmmTiers({ read, pin, addresses: [addr('tier-1'), addr('tier-closed'), L.NETS.devnet.cpmmConfig, me] });
  check('the fee tiers read from the chain: only CPMM configs open to new pools, cheapest first', tiers.map((t) => `${t.index}:${t.fee}`).join() === '0:2500,1:10000'); }
{ // the red team's findings (2026-12-11)
  const now = Math.floor(Date.now() / 1000), mint = addr('nova'), S2 = 1_000_000n * 1_000_000n;
  const terms = (t, extra = {}) => ({ quote: 0, start: now + 3600, end: now + 9 * 3600, soft: 10n * SOLU, hard: 50n * SOLU, bps: 9500, table: [[1, t.presale], [2, t.pool], ...(t.team ? [[3, t.team]] : []), ...(t.protocol ? [[4, t.protocol]] : [])], team: LV.NO_TEAM, protocol: null, burn: t.burn, terms: { lpLock: 0, lpDest: me, config: L.NETS.devnet.cpmmConfig }, ...extra });
  // 4. team: no dust to a 0% team; the launcher is never the recipient; no team share: the System program's address
  let gapOk = true, n = 0;
  for (let i = 0; i < 3000 && gapOk; i++) { const S = 10_000n + BigInt(i) * 7_919n, t = LV.solveTable(S, 0n, 0n, 9500); if (t.burn) n++; gapOk = t.team === 0n && t.protocol === 0n && t.burn <= 1n && t.presale + t.pool === S - t.burn && t.pool === (t.presale * 9500n) / 10000n; }
  const tp = LV.solveTable(10_001n, 0n, 1_000n, 8000);
  check(`no team share: the table never gives the team a unit; a supply that does not split (${n} of 3000) burns one base unit first; with a protocol, the protocol takes it`, gapOk && n > 0 && tp.team === 0n && tp.burn === 0n && tp.presale + tp.pool + tp.protocol === 10_001n);
  const gapSupply = [...Array(50).keys()].map((i) => 1_000_000n * 1_000_000n + BigInt(i)).find((x) => LV.solveTable(x, 0n, 0n, 9500).burn), m2 = addr('gap-mint');
  setAccount(w, m2, { owner: M.TOKEN_2022, lamports: 1, data: namedMint({ name: 'Gap', symbol: 'GAP', decimals: 6, supply: gapSupply, mint: m2 }) });
  setAccount(w, M.ataAddress(me, m2, M.TOKEN_2022), { owner: M.TOKEN_2022, lamports: 1, data: tokenAccountBytes({ mint: m2, owner: me, amount: gapSupply, token2022: true }) });
  const tg = LV.solveTable(gapSupply, 0n, 0n, 9500), ag = await LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('gap-launch'), mint: m2, t: terms(tg), now }), ai = ag.ixs.at(-1);
  check('Announce of a supply that does not split: a Burn of one base unit from the launcher\'s account first, the team recipient the System program, the table the supply less that unit', prog(ag.ixs[0]) === M.TOKEN_2022 && ag.ixs[0].data[0] === 8 && ag.ixs[0].data[1] === 1
    && pk(ai.keys[7]) === M.SYSTEM && ai.data[46 + 9 * 2] === 0);
  check('Announce may name the launcher as the team recipient (lean-launch 7111bef: the account may repeat)', (await LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x2'), mint: m2, t: terms(tg, { team: me }), now })).ixs.at(-1).keys[7].pubkey.toBase58() === me);
  check('the lookup table lists each fixed address once: 20 on mainnet (no USDC fee accounts), 22 on devnet (with Raydium\'s locking program, its authority, Metaplex)', L.altAddresses(L.NETS.mainnet).length === 20 && L.altAddresses(L.NETS.devnet).length === 22);
  const mainPin = LV.pinnedLaunches({ 'mainnet-beta': { cpmm: { program: P.cpmm } } }, 'mainnet-beta');
  check('mainnet takes SOL launches only: USDC is refused before anything is built', !LV.usdcOn('mainnet-beta') && LV.usdcOn('devnet') && await throws(() => LV.announceTx({ read, pin: mainPin, venue: 2, launcher: me, launch: addr('x3'), mint: m2, t: terms(tg, { quote: 1 }), now }), /SOL launches only/));
  const proto = addr('proto'), pseed = new TextEncoder().encode('p'), [, pb] = M.findProgramAddress([pseed], proto), ph = (await LV.checkProtocol({ read, program: proto })).hash, tpr = LV.solveTable(gapSupply, 0n, gapSupply / 10n, 8000);
  const pt = (pr, hash = ph) => terms(tpr, { bps: 8000, protocol: { program: pr, hash, seed: pseed, destBump: pb, mintMode: 0 } });
  const ap = await LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x4'), mint: m2, t: pt(proto), now }), ak = ap.ixs.at(-1).keys.map((k) => k.pubkey.toBase58());
  check('Announce with a protocol names (on CPMM after the fee tier) its program and program-data account last (as Announce checks it); an upgradeable protocol, or other bytes, are refused before anything is built',
    ak.length === 11 && ak[8] === L.NETS.devnet.cpmmConfig && ak[9] === proto && ak[10] === (await LV.checkProtocol({ read, program: proto })).programData && !ap.ixs.some((i) => prog(i) === M.TOKEN_2022 && i.data[0] === 8)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x5'), mint: m2, t: pt(addr('proto-upg')), now }), /must be frozen/)
    && await throws(() => LV.announceTx({ read, pin, venue: 2, launcher: me, launch: addr('x6'), mint: m2, t: pt(proto, 'ab'.repeat(32)), now }), /must be frozen and of the pinned bytes/));
  // 3. loader v2 and non-executable protocols are not taken
  setProgram(w, addr('v2-proto'), { so: Buffer.from('old'), loader: 'BPFLoader2111111111111111111111111111111111' });
  setProgram(w, addr('noexec-proto'), { so: Buffer.from('x'.repeat(50)), authority: null }); w.accounts.get(addr('noexec-proto')).executable = false;
  check('a loader-v2 protocol program is not taken as frozen; nor a program account that is not executable', /loader-v2/.test((await LV.checkProtocol({ read, program: addr('v2-proto') })).problem) && /not executable/.test((await LV.checkProtocol({ read, program: addr('noexec-proto') })).problem));
  // 2. F2 and the mainnet gate
  const so = Buffer.from('the build '.repeat(80)), build = M.hex(M.sha256(so)), lp = addr('main-launch-prog'), lpu = addr('main-launch-upg');
  setProgram(w, lp, { so, authority: null }); setProgram(w, lpu, { so, authority: other });
  const mpin = (program, b = build) => LV.pinnedLaunches({ 'mainnet-beta': { cpmm: { program, build: b, size: so.length } } }, 'mainnet-beta');
  const f1 = await LV.checkBuild({ read, prog: mpin(lp).programs[0] }), f2 = await LV.checkBuild({ read, prog: mpin(lp, 'ab'.repeat(32)).programs[0] }), f3 = await LV.checkBuild({ read, prog: mpin(lpu).programs[0] });
  check('F2, read directly: the program data is the pinned build followed by zeros, or not; frozen or not', f1.frozen && f1.match === true && f2.match === false && !f3.frozen && f3.match === true);
  const mainLaunch = addLaunch(w, { program: lpu, name: 'main-upg', token: { name: 'M', symbol: 'M', decimals: 6 }, receipts: [{ contributor: me, amount: SOLU }], l: { ...base, venue: 2, start: now - 99, end: now + 9999, deadline: now + 99999, raised: SOLU, table: table(S) } });
  const mainOk = addLaunch(w, { program: lp, name: 'main-ok', token: { name: 'N', symbol: 'N', decimals: 6 }, receipts: [{ contributor: me, amount: SOLU }], l: { ...base, venue: 2, start: now - 99, end: now + 9999, deadline: now + 99999, raised: SOLU, table: table(S) } });
  check('on mainnet nothing is built for a launch program that can still be upgraded; one frozen and of the pinned build is', await throws(() => LV.contributeTx({ read, pin: mpin(lpu), address: mainLaunch.launch, wallet: me, amount: SOLU, existing: mainLaunch.receipts[0] }), /sends nothing/)
    && (await LV.contributeTx({ read, pin: mpin(lp), address: mainOk.launch, wallet: me, amount: SOLU, existing: mainOk.receipts[0] })).ixs.length === 1
    && await throws(() => LV.contributeTx({ read, pin: LV.pinnedLaunches({ 'mainnet-beta': { cpmm: { program: lp } } }, 'mainnet-beta'), address: mainOk.launch, wallet: me, amount: SOLU, existing: mainOk.receipts[0] }), /no build is pinned/));
  // 2. the checker's records, verified here
  const { checker } = await import('../../server/test/world.mjs'), ck = checker('launch-checker'), config = { checker: ck.key.publicKey };
  const sh = 'cd'.repeat(32), pre = ck.preflight({ statementHash: sh, envHash: 'ee'.repeat(32), buildHash: build, standard: 'fair-presale-v1', slot: 'F3', t: now }), acc = ck.check({ statementHash: sh, envHash: 'ee'.repeat(32), buildHash: build, result: 'accepted', t: now });
  const rec = (x2) => ({ record: x2.text, signature: x2.signature }), vs = (o) => LV.verifySlot({ check: rec(acc), preflight: rec(pre), config, cluster: 'devnet', slot: 'F3', build, ...o });
  const forged = checker('someone-else').check({ statementHash: sh, envHash: 'ee'.repeat(32), buildHash: build, result: 'accepted', t: now });
  check('a slot counts only with records signed by the config\'s checker key, of this slot, accepted, about the pinned build', vs().ok && !vs({ slot: 'F4' }).ok && !vs({ build: 'ab'.repeat(32) }).ok && !vs({ build: null }).ok
    && !vs({ check: rec(forged) }).ok && !vs({ check: { record: acc.text.replace('accepted', 'rejected'), signature: acc.signature } }).ok);
  // 5. fresh destinations below the rent of an empty account
  const seed = new TextEncoder().encode('d'), pr = addr('proto'), [, bump] = M.findProgramAddress([seed], pr), dest = LV.destination(seed, bump, pr);
  const tiny = addLaunch(w, { program: P.cpmm, name: 'tiny', token: { name: 'T', symbol: 'T', decimals: 6 }, l: { ...base, venue: 2, start: now - 9999, end: now - 99, deadline: now + 500, soft: 10_000_000n, raised: 12_000_000n, poolBps: 9400,
    table: table(S, 0n, S / 10n, 9400), protocol: { program: pr, hash: 'ab'.repeat(32), seed, destBump: bump, destination: dest } } });
  const short = await LV.rentShort({ read, pin, l: LV.decode(w.accounts.get(tiny.launch).data, tiny.launch) });
  check('a SOL fee cut or protocol share below the rent of an empty account, into an account that holds nothing, is flagged before Finalize', short.some((x2) => x2.to === dest) && short.every((x2) => x2.minimum === 329_600n && x2.amount < x2.minimum));
  check('a deposit between the current and old rent minima is enough to fund an empty account', !LV.belowRent(null, 500_000n, await LV.rentOf(read, 0)) && LV.belowRent(null, 329_599n, await LV.rentOf(read, 0)));
  setAccount(w, dest, { owner: M.SYSTEM, lamports: 1_000_000 });
  check('… and not once that account holds SOL', !(await LV.rentShort({ read, pin, l: LV.decode(w.accounts.get(tiny.launch).data, tiny.launch) })).some((x2) => x2.to === dest)); }
{ // the program's bounds (lean-launch 1436381): contributors ≥ 10^6 base units, pool ≥ 10^4, the window within 30 days and at most 30 days, a protocol ≤ 1 MiB
  const now = 1_000_000, ok = { now, notice: 60, start: now + 3600, end: now + 7200, soft: 1, hard: 2, poolBps: 9500, table: [[1, 2_000_000n], [2, 1_900_000n]], supply: 3_900_000n, protocol: null };
  check('the program\'s bounds, as launch.js checkTerms says: the floors, the 30-day window rules, the 1 MiB protocol', L.checkTerms(ok) === null && L.checkTerms({ ...ok, table: [[1, 999_999n], [2, 949_999n]], supply: 1_949_998n }) === 16
    && L.checkTerms({ ...ok, start: now + 2_592_001, end: now + 2_592_100 }) === 3 && L.checkTerms({ ...ok, end: ok.start + 2_592_001 }) === 3
    && L.checkTerms({ ...ok, protocol: {}, poolBps: 9000, table: [[1, 2_000_000n], [2, 1_800_000n], [4, 100_000n]], supply: 3_900_000n, protocolDataLen: 45 + 1_048_577 }) === 17 && L.MAX_PROTO === 1_048_576); }
{ // the scan: addresses only, the union of the nodes that answer
  const answer = (list) => async () => ({ json: async () => ({ result: list.map((pubkey) => ({ pubkey })) }) }), fails = async () => { throw new Error('down'); };
  const f = (u) => (u === 'a' ? answer([open.launch])() : u === 'b' ? answer([open.launch, open.mint])() : fails());
  const requests = [];
  const counted = u => { requests.push(u); return f(u); };
  check('public discovery avoids redundant release scans', (await LV.findAddresses(['a','b'],counted,P.cpmm,[])).length === 1 && requests.join() === 'a');
  requests.length=0;
  check('a failed address search tries the other reader and never invents an empty result',
    (await LV.findAddresses(['c','b'],counted,P.cpmm,[])).length===2 && requests.join()==='c,b' &&
    await throws(()=>LV.findAddresses(['c'],f,P.cpmm,[]),/no node answered/));
  check('the scan takes the union of the nodes that answer, and fails only when none does', (await LV.scan(['a', 'b', 'c'], f, P.cpmm, [])).length === 2 && await throws(() => LV.scan(['c'], f, P.cpmm, []), /no node answered/)); }

{ // v5: a launch that stops at its maximum; the LP's fee rights after Finalize; LockLp alone
  const now = Math.floor(Date.now() / 1000);
  const fl = addLaunch(w, { program: P.damm, name: 'full', token: { name: 'F', symbol: 'F', decimals: 6 }, receipts: [{ contributor: me, amount: 40n * SOLU }], launcher: me,
    l: { ...base, venue: 3, start: now - 99, end: now + 9999, deadline: now + 19999, soft: 10n * SOLU, hard: 40n * SOLU, raised: 40n * SOLU, table: table(S), terms: { fill: 1 } } });
  const Lf = LV.decode(w.accounts.get(fl.launch).data, fl.launch);
  check('a launch that stops at its maximum and is full: phase finalize before its end, contributions refused in words; takes() caps what one would take',
    LV.full(Lf) && LV.phase(Lf, now) === 'finalize' && await throws(() => LV.contributeTx({ read, pin, address: fl.launch, wallet: me, amount: SOLU, receipt: addr('r-full') }), /reached its maximum/)
    && LV.takes({ ...Lf, raw: { ...Lf.raw, raised: 35n * SOLU } }, 9n * SOLU) === 5n * SOLU && LV.takes({ ...Lf, raw: { ...Lf.raw, terms: { ...Lf.raw.terms, fill: 0 }, raised: 35n * SOLU } }, 9n * SOLU) === 9n * SOLU);
  const key = addr('fee-key'), fin = (name, extra) => addLaunch(w, { program: P.cpmm, name, token: { name, symbol: name, decimals: 6 }, launcher: me,
    l: { ...base, venue: 2, state: L.FINALIZED, start: now - 9999, end: now - 999, deadline: now + 999, raised: 50n * SOLU, used: 50n * SOLU, pool: addr(`${name}-pool`), table: table(S), ...extra } });
  const done = fin('locked-done', { lpDone: 1, lpKey: key });
  setAccount(w, M.ataAddress(me, key, M.TOKEN), { owner: M.TOKEN, lamports: 1, data: tokenAccountBytes({ mint: key, owner: me, amount: 1n }) });
  const rd = await LV.readLaunch({ read, pin, address: done.launch, wallet: me }), fr = await LV.feeRights({ read, pin, r: rd, wallet: me }), fo = await LV.feeRights({ read, pin, r: rd, wallet: other });
  const ft = await LV.feesTx({ read, pin, address: done.launch, wallet: me }), lock = ft.ixs.at(-1);
  check('after Finalize: the record names the fee key; the wallet that holds it is told so, another is not; claiming builds collect_cp_fees of Raydium\'s locking program signed by the holder',
    fr.kind === 'feeKey' && fr.mint === key && fr.held && !fo.held && prog(lock) === L.NETS.devnet.lock && lock.keys[1].isSigner && pk(lock.keys[1]) === me && pk(lock.keys[2]) === M.ataAddress(me, key, M.TOKEN)
    && await throws(() => LV.feesTx({ read, pin, address: done.launch, wallet: other }), /does not hold/));
  const pending = fin('locked-pending', { lpDone: 0 });
  const lk = await LV.lockLpTx({ read, pin, address: pending.launch, wallet: other });
  const input = lk.read.l.raw;
  const separate = record => L.lockLp({ program: lk.read.program, net: L.NETS.devnet, L: record, payer: other, nftMint: key });
  const tokenProgram = lk.ixs.at(-1).keys[9].pubkey;
  check('LockLp excludes an original vault even in a read-only position, for SOL and USDC',
    await throws(() => separate({ ...input, vault: tokenProgram }), /LockLp cannot include/) &&
    await throws(() => separate({ ...input, quote: 1, quoteVault: tokenProgram }), /LockLp cannot include/));
  check('an unlocked LP destination cannot be the original sale vault',
    await throws(() => separate({ ...input, terms: { ...input.terms, lpLock: 1, lpDest: input.vault } }), /LockLp cannot include/));
  check('a CPMM launch finalized without its LockLp: anyone can send it alone (the fee key a fresh keypair that signs); once done it is refused',
    lk.ixs.at(-1).data[0] === 11 && lk.signers.length === 1 && pk(lk.ixs.at(-1).keys[1]) === other && await throws(() => LV.lockLpTx({ read, pin, address: done.launch, wallet: other }), /not waiting/)); }

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
