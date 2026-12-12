// Offline synthetic loader accounts only. The RPC fixture records every read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { b58encode, b58decode } from '../../web/src/market.js';
import { verifyRelease } from '../release.mjs';

const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const programId = Buffer.alloc(32, 1), market = b58encode(programId);
const authority = Buffer.alloc(32, 7);
const hash = b => createHash('sha256').update(b).digest('hex');
const encoded = (data, executable) => ({
  owner: loader, executable, space: data.length, lamports: 1_000_000,
  data: [data.toString('base64'), 'base64'],
});

// This synthetic address needs bump 253. Construct the seed hash independently
// of the search used by verifyRelease, including the loader program as owner.
function derive(bump) {
  return createHash('sha256').update(programId).update(Buffer.from([bump])).update(b58decode(loader))
    .update('ProgramDerivedAddress').digest();
}

function fixture(tail = 31) {
  const elf = Buffer.alloc(160);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(elf);
  elf.writeUInt16LE(3, 16); elf.writeUInt16LE(247, 18); elf.writeUInt32LE(1, 20);
  elf.writeUInt16LE(64, 52); elf[128] = 0x95; // leave real zeros inside the file
  const pin = { bytes: elf.length, sha256: hash(elf) };
  const program = Buffer.alloc(36), data = Buffer.alloc(45 + elf.length + tail);
  program.writeUInt32LE(2); derive(253).copy(program, 4);
  data.writeUInt32LE(3); data.writeBigUInt64LE(100n, 4); data[12] = 1;
  authority.copy(data, 13); elf.copy(data, 45);
  const calls = [];
  const f = { pin, program, data, genesis, slot: 121, calls, mutate: () => {} };
  f.rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'getGenesisHash') return f.genesis;
    if (method !== 'getMultipleAccounts') throw new Error('unexpected method');
    const result = { context: { slot: f.slot }, value: [encoded(f.program, true), encoded(f.data, false)] };
    f.mutate(result);
    return result;
  };
  f.read = (minimum = 0) => verifyRelease(f.rpc, market, f.pin, minimum);
  return f;
}

test('one finalized read derives and verifies the linked program and complete ProgramData', async () => {
  for (const tail of [0, 1, 256]) {
    const f = fixture(tail);
    assert.deepEqual(await f.read(121), { slot: 121, authority: b58encode(authority) });
    assert.deepEqual(f.calls, [
      { method: 'getGenesisHash', params: [] },
      { method: 'getMultipleAccounts', params: [[market, b58encode(derive(253))],
        { commitment: 'finalized', encoding: 'base64', minContextSlot: 121 }] },
    ]);
  }
});

test('None ignores stale reserved metadata, while Some always returns a public address', async () => {
  const f = fixture();
  f.data[12] = 0;
  assert.deepEqual(await verifyRelease(f.rpc, market, f.pin), { slot: 121, authority: null });
  assert.equal(f.calls[1].params[1].minContextSlot, 0);
  f.data[12] = 1;
  f.data.fill(0, 13, 45);
  assert.equal((await f.read()).authority, b58encode(Buffer.alloc(32)));
});

test('rejects malformed or unbounded inputs without issuing a read', async () => {
  const f = fixture();
  for (const addr of [null, '', 'invalid', '11111111111111111111111111111111', loader, 'a'.repeat(1000)])
    await assert.rejects(verifyRelease(f.rpc, addr, f.pin), /invalid market/);
  for (const bytes of [0, -1, 63, 64.5, '160', null, NaN, 10 * 1024 * 1024])
    await assert.rejects(verifyRelease(f.rpc, market, { ...f.pin, bytes }), /invalid pin/);
  for (const sha256 of ['', '0'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), null])
    await assert.rejects(verifyRelease(f.rpc, market, { ...f.pin, sha256 }), /invalid pin/);
  for (const minimum of ['1', -1, 4.2, null, Infinity]) await assert.rejects(f.read(minimum), /read parameters/);
  assert.equal(f.calls.length, 0);
});

test('rejects the wrong genesis, stale contexts and bad deployment metadata', async () => {
  const f = fixture();
  f.genesis = 'wrong';
  await assert.rejects(f.read(), /wrong cluster/);
  assert.equal(f.calls.length, 1);
  f.genesis = genesis;
  for (const slot of [0, null, 120, '121', 121.2, Number.MAX_SAFE_INTEGER + 1]) {
    f.slot = slot;
    await assert.rejects(f.read(121), /context/);
  }
  f.slot = 121;
  for (const deployed of [0n, 121n, 122n, (1n << 64n) - 1n]) {
    f.data.writeBigUInt64LE(deployed, 4);
    await assert.rejects(f.read(), /deployment/);
  }
  f.data.writeBigUInt64LE(100n, 4);
  f.data[12] = 2;
  await assert.rejects(f.read(), /deployment/);
  f.data[12] = 1;
  f.data.writeUInt32LE(2, 0);
  await assert.rejects(f.read(), /deployment/);
});

test('strict loader ownership, executable bits, address link and account sizes', async () => {
  for (const i of [0, 1]) {
    for (const edit of [
      v => { v[i] = null; }, v => { v[i].owner = market; },
      v => { v[i].executable = i === 1; }, v => { v[i].executable = 1; },
      v => { v[i].space++; }, v => { delete v[i].space; },
      v => { v[i].space = '36'; }, v => { v[i].space = 10 * 1024 * 1024 + 1; },
      v => { v[i].data[1] = 'base64+zstd'; }, v => { v[i].data.push('extra'); },
      v => { v[i].data[0] = '?' + v[i].data[0].slice(1); }, v => { v[i].data[0] += '\n'; },
    ]) {
      const f = fixture();
      f.mutate = bank => edit(bank.value);
      await assert.rejects(f.read());
    }
  }
  const f = fixture();
  f.program.writeUInt32LE(3);
  await assert.rejects(f.read(), /link/);
  f.program.writeUInt32LE(2);
  derive(252).copy(f.program, 4);
  await assert.rejects(f.read(), /link/);
  derive(253).copy(f.program, 4);
  f.program = Buffer.concat([f.program, Buffer.alloc(1)]);
  await assert.rejects(f.read(), /size/);
  f.program = f.program.subarray(0, 35);
  await assert.rejects(f.read(), /size/);
  f.mutate = bank => bank.value.pop();
  await assert.rejects(f.read(), /missing loader/);
});

test('hashes the exact pinned length and accepts only zero allocation padding', async () => {
  for (const delta of [1, -1]) {
    const f = fixture();
    f.pin.bytes += delta;
    await assert.rejects(f.read(), /hash/);
  }
  const f = fixture();
  f.data[f.data.length - 1] = 1;
  await assert.rejects(f.read(), /nonzero/);
  f.data[f.data.length - 1] = 0;
  f.data[45 + f.pin.bytes] = 1;
  await assert.rejects(f.read(), /nonzero/);
  f.data[45 + f.pin.bytes] = 0;
  f.data[45 + 80] ^= 1;
  await assert.rejects(f.read(), /hash/);
  f.data[45] = 0;
  f.pin.sha256 = hash(f.data.subarray(45, 45 + f.pin.bytes));
  await assert.rejects(f.read(), /ELF/);
  const truncated = fixture(0);
  truncated.data = truncated.data.subarray(0, truncated.data.length - 1);
  await assert.rejects(truncated.read(), /size/);
});

test('transport failures reveal no provider details', async () => {
  const f = fixture();
  for (const method of ['getGenesisHash', 'getMultipleAccounts']) {
    const rpc = async (m, p) => { if (m === method) throw Error('private diagnostic'); return f.rpc(m, p); };
    await assert.rejects(verifyRelease(rpc, market, f.pin), { message: 'release verification failed: ' + method + ' unavailable' });
  }
});
