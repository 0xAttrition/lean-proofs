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

function fixture(t) {
  const state = mkdtempSync(join(tmpdir(), 'lpm-instant-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const checker = key(), pub = C.b58enc(checker.pub);
  const c = Buffer.alloc(296), b = Buffer.alloc(464);
  c.write('LPMCONF3'); set(c, 8, pk(1)); set(c, 40, pub); set(c, 72, feeVault);
  set(c,104,FIRST.leanMint); set(b,208,FIRST.programId);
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
  const service = { instant:{post_signature:post,env_hash:hash(7),market_sha256:FIRST.marketSha256,statement_hash:FIRST.statementHash,
    package_sha256:FIRST.archiveSha256,program_id:FIRST.programId,bounty}, cluster: 'mainnet-beta', market_program: market, config, reveal_window: 7200,
    refuse_after: 86400, receipt_key: env.LPM_BACKEND_KEY, checker:C.b58enc(checker.pub) };
  const seen = new Map(), rows = [], txs = new Map(), entries = [], submitted = [], simulations = [];
  const postIxs=M.postCanonical({...identity,sponsor}).ixs;
  postIxs.push(M.transfer({from:sponsor,to:bounty,lamports:FIRST.gross}));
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
      archive_sha256: archive, statement_hash: FIRST.statementHash, env_hash: hash(7), build_hash: '', result, reason: '',
      tools: { leanchecker: 'accept', nanoda: 'accept', compare: 'accept', con_ron: 'declined' },
      export_sha256: hash(34), log_sha256: hash(35), started: T - 100, finished: T - 50,
      checker_commit: 'fixture', prev: hash(0), ...extra };
    const signed = C.signRecord(record, checker);
    return { ...signed, binding: I.bindSubmit(signed, checker, expiry, submit) };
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
      if (context.parentURL?.startsWith(signer + '?offline') && specifier === './offhost.mjs')
        return { url: 'offline:profile', format: 'module', shortCircuit: true };
      if ((context.parentURL?.startsWith(signer + '?offline') || context.parentURL === kernels) && specifier === './common.mjs')
        return { url: 'offline:common', format: 'module', shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === 'offline:profile') return { format: 'module', shortCircuit: true, source:
        'export const rejectHandoffHost = () => {}, localProfile = (role, e) => e.LPM_PROFILE ? { role } : null; ' +
        'export const connect = async () => globalThis[Symbol.for("instant.offline")].api;' };
      if (url !== 'offline:common') return next(url, context);
      return { format: 'module', shortCircuit: true, source: [
        'export * from ' + JSON.stringify(common) + ';',
        'const fixture = globalThis[Symbol.for("instant.offline")];',
        'export const HERE = fixture.state, loadKey = () => fixture.key;',
        'export const api = () => fixture.api, rpc = (_, method, args) => fixture.rpc(method, args);',
        'export const sandbox = () => ({ rc: 0, out: "Lean default kernel accepts the solution\\nChecked 3 declarations with no errors\\ncompare: accept" });',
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
