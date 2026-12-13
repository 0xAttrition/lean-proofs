// Job-poll health only. A fresh quote never authorizes a verdict or a transfer.
import { b58enc, b58dec, sha256 } from './common.mjs';
import { snapshot, marketSnapshot, bundle, unsignedTx } from './instant.mjs';
import { FIRST, firstVault } from '../web/src/firstVault.js';
import { SYSTEM, isKey, OPEN } from '../web/src/market.js';

const firstCache = new WeakMap(), directoryCache = new WeakMap();
const REFRESH = 30_000, MAX_AGE = 45_000;
const positive = n => Number.isSafeInteger(n) && n > 0;
const fin = minContextSlot => ({ commitment: 'finalized', minContextSlot });
const fresh = (result, min) => positive(result?.context?.slot) && result.context.slot >= min;
const payee = b58enc(sha256('Lean Proof Market unsigned fee estimate'));
const empty = '0'.repeat(64);

async function funded(ctx, checker, directory) {
  const { rpc, pins: p } = ctx;
  const { address } = firstVault(p.market, p.config, p.envHash);
  // Reuse the payment verifier for genesis, binary, authority, active checker,
  // canonical address, exact funding transaction and finalized vault state.
  const s = directory ? await marketSnapshot(ctx,address) : await snapshot(ctx,address);
  if (!positive(s.slot)) return false;
  if (directory) {
    // Quote one synthetic single-signature message. The first vault may
    // already have closed. Never send the message or sign anything.
    const terms = firstVault(p.market,p.config,p.envHash);
    if (s.c.canonBase !== terms.base || s.c.canonBump !== terms.baseBump) return false;
    s.b = { ...terms, state:OPEN, delay:0, expiry:s.now + 1, feeVault:s.c.feeVault,
      sponsor:b58enc(sha256('Lean Proof Market unsigned sponsor fee estimate')) };
  } else if (s.status || s.now >= s.b.expiry || s.payout.reward < FIRST.gross) return false;
  const recent = await rpc('getLatestBlockhash', [fin(s.slot)]);
  const hash = recent?.value?.blockhash;
  if (!fresh(recent, s.slot) || !positive(recent.value?.lastValidBlockHeight) ||
      typeof hash !== 'string' || hash.length > 44 || hash === SYSTEM || !isKey(hash)) return false;

  // Use the real account layout and expiry. No solution, verdict or signature
  // is needed to price a message. Only its signature-free message bytes leave.
  const record = { kind: 'check', cluster: p.cluster, market: p.market, config: p.config,
    bounty: address, payee, index: 0, commitment: empty };
  const ixs = bundle(p, checker, s.b, { record, verdict_hash: empty });
  const { message } = unsignedTx(ixs, checker, hash);
  const quote = await rpc('getFeeForMessage', [message.toString('base64'), fin(recent.context.slot)]);
  if (!fresh(quote, recent.context.slot) || !positive(quote.value)) return false;

  // Keep even an empty System account rent exempt after paying the fee.
  const rent = await rpc('getMinimumBalanceForRentExemption', [0, { commitment: 'finalized' }]);
  if (!positive(rent)) return false;
  const balance = await rpc('getAccountInfo', [checker, { ...fin(quote.context.slot), encoding: 'base64' }]);
  const a = balance?.value;
  return fresh(balance, quote.context.slot) && a?.owner === SYSTEM && a.executable === false &&
    a.space === 0 && Array.isArray(a.data) && a.data.length === 2 && a.data[0] === '' && a.data[1] === 'base64' &&
    positive(a.lamports) && a.lamports - rent >= quote.value;
}

// Run at most one read-only probe per service in the background. A cold poll,
// an unavailable RPC or stale evidence omits the signal without delaying jobs.
export async function signerAvailability(service, directory = false) {
  const cache = directory ? directoryCache : firstCache;
  try {
    const { send, pins, key, rpc } = service ?? {};
    if ((directory && pins?.directory !== true) || send !== true || pins?.cluster !== 'mainnet-beta' || typeof rpc !== 'function' ||
        !(key?.pub instanceof Uint8Array) || key.pub.length !== 32 || !key.pub.some(Boolean) ||
        typeof pins.post !== 'string' || pins.post.length > 88 || !b58dec(pins.post, 64).some(Boolean)) {
      cache.delete(service);
      return null;
    }
    const checker = b58enc(key.pub), post = pins.post;
    const scope = JSON.stringify([checker, post, pins.market, pins.config, pins.envHash]);
    const now = Date.now();
    let entry = cache.get(service);
    if (!entry || entry.scope !== scope || entry.rpc !== rpc || now < entry.started) {
      entry = { scope, rpc, pending: false, started: -Infinity, verified: -Infinity };
      cache.set(service, entry);
    }
    if (!entry.pending && now - entry.started >= REFRESH) {
      entry.pending = true;
      entry.started = now;
      // Give the probe only the public address bytes. It has no signer.
      const ctx = { pins: { ...pins }, key: { pub: Buffer.from(key.pub) }, rpc };
      funded(ctx, checker, directory).catch(() => false).then(ok => {
        entry.verified = ok ? now : -Infinity;
        entry.pending = false;
      });
    }
    return now - entry.verified < MAX_AGE ? (directory ? { checker, directory:true } : { post, checker }) : null;
  } catch {
    cache.delete(service);
    return null;
  }
}
