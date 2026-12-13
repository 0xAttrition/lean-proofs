// Offline. Synthetic vault with zero submissions, no private material, no ELF
// file, no kernel, no live API and no real transaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate as settle } from 'node:timers/promises';
import * as M from '../../web/src/market.js';
import { FIRST, firstVault } from '../../web/src/firstVault.js';
import { UPGRADEABLE } from '../../server/programdata.mjs';
import { b58enc, b58dec, sha256 } from '../common.mjs';

// Substitute only the test release's binary pin. Exercise the real release
// verifier, snapshot, canonical funding check and payment message builder.
const elf = Buffer.alloc(72);
elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
const hook = registerHooks({ resolve(name, context, next) {
  if (name !== './release.mjs' || context.parentURL !== new URL('../instant.mjs', import.meta.url).href)
    return next(name, context);
  const source = `
    import { verifyRelease as verify } from "${new URL('../release.mjs', import.meta.url)}";
    export const verifyRelease = (rpc, market, pin, slot) =>
      verify(rpc, market, {bytes:${elf.length},sha256:"${sha256(elf).toString('hex')}"},slot);`;
  return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
} });
const { signerAvailability } = await import('../availability.mjs');
hook.deregister();

const pk = n => b58enc(Buffer.alloc(32, n));
const market = pk(1), config = pk(2), sponsor = pk(3), admin = pk(4), feeVault = pk(5), checker = pk(6);
const post = b58enc(Buffer.alloc(64, 7)), hash = pk(8), envHash = Buffer.alloc(32, 9).toString('hex');
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const v = firstVault(market, config, envHash);
const now = 2_000_000_000, expiry = now + 604800, fee = 5000, rent = 890880;
const signal = { checker, post };
const bank = (slot, value) => ({ context: { slot }, value });
const account = (data, owner = market, executable = false) => ({ owner, executable, space: data.length,
  lamports: 4120320 + Number(FIRST.gross), data: [data.toString('base64'), 'base64'] });

function fixture() {
  const c = Buffer.alloc(296), b = Buffer.alloc(464);
  c.write('LPMCONF3'); c.set(b58dec(admin), 8); c.set(b58dec(checker), 40); c.set(b58dec(feeVault), 72);
  c.set(b58dec(FIRST.leanMint), 104); c[137] = v.baseBump;
  c.writeBigUInt64LE(172800n, 144); c.set(b58dec(v.base), 264);
  b.write('LPMBNTY2'); b[8] = M.OPEN; b.set(b58dec(config), 16);
  b.set(b58dec(sponsor), 48); b.set(b58dec(sponsor), 80); b.set(b58dec(feeVault), 144);
  b.writeBigUInt64LE(4120320n, 176); b.writeBigUInt64LE(BigInt(expiry), 184);
  b.writeBigUInt64LE(86400n, 192); b.set(b58dec(FIRST.programId), 208);
  b.set(Buffer.from(FIRST.statementHash, 'hex'), 272); b.set(Buffer.from(envHash, 'hex'), 304);
  const [pda] = M.findProgramAddress([b58dec(market)], UPGRADEABLE);
  const link = Buffer.alloc(36), data = Buffer.alloc(45 + elf.length);
  link[0] = 2; link.set(b58dec(pda), 4);
  data[0] = 3; data[4] = 10; data[12] = 1; data.set(b58dec(admin), 13); data.set(elf, 45);
  const ixs = [...M.postCanonical({ ...v, sponsor }).ixs, M.transfer({from:sponsor,to:v.address,lamports:FIRST.gross})];
  const keys = [...new Set(ixs.flatMap(i => [...i.keys.map(k => k.pubkey), i.programId]))];
  const instructions = ixs.map(i => ({programIdIndex:keys.indexOf(i.programId),
    accounts:i.keys.map(k => keys.indexOf(k.pubkey)),data:b58enc(i.data)}));
  const tx = { slot: 25, blockTime: now - 20, meta: {err:null,innerInstructions:[]},
    transaction:{signatures:[post],message:{accountKeys:keys,header:{numRequiredSignatures:1},instructions}} };
  const calls = [];
  const payer = { ...account(Buffer.alloc(0), M.SYSTEM), lamports: rent + fee };
  const result = {
    getGenesisHash: genesis, getBlockTime: now, getTransaction: tx,
    getLatestBlockhash: bank(101, {blockhash:hash,lastValidBlockHeight:200}),
    getFeeForMessage: bank(102, fee), getMinimumBalanceForRentExemption: rent, getAccountInfo: bank(103, payer),
  };
  const rpc = async (method, args) => {
    calls.push([method,args]);
    if (method === 'getMultipleAccounts') {
      const prog = account(link, UPGRADEABLE, true);
      return bank(100, args[0].length === 3 ? [prog,account(c),account(b)] : [prog,account(data,UPGRADEABLE)]);
    }
    if (!(method in result)) throw Error('Unexpected RPC method');
    return result[method];
  };
  const service = { pins: {cluster:'mainnet-beta',market,config,envHash,post}, rpc, send:true,
    key: {pub:b58dec(checker), get sign() { throw Error('No signing'); }} };
  return { service, calls, result, c, b, data, payer };
}

async function poll(service) {
  assert.equal(await signerAvailability(service), null);
  await settle();
  return signerAvailability(service);
}

test('zero submissions suffice to price the actual single-signer Award and Release message', async () => {
  const { service, calls } = fixture();
  assert.deepEqual(await poll(service), signal);
  assert.deepEqual(calls.map(([m]) => m), ['getMultipleAccounts','getGenesisHash','getMultipleAccounts',
    'getBlockTime','getTransaction','getLatestBlockhash','getFeeForMessage','getMinimumBalanceForRentExemption','getAccountInfo']);
  assert.equal(calls[4][1][0], post);
  assert.deepEqual(calls[5][1], [{commitment:'finalized',minContextSlot:100}]);
  assert.deepEqual(calls[6][1][1], {commitment:'finalized',minContextSlot:101});
  assert.deepEqual(calls[7][1], [0,{commitment:'finalized'}]);
  assert.deepEqual(calls[8][1], [checker,{commitment:'finalized',minContextSlot:102,encoding:'base64'}]);
  const m = Buffer.from(calls[6][1][0], 'base64');
  assert.deepEqual([...m.subarray(0,4)], [1,0,2,7]);
  let at = 4;
  const take = n => m.subarray(at, at += n);
  const accounts = Array.from({length:7}, () => b58enc(take(32)));
  assert.equal(accounts[0], checker);
  assert.equal(b58enc(take(32)), hash);
  assert.equal(m[at++], 2);
  const ix = () => {
    assert.equal(accounts[m[at++]], market);
    return { keys: [...take(m[at++])].map(i => accounts[i]), data: take(m[at++]) };
  };
  const award = ix(), release = ix();
  assert.equal(at, m.length);
  assert.equal(award.data.length, 77);
  assert.equal(award.data[0], 4);
  assert.equal(award.data.readBigUInt64LE(69), BigInt(expiry));
  assert.deepEqual(award.keys.slice(0,3), [checker,config,v.address]);
  assert.deepEqual(release.keys, [v.address,award.keys[3],feeVault,sponsor]);
  assert.deepEqual([...release.data], [6]);
});

test('legacy, disabled, malformed or unpinned services do no I/O', async () => {
  const { service, calls } = fixture();
  for (const s of [undefined,null,{}, {...service,send:false}, {...service,send:1}, {...service,key:null},
    {...service,pins:{...service.pins,cluster:'devnet'}}, {...service,pins:{...service.pins,post:''}}])
    assert.equal(await signerAvailability(s), null);
  assert.deepEqual(calls, []);
});

test('fail closed on stale, unfunded or uncertain observations', async () => {
  for (const change of [
    f => f.result.getGenesisHash = 'other', f => f.data[45] = 0, f => f.data.set(b58dec(pk(10)), 13),
    f => f.c.set(b58dec(pk(11)),40), f => f.b[8] = M.PAID, f => f.b.writeBigUInt64LE(172800n,200),
    f => f.result.getBlockTime = expiry, f => f.result.getTransaction.transaction.signatures = [],
    f => f.result.getLatestBlockhash.context.slot = 99, f => f.result.getLatestBlockhash.value.blockhash = M.SYSTEM,
    f => f.result.getFeeForMessage.context.slot = 100, f => f.result.getAccountInfo.context.slot = 101,
    f => f.result.getAccountInfo.value = null, f => f.payer.lamports--, f => f.payer.owner = market,
    f => f.payer.executable = true, f => f.payer.space = 80, f => f.payer.data[0] = 'AA==',
    f => f.service.rpc = async () => { throw Error('unavailable'); },
    ...[null,0,-1,1.5,'5000',Number.MAX_SAFE_INTEGER+1].flatMap(n => [
      f => f.result.getFeeForMessage.value = n, f => f.result.getMinimumBalanceForRentExemption = n,
      f => f.payer.lamports = n,
    ]),
  ]) {
    const f = fixture();
    change(f);
    assert.equal(await poll(f.service), null, String(change));
  }
});

test('cold or slow probes never delay jobs, are deduplicated and expire without success', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const { service, calls, result } = fixture();
  assert.deepEqual(await poll(service), signal);
  const count = calls.length;
  t.mock.timers.tick(29_999);
  assert.deepEqual(await signerAvailability(service), signal);
  assert.equal(calls.length, count);
  let finish;
  result.getFeeForMessage = new Promise(resolve => { finish = resolve; });
  t.mock.timers.tick(1);
  assert.deepEqual(await signerAvailability(service), signal);
  await settle();
  const pending = calls.length;
  t.mock.timers.tick(15_000);
  assert.equal(await signerAvailability(service), null);
  assert.equal(calls.length, pending);
  t.mock.timers.tick(30_000);
  finish(bank(102, fee));
  await settle();
  assert.equal(await signerAvailability(service), null);
  await settle();
  assert.deepEqual(await signerAvailability(service), signal);
});

test('failed refreshes remove availability and cannot leak across funding, send mode or payer', async t => {
  t.mock.timers.enable({ apis:['Date'], now:10_000 });
  const { service, payer } = fixture();
  assert.deepEqual(await poll(service), signal);
  payer.lamports = 0;
  t.mock.timers.tick(30_000);
  await signerAvailability(service);
  await settle();
  assert.equal(await signerAvailability(service), null);
  payer.lamports = rent + fee;
  t.mock.timers.tick(30_000);
  assert.deepEqual(await poll(service), signal);
  service.send = false;
  assert.equal(await signerAvailability(service), null);
  service.send = true;
  assert.deepEqual(await poll(service), signal);
  service.pins.post = b58enc(Buffer.alloc(64, 11));
  assert.equal(await poll(service), null);
  service.pins.post = post;
  assert.deepEqual(await poll(service), signal);
  service.key.pub = b58dec(pk(12));
  assert.equal(await poll(service), null);
});

test('a lagging RPC can catch up to the pinned bank without changing the fee request', async t => {
  const { rpc } = await import('../common.mjs');
  const url = 'https://fixture.invalid';
  const args = ['mock', {commitment:'finalized', minContextSlot:101}];
  const calls = [];
  const lag = {error:{code:-32016, message:'Minimum context slot has not been reached'}};
  const responses = [lag,{result:bank(101,fee)},lag,lag,{error:{code:-32602, message:'Bad parameters'}}];
  t.mock.method(globalThis,'fetch',async (target, options) => {
    assert.equal(target,url);
    calls.push(JSON.parse(options.body));
    return Response.json(responses.shift());
  });
  assert.deepEqual(await rpc(url,'getFeeForMessage',args),bank(101,fee));
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(calls[1].params,args);
  await assert.rejects(rpc(url,'sendTransaction',['mock',{minContextSlot:101}]));
  assert.equal(calls.length,3);
  await assert.rejects(rpc(url,'getFeeForMessage',['mock']));
  assert.equal(calls.length,4);
  await assert.rejects(rpc(url,'getFeeForMessage',args));
  assert.equal(calls.length,5);
});

test('wait for a newly finalized block time without estimating it or changing slots', async t => {
  const { rpc } = await import('../common.mjs');
  const requests = [];
  const missing = {error:{code:-32004, message:'Block not available'}};
  const replies = [missing,{result:now},missing,missing];
  t.mock.method(globalThis,'fetch',async (_, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json(replies.shift());
  });
  const url = 'https://fixture.invalid';
  assert.equal(await rpc(url,'getBlockTime',[123]),now);
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0],requests[1]);
  assert.deepEqual(requests[1].params,[123]);
  await assert.rejects(rpc(url,'sendTransaction',['mock']));
  assert.equal(requests.length,3);
  await assert.rejects(rpc(url,'getBlockTime',[]));
  assert.equal(requests.length,4);
});

test('public signer can price the one-signature transaction after the first bounty closes',async()=>{
  const f=fixture(), service=f.service;
  assert.equal(await signerAvailability(service,true),null);
  assert.equal(f.calls.length,0);
  service.pins.directory=true;
  f.b[8]=M.PAID;
  assert.equal(await poll(service),null);
  assert.equal(await signerAvailability(service,true),null);
  await settle();
  assert.deepEqual(await signerAvailability(service,true),{directory:true,checker});
  assert.equal(await signerAvailability(service),null);
  assert(!f.calls.some(([method])=>method==='getTransaction'||method==='sendTransaction'));
  for (const change of [f=>f.payer.lamports--, f=>f.c[40]++, f=>f.data[45]++, f=>f.c[264]++, f=>f.result.getGenesisHash='wrong']) {
    const f=fixture();
    f.service.pins.directory=true;
    change(f);
    assert.equal(await signerAvailability(f.service,true),null);
    await settle();
    assert.equal(await signerAvailability(f.service,true),null);
  }
});
