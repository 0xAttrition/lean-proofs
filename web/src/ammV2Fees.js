// Native Fair Launch settings. All rates are in parts per billion except
// compound, dynamicReduction and exponential reduction (basis points).
const U64 = (1n << 64n) - 1n, SCALE = 10n ** 18n;
const MIN = 500_000n, MAX = 890_000_000n;
export const FIXED_V2_FEES = Object.freeze({
  mode:0, byTime:false, adjustable:false, dynamic:false, schedule:0, cliff:10_000_000n, compound:0,
  periods:0n, frequency:0n, reduction:0n, filter:0, decay:0, dynamicReduction:0, maxVolatility:0, control:0,
  virtualA:0n, virtualB:0n, activationDelay:0n,
});

const check = (ok, message) => { if (!ok) throw new RangeError(message); };
const uint = (value, limit) => typeof value === 'bigint' && value >= 0n && value <= limit;
const numeric = {mode:2, schedule:2, compound:10000, filter:65535, decay:65535,
  dynamicReduction:9999, maxVolatility:0xffffff, control:0xffffff};

// Match the AMM's integer rounding after each multiply. Never use Math.pow.
function last(t) {
  if (!t.schedule) return t.cliff;
  if (t.schedule === 1) return t.cliff - t.periods * t.reduction;
  let factor = SCALE, x = (10000n - t.reduction) * (SCALE / 10000n);
  for (let n = t.periods; n; n >>= 1n) {
    if (n & 1n) factor = factor * x / SCALE;
    x = x * x / SCALE;
  }
  return t.cliff * factor / SCALE;
}

export function validateV2Fees(fees) {
  check(fees && typeof fees === 'object' && !Array.isArray(fees) && Object.hasOwn(fees,'cliff'),
    'Specify the starting Lean AMM v2 swap fee.');
  for (const key of Object.keys(fees))
    check(Object.hasOwn(FIXED_V2_FEES, key), 'Unknown Lean AMM v2 setting: ' + key);
  const t = {...FIXED_V2_FEES, ...fees};
  for (const key of ['byTime','adjustable','dynamic']) check(typeof t[key] === 'boolean', 'Invalid ' + key);
  for (const [key,max] of Object.entries(numeric))
    check(Number.isInteger(t[key]) && t[key] >= 0 && t[key] <= max, 'Invalid ' + key);
  for (const key of ['periods','frequency','reduction','activationDelay','virtualA','virtualB'])
    check(uint(t[key], U64), 'Invalid ' + key);
  check(uint(t.cliff, MAX) && t.cliff >= MIN, 'Starting swap fees range from 0.05% to 89%.');
  check(!t.compound || t.mode === 2, 'Select compounding before setting a reinvestment rate.');
  check(t.activationDelay <= (t.byTime ? 2678400n : 6696000n), 'Activation delay exceeds the AMM limit.');
  if (t.schedule) {
    check(t.periods && t.periods <= 65535n && t.frequency && t.reduction, 'Invalid swap fee schedule.');
    check(t.frequency * t.periods <= U64, 'Swap fee schedule exceeds the clock range.');
    check(t.schedule === 1 || t.reduction < 10000n, 'Exponential fee reduction must be below 100%.');
    check(last(t) >= MIN, 'Ending swap fee must be at least 0.05%.');
  } else check(!t.periods && !t.frequency && !t.reduction, 'A fixed swap fee cannot include a reduction schedule.');
  if (t.dynamic) check(t.filter < t.decay, 'Dynamic fee decay must exceed the filter period.');
  else check(!t.filter && !t.decay && !t.dynamicReduction && !t.maxVolatility && !t.control,
    'Enable dynamic fees before setting volatility parameters.');
  return Object.freeze(t);
}

export const endingV2Fee = fees => last(validateV2Fees(fees));
export function protocolV2Rate(rate) {
  check(uint(rate, MAX) && rate >= MIN, 'Invalid swap fee.');
  return rate < 5_000_000n ? rate / 2n : 2_500_000n + (rate > 10_000_000n ? (rate - 10_000_000n) / 10n : 0n);
}

export function validateV2Reserves(fees, poolTokens, hard, poolBps = 9500n, hasProtocol = false) {
  const t = validateV2Fees(fees);
  check(uint(poolTokens,U64) && uint(hard,U64) && uint(poolBps,9500n), 'Invalid opening reserves.');
  const quote = !hasProtocol && poolBps === 9500n ? hard - hard / 20n : hard * poolBps / 10000n;
  check(t.virtualA + poolTokens <= U64 && t.virtualB + quote <= U64,
    'Virtual reserves would overflow at settlement.');
  return t;
}

// Concatenate the two Announce slices, [198,240) and [272,304). They
// surround the unchanged LP recipient. The last 8 bytes stay reserved.
export function encodeV2Fees(fees) {
  const t = validateV2Fees(fees), bytes = new Uint8Array(74), d = new DataView(bytes.buffer);
  bytes[0] = t.mode | t.schedule << 2 | Number(t.byTime) << 4 | Number(t.adjustable) << 5;
  bytes[1] = Number(t.dynamic);
  d.setUint16(2, Number(t.periods), true);
  d.setUint32(4, Number(t.cliff), true);
  d.setUint16(8, t.compound, true);
  d.setBigUint64(12, t.frequency, true);
  d.setBigUint64(20, t.reduction, true);
  d.setUint16(28, t.filter, true);
  d.setUint16(30, t.decay, true);
  d.setUint16(32, t.dynamicReduction, true);
  d.setUint32(34, t.maxVolatility, true);
  d.setUint32(38, t.control, true);
  d.setBigUint64(42, t.virtualA, true);
  d.setBigUint64(50, t.virtualB, true);
  d.setBigUint64(58, t.activationDelay, true);
  return bytes;
}

export function decodeV2Fees(bytes) {
  check(bytes instanceof Uint8Array && bytes.length === 74, 'Expected 74 bytes of Lean AMM v2 terms.');
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = off => d.getUint16(off,true), u32 = off => d.getUint32(off,true), u64 = off => d.getBigUint64(off,true);
  check(bytes[0] < 64 && bytes[1] <= 1 && !u16(10) && !u64(66), 'Invalid reserved Lean AMM v2 fields.');
  return validateV2Fees({
    mode:bytes[0] & 3, schedule:(bytes[0] >> 2) & 3, byTime:!!(bytes[0] & 16), adjustable:!!(bytes[0] & 32),
    dynamic:!!bytes[1], periods:BigInt(u16(2)), cliff:BigInt(u32(4)), compound:u16(8),
    frequency:u64(12), reduction:u64(20), filter:u16(28), decay:u16(30), dynamicReduction:u16(32),
    maxVolatility:u32(34), control:u32(38), virtualA:u64(42), virtualB:u64(50), activationDelay:u64(58),
  });
}
