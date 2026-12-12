// node web/test/farm.mjs [web/src/farm-fixtures.json]
// web/src/farm.js against the LiteSVM run of farm/build/lean_farms.so that wrote the fixtures (`make farm-fixtures`):
// every instruction is built again from its accounts and must be the same bytes and flags; the authority is the
// program address Rust derived; and for every step of a random run over three farms (a small budget, a usual one,
// one near 2^64; an SPL Token stake of 9 decimals for a Token-2022 reward of 6, and a Token-2022 stake) the mirror of the program's arithmetic must give the farm's and the position's records as the
// program left them, what each Claim paid and what each Exit returned, and must say "fails" exactly where the
// program refused for its arithmetic.
import { readFileSync } from 'fs';
import * as F from '../src/farm.js';

const fx = JSON.parse(readFileSync(process.argv[2] ?? new URL('../src/farm-fixtures.json', import.meta.url), 'utf8'));
let passed = 0, failed = 0;
const check = (what, ok, detail = '') => { ok ? passed++ : failed++; if (!ok || !process.env.QUIET) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? ` (${detail})` : ''}`); };
const unhex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const same = (a, b) => JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) === JSON.stringify(b, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
const program = fx.program;

// ---- instructions ----
const TOKENS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
for (const e of fx.instructions) {
  const k = e.keys.map((x) => x.pubkey);
  // the token program's place holds the program of that instruction's token (the reward token's for Open and Claim,
  // the stake token's for Stake and Exit): taken from the fixture's farm, as a page takes it from the mint's owner
  const farmOf = fx.authorities.find((x) => x.farm === k[0]), reward = e.name === 'open' || e.name === 'claim', tokenProgram = reward ? farmOf.reward_program : farmOf.stake_program;
  const a = { program, farm: k[0], position: k[1], user: k[2], userToken: k[3], authority: k[6], tokenProgram };
  const i = e.name === 'open' ? F.open({ program, farm: k[0], funder: k[1], funderToken: k[2], rewardVault: k[3], rewardMint: k[4], authority: k[5], stakeVault: k[7], bump: e.bump, rate: e.rate, start: e.start, end: e.end, tokenProgram })
    : e.name === 'stake' || e.name === 'stake_new' ? F.stake({ ...a, stakeVault: k[4], stakeMint: k[5], amount: e.amount, newPosition: e.name === 'stake_new' })
    : e.name === 'claim' ? F.claim({ ...a, rewardVault: k[4], rewardMint: k[5] }) : F.exit({ ...a, stakeVault: k[4], stakeMint: k[5] });
  check(`instruction ${e.name} (${TOKENS.indexOf(tokenProgram) ? 'Token-2022' : 'SPL Token'}): the same accounts, flags and data as the LiteSVM run sent`, i.programId === e.programId && same(i.keys, e.keys) && hex(i.data) === e.data && k[e.name === 'open' ? 6 : 7] === tokenProgram && TOKENS.includes(tokenProgram));
  if (e.name === 'open') {
    const f = F.decodeFarm(unhex(e.farm_after)), b = BigInt(e.rate) * (BigInt(e.end) - BigInt(e.start));
    check(`open: the record decodes to what was sent (rate ${e.rate}, ${BigInt(e.end) - BigInt(e.start)} slots), the unused word is 0, the schedule at its start`,
      f && f.rate === BigInt(e.rate) && f.start === BigInt(e.start) && f.end === BigInt(e.end) && f.bump === e.bump && f.stakeVault === k[7] && f.rewardVault === k[3]
      && F.budget(f) === b && unhex(e.farm_after).slice(104, 112).every((x) => x === 0) && f.last === f.start && f.accF === 0n && f.accW === 0n && f.total === 0n && f.paid === 0n);
    check('open: the authority is the address the farm\'s stored bump derives', F.authorityOf(k[0], f.bump, program) === k[5] && F.authority(k[0], program)[0] === k[5]);
  }
}
for (const a of fx.authorities) check(`authority of ${a.farm.slice(0, 8)}… is ["farm", farm, bump] under the program`, F.authority(a.farm, program)[0] === a.authority);

// ---- every step: records and payments ----
const n = { stake: 0, claim: 0, exit: 0 }, bad = [];
let paidTotal = 0n, refusedArith = 0, refusedOther = 0, pendingAhead = 0, closedOk = 0;
for (const [i, s] of fx.steps.entries()) {
  const f0 = F.decodeFarm(unhex(s.farm_before)), p0 = F.decodePosition(unhex(s.pos_before)), slot = BigInt(s.slot);
  const f1 = F.decodeFarm(unhex(s.farm_after)), p1 = F.decodePosition(unhex(s.pos_after));
  if (!s.ok) {
    // a refusal: a Claim or Exit of a position that does not exist yet, or an amount the arithmetic refuses
    const m = p0 || s.op === 'stake' ? F.apply(s.op, f0, p0, slot, BigInt(s.amount)) : 'no position';
    if (m === null) refusedArith++; else if (m === 'no position') refusedOther++; else bad.push(`step ${i}: the program refused a ${s.op} the mirror computes`);
    if (s.farm_before !== s.farm_after || s.pos_before !== s.pos_after) bad.push(`step ${i}: a refused instruction changed a record`);
    continue;
  }
  n[s.op]++;
  const m = F.apply(s.op, f0, p0, slot, BigInt(s.amount));
  if (!m) { bad.push(`step ${i}: the mirror fails a ${s.op} the program ran`); continue; }
  if (!same(m.farm, f1)) bad.push(`step ${i} (${s.op}, farm ${s.farm}): farm record ${JSON.stringify(m.farm, (_, v) => String(v))} is not the chain's`);
  if (!same({ amount: m.position.amount, markF: m.position.markF, markW: m.position.markW, rewards: m.position.rewards }, { amount: p1.amount, markF: p1.markF, markW: p1.markW, rewards: p1.rewards })) bad.push(`step ${i} (${s.op}): position record differs`);
  if (s.op !== 'exit' && p0) {
    // the same figure in one piece (S = 2^64 − 1): Acc = W·S + F; Acc' = Acc + ⌊rate·(min(now, end) − last)·S / total⌋ when total > 0 and
    // now > last; pending = rewards + ⌊amount·(Acc' − Mark) / S⌋. The program's two-word steps must give the same number.
    const S = F.S, t = slot < f0.end ? slot : f0.end, acc0 = f0.accW * S + f0.accF, acc1 = f0.total > 0n && t > f0.last ? acc0 + f0.rate * (t - f0.last) * S / f0.total : acc0;
    const closed = p0.rewards + p0.amount * (acc1 - (p0.markW * S + p0.markF)) / S;
    if (F.pending(f0, p0, slot) !== closed) bad.push(`step ${i}: the two-word steps give ${F.pending(f0, p0, slot)}, the closed form ${closed}`); else closedOk++;
  }
  if (s.op === 'claim') {
    if (m.paid !== BigInt(s.reward_paid) || F.pending(f0, p0, slot) !== BigInt(s.reward_paid)) bad.push(`step ${i}: pending ${F.pending(f0, p0, slot)} but the Claim paid ${s.reward_paid}`);
    paidTotal += BigInt(s.reward_paid);
    // what the page shows a moment earlier is never more than what the Claim then pays
    for (const back of [1n, 5n, 60n]) if (slot > back) { const q = F.pending(f0, p0, slot - back); if (q === null || q > BigInt(s.reward_paid)) bad.push(`step ${i}: pending ${back} slots earlier is more than was paid`); else pendingAhead++; }
  } else if (BigInt(s.reward_paid) !== 0n) bad.push(`step ${i}: a ${s.op} paid rewards`);
  if (s.op === 'exit' && (m.returned !== BigInt(s.stake_returned) || !same({ ...f0, total: f1.total }, f1) || p1.markF !== p0.markF || p1.markW !== p0.markW || p1.rewards !== p0.rewards)) bad.push(`step ${i}: exit returned ${s.stake_returned}, or touched the reward state`);
  if (s.op === 'stake' && BigInt(s.stake_returned) !== -BigInt(s.amount)) bad.push(`step ${i}: stake moved ${s.stake_returned}`);
}
check(`the mirror gives the farm's and the position's records after each of ${n.stake} Stakes, ${n.claim} Claims and ${n.exit} Exits, on three farms`, bad.length === 0, bad.slice(0, 5).join('; '));
check(`the two-word arithmetic and the closed form (Acc = W·S + F) give the same pending figure at every Stake and Claim of an existing position (${closedOk})`, bad.length === 0 && closedOk > 100);
check(`pending rewards computed before each Claim equal what the Claim paid (${n.claim} Claims, ${paidTotal} units in all), and are never more a few slots earlier (${pendingAhead} readings)`, bad.length === 0 && n.claim > 50 && paidTotal > 0n);
check(`where the program refused (${fx.steps.filter((s) => !s.ok).length} steps), the mirror says so too: ${refusedArith} for its arithmetic, ${refusedOther} for a position that did not exist`, bad.length === 0);
check('an Exit reads nothing of the reward state: the mirror returns the stake from a farm whose reward numbers are nonsense', (() => {
  const s = fx.steps.find((x) => x.ok && x.op === 'exit' && BigInt(x.stake_returned) > 0n), f = F.decodeFarm(unhex(s.farm_before)), p = F.decodePosition(unhex(s.pos_before));
  const m = F.apply('exit', { ...f, accF: F.U64_MAX, accW: F.U64_MAX, rate: F.U64_MAX }, { ...p, markF: F.U64_MAX, markW: F.U64_MAX, rewards: F.U64_MAX }, 0n);
  return m && m.returned === BigInt(s.stake_returned) && F.pending({ ...f, rate: F.U64_MAX, total: 1n, last: 0n }, p, f.end) === null && F.pending(f, { ...p, markW: F.U64_MAX }, f.end) === null;
})());
check('decoders refuse what is not a record: a zeroed account, another tag, another length', F.decodeFarm(new Uint8Array(152)) === null && F.decodePosition(new Uint8Array(96)) === null
  && F.decodeFarm(unhex(fx.steps[0].pos_before.padEnd(304, '0'))) === null && F.decodePosition(unhex(fx.steps[0].farm_before).slice(0, 96)) === null && F.decodeFarm(new Uint8Array(151)) === null);

// ---- clusters, routes, names, Token-2022 (DESIGN.md §9.11) ----
{
  const { farmClusters, nameOf, VERIFIED } = await import('../src/farmpage.js');
  const M = await import('../src/market.js');
  const web3 = (await import('../node_modules/@solana/web3.js/lib/index.cjs.js')).default;
  const DEV = 'GYHtKD4fzYYdVFyHjSFApeF9zFa9zuiJsAdHoJNoZXWb', MAIN = 'Stake11111111111111111111111111111111111111', LEAN = 'B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111', LSOL = 'LSoLDHpfdqaM4DSe76EX5Yj72ZT14UgLQFb7964QCib';
  // the programs are config.js's pins (farmverify.js pinnedFarm); the backend's config gives devnet's hints only
  const api = { farm: { clusters: { devnet: { program: DEV, demo: 'd', stake_mint: 's', reward_mint: 'r', faucet: true }, 'mainnet-beta': { program: MAIN, stake_mint: 's' } } } };
  const devOnly = { devnet: { program: DEV, superseded: [], token2022: false } }, both = { 'mainnet-beta': { program: MAIN, superseded: [], token2022: true }, ...devOnly };
  const cl = (p) => farmClusters(p, api).map((k) => k.cluster).join();
  check('clusters: none without a pin; devnet alone until a mainnet program is pinned; mainnet first when it is, whatever the order given; a pin with no program is none; Token-2022 from the pin; the faucet and test mints only on devnet',
    cl(null) === '' && cl({}) === '' && cl(devOnly) === 'devnet' && cl(both) === 'mainnet-beta,devnet' && cl({ ...devOnly, 'mainnet-beta': { program: '' } }) === 'devnet'
    && farmClusters(both, api)[0].token2022 === true && farmClusters(both, api)[1].faucet === true && !farmClusters(both, api)[0].faucet && !farmClusters(both, api)[0].stake_mint && farmClusters(both, api)[1].stake_mint === 's');
  check('names: on mainnet only $LEAN, lSOL, SOL and USDC are named, each by its address; any other mint, and the same address on devnet, is its address marked unverified; devnet names its two test tokens',
    nameOf(LEAN, 'mainnet-beta')[0] === '$LEAN' && nameOf(LSOL, 'mainnet-beta')[0] === 'lSOL' && nameOf('So11111111111111111111111111111111111111112', 'mainnet-beta')[0] === 'SOL' && nameOf('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'mainnet-beta')[0] === 'USDC'
    && Object.keys(VERIFIED['mainnet-beta']).length === 4 && nameOf(DEV, 'mainnet-beta').join() === 'GYHt…ZXWb (unverified),false' && nameOf(LEAN, 'devnet')[1] === false && /unverified/.test(nameOf(LEAN, 'devnet')[0])
    && nameOf('s', 'devnet', farmClusters(both, api)[1])[0] === 'test stake token' && nameOf('s', 'mainnet-beta', farmClusters(both, api)[0])[1] === false);
  const ataOf = (owner, mint, tp) => web3.PublicKey.findProgramAddressSync([new web3.PublicKey(owner).toBuffer(), new web3.PublicKey(tp).toBuffer(), new web3.PublicKey(mint).toBuffer()], new web3.PublicKey(M.ATA))[0].toBase58();
  check('token accounts: the associated account of a mint is derived under its own token program (SPL Token for lSOL, Token-2022 for $LEAN), as web3.js derives it', F.ata(DEV, LSOL) === ataOf(DEV, LSOL, M.TOKEN)
    && F.ata(DEV, LEAN, M.TOKEN_2022) === ataOf(DEV, LEAN, M.TOKEN_2022) && F.ata(DEV, LEAN, M.TOKEN_2022) !== F.ata(DEV, LEAN) && F.createAta({ payer: DEV, owner: DEV, mint: LEAN, tokenProgram: M.TOKEN_2022 }).keys[5].pubkey === M.TOKEN_2022
    && F.claim({ program: MAIN, farm: DEV, position: DEV, user: DEV, userToken: DEV, authority: DEV, rewardVault: DEV, rewardMint: LEAN, tokenProgram: M.TOKEN_2022 }).keys[7].pubkey === M.TOKEN_2022
    && F.claim({ program: MAIN, farm: DEV, position: DEV, user: DEV, userToken: DEV, authority: DEV, rewardVault: DEV, rewardMint: LSOL }).keys[7].pubkey === M.TOKEN);
  const mint = (decimals, exts) => { const d = new Uint8Array(exts ? 166 + exts.reduce((n, [, l]) => n + 4 + l, 0) : 82), v = new DataView(d.buffer); d[44] = decimals; d[45] = 1; if (exts) { d[165] = 1; let o = 166; for (const [t, l] of exts) { v.setUint16(o, t, true); v.setUint16(o + 2, l, true); o += 4 + l; } } return d; };
  const lean = F.decodeMint(mint(6, [[18, 64], [19, 130]])), fee = F.decodeMint(mint(9, [[1, 108], [12, 32], [14, 64], [99, 4]]));
  check('Token-2022 mints: extensions are read by name; metadata only is not risky; a transfer fee, a permanent delegate and a transfer hook are; an unknown one is shown by number; a plain 82-byte mint has none; other lengths are not a mint',
    lean.decimals === 6 && lean.extensions.join() === 'metadata pointer,token metadata' && lean.riskyExtensions.length === 0 && fee.decimals === 9 && fee.extensions.join() === 'transfer fee,permanent delegate,transfer hook,extension 99'
    && fee.riskyExtensions.join() === 'transfer fee,permanent delegate,transfer hook' && F.decodeMint(mint(9)).extensions.length === 0 && F.decodeMint(new Uint8Array(120)) === null && F.decodeMint(new Uint8Array(81)) === null);
  const refused = (exts) => F.decodeMint(mint(6, exts)).refusedExtensions.join();
  check('the program\'s rule for a Token-2022 mint, mirrored: only extension types 18 to 23 pass (metadata pointer, token metadata, group pointer, group, member pointer, member); a mint close authority, interest-bearing, scaled amount, transfer fee, permanent delegate, hook, pausable, an unknown type, or more than six entries are refused; an SPL Token mint has nothing to refuse',
    [18, 19, 20, 21, 22, 23].every((t) => F.extensionAllowed(t) && refused([[t, 8]]) === '') && refused([[18, 64], [19, 130]]) === '' && refused([[18, 8], [19, 8], [20, 8], [21, 8], [22, 8], [23, 8]]) === ''
    && [1, 3, 4, 6, 9, 10, 12, 14, 16, 17, 24, 25, 26, 99].every((t) => !F.extensionAllowed(t) && refused([[19, 8], [t, 8]]) !== '') && refused([[3, 32]]) === 'mint close authority' && refused([[10, 52]]) === 'interest-bearing' && refused([[25, 56]]) === 'scaled amount'
    && refused([[18, 8], [19, 8], [20, 8], [21, 8], [22, 8], [23, 8], [19, 8]]) === 'more than six extensions' && F.decodeMint(mint(9)).refusedExtensions.length === 0 && F.FARM_ERRORS[7].includes('extension'));
  const acct = (n, type) => { const d = new Uint8Array(n); new DataView(d.buffer).setBigUint64(64, 123456789n, true); d[108] = 1; if (n > 165) d[165] = type; return d; };
  check('token accounts: 165 bytes, or longer with the account type after them (Token-2022 extensions); a mint\'s bytes or a short account are not one', F.decodeTokenAccount(acct(165)).amount === 123456789n && F.decodeTokenAccount(acct(170, 2)).amount === 123456789n
    && F.decodeTokenAccount(acct(170, 1)) === null && F.decodeTokenAccount(acct(164)) === null);
  // amounts of tokens with different decimals (lSOL 9, $LEAN 6): the mirror counts base units and never mixes them
  const f = { rate: 2500n, start: 100n, end: 1_000_100n, last: 100n, accF: 0n, accW: 0n, total: 7_000_000_000n, paid: 0n }, p = { amount: 7_000_000_000n, markF: 0n, markW: 0n, rewards: 0n };
  const due = F.pending(f, p, 400_100n);
  check(`decimals: 7 lSOL (9 decimals) staked alone for 400,000 slots at 0.0025 $LEAN (6 decimals) a slot is owed just under 1,000 $LEAN (${due} base units), never more than was released`, due <= 1_000_000_000n && due > 999_999_000n && F.released(f, 400_100n) === 1_000_000_000n);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
