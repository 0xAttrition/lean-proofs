// Read both upgradeable-loader accounts from one finalized mainnet bank.
// A release pin includes the original file length. Never trim ELF zeros.
import { createHash } from 'node:crypto';
import { b58decode, findProgramAddress, isKey, SYSTEM } from '../web/src/market.js';
import { UPGRADEABLE, PROGRAMDATA_HEADER, parseProgramAccount, parseProgramData } from '../server/programdata.mjs';

const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const MAX_ACCOUNT = 10 * 1024 * 1024;
const PROGRAM_SIZE = 36;
const ELF64_LE = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
const requireMatch = (ok, reason) => { if (!ok) throw new Error('release verification failed: ' + reason); };

async function read(rpc, method, params) {
  try { return await rpc(method, params); }
  catch { throw new Error('release verification failed: ' + method + ' unavailable'); }
}

function accountBytes(account, executable, min, max) {
  requireMatch(account?.owner === UPGRADEABLE && account.executable === executable, 'wrong loader or executable bit');
  const { space, data } = account;
  requireMatch(Number.isSafeInteger(space) && space >= min && space <= max, 'wrong account size');
  requireMatch(Array.isArray(data) && data.length === 2 && data[1] === 'base64' &&
    typeof data[0] === 'string' && data[0].length === 4 * Math.ceil(space / 3), 'wrong account encoding');
  const bytes = Buffer.from(data[0], 'base64');
  requireMatch(bytes.length === space && bytes.toString('base64') === data[0], 'incomplete or malformed account');
  return bytes;
}

/**
 * rpc(method, params) returns the JSON-RPC result. The returned slot is the
 * finalized read context, suitable as a minimum for subsequent reads. Upgrade
 * authority is reported as observed, with null only for an explicit None.
 */
export async function verifyRelease(rpc, market, pin, minContextSlot = 0) {
  const { bytes, sha256 } = pin ?? {};
  requireMatch(typeof rpc === 'function' && Number.isSafeInteger(minContextSlot) && minContextSlot >= 0, 'invalid read parameters');
  requireMatch(typeof market === 'string' && market.length <= 44 && isKey(market) &&
    market !== SYSTEM && market !== UPGRADEABLE, 'invalid market');
  requireMatch(Number.isSafeInteger(bytes) && bytes >= 64 && bytes <= MAX_ACCOUNT - PROGRAMDATA_HEADER &&
    typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) && !/^0+$/.test(sha256), 'invalid pin');
  requireMatch(await read(rpc, 'getGenesisHash', []) === MAINNET, 'wrong cluster');

  const [address] = findProgramAddress([b58decode(market)], UPGRADEABLE);
  const bank = await read(rpc, 'getMultipleAccounts', [[market, address],
    { commitment: 'finalized', encoding: 'base64', minContextSlot }]);
  const slot = bank?.context?.slot;
  requireMatch(Number.isSafeInteger(slot) && slot >= minContextSlot && slot > 0, 'stale or missing context');
  requireMatch(Array.isArray(bank.value) && bank.value.length === 2, 'missing loader accounts');
  const program = accountBytes(bank.value[0], true, PROGRAM_SIZE, PROGRAM_SIZE);
  requireMatch(parseProgramAccount(program)?.programdata === address, 'incorrect ProgramData link');
  const data = accountBytes(bank.value[1], false, PROGRAMDATA_HEADER + bytes, MAX_ACCOUNT);
  const meta = parseProgramData(data);
  // Require a bank after the write slot, including the loader's activation delay.
  requireMatch(meta && Number.isSafeInteger(meta.slot) && meta.slot > 0 && meta.slot < slot, 'invalid or pending deployment');

  const end = PROGRAMDATA_HEADER + bytes;
  const file = data.subarray(PROGRAMDATA_HEADER, end);
  requireMatch(file.subarray(0, ELF64_LE.length).equals(ELF64_LE), 'wrong ELF identification');
  requireMatch(createHash('sha256').update(file).digest('hex') === sha256, 'binary hash mismatch');
  requireMatch(!data.subarray(end).some(b => b !== 0), 'nonzero data after pinned binary');
  return { slot, authority: meta.authority };
}
