// Run with node --test checker/test/instant.mjs. No RPC, HTTP, key files,
// Docker, Lean execution, service processes or real submissions.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { registerHooks } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tar } from '../../server/test/tar.mjs';
import * as C from '../common.mjs';
import * as I from '../instant.mjs';
import * as D from '../directory.mjs';
import * as Proof from '../proof.mjs';
import * as M from '../../web/src/market.js';
import { eventsOf, verify58, boundSubmits } from '../../server/chain.mjs';
import { FIRST } from '../../web/src/firstVault.js';

const network = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('offline'); };
after(() => { globalThis.fetch = network; });
const key = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).subarray(12), sign: m => sign(null, m, privateKey) };
};
const pk = n => C.b58enc(Buffer.alloc(32, n));
const hash = n => Buffer.alloc(32, n).toString('hex');
const set = (data, pos, pub) => C.b58dec(pub).copy(data, pos);
const time = (data, pos, n) => data.writeBigUInt64LE(BigInt(n), pos);
const T = 2_000_000_000, expiry = T + 604_800, grace = 86_400, reward = 1_000_000_017;
const market = pk(2), config = pk(3), sponsor = pk(4), feeVault = pk(5);
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const deployment = { cluster: 'mainnet-beta', market, config, rpc: true, R: 7200, refuseAfter: 86400, refuseGap: 3600, refuseAttempts: 3 };
const post = C.b58enc(Buffer.alloc(64,95));
const env = { LPM_VAULT_POST:post, LPM_INSTANT_MARKET: market, LPM_INSTANT_CONFIG: config, LPM_BACKEND_KEY: pk(6) };
const policy = () => I.instantPolicy(deployment, env, hash(7));
const identity = { market, config, kind: M.SOL, programId: FIRST.programId, buildHash: null, statementHash: FIRST.statementHash, envHash: hash(7) };
const { address: bounty, base, baseBump } = M.canonicalBounty(identity);

// Independent legacy-wire decoder for the small unsigned and signed messages.
function decode(text) {
  const raw = Buffer.from(text, 'base64');
  assert.equal(raw[0], 1);
  const signature = raw.subarray(1, 65), msg = raw.subarray(65), count = msg[3];
  let i = 4;
  const take = n => { i += n; return msg.subarray(i - n, i); };
  const keys = Array.from({ length: count }, () => C.b58enc(take(32)));
  const blockhash = C.b58enc(take(32));
  const instructions = Array.from({ length: msg[i++] }, () => ({
    programIdIndex: msg[i++], accounts: [...take(msg[i++])], data: C.b58enc(take(msg[i++])),
  }));
  assert.equal(i, msg.length);
  return { signature, msg, keys, blockhash, instructions };
}

const original = { identity, sponsor, post, bounty, stake:FIRST.gross };
function fixture(t, round = original) {
  const {identity,sponsor,post,stake,directory} = round;
  const {address:bounty,base,baseBump} = M.canonicalBounty(identity);
  const state = mkdtempSync(join(tmpdir(), 'lpm-instant-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const checker = key(), pub = C.b58enc(checker.pub);
  const c = Buffer.alloc(296), b = Buffer.alloc(464);
  c.write('LPMCONF3'); set(c, 8, pk(1)); set(c, 40, pub); set(c, 72, feeVault);
  set(c,104,FIRST.leanMint); set(b,208,identity.programId);
  if (identity.buildHash) Buffer.from(identity.buildHash,'hex').copy(b,240);
  c[137] = baseBump; time(c, 144, 172800); time(c, 152, grace); time(c, 216, 604800); set(c, 264, base);
  b.write('LPMBNTY2'); b[8] = M.OPEN; b.writeUInt32LE(3, 12); set(b, 16, config);
  set(b, 48, sponsor); set(b, 80, sponsor); set(b, 144, feeVault); time(b, 176, 4120320);
  time(b, 184, expiry); time(b, 192, grace); time(b, 200, 0);
  Buffer.from(identity.statementHash, 'hex').copy(b, 272);
  Buffer.from(identity.envHash, 'hex').copy(b, 304);
  time(b, 448, 1); time(b, 456, reward);
  const account = data => ({ owner: market, executable: false, lamports: 4120320 + reward,
    get data() { return [data.toString('base64'), 'base64']; } });
  const program = { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' };
  const [dataId] = M.findProgramAddress([M.b58decode(market)],program.owner);
  const link = Buffer.alloc(36); link.writeUInt32LE(2); set(link,4,dataId);
  const data = Buffer.alloc(45 + FIRST.marketBytes + 64); data.writeUInt32LE(3); time(data,4,33);
  data[12] = 1; set(data,13,pk(1));
  readFileSync(new URL('../../build/market-instant.so',import.meta.url)).copy(data,45);
  const loaded = (d,executable) => ({ owner:program.owner,executable,space:d.length,data:[d.toString('base64'),'base64'] });
  const service = { instant:{post_signature:original.post,env_hash:hash(7),market_sha256:FIRST.marketSha256,statement_hash:FIRST.statementHash,
    package_sha256:FIRST.archiveSha256,program_id:FIRST.programId,bounty:original.bounty}, cluster: 'mainnet-beta', market_program: market, config, reveal_window: 7200,
    refuse_after: 86400, receipt_key: env.LPM_BACKEND_KEY, checker:C.b58enc(checker.pub) };
  const seen = new Map(), rows = [], txs = new Map(), entries = [], submitted = [], simulations = [];
  const postIxs=M.postCanonical({...identity,sponsor}).ixs;
  postIxs.push(M.transfer({from:sponsor,to:bounty,lamports:stake}));
  const postKeys=[...new Set(postIxs.flatMap(i=>[...i.keys.map(k=>k.pubkey),i.programId]))];
  const instructions=postIxs.map(i=>({programIdIndex:postKeys.indexOf(i.programId),accounts:i.keys.map(k=>postKeys.indexOf(k.pubkey)),data:M.b58encode(i.data)}));
  txs.set(post,{slot:32,blockTime:T-99999,meta:{err:null,innerInstructions:[]},transaction:{signatures:[post],
    message:{accountKeys:postKeys,header:{numRequiredSignatures:1},instructions}}});
  const controls = { genesis, now: T, accounts: [program, account(c), account(b)], height: 500,
    status: null, badSim: false, lost: false, nextBlock: 60, service };
  const api = {
    config: async () => service,
    verdict: async h => seen.get(h) ?? null,
    last: async () => hash(44),
    postResult: async (id, signed) => {
      const h = signed.verdict_hash;
      assert.equal(signed.binding, undefined);
      seen.set(h, { hash: h, record: JSON.stringify(signed.record), signed: true, signature: signed.signature });
      return { ok: true, hash: h };
    },
  };
  const rpc = async (method, args) => {
    switch (method) {
      case 'getGenesisHash': return controls.genesis;
      case 'getMultipleAccounts':
        if (args[0].length === 2 && args[0][1] === config) {
          assert.deepEqual(args[0],[market,config]);
          assert.equal(args[1].commitment,'finalized');
          return { context:{slot:200}, value:controls.accounts.slice(0,2) };
        }
        if (args[0].length===2) {
          assert.deepEqual(args[0],[market,dataId]);
          assert.equal(args[1].commitment,'finalized');
          return { context:{slot:200}, value:[loaded(link,true),loaded(data,false)] };
        }
        assert.deepEqual(args[0], [market, config, bounty]);
        assert.equal(args[1].commitment, 'finalized');
        return { context: { slot: 200 }, value: controls.accounts };
      case 'getBlockTime': assert.equal(args[0], 200); return controls.now;
      case 'getSignaturesForAddress':
        assert.equal(args[0], bounty); assert.equal(args[1].commitment, 'finalized');
        return rows;
      case 'getTransaction': assert.equal(args[1].commitment, 'finalized'); return txs.get(args[0]);
      case 'getBlockHeight': assert.equal(args[0].commitment, 'finalized'); return controls.height;
      case 'getSignatureStatuses':
        assert.equal(args[1].searchTransactionHistory, true);
        assert.equal(args[0][0], C.b58enc(submitted.at(-1).signature));
        return { value: [controls.status] };
      case 'getLatestBlockhash': return { context: { slot: 201 }, value: { blockhash: pk(controls.nextBlock++), lastValidBlockHeight: controls.height + 150 } };
      case 'simulateTransaction':
        assert.equal(args[1].sigVerify, false);
        simulations.push(decode(args[0]));
        assert.ok(simulations.at(-1).signature.every(b => b === 0));
        return { value: { err: controls.badSim ? 'InsufficientFundsForRent' : null } };
      case 'sendTransaction': {
        assert.equal(args[1].skipPreflight, false);
        const tx = decode(args[0]);
        assert.equal(tx.keys[0], pub);
        assert.ok(verify58(pub, tx.msg, tx.signature));
        assert.deepEqual(tx.msg, simulations.at(-1).msg);
        submitted.push(tx);
        if (controls.lost) throw Error('mock response lost');
        return C.b58enc(tx.signature);
      }
      default: throw Error('unexpected RPC ' + method);
    }
  };
  const file = join(state, 'records.jsonl');
  const records = () => entries.concat(existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : []);
  const ctx = { state, pins: policy(), api, rpc, key: checker, send: true, records };
  function candidate(index = 0, result = 'accepted', extra = {}) {
    const payee = extra.payee ?? pk(11 + index), prover = pk(21 + index), archive = hash(31 + index);
    const commitment = C.commitment(bounty, payee, archive), signature = C.b58enc(Buffer.alloc(64, index + 41));
    const slot = 100 + index, blockTime = T - 90000 + index;
    const submit = { signature, slot, blockTime };
    const ix = M.submit({ market, bounty, prover, payee, commitment,expectedIndex:index,expectedExpiry:expiry });
    const msg = { header: { numRequiredSignatures: 1 }, accountKeys: [prover, bounty, payee, market],
      instructions: [{ programIdIndex: 3, accounts: [0, 1, 2], data: C.b58enc(ix.data) }] };
    if (!txs.has(signature)) rows.unshift({ signature, slot, err: null });
    txs.set(signature, { slot, blockTime, transaction: { message: msg, signatures: [signature] },
      meta: { err: null, logMessages: ['Program ' + market + ' invoke [1]', 'Program log: 0x4c504d53, 0x' + index.toString(16) + ', 0x0, 0x0, 0x0', 'Program ' + market + ' success'] } });
    const record = { v: 1, kind: 'check', cluster: 'mainnet-beta', market, config, bounty, index, commitment, payee,
      archive_sha256: archive, statement_hash: identity.statementHash, env_hash: hash(7), build_hash: identity.buildHash ?? '', result, reason: '',
      tools: { leanchecker: 'accept', nanoda: 'accept', compare: 'accept', con_ron: 'declined' },
      export_sha256: hash(34), log_sha256: hash(35), started: T - 100, finished: T - 50,
      checker_commit: 'fixture', prev: hash(0), ...extra };
    const signed = C.signRecord(record, checker);
    return { ...signed, binding: I.bindSubmit(signed, checker, expiry, submit, directory) };
  }
  function add(...args) {
    const entry = candidate(...args);
    const { binding, ...signed } = entry;
    entries.push(entry);
    seen.set(entry.verdict_hash, { hash: signed.verdict_hash, record: JSON.stringify(signed.record),
      signed: true, signature: signed.signature });
    return entry;
  }
  const work = { cluster: deployment.cluster, market, config, bounty, expiry };
  return { state, c, b, data, pub, ctx, controls, service, api, seen, rows, txs, entries, submitted, simulations, add,
    candidate, work, go: () => I.payOnce(ctx, work) };
}

test('separate explicit pins, matching service, correct reveal defaults, no fixture activation', async t => {
  assert.equal(I.revealWindow('devnet'), 600);
  assert.equal(I.revealWindow('mainnet-beta'), 7200);
  assert.equal(I.revealWindow('devnet', '300'), 300);
  for (const value of ['0', 'NaN', '-10', '3.5']) assert.throws(() => I.revealWindow('devnet', value));
  assert.equal(I.instantPolicy(deployment, {}, hash(7)), null);
  for (const cfg of [{ cluster: 'devnet' }, { cluster: 'mainnet' }, { market: pk(9) },
    { config: pk(9) }, { rpc: null }, { refuseAfter: 2 }])
    assert.throws(() => I.instantPolicy({ ...deployment, ...cfg }, env, hash(7)));
  for (const e of [{ LPM_INSTANT_MARKET: '' }, { LPM_INSTANT_CONFIG: undefined },
    { LPM_BACKEND_KEY: undefined }, { LPM_CHAIN_FIXTURE: 'fixture' }])
    assert.throws(() => I.instantPolicy(deployment, { ...env, ...e }, hash(7)));
  const f = fixture(t);
  f.add();
  for (const [k, v] of Object.entries(f.service)) {
    f.service[k] = null;
    await assert.rejects(f.go(), /backend/);
    f.service[k] = v;
  }
  f.controls.genesis = 'wrong';
  await assert.rejects(f.go(), /cluster genesis/);
  assert.equal(f.submitted.length, 0);
});

test('one signed Award and Release with the exact expiry, commitment, proof, payee, sponsor and fee vault', async t => {
  const f = fixture(t), accepted = f.add(), r = accepted.record;
  const first = await I.checkChain(f.ctx, bounty, 0);
  assert.equal(first.submit.payee, r.payee);
  assert.equal(first.submit.commitment, r.commitment);
  assert.equal(first.submit.signature, accepted.binding.value.signature);
  const response = await f.go();
  assert.equal(response.status, 'sent');
  assert.equal(f.submitted.length, 1);
  const { msg, keys, instructions } = f.submitted[0];
  assert.deepEqual([...msg.subarray(0, 3)], [1, 0, 2]);
  assert.deepEqual(keys, [f.pub, bounty, r.payee, feeVault, sponsor, config, market]);
  assert.equal(instructions.length, 2);
  const [award, release] = instructions;
  assert.deepEqual(award.accounts, [0, 5, 1, 2]);
  assert.deepEqual(release.accounts, [1, 2, 3, 4]);
  assert.ok(instructions.every(i => keys[i.programIdIndex] === market));
  const d = C.b58dec(award.data, 77);
  assert.equal(d[0], 4); assert.equal(d.readUInt32LE(1), 0);
  assert.equal(d.toString('hex', 5, 37), r.commitment);
  assert.equal(d.toString('hex', 37, 69), accepted.verdict_hash);
  assert.equal(d.readBigUInt64LE(69), BigInt(expiry));
  assert.deepEqual([...C.b58dec(release.data, 1)], [6]);

  // The indexer can consume the bundled transaction as two ordered events.
  const preBalances = [10000, 4120320 + reward, 0, 5000000, 5000000, 0, 0];
  const postBalances = [5000, 4120320, 950000017, 55000000, 5000000, 0, 0];
  const tx = { slot: 202, blockTime: T, transaction: { message: { accountKeys: keys, instructions } },
    meta: { err: null, preBalances, postBalances, logMessages: [] } };
  const events = eventsOf(tx, response.signature, { market });
  assert.deepEqual(events.map(e => e.name), ['Award', 'Release']);
  assert.equal(events[0].expectedExpiry, expiry);
  assert.equal(events[0].verdictHash, accepted.verdict_hash);
  assert.equal(events[1].paid, '950000017');
  assert.equal(events[1].fee, '50000000');
  assert.equal(events[1].accounts.winner, r.payee);
  tx.meta.err = { InstructionError: [1, 'release failed'] };
  assert.deepEqual(eventsOf(tx, response.signature, { market }), []);
});

test('legacy payee simulation stays 69 bytes and instant simulation uses the 77-byte guard, both unsigned', t => {
  const f = fixture(t), r = f.add().record;
  for (const [arg, n] of [[undefined, 69], [expiry, 77]]) {
    const value = decode(I.payeeSimulation(f.pub, r, arg).toString('base64'));
    assert.ok(value.signature.every(b => b === 0));
    assert.equal(value.instructions.length, 1);
    const d = C.b58dec(value.instructions[0].data, n);
    assert.equal(d[0], 4);
    if (n === 77) assert.equal(d.readBigUInt64LE(69), BigInt(expiry));
    else assert.equal(M.decodeIx(d, []).expectedExpiry, undefined);
  }
});

test('the first accepted proof waits for every prior resolution, including refusals and lapses', async t => {
  const f = fixture(t);
  f.add(2);
  assert.equal((await f.go()).reason, 'index 0 unresolved');
  const first = f.add(1);
  assert.equal((await f.go()).reason, 'index 0 unresolved');
  f.add(0, 'refused', { reason: 'not-invited' });
  const sent = await f.go();
  assert.equal(sent.index, 1);
  assert.equal(sent.verdict_hash, first.verdict_hash);
  assert.equal(f.submitted.length, 1);
  for (const [result, reason] of [['rejected', 'proof failed'], ['lapsed', 'no archive'], ['refused', 'no-verdict'],
    ['refused', 'over-budget'], ['refused', 'bad-payee']]) {
    const g = fixture(t);
    g.add(1); g.add(0, result, { reason });
    assert.equal((await g.go()).index, 1);
    assert.equal(g.submitted.length, 1);
  }
});

test('an early lapse or refusal cannot unlock a later payment', async t => {
  for (const [result, reason, offset] of [['lapsed', '', 7200], ['refused', 'not-invited', 86399], ['refused', 'unknown', 99999]]) {
    const f = fixture(t);
    f.add(1); f.add(0, result, { reason });
    f.controls.now = T - 90000 + offset;
    await assert.rejects(f.go(), /window|refusal/);
    assert.equal(f.submitted.length, 0);
  }
});

test('wrong owner, paused signer, bad canonical derivation, conflicting account data and invalid payees stop payment', async t => {
  for (const mutate of [
    f => { f.controls.accounts[0].executable = false; }, f => { f.controls.accounts[0].owner = pk(99); },
    f => { f.controls.accounts[1].owner = pk(99); }, f => { f.controls.accounts[2].owner = pk(99); },
    f => { f.txs.delete(post); },f=>{f.txs.get(post).meta.err='failed';},f=>{f.txs.get(post).slot=195;},
    f => { f.txs.get(post).transaction.message.instructions[2].data = '1'; },
    f => { f.txs.get(post).transaction.message.header.numRequiredSignatures=0; },
    f => { f.data[199] ^= 1; }, f => { f.data[f.data.length-1] = 1; }, f => set(f.data,13,pk(99)),
    f => { f.b[208] ^= 1; },f => set(f.c,104,pk(99)),
    f => { f.c[7] = 50; }, f => { f.b[7] = 49; }, f => { f.c[137] ^= 1; }, f => { f.c[264] ^= 1; },
    f => time(f.c, 144, 172799), f => set(f.c, 40, pk(99)),
    f => { set(f.c, 160, pk(99)); time(f.c, 192, T); },
    f => { f.b[8] = M.AWARDED; }, f => { f.b[9] = M.LEAN; }, f => { f.b[12] = 0; },
    f => set(f.b, 16, pk(99)), f => set(f.b, 80, pk(99)), f => set(f.b, 112, pk(99)),
    f => set(f.b, 144, sponsor), f => set(f.b, 144, pk(11)), f => time(f.b, 176, 2),
    f => time(f.b, 200, 1), f => { f.b[272] ^= 1; }, f => { f.b[336] = 1; },
    f => { f.controls.accounts[2].lamports = Number.MAX_SAFE_INTEGER + 1; },
  ]) {
    const f = fixture(t); f.add(); mutate(f);
    await assert.rejects(f.go());
    assert.equal(f.submitted.length, 0);
  }
  for (const bad of [config, sponsor, feeVault, market, bounty, M.SYSTEM, 'checker']) {
    const f = fixture(t); f.add(0, 'accepted', { payee: bad === 'checker' ? f.pub : bad });
    await assert.rejects(f.go());
    assert.equal(f.submitted.length, 0);
  }
  const f = fixture(t), accepted = f.add();
  const b = M.decodeBounty(f.b, pk(99));
  assert.throws(() => I.bundle(f.ctx.pins, f.pub, b, accepted), /ineligible/);
  time(f.c, 192, T); set(f.c, 40, pk(99)); set(f.c, 160, f.pub);
  assert.equal((await f.go()).status, 'sent');
});

test('only the current funded round is eligible, respecting the final second of the grace interval', async t => {
  const f = fixture(t);
  f.add();
  time(f.b, 200, 172800);
  assert.equal((await f.go()).status, 'delayed');
  time(f.b, 200, 0);
  f.b[8] = M.PAID;
  assert.equal((await f.go()).status, 'closed');
  f.b[8] = M.OPEN;
  time(f.b, 184, expiry + 1);
  assert.equal((await f.go()).status, 'superseded');
  time(f.b, 184, expiry);
  f.controls.now = expiry + grace;
  assert.equal((await f.go()).status, 'expired');
  f.controls.now = expiry + grace - 1;
  time(f.b, 456, 0);
  f.controls.accounts[2].lamports = 4120320;
  assert.equal((await f.go()).status, 'unfunded');
  f.controls.accounts[2].lamports += reward;
  f.ctx.send = false;
  assert.equal((await f.go()).status, 'due');
  assert.equal(f.submitted.length, 0);
  f.ctx.send = true;
  assert.equal((await f.go()).status, 'sent');
});

test('adversarial, corrupt, foreign and unpublished records cannot authorize a payout', async t => {
  for (const mutate of [
    (f, s) => { s.record.payee = pk(77); }, (f, s) => { s.signature = s.signature.slice(1); },
    (f, s) => { s.checker = pk(23); }, (f, s) => { s.binding.value.expiry++; },
    (f, s) => { s.verdict_hash = hash(4); }, (f, s) => { f.seen.delete(s.verdict_hash); },
    (f, s) => { f.seen.get(s.verdict_hash).record += ' '; }, (f, s) => { f.seen.get(s.verdict_hash).signature = ''; },
    (f, s) => { f.txs.get(s.binding.value.signature).blockTime = null; },
    (f, s) => { f.txs.get(s.binding.value.signature).transaction.message.accountKeys[2] = pk(77); },
    (f, s) => { f.txs.get(s.binding.value.signature).transaction.message.header.numRequiredSignatures = 0; },
    (f, s) => { f.txs.get(s.binding.value.signature).transaction.message.instructions[0].data = C.b58enc(M.submit({
      market,bounty,prover:pk(21),payee:s.record.payee,commitment:s.record.commitment,expectedIndex:0,expectedExpiry:expiry-1
    }).data); },
    (f, s) => { f.txs.delete(s.binding.value.signature); }, f => f.add(0, 'refused', { reason: 'bad-payee' }),
  ]) {
    const f = fixture(t), signed = f.add(); mutate(f, signed);
    await assert.rejects(f.go());
    assert.equal(f.submitted.length, 0);
  }
  for (const fields of [{ tools: { leanchecker: 'accept', nanoda: 'reject', compare: 'accept' } }, { commitment: hash(44) },
    { build_hash: hash(99) }, { env_hash: hash(99) }, { statement_hash: hash(99) }, { export_sha256: '' }]) {
    const f = fixture(t); f.add(0, 'accepted', fields);
    await assert.rejects(f.go());
    assert.equal(f.submitted.length, 0);
  }
  for (const fields of [{ cluster: 'devnet' }, { market: pk(99) }, { config: pk(99) }]) {
    const f = fixture(t); f.add(0, 'accepted', fields);
    assert.equal(await f.go(), null);
    assert.equal(f.submitted.length, 0);
  }
});

test('failed simulation never sends a standalone Award or spends a top-up', async t => {
  const f = fixture(t); f.add(); f.controls.badSim = true;
  await assert.rejects(f.go(), /simulation/);
  assert.equal(f.submitted.length, 0);
  const q = I.payoutQueue(f.ctx, () => {});
  f.controls.badSim = false;
  await q.run();
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0].instructions.length, 2);
});

test('a lost response across restart leaves one live signature, then a finalized success is terminal', async t => {
  const f = fixture(t);
  const { binding, ...signed } = f.candidate();
  const item = { id: 'abcdef0123456789', signed, binding };
  const post = f.api.postResult;
  f.api.postResult = async (...a) => { await post(...a); throw Error('lost acknowledgement'); };
  await assert.rejects(I.publishResult(f.ctx, item), /lost acknowledgement/);
  assert.equal(f.ctx.records().length, 0);
  f.api.postResult = async () => assert.fail('a published verdict must not be submitted again');
  const recovered = await I.publishResult(f.ctx);
  assert.equal(recovered.verdict_hash, signed.verdict_hash);
  assert.equal(f.ctx.records().length, 1);
  assert.equal(await I.publishResult(f.ctx), undefined);
  const reports = [];
  const restart = () => I.payoutQueue({ ...f.ctx }, (_, x) => reports.push(x.status));
  f.controls.lost = true;
  await restart().run();
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(reports, ['pending recheck']);
  f.controls.lost = false;
  f.controls.height = 650;
  await restart().run();
  assert.equal(reports.at(-1), 'unconfirmed');
  f.controls.height = 651;
  f.controls.status = { err: null, confirmationStatus: 'confirmed', slot: 205 };
  await restart().run();
  assert.equal(reports.at(-1), 'unconfirmed');
  f.controls.status.confirmationStatus = 'finalized';
  await restart().run();
  assert.equal(reports.at(-1), 'paid');
  f.controls.status = null;
  f.controls.height = 9000;
  await restart().run();
  assert.equal(reports.at(-1), 'paid');
  assert.equal(f.submitted.length, 1);
});

test('a failed POST is staged and retried without another upload and a stale previous head is repaired', async t => {
  const f = fixture(t), { binding, ...signed } = f.candidate();
  const item = { id: 'abcdef0123456789', signed, binding };
  const post = f.api.postResult;
  f.api.postResult = async () => { throw Object.assign(Error('stale'), { status: 409 }); };
  await assert.rejects(I.publishResult(f.ctx, item), /stale/);
  f.api.postResult = post;
  const ack = await I.publishResult(f.ctx);
  assert.equal(ack.record.prev, hash(44));
  assert.ok(C.verifySigned(ack));
  assert.notEqual(ack.verdict_hash, signed.verdict_hash);
  assert.equal(ack.binding.value.verdict, ack.verdict_hash);
  await I.payoutQueue(f.ctx, () => {}).run();
  assert.equal(f.submitted.length, 1);
});

test('a dropped transaction may be retried only after expiry or finalized failure, including concurrent checks', async t => {
  const f = fixture(t);
  f.add();
  const [a, b] = await Promise.all([f.go(), f.go()]);
  assert.deepEqual([a.status, b.status], ['sent', 'busy']);
  f.controls.height = 650;
  assert.equal((await f.go()).status, 'unconfirmed');
  f.controls.height = 651;
  assert.equal((await f.go()).status, 'sent');
  assert.equal(f.submitted.length, 2);
  assert.notEqual(f.submitted[0].blockhash, f.submitted[1].blockhash);
  f.controls.status = { confirmationStatus: 'finalized', slot: 202, err: { InstructionError: [1, 'failed'] } };
  assert.equal((await f.go()).status, 'sent');
  assert.equal(f.submitted.length, 3);
});

test('a corrupted saved attempt cannot be used to bypass duplicate protection', async t => {
  const f = fixture(t); f.add(); await f.go();
  const dir = join(f.state, 'instant'), file = join(dir, readdirSync(dir)[0]);
  const old = JSON.parse(readFileSync(file, 'utf8'));
  old.value.expires = 1;
  writeFileSync(file, JSON.stringify(old));
  await assert.rejects(f.go(), /corrupt/);
  for (const bad of ['null', '[]', 'false', '{']) {
    writeFileSync(file, bad);
    await assert.rejects(f.go());
  }
  assert.equal(f.submitted.length, 1);
});

test('multi-bounty Submit logs pair before filtering and never cross the latest Post', async t => {
  const f = fixture(t), signed = f.add();
  const tx = f.txs.get(signed.binding.value.signature), m = tx.transaction.message;
  m.accountKeys.push(pk(99));
  m.instructions.unshift({ ...m.instructions[0], accounts: [0, 4, 2] });
  tx.meta.logMessages.unshift(...tx.meta.logMessages);
  assert.equal(boundSubmits(tx,market).find(s=>s.bounty===bounty && s.index===0).payee, signed.record.payee);
  assert.equal(boundSubmits(tx,market).length, 2);
  const row = { signature: C.b58enc(Buffer.alloc(64, 92)), slot: 198, err: null };
  f.rows.unshift(row);
  f.txs.set(row.signature, { slot: row.slot, transaction: { signatures: [row.signature],
    message: { ...m, instructions: [{ programIdIndex: 3, accounts: [0, 1, 2], data: C.b58enc(Buffer.from([2])) }] } },
    meta: { err: null, logMessages: [] } });
  await assert.rejects(I.checkChain(f.ctx, bounty, 0), /current vault/);
  await assert.rejects(f.go(),/current vault/);
  assert.equal(f.submitted.length, 0);
});

test('explicit index and expiry resolve direct and nested submissions even without logs',async t => {
  for (const nested of [false,true]) {
    const f = fixture(t), s = f.add(), tx = f.txs.get(s.binding.value.signature), m=tx.transaction.message;
    tx.meta.logMessages=null;
    if (nested) {
      const ix=m.instructions[0];
      m.accountKeys.push(pk(99),pk(33));
      ix.accounts[0]=5;
      tx.meta.innerInstructions=[{index:0,instructions:[ix]}];
      m.instructions=[{programIdIndex:4,accounts:[0,1,2,3,5], data:''}];
    }
    const chain=await I.checkChain(f.ctx,bounty,0);
    assert.equal(chain.submit.prover,nested?pk(33):pk(21));
    assert.equal(chain.submit.payee,s.record.payee);
    const [event]=eventsOf(tx,tx.transaction.signatures[0],{market,treasury:''});
    assert.equal(event.index,0);assert.equal(event.expectedExpiry,expiry);
    assert.equal((await f.go()).status,'sent');
  }
});

test('public workers accept only the first challenge and already committed, timely solutions', async t => {
  const f=fixture(t), r=f.add().record, receipt=key();
  const pub=C.b58enc(receipt.pub);
  f.service.receipt_key=pub; f.service.checker=f.pub;
  const ctx={...f.ctx,pins:{...f.ctx.pins,receipt:pub}};
  const job={type:'check',statement_file:FIRST.archiveSha256,statement_hash:FIRST.statementHash,env_hash:hash(7),
    index:0,bounty,archive_sha256:r.archive_sha256,
    upload_receipt:C.signReceipt({bounty,index:0,archive_sha256:r.archive_sha256,uploaded:T-89980},receipt)};
  const pre={type:'preflight',env:FIRST.environment,env_hash:hash(7),
    statement_file:FIRST.archiveSha256,statement_hash:FIRST.statementHash};
  I.checkJob(pre,ctx.pins);
  assert.throws(()=>I.checkJob({...pre,env:'changed'},ctx.pins));
  await I.authorizeBuild(ctx,job);
  for(const patch of [{type:'other'},{bounty:sponsor},{index:-1},{index:1},{env_hash:hash(8)},
    {statement_file:hash(99)},{statement_hash:hash(99)},{archive_sha256:hash(77)},{lapsed:true},
    {upload_receipt:null},{upload_receipt:C.signReceipt({bounty,index:0,archive_sha256:r.archive_sha256,uploaded:T},receipt)}])
    await assert.rejects(I.authorizeBuild(ctx,{...job,...patch}));
  assert.equal(f.submitted.length,0);
});

test('upload receipts must be genuine, current and timely, with the exact reveal deadline inclusive', () => {
  const backend = key(), pub = C.b58enc(backend.pub);
  const rec = { bounty, index: 1, archive_sha256: hash(17) };
  const receipt = (uploaded, changes = {}) => C.signReceipt({ ...rec, uploaded, ...changes }, backend);
  const judge = signed => I.receiptVerdict(signed, pub, rec, T, 7200, true);
  assert.equal(judge(receipt(T)), 'ok');
  assert.equal(judge(receipt(T + 7200)), 'ok');
  assert.equal(judge(receipt(T + 7201)), 'late');
  assert.equal(judge(receipt(T - 1)), 'invalid');
  for (const altered of [null, {}, receipt(T, { index: 2 }), receipt(T, { archive_sha256: hash(18) }),
    receipt(T, { bounty: pk(99) }), receipt(null), receipt('0'), { ...receipt(T), signer: pk(88) },
    { ...receipt(T), signature: 'bad' }]) assert.equal(judge(altered), 'invalid');
  assert.equal(I.receiptVerdict(receipt(T), undefined, rec, T, 7200, true), 'invalid');
  assert.equal(I.receiptVerdict(receipt(T + 600), undefined, rec, T, 600, false), 'ok');
  assert.equal(I.receiptVerdict(receipt(T + 601), pub, rec, T, 600, false), 'late');
});

test('no unrelated metadata or transport failure can launch an unauthorized payment', async t => {
  const f = fixture(t); f.add();
  f.controls.service.reveal_window = 600;
  const reports = [], q = I.payoutQueue(f.ctx, (_, result) => reports.push(result.status));
  await q.run(); await q.run();
  assert.deepEqual(reports, ['pending recheck']);
  assert.equal(f.submitted.length, 0);
  f.controls.service.reveal_window = 7200;
  await q.run();
  assert.equal(f.submitted.length, 1);
  f.controls.status = { confirmationStatus: 'finalized', err: {}, slot: null };
  await assert.rejects(f.go(), /malformed/);
  assert.equal(f.submitted.length, 1);
});

// Exercise the real one-pass CLI, including S1, signed publication and the
// restart loop. Isolate only external dependencies by overriding imports of
// common.mjs by this one URL. The production signer has no test bypasses.
test('signer service posts a valid attestation, pays immediately and resumes on an empty queue', async t => {
  const f = fixture(t), receipt = key(), pub = C.b58enc(receipt.pub);
  const { state, api, ctx } = f;
  f.service.receipt_key = pub;
  const archive = tar([{ path: 'Solution.lean', data: '-- synthetic archive' }]);
  const files = new Map();
  const store = bytes => { const digest = C.hex(C.sha256(bytes)); files.set(digest, bytes); return digest; };
  const archiveHash = store(archive), candidate = f.candidate(), payee = candidate.record.payee;
  const tx = f.txs.get(candidate.binding.value.signature);
  const commitment = C.commitment(bounty, payee, archiveHash);
  tx.transaction.message.instructions[0].data = C.b58enc(M.submit({ market, bounty, prover: pk(21), payee, commitment,expectedIndex:0,expectedExpiry:expiry }).data);
  const job = {
    id: 'babbccddeeff0011', type: 'check', bounty, index: 0, statement_file:FIRST.archiveSha256, statement_hash: FIRST.statementHash, env_hash: hash(7),
    archive_sha256: archiveHash, exit_code: 0, export_sha256: store(Buffer.from('synthetic export')),
    log_sha256: store(Buffer.from('synthetic log')),
    upload_receipt: C.signReceipt({ bounty, index: 0, archive_sha256: archiveHash, uploaded: tx.blockTime + 30 }, receipt),
  };
  const jobs = [job];
  api.jobs = async () => jobs.splice(0);
  api.file = async h => { assert.ok(files.has(h)); return files.get(h); };
  mkdirSync(join(state, 'xs'));
  files.set(FIRST.archiveSha256,readFileSync(new URL('../../market-challenges/RequireSolvent.tar.gz',import.meta.url)));
  writeFileSync(join(state, 'xs', FIRST.statementHash + '.ndjson'), 'synthetic statement');
  writeFileSync(join(state, 'envs.json'), JSON.stringify([{ name: 'synthetic', digest: hash(7) }]));
  const suite = Symbol.for('instant.offline');
  const realArgv = process.argv, realEnv = process.env;
  const common = new URL('../common.mjs', import.meta.url).href;
  const signer = new URL('../sign.mjs', import.meta.url).href;
  const kernels = new URL('../kernels.mjs', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(signer + '?offline-public') && specifier === 'node:child_process')
        return { url:'offline:build', format:'module', shortCircuit:true };
      if (context.parentURL?.startsWith(signer + '?offline-public') && specifier === './directory.mjs')
        return { url:'offline:directory', format:'module', shortCircuit:true };
      if (context.parentURL?.startsWith(signer + '?offline') && specifier === './offhost.mjs')
        return { url: 'offline:profile', format: 'module', shortCircuit: true };
      if ((context.parentURL?.startsWith(signer + '?offline') || context.parentURL === kernels) && specifier === './common.mjs')
        return { url: context.parentURL?.startsWith(signer + '?offline-public') ? 'offline:common-public' : 'offline:common',
          format: 'module', shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === 'offline:build') return { format:'module', shortCircuit:true, source:
        'export const spawnSync = (...args) => globalThis[Symbol.for("instant.offline")].mockBuild(...args);' };
      if (url === 'offline:directory') return { format:'module', shortCircuit:true, source:
        'export * from ' + JSON.stringify(new URL('../directory.mjs',import.meta.url).href) +
        '; export const lintPackage = () => []; export const roomForPreflight = () => true;' };
      if (url === 'offline:profile') return { format: 'module', shortCircuit: true, source:
        'export const rejectHandoffHost = () => {}, localProfile = (role, e) => e.LPM_PROFILE ? { role } : null; ' +
        'export const connect = async () => globalThis[Symbol.for("instant.offline")].api;' };
      if (!['offline:common','offline:common-public'].includes(url)) return next(url, context);
      return { format: 'module', shortCircuit: true, source: [
        'export * from ' + JSON.stringify(common) + ';',
        'const fixture = globalThis[Symbol.for("instant.offline")];',
        'export const HERE = fixture.state, loadKey = () => fixture.key;',
        'export const api = () => fixture.api, rpc = (_, method, args) => fixture.rpc(method, args);',
        'export const sandbox = (...args) => globalThis[Symbol.for("instant.offline")].mockSandbox?.(...args) ?? ' +
        '({ rc: 0, out: "Lean default kernel accepts the solution\\nChecked 3 declarations with no errors\\ncompare: accept" });',
      ].join('\n') };
    },
  });
  try {
    globalThis[suite] = ctx;
    process.argv = [realArgv[0], 'offline', 'serve'];
    process.env = { PATH: '/usr/bin:/bin', HOME: state, LPM_CLUSTER: 'mainnet-beta', LPM_MARKET: market, LPM_CONFIG: config,
      ...env, LPM_PROFILE: 'offhost-mainnet', LPM_BACKEND_KEY: pub, LPM_ENV: 'synthetic', LPM_STATE: state, LPM_ALLOW: 'open',
      LPM_ONCE: '1', LPM_SEND: '1', LPM_RPC: 'offline', LPM_API: 'offline', LPM_TOKEN: 'offline',
      LPM_KEY: join(state, 'does-not-exist'), LEAN_NUM_THREADS: '4' };
    await import(signer + '?offline1');
    assert.equal(f.submitted.length, 1);
    assert.equal(f.simulations.length, 2);
    const [signed] = f.ctx.records();
    assert.equal(signed.record.result, 'accepted');
    assert.ok(C.verifySigned(signed));
    assert.equal(signed.record.archive_sha256, archiveHash);
    assert.equal(signed.binding.value.signature, tx.transaction.signatures[0]);
    assert.equal(f.seen.size, 1);
    assert.equal(jobs.length, 0);
    f.controls.height += 151; // dropped with no status, now safe to send a fresh blockhash
    await import(signer + '?offline2');
    assert.equal(f.submitted.length, 2);
    f.controls.status = { confirmationStatus: 'finalized', slot: 250, err: null };
    await import(signer + '?offline3');
    f.controls.status = null;
    f.controls.height += 151;
    await import(signer + '?offline4');
    assert.equal(f.submitted.length, 2);
    assert.equal(f.seen.size, 1);

    // Drive the same signer loop for a second statement, replacing the
    // external build, lexer, kernel and network boundaries with fixtures.
    const dir = directoryCase(t);
    const job2 = {...dir.job,id:'0000000000001112',archive_sha256:archiveHash,exit_code:0,
      export_sha256:job.export_sha256,log_sha256:job.log_sha256};
    const tx2=dir.txs.get(dir.entries[0].binding.value.signature);
    dir.entries.length=0;
    dir.seen.clear();
    const commit2=C.commitment(job2.bounty,payee,archiveHash);
    tx2.transaction.message.instructions[0].data=C.b58enc(M.submit({market,prover:pk(21),bounty:job2.bounty,
      payee,commitment:commit2,expectedIndex:0,expectedExpiry:expiry}).data);
    job2.upload_receipt=C.signReceipt({bounty:job2.bounty,index:0,archive_sha256:archiveHash,uploaded:tx2.blockTime+1},receipt);
    dir.service.receipt_key=pub;
    const queue=[{...dir.pre,id:'0000000000001111'}];
    dir.api.jobs=async()=>queue.splice(0);
    dir.api.file=api.file;
    store(dir.bytes);
    writeFileSync(join(dir.state,'envs.json'),JSON.stringify([{name:FIRST.environment,digest:hash(7)}]));
    const program=dir.pre.directory.program_id;
    const fake={...dir.ctx,
      rpc:(m,p)=>m==='getMultipleAccounts' && p[0][0]===program ?
        {context:{slot:200},value:[{owner:'BPFLoader2111111111111111111111111111111111',
          executable:true,space:8,data:[Buffer.alloc(8).toString('base64'),'base64']},null]} : dir.ctx.rpc(m,p),
      mockBuild:(exe,args)=>{
        if (exe==='git') return {stdout:'offline'};
        assert.equal(exe,'bash');assert.equal(args[1],'statement');
        writeFileSync(join(args[3],'build.log'),'probe trivial: not proved\\nprobe refuted: not proved');
        writeFileSync(join(args[3],'xs.ndjson'),'synthetic directory statement');
        return {status:0};
      },
    };
    const priorEnv=process.env;
    globalThis[suite]=fake;
    process.env={...priorEnv,LPM_ENV:FIRST.environment,LPM_PUBLIC_BOUNTIES:'1',LPM_STATE:dir.state};
    await import(signer+'?offline-public-preflight');
    assert.equal(dir.ctx.records()[0]?.record.result,'ok');
    assert.equal(dir.submitted.length,0);
    const proof = proofJob(dir.pre,archiveHash,dir.ctx.records()[0].verdict_hash,key());
    const free = {...proof,exit_code:0,export_sha256:job.export_sha256,log_sha256:job.log_sha256};
    queue.push(free);
    await import(signer+'?offline-public-disabled');
    assert.equal(dir.ctx.records().length,1);
    dir.service.directory.free_version = 1;
    const commands = [];
    fake.mockSandbox = (args,{input}) => {
      commands.push(args[0]);
      assert.equal(readFileSync(join(input.e,'xs.ndjson'),'utf8'),'synthetic directory statement');
      assert.equal(readFileSync(join(input.e,'solution.ndjson'),'utf8'),'synthetic export');
      if (args[0] === 'lean') assert.deepEqual(args.slice(-2),['/in/e/xs.ndjson','/in/e/solution.ndjson']);
    };
    queue.push(free);
    await import(signer+'?offline-public-proof');
    const published = dir.ctx.records()[1];
    assert.deepEqual(commands,['leanchecker','nanoda_bin','lean','con-ron']);
    assert.ok(C.verifySigned(published));
    assert.deepEqual(Object.keys(published.record),C.PROOF_KEYS);
    assert.equal(published.record.kind,'proof');
    assert.equal(published.record.result,'accepted');
    assert.equal(published.record.prover,free.proof.prover);
    assert.equal(published.record.preflight_hash,free.proof.preflight_hash);
    assert.equal(published.record.archive_sha256,free.archive_sha256);
    assert.equal(published.binding,undefined);
    assert.equal(I.workFor(published,dir.ctx),null);
    const wrong = store(tar([{path:'Solution.lean',data:'synthetic wrong target'}]));
    const bad = proofJob(dir.pre,wrong,free.proof.preflight_hash,key());
    fake.mockSandbox = ([cmd]) => cmd === 'lean' ? {rc:1,out:'untrusted diagnostic'} : undefined;
    queue.push({...free,...bad,id:'ffeeddccbbaa0012'});
    await import(signer+'?offline-public-rejection');
    const rejected = dir.ctx.records()[2];
    assert.ok(C.verifySigned(rejected));
    assert.equal(rejected.record.kind,'proof');
    assert.equal(rejected.record.result,'rejected');
    assert.equal(rejected.record.tools.compare,'reject');
    assert.equal(rejected.record.reason,'statement comparison failed');
    assert.equal(rejected.binding,undefined);
    assert.equal(dir.simulations.length,0);
    assert.equal(dir.submitted.length,0);
    assert(!existsSync(join(dir.state,'instant')));
    delete fake.mockSandbox;
    queue.push(job2);
    await import(signer+'?offline-public-check');
    assert.equal(dir.ctx.records()[3]?.record.result,'accepted');
    assert.equal(dir.ctx.records()[3].binding.value.directory.post_signature,dir.posting);
    assert.equal(dir.submitted.length,1);
    process.env=priorEnv;
    globalThis[suite]=ctx;

    // Without the separate pins the legacy checker still publishes its
    // original record shape. Fixture mode never permits a send, even when
    // the environment's send flag is on.
    delete process.env.LPM_PROFILE;
    delete process.env.LPM_INSTANT_MARKET;
    delete process.env.LPM_INSTANT_CONFIG;
    for (const cluster of ['devnet', 'mainnet-beta']) {
      const legacy = join(state, cluster);
      mkdirSync(join(legacy, 'xs'), { recursive: true });
      writeFileSync(join(legacy, 'xs', FIRST.statementHash + '.ndjson'), 'synthetic statement');
      process.env.LPM_STATE = legacy;
      process.env.LPM_CLUSTER = cluster;
      process.env.LPM_CHAIN_FIXTURE = join(legacy, 'fixture.json');
      const account = Buffer.from(f.b);
      time(account, 200, cluster === 'devnet' ? 30 : 172800);
      writeFileSync(process.env.LPM_CHAIN_FIXTURE, JSON.stringify({
        now: T, accounts: { [bounty]: { owner: market, data: account.toString('base64') } },
        submits: { [bounty + ':0']: { commitment, payee, prover: pk(21), blockTime: tx.blockTime } },
      }));
      jobs.push(job);
      await import(signer + '?offline-' + cluster);
      const old = JSON.parse(readFileSync(join(legacy, 'records.jsonl'), 'utf8'));
      assert.ok(C.verifySigned(old));
      assert.equal(old.record.cluster, cluster);
      assert.equal(old.record.result, 'accepted');
      assert.equal(old.binding, undefined);
      assert.equal(f.submitted.length, 2);
    }
  } finally {
    hooks.deregister();
    process.argv = realArgv;
    process.env = realEnv;
    delete globalThis[suite];
  }
});

// All bytes below are synthetic. No Lean elaboration, service or network.
const digest = x => C.hex(C.sha256(x));
const directoryPolicy = () => I.instantPolicy(deployment,{...env,LPM_PUBLIC_BOUNTIES:'1',LPM_PROFILE:'offhost-mainnet'},hash(7));
const voucher = (wallet,statement,cluster='mainnet-beta') => ({wallet:C.b58enc(wallet.pub),
  signature:C.b58enc(wallet.sign(C.uploadMessage(cluster,statement)))});
function directoryCase(t, { program = pk(73), so, stake = D.MINIMUM, index = 0 } = {}) {
  const wallet=key(), receipt=key();
  const bytes=tar([
    {path:'bounty.json',data:JSON.stringify({version:1,cluster:'mainnet-beta',program,env:FIRST.environment})},
    {path:'Bounty.lean',data:'-- synthetic package bytes'},
    {path:'README.md',data:'Synthetic Directory fixture'},
    ...(so ? [{path:'program.so',data:so}] : []),
  ]);
  const statementHash=C.manifestHash(C.packageFiles(bytes));
  const posting=C.b58enc(Buffer.alloc(64,91));
  const directory={version:1,program_id:program,build_hash:so ? digest(so) : null,
    package_sha256:digest(bytes),post_signature:posting,stake:String(stake)};
  const subject={...identity,programId:program,buildHash:directory.build_hash,statementHash};
  const f=fixture(t,{identity:subject,sponsor:C.b58enc(wallet.pub),post:posting,stake,directory});
  f.ctx.pins={...directoryPolicy(),receipt:C.b58enc(receipt.pub)};
  f.service.receipt_key=f.ctx.pins.receipt;
  f.service.directory={version:1,minimum_sol:String(D.MINIMUM)};
  f.rows.push({signature:posting,slot:32,err:null});
  const {record:r}=f.add(index);
  const shared={statement_auth:[voucher(wallet,statementHash)],statement_file:digest(bytes),statement_hash:statementHash,env_hash:hash(7)};
  const job={...shared,directory,type:'check',bounty:r.bounty,index,archive_sha256:r.archive_sha256,
    upload_receipt:C.signReceipt({bounty:r.bounty,index,archive_sha256:r.archive_sha256,uploaded:T-89980},receipt)};
  const pre={...shared,type:'preflight',env:FIRST.environment,directory:{...directory,post_signature:null,stake:null}};
  return {...f,bytes,wallet,pre,job,posting};
}

function proofJob(pre, archive, preflight, prover) {
  const {env,...shared} = pre;
  const message = Buffer.from(`Lean Proofs (mainnet-beta)\nPublish this proof for free. No transaction or reward.\n` +
    `program: ${pre.directory.program_id}\nstatement: ${pre.statement_hash}\narchive: ${archive}\n`);
  assert.deepEqual(C.proofMessage(pre.directory.program_id,pre.statement_hash,archive),message);
  return {...shared,id:'ffeeddccbbaa0011',type:'proof',archive_sha256:archive,proof:{
    version:1,prover:C.b58enc(prover.pub),signature:C.b58enc(prover.sign(message)),preflight_hash:preflight}};
}

function proofCase(t, so = null) {
  const f = directoryCase(t,{so}), {ctx,api,pre,service,entries,seen} = f;
  service.directory.free_version = 1;
  entries.length = 0;
  seen.clear();
  const xs = Buffer.from('synthetic statement export'), prover = key();
  const arc = tar([{path:'Solution.lean',data:'synthetic solution bytes'}]);
  const files = new Map([[digest(arc),arc],[digest(f.bytes),f.bytes]]);
  api.file = async h => files.get(h);
  const program = pre.directory.program_id;
  const target = so ?? Buffer.alloc(8);
  const account = {owner:'BPFLoader2111111111111111111111111111111111',
    executable:true,space:target.length,data:[target.toString('base64'),'base64']};
  const read = ctx.rpc;
  ctx.rpc = async (method,args) => {
    assert.ok(['getGenesisHash','getMultipleAccounts','getBlockTime'].includes(method));
    if (method === 'getMultipleAccounts' && args[0][0] === program)
      return {context:{slot:201},value:[account,null]};
    return read(method,args);
  };
  const preflight = (patch = {}, signer = ctx.key) => {
    const record = {v:1,kind:'preflight',cluster:'mainnet-beta',statement_hash:pre.statement_hash,
      env_hash:pre.env_hash,build_hash:pre.directory.build_hash ?? '',program,x_s_sha256:digest(xs),
      kernel_print:'',flags:so ? [] : ['MODEL_LEVEL'],sanity:{},tools:{lint:'accept',build:'ok',
        leanchecker:'accept',nanoda:'accept',compare:'accept'},chain_match:so ? 'match' : 'none',
      result:'ok',reason:'',started:T-2,finished:T-1,checker_commit:'offline',prev:hash(0),...patch};
    const s = C.signRecord(record,signer);
    seen.set(s.verdict_hash,{hash:s.verdict_hash,signed:true,record:JSON.stringify(record),signature:s.signature});
    return s;
  };
  const approval = preflight();
  entries.push(approval);
  const job = proofJob(pre,digest(arc),approval.verdict_hash,prover);
  const previous = process.env.LPM_ALLOW;
  process.env.LPM_ALLOW = 'open';
  t.after(() => { if (previous == null) delete process.env.LPM_ALLOW; else process.env.LPM_ALLOW = previous; });
  return {...f,paid:f.job,job,account,preflight,approval,prover,files,xs,arc};
}

test('free consent covers the exact program, statement and archive and cannot cross-authorize payment',async t=>{
  const {ctx,pre,job,paid,service,prover} = proofCase(t), {pins} = ctx;
  const fields = [job.proof.prover,job.proof.signature,job.directory.program_id,job.statement_hash,job.archive_sha256];
  assert.equal(C.proofConsent(...fields),true);
  const identity = Buffer.alloc(32);
  identity[0] = 1;
  for (const [index,value] of [[0,pk(0)],[0,C.b58enc(identity)],[0,pk(255)],[0,'invalid'],[1,undefined],
    [1,C.b58enc(Buffer.concat([identity,Buffer.alloc(32)]))],[1,'2'.repeat(89)],[2,pk(16)],[2,pk(0)],
    [3,hash(11)],[3,'bad'],[4,hash(21)],[4,null]]) {
    const changed = [...fields];
    changed[index] = value;
    assert.equal(C.proofConsent(...changed),false);
  }
  assert.equal(D.freeEnabled(pins,service),true);
  assert.equal(D.freeEnabled(policy(),service),false);
  assert.equal(D.freeEnabled({...pins,cluster:'devnet'},service),false);
  for (const version of [undefined,'1',0,2])
    assert.equal(D.freeEnabled(pins,{directory:{...service.directory,free_version:version}}),false);
  assert.throws(()=>D.validateProof(job,policy()));
  assert.throws(()=>D.validateProof(job,{...pins,cluster:'devnet'}));
  D.validateProof({...job,bounty:null,index:null,commitment:null,payee:null,upload_receipt:null},pins);
  assert.notEqual(job.proof.prover,job.statement_auth[0].wallet);
  assert.throws(()=>I.checkJob(job,pins));
  assert.throws(()=>I.checkJob({...pre,proof:job.proof},pins));
  assert.throws(()=>I.checkJob({...paid,proof:job.proof},pins));
  await assert.rejects(I.authorizeBuild(ctx,job));
  await assert.rejects(I.checkChain(ctx,paid.bounty,0,job));
  for (const delta of [{type:'check'},{type:'preflight'},{id:'bad'},{archive_sha256:hash(56)},
    {env_hash:hash(31)},{statement_auth:[]},{statement_auth:[voucher(prover,job.statement_hash,'devnet')]},
    {statement_hash:hash(87),statement_auth:[voucher(prover,hash(87))]},
    {directory:paid.directory},{directory:{...pre.directory,program_id:pk(47)}},
    {bounty:paid.bounty},{index:0},{commitment:hash(34)},{payee:pk(12)},{upload_receipt:paid.upload_receipt},
    {lapsed:true},{refuse:true},{binding:{}},{proof:null}])
    assert.throws(()=>D.validateProof({...job,...delta},pins));
  for (const change of [{signature:pre.statement_auth[0].signature},{prover:pre.statement_auth[0].wallet},
    {version:2},{preflight_hash:hash(0)},{payee:pk(11)}])
    assert.throws(()=>D.validateProof({...job,proof:{...job.proof,...change}},pins));
});

test('free builds require the finalized active checker, signed preflight, correct archive and current subject',async t=>{
  for (const so of [null,Buffer.from('program bytes')]) {
    const {ctx,job,service,pre,files,bytes,arc,prover,account,approval,preflight,seen,xs,c} = proofCase(t,so);
    const {api,pins,rpc} = ctx;
    const build = candidate => Proof.inputs({api,pins,rpc},candidate ?? job);
    assert.deepEqual(await build(),{pkg:bytes,arc});
    assert.deepEqual(await Proof.inputs(ctx,job),{pkg:bytes,arc});
    const pinned = (entries, data = xs) => D.pinnedExport(job,pins,entries,service.checker,data);
    pinned([approval]);
    assert.throws(()=>pinned([]));
    assert.throws(()=>pinned([preflight({prev:hash(8)})]));
    assert.throws(()=>pinned([approval],Buffer.of(1)));
    assert.throws(()=>pinned([approval,preflight({x_s_sha256:hash(99)})]));
    service.directory.free_version = 0;
    await assert.rejects(build());
    service.directory.free_version = 1;
    for (const s of [preflight({prev:hash(13)},key()),preflight({result:'refused'}),preflight({program:pk(15)}),
      preflight({tools:{}}),preflight({flags:['REFUTED']}),preflight({chain_match:'differs'}),
      preflight({env_hash:hash(22)}),preflight({build_hash:hash(33)}),preflight({x_s_sha256:''})])
      await assert.rejects(build({...job,proof:{...job.proof,preflight_hash:s.verdict_hash}}));
    const copy = seen.get(approval.verdict_hash);
    for (const delta of [{signed:false},{record:copy.record+' '},{hash:hash(8)},{signature:job.proof.signature}]) {
      seen.set(approval.verdict_hash,{...copy,...delta});
      await assert.rejects(build());
    }
    seen.set(approval.verdict_hash,copy);
    files.set(digest(arc),Buffer.of(1));
    await assert.rejects(build());
    files.set(digest(arc),arc);
    files.set(digest(bytes),Buffer.of(2));
    await assert.rejects(build());
    files.set(digest(bytes),bytes);
    const over = Buffer.alloc((2 << 20) + 1);
    files.set(digest(over),over);
    await assert.rejects(build(proofJob(pre,digest(over),approval.verdict_hash,prover)),/invalid file/);
    const invalid = tar([{path:'private-path.lean',data:'fixture'}]);
    files.set(digest(invalid),invalid);
    await assert.rejects(build(proofJob(pre,digest(invalid),approval.verdict_hash,prover)),
      {message:'proof: invalid statement or solution archive'});
    account.executable = false;
    await assert.rejects(build());
    account.executable = true;
    if (so) {
      account.data[0] = Buffer.alloc(so.length).toString('base64');
      await assert.rejects(build());
      account.data[0] = so.toString('base64');
    }
    set(c,40,pk(93));
    await assert.rejects(build());
  }
});

test('free build failures, corrupt exports, checker errors and diagnostics never produce an acceptance',async()=>{
  const log = Buffer.from('untrusted build path'), exp = Buffer.from('synthetic export');
  const api = {file:async h=>h===digest(log) ? log : exp};
  const job = {log_sha256:digest(log),export_sha256:digest(exp),exit_code:0};
  assert.deepEqual(await Proof.buildOutput(api,job),exp);
  for (const delta of [{exit_code:125},{exit_code:-1},{exit_code:null},{exit_code:'0'},
    {log_sha256:hash(34)},{export_sha256:hash(56)}])
    await assert.rejects(Proof.buildOutput(api,{...job,...delta}));
  for (const delta of [{exit_code:1},{export_sha256:null}])
    assert.equal(Proof.verdict(await Proof.buildOutput(api,{...job,...delta})).result,'rejected');
  const tools = {leanchecker:'accept',nanoda:'accept',compare:'accept',con_ron:'declined'};
  for (const name of ['leanchecker','nanoda','compare']) {
    const k = {reason:'untrusted path',tools:{...tools,[name]:'reject'}};
    assert.throws(()=>Proof.verdict({...k,result:'accept'}));
    assert.throws(()=>Proof.verdict({...k,result:'error'}));
    const verdict = Proof.verdict({...k,result:'reject'});
    assert.equal(verdict.result,'rejected');
    assert(!verdict.reason.includes('untrusted'));
  }
});

test('free publication survives a stale head and lost reply without any payment binding, simulation or queue',async t=>{
  const {ctx,api,job,work,submitted,simulations,state} = proofCase(t);
  const rec = {v:1,kind:'proof',cluster:'mainnet-beta',market,config,program:job.directory.program_id,
    prover:job.proof.prover,statement_hash:job.statement_hash,env_hash:job.env_hash,build_hash:'',
    preflight_hash:job.proof.preflight_hash,archive_sha256:job.archive_sha256,result:'accepted',reason:'',
    tools:{leanchecker:'accept',nanoda:'accept',compare:'accept',con_ron:'declined'},export_sha256:hash(22),
    log_sha256:hash(21),started:T-2,finished:T-1,checker_commit:'offline',prev:hash(0)};
  const signed = C.signRecord(rec,ctx.key), item = {id:job.id,signed};
  assert.throws(()=>C.signRecord({...rec,payee:pk(6)},ctx.key));
  assert.throws(()=>C.signRecord({...rec,kind:'check'},ctx.key));
  assert.throws(()=>I.bindSubmit(signed,ctx.key,expiry,{slot:15,signature:post,blockTime:T}));
  await assert.rejects(I.publishResult(ctx,{...item,binding:{}}));
  await assert.rejects(I.publishResult({...ctx,pins:policy()},item));
  await assert.rejects(I.publishResult({...ctx,pins:{...ctx.pins,envHash:hash(23)}},item));
  const postResult = api.postResult;
  let attempts = 0;
  api.postResult = async (...args) => {
    if (++attempts === 1) throw Object.assign(Error('stale'),{status:409});
    await postResult(...args);
    throw Error('lost');
  };
  await assert.rejects(I.publishResult(ctx,item),/stale/);
  await assert.rejects(I.publishResult(ctx),/lost/);
  assert.equal(ctx.records().length,1);
  const recovered = await I.publishResult(ctx);
  assert.deepEqual(recovered.record,{...rec,prev:await api.last()});
  assert.equal(recovered.binding,undefined);
  assert.equal(attempts,2);
  assert.equal(ctx.records().length,2);
  assert.equal(await I.publishResult(ctx),undefined);
  assert(C.verifySigned(recovered));
  assert.equal(I.firstProof(ctx.records(),ctx.pins,ctx.key,work.bounty,work.expiry),null);
  assert.equal(I.workFor(recovered,ctx),null);
  const queue = I.payoutQueue(ctx,()=>assert.fail('unexpected payment'));
  queue.include(recovered);
  await queue.run();
  assert.equal(submitted.length + simulations.length,0);
  assert(!existsSync(join(state,'instant')));
});

test('Directory requires explicit opt-in and a wallet voucher over the exact mainnet manifest',t=>{
  const f=directoryCase(t), {job,pre,bytes}=f, {pins}=f.ctx;
  assert.throws(()=>I.instantPolicy(deployment,{...env,LPM_PUBLIC_BOUNTIES:'1'},hash(7)));
  assert.throws(()=>I.instantPolicy(deployment,{...env,LPM_PUBLIC_BOUNTIES:'yes'},hash(7)));
  assert.equal(D.enabled(policy(),f.service),false);
  assert.equal(D.enabled(pins,f.service),true);
  assert.throws(()=>I.checkJob(pre,policy()));
  assert.throws(()=>I.checkJob(job,policy()));
  assert.equal(I.checkJob(pre,pins).address,job.bounty);
  assert.equal(D.validatePackage(pre,pins,bytes).meta.program,job.directory.program_id);
  const statement=f.job.statement_hash;
  for (const delta of [
    {statement_file:hash(33)},{env_hash:hash(14)},{statement_hash:FIRST.statementHash},
    {statement_auth:[]},{statement_auth:[voucher(f.wallet,statement,'devnet')]},
    {statement_auth:[voucher(f.wallet,hash(14))]},{env:'wrong'},{archive_sha256:hash(17)},
    {directory:{...pre.directory,program_id:M.SYSTEM}},
    {directory:{...pre.directory,version:2}},{directory:job.directory},
  ]) assert.throws(()=>I.checkJob({...pre,...delta},pins));
  for (const delta of [
    {statement_hash:hash(30),statement_auth:[voucher(f.wallet,hash(30))]},
    {directory:{...pre.directory,build_hash:hash(88)}},
    {directory:{...pre.directory,program_id:pk(1)}},
  ]) assert.throws(()=>D.validatePackage({...pre,...delta},pins,bytes));
  assert.throws(()=>D.validatePackage(pre,pins,Buffer.concat([bytes,Buffer.of(0)])));
  for (const patch of [
    {version:2},{stake:'0100000000'},{stake:'99999999'},{stake:null},{stake:1e8},
    {stake:'9999999999999999'},{post_signature:post},{post_signature:null},
    {build_hash:hash(0)},{program_id:pk(8)},{package_sha256:FIRST.archiveSha256},
  ]) assert.throws(()=>I.checkJob({...job,directory:{...job.directory,...patch}},pins));
});

test('Directory preflight reads an executable at finality and checks pinned file bytes including trailing zeros',async()=>{
  const program=pk(78), owner='BPFLoaderUpgradeab1e11111111111111111111111';
  const [pd]=M.findProgramAddress([M.b58decode(program)],owner);
  const p=Buffer.alloc(36), d=Buffer.alloc(128);
  p[0]=2; set(p,4,pd);
  d[0]=3; time(d,4,33);
  const so=Buffer.of(9,8,7,0);
  so.copy(d,45);
  let executable=true;
  const rpc=async(method,[[address,link],opts])=>{
    assert.equal(method,'getMultipleAccounts'); assert.equal(address,program); assert.equal(link,pd);
    assert.equal(opts.commitment,'finalized');
    const acc=(data,isProgram)=>({owner,executable:isProgram,space:data.length,
      data:[data.subarray(0,opts.dataSlice?.length).toString('base64'),'base64']});
    return {context:{slot:34},value:[acc(p,executable),acc(d,false)]};
  };
  assert.equal(await D.subject(rpc,program,null),'model');
  assert.equal(await D.subject(rpc,program,so),'match');
  assert.equal(await D.subject(rpc,program,Buffer.concat([so,Buffer.alloc(128)])),'differs');
  d[127]=1;
  assert.equal(await D.subject(rpc,program,so),'differs');
  time(d,4,34);
  assert.equal(await D.subject(rpc,program,null),'inactive');
  time(d,4,33);
  executable=false;
  assert.equal(await D.subject(rpc,program,null),'inactive');
  await assert.rejects(D.subject(async()=>null,program,so));
});

test('Directory export cache accepts only the signed preflight for this manifest, executable, and environment',t=>{
  const {ctx,job}=directoryCase(t,{so:Buffer.from('synthetic')});
  const xs=Buffer.from('synthetic preflight output');
  const rec={v:1,kind:'preflight',cluster:'mainnet-beta',statement_hash:job.statement_hash,
    env_hash:job.env_hash,build_hash:job.directory.build_hash,program:job.directory.program_id,x_s_sha256:digest(xs),
    kernel_print:'',flags:[],sanity:{},tools:{},chain_match:'match',result:'ok',reason:'',started:T-2,finished:T-1,
    checker_commit:'offline',prev:hash(0)};
  const verify=(entry,data=xs)=>D.pinnedExport(job,ctx.pins,[entry],C.b58enc(ctx.key.pub),data);
  verify(C.signRecord(rec,ctx.key));
  assert.throws(()=>verify(C.signRecord(rec,key())));
  assert.throws(()=>verify(C.signRecord(rec,ctx.key),Buffer.of(1)));
  for (const patch of [{program:pk(1)},{chain_match:'differs'},{cluster:'devnet'},{env_hash:hash(44)},
    {statement_hash:hash(52)},{build_hash:''},{result:'refused'},{flags:['TRIVIAL']},{flags:['REFUTED']},{flags:['CHAIN_DIFFERS']}])
    assert.throws(()=>verify(C.signRecord({...rec,...patch},ctx.key)));
});

test('Directory can build, order and pay independent SOL vaults after the inaugural vault closes',async t=>{
  for (const [program,so,stake] of [[pk(81),null,D.MINIMUM],[pk(82),Buffer.of(1),328000000n]]) {
    const f=directoryCase(t,{program,so,stake,index:1});
    const {ctx,job,bytes}=f;
    await I.authorizeBuild(ctx,job);
    assert.equal(D.validatePackage(job,ctx.pins,bytes).meta.program,program);
    assert.equal((await f.go()).status,'waiting');
    f.add(0,'rejected');
    assert.equal((await f.go()).status,'sent');
    assert.equal(f.submitted.length,1);
    assert(f.submitted[0].keys.includes(job.bounty));
    assert(!f.submitted[0].keys.includes(bounty));
    f.controls.status={confirmationStatus:'finalized',slot:220,err:null};
    await I.payoutQueue(ctx,()=>{}).run();
    await I.payoutQueue(ctx,()=>{}).run();
    assert.equal(f.submitted.length,1);
  }
});

test('Directory verifies asserted funding and rejects memory operations, new targets and CPI',async t=>{
  const f=directoryCase(t), {ctx,job}=f;
  const tx=f.txs.get(f.posting), msg=tx.transaction.message;
  const data=M.b58encode(Buffer.from("060403009e18700f000000000403000001000000000000000000","hex"));
  const guard={programIdIndex:msg.accountKeys.push(M.LIGHTHOUSE)-1,accounts:[0],data};
  msg.instructions.push(guard);
  await I.authorizeBuild(ctx,job);
  guard.accounts=[msg.accountKeys.indexOf(ctx.pins.config)];
  await assert.rejects(I.authorizeBuild(ctx,job));
  guard.accounts=[0];
  guard.data=M.b58encode(Buffer.from([1,0,0,0]));
  await assert.rejects(I.authorizeBuild(ctx,job));
  guard.data=data;
  tx.meta.innerInstructions=[{index:msg.instructions.length-1,instructions:[msg.instructions[0]]}];
  await assert.rejects(I.authorizeBuild(ctx,job));
});

test('Directory refuses invalid receipts, another wallet’s statement and incorrect posting history before any build',async t=>{
  const f=directoryCase(t), {ctx,job}=f;
  for (const delta of [
    {statement_auth:[voucher(key(),job.statement_hash)]},
    {upload_receipt:null},{archive_sha256:hash(43)},{index:1},{bounty},
    {directory:{...job.directory,stake:'100000001'}},
  ]) await assert.rejects(I.authorizeBuild(ctx,{...job,...delta}));
  for(const change of [
    f=>f.service.directory.version=2,
    f=>f.controls.accounts[2].lamports=4120320+99999999,
    f=>f.b[240]=4,
    f=>f.b[208]=1,
    f=>f.txs.get(f.posting).transaction.message.instructions.pop(),
    f=>f.rows.pop(),
    f=>{
      const next=C.b58enc(Buffer.alloc(64,92));
      const tx=structuredClone(f.txs.get(f.posting));
      tx.slot=50;tx.transaction.signatures[0]=next;
      f.txs.set(next,tx); f.rows.splice(1,0,{signature:next,slot:50,err:null});
    },
  ]) {
    const other=directoryCase(t);change(other);
    await assert.rejects(I.authorizeBuild(other.ctx,other.job));
    await assert.rejects(other.go());
    assert.equal(other.submitted.length,0);
  }
});

test('public preflight limits host work and keeps credential material out of the lexer',()=>{
  const run = (file,args,options) => {
    assert.equal(file,process.execPath);
    assert(args.includes('lint-package'));
    assert.deepEqual(options.env,{});
    assert.equal(options.timeout,30000);
    assert.equal(options.maxBuffer,16384);
    return {status:0};
  };
  assert.deepEqual(D.lintPackage('fixture',run),[]);
  assert(D.lintPackage('fixture',()=>({status:null})).length);
  assert(D.lintPackage('fixture',()=>({status:1,stdout:'x'.repeat(2000)}))[0].length<=500);
  assert(!D.roomForPreflight('fixture',()=>({bsize:4096,bavail:1000})));
  assert(D.roomForPreflight('fixture',()=>({bsize:4096,bavail:2**20})));
  const malformed=Buffer.alloc(200);
  malformed.writeBigUInt64LE(1n<<63n,64+32);
  assert.throws(()=>C.sbpfScan(malformed));
});
