// Instant is opt-in. A valid signature on a published verdict authorizes only
// one particular finalized Submit in the pinned market. No RPC call, CLI action
// or key loading occurs on import. The service passes in its signer and clients.
import { existsSync, readFileSync, writeFileSync, appendFileSync, renameSync, unlinkSync,
  openSync, closeSync, fsyncSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as C from './common.mjs';
import * as M from '../web/src/market.js';
import * as D from './directory.mjs';
import { boundSubmits, buildTransaction, instructionsOf } from '../server/chain.mjs';
import { FIRST, firstVault, matchesVault } from '../web/src/firstVault.js';
import { verifyRelease } from './release.mjs';

const MAINNET = 'mainnet-beta';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const FIN = { commitment: 'finalized' };
const MIN_DELAY = 172800;
const keyOf = key => C.b58enc(key.pub);
const address = k => typeof k === 'string' && k.length <= 44 && k !== M.SYSTEM && M.isKey(k);
const digest = h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
const uint = n => Number.isSafeInteger(n) && n >= 0;
// Only local fixed messages may reach service logs, never RPC error bodies.
class Hold extends Error {}
const check = (ok, why) => { if (!ok) throw new Hold(why); };
const matches = (r, p) => r.kind === 'check' && r.cluster === p.cluster && r.market === p.market && r.config === p.config;

export function revealWindow(cluster, raw) {
  const value = Number(raw || (cluster === 'devnet' ? 600 : 7200));
  check(uint(value) && value > 0, 'invalid reveal window');
  return value;
}

// Separate deployment pins prevent activating this path by changing LPM_SEND
// or pointing the legacy signer at a new backend. The receipt key is public.
export function instantPolicy(cfg, env, envHash) {
  const market = env.LPM_INSTANT_MARKET, config = env.LPM_INSTANT_CONFIG;
  check([undefined,'0','1'].includes(env.LPM_PUBLIC_BOUNTIES),'unknown directory setting');
  const directory = env.LPM_PUBLIC_BOUNTIES === '1';
  if (!directory && market == null && config == null) return null;
  check(cfg.cluster === MAINNET && address(market) && address(config) && market !== config &&
    cfg.market === market && cfg.config === config, 'instant market, config or cluster mismatch');
  check(!env.LPM_CHAIN_FIXTURE && cfg.rpc && address(env.LPM_BACKEND_KEY) && digest(envHash), 'instant requires a live RPC and pinned receipt key');
  check(uint(cfg.R) && cfg.R > 0 && uint(cfg.refuseAfter) && cfg.refuseAfter >= cfg.R &&
    uint(cfg.refuseAttempts) && cfg.refuseAttempts > 0 && uint(cfg.refuseGap), 'invalid checker time bounds');
  const post=env.LPM_VAULT_POST || null;
  check(!post || typeof post==='string' && post.length<=88 && C.b58dec(post,64).some(Boolean),'invalid funding identity');
  check(env.LPM_SEND!=='1' || post,'signing requires the enrolled Post');
  check(!directory || (post && env.LPM_PROFILE === 'offhost-mainnet'), 'directory requires explicit enrollment');
  return Object.freeze({ cluster: MAINNET, market, config, envHash, post, directory, receipt: env.LPM_BACKEND_KEY,
    reveal: cfg.R, refuseAfter: cfg.refuseAfter });
}

// Strict receipt binding, shared with the original checker. A receipt from a
// previous round cannot prove a new upload for a reused canonical address.
export function receiptVerdict(receipt, signer, rec, blockTime, reveal, instant) {
  try {
    const r = receipt?.receipt;
    if (!r || (signer && !C.verifyReceipt(receipt, signer)) || r.bounty !== rec.bounty || r.index !== rec.index ||
        r.archive_sha256 !== rec.archive_sha256 || !uint(r.uploaded) || !r.uploaded ||
        (instant && (!signer || r.uploaded < blockTime))) return 'invalid';
    return r.uploaded > blockTime + reveal ? 'late' : 'ok';
  } catch { return 'invalid'; }
}

export async function checkService({ api, pins: p, rpc, key }) {
  check(await rpc('getGenesisHash', []) === GENESIS, 'wrong cluster genesis');
  const service = await api.config();
  const live = service?.instant, p1 = firstVault(p.market,p.config,p.envHash);
  check(live?.market_sha256 === FIRST.marketSha256 && live.bounty === p1.address && live.post_signature===p.post &&
    live.env_hash===p.envHash &&
    live.package_sha256 === FIRST.archiveSha256 && live.statement_hash === FIRST.statementHash &&
    live.program_id === FIRST.programId, 'backend does not match the approved SOL challenge');
  check(service?.cluster === p.cluster && service.market_program === p.market && service.config === p.config &&
    address(service.checker) && (!key || service.checker === keyOf(key)) &&
    service.reveal_window === p.reveal && service.refuse_after === p.refuseAfter && service.receipt_key === p.receipt,
    'backend does not match pinned market and reveal rules');
  return service;
}

// A job cannot change the original posting or turn on public admission.
export function checkJob(job,p) {
  check(job?.proof == null && job?.type !== 'proof', 'wrong admission path');
  if (job?.directory != null) return D.validateJob(job,p);
  const first = firstVault(p.market,p.config,p.envHash);
  check(job?.statement_hash === FIRST.statementHash && job.env_hash === p.envHash &&
    job.statement_file === FIRST.archiveSha256 && !job.refuse, 'unapproved statement or environment');
  if (job.type === 'preflight') {
    check(job.env === FIRST.environment && !job.bounty && !job.archive_sha256, 'invalid preflight');
  } else {
    check(p.post && job.type === 'check' && job.bounty === first.address && uint(job.index) &&
      job.index < 0xffffffff && (job.lapsed ? !job.archive_sha256 : digest(job.archive_sha256)), 'unapproved submission');
  }
}

// An open solver policy must not allow a backend to schedule a build without
// a real, funded, finalized Submit and a receipt for exactly those bytes.
export async function authorizeBuild({api,pins:p,rpc},job) {
  checkJob(job,p);
  check(job.type === 'check' && !job.lapsed,'invalid build job');
  const service = await checkService({api,pins:p,rpc});
  check(!job.directory || D.enabled(p,service), 'public admission unavailable');
  check(address(service.checker),'unknown active checker');
  const ctx = {pins:p,rpc,key:{pub:C.b58dec(service.checker)}};
  const {submit} = await checkChain(ctx,job.bounty,job.index,job);
  check(C.commitment(job.bounty,submit.payee,job.archive_sha256) === submit.commitment &&
    receiptVerdict(job.upload_receipt,p.receipt,job,submit.blockTime,p.reveal,true) === 'ok',
    'uncommitted archive or invalid upload receipt');
}

// Persist a staged verdict before POST and a signed payment intent before send.
// The only writer is the existing single signer loop. Rename + fsync keeps a
// restart from observing a partially written intent or losing a completed one.
function persist(file, value) {
  const next = file + '.tmp';
  writeFileSync(next, JSON.stringify(value) + '\n', { flush: true, mode: 0o600 });
  renameSync(next, file);
  const fd = openSync(dirname(file), 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
// A local signature on the lifetime binding or pending payment. This domain
// cannot be mistaken for a Solana message, stored verdict or upload receipt.
const sealBytes = obj => Buffer.concat([Buffer.from('\xfflean-proof-market instant v1\n', 'latin1'),
  C.sha256(Buffer.from(JSON.stringify(obj)))]);
const seal = (key, value) => ({ value, signature: C.b58enc(key.sign(sealBytes(value))) });
function unseal(key, item) {
  check(typeof item?.signature === 'string' && item.signature.length <= 88 &&
    C.edVerifyRaw(key.pub, sealBytes(item.value), C.b58dec(item.signature, 64)), 'corrupt instant state');
  return item.value;
}

// The market can post a new round at a previously closed canonical address.
// Keep the finalized transaction identity and exact expiry locally, separate
// from the established signed record format served by the public API.
export function bindSubmit(signed, key, expiry, submit, directory = null) {
  check(signed?.record?.kind === 'check' && uint(expiry) && expiry && submit?.signature?.length <= 88 && C.b58dec(submit.signature, 64) &&
    uint(submit.slot) && uint(submit.blockTime), 'missing finalized Submit');
  return seal(key, { verdict: signed.verdict_hash, expiry, signature: submit.signature,
    slot: submit.slot, blockTime: submit.blockTime, ...(directory && { directory }) });
}
function binding(s, key) {
  const obj = unseal(key, s.binding);
  check(obj.verdict === s.verdict_hash && uint(obj.expiry) && obj.expiry > 0, 'wrong Submit binding');
  return obj;
}

function read(file) {
  if (!existsSync(file)) return null;
  const obj = JSON.parse(readFileSync(file, 'utf8'));
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'corrupt instant state');
  return obj;
}
const published = (copy, signed) => copy?.signed === true && copy.hash === signed.verdict_hash &&
  copy.record === JSON.stringify(signed.record) && copy.signature === signed.signature;
const valid = (s, key) => s?.checker === keyOf(key) && typeof s.signature === 'string' &&
  s.signature.length <= 88 && C.verifySigned(s);

// A lost HTTP response can mean the job is already marked done. In that case
// its immutable verdict endpoint, checked byte for byte, supplies the receipt.
// Only acknowledged records enter the signer's decision log in this mode.
export async function publishResult({ api, pins, key, state, records }, item) {
  const path = join(state, 'instant-result.json');
  const prior = read(path);
  check(!item || !prior, 'another result is awaiting acknowledgement');
  const pending = item ?? prior;
  if (!pending) return;
  const { id, signed } = pending;
  const entry = pending.binding ? { ...signed, binding: pending.binding } : signed;
  check(/^[0-9a-f]{16}$/.test(id) && valid(signed, key), 'invalid staged verdict');
  const rec = signed.record;
  if (rec.kind === 'proof') {
    check(pins.directory === true && pins.post && pins.cluster === MAINNET && rec.cluster === pins.cluster &&
      rec.market === pins.market && rec.config === pins.config && rec.env_hash === pins.envHash &&
      pending.binding == null && signed.binding == null && rec.v === 1 && ['accepted','rejected'].includes(rec.result),
      'wrong staged proof');
  } else check(rec.cluster === pins.cluster && (rec.kind === 'preflight' || matches(rec, pins)), 'wrong staged market');
  const bound = pending.binding ? binding(entry, key) : null;
  if (item) persist(path, item);
  const hash = signed.verdict_hash;
  if (item || !published(await api.verdict(hash), signed)) {
    try {
      const ack = await api.postResult(id, signed);
      check(ack?.ok === true && ack.hash === hash, 'incorrect verdict acknowledgement');
    } catch (e) {
      if (e.status === 409 && !published(await api.verdict(hash), signed)) {
        // A cached previous head may have become stale. Keep the exact verdict
        // and only replace its chain link before retrying on the next pass.
        const prev = await api.last();
        if (digest(prev) && prev !== rec.prev) {
          const revised = C.signRecord({ ...rec, prev }, key);
          persist(path, { id, signed: revised, ...(bound && { binding: bindSubmit(revised, key, bound.expiry, bound, bound.directory) }) });
        }
      }
      throw e;
    }
  }
  if (!records().some(s => s.verdict_hash === hash))
    appendFileSync(join(state, 'records.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600, flush: true });
  unlinkSync(path);
  return entry;
}

// Only this checker's signed resolutions count. A gap or a conflicting result
// cannot turn a later proof into the winner. Sort actual records, never loop
// up to an untrusted index. A paid vault is terminal, never treated as vetoed.
export function firstProof(records, p, key, bounty, expiry) {
  const byIndex = new Map();
  for (const s of records) {
    const r = s.record;
    if (!matches(r, p) || r.bounty !== bounty || !s.binding || binding(s, key).expiry !== expiry) continue;
    check(valid(s, key) && r.v === 1 && uint(r.index) && r.index < 0xffffffff &&
      ['accepted', 'rejected', 'refused', 'lapsed'].includes(r.result), 'untrusted verdict');
    const other = byIndex.get(r.index);
    check(!other || other.verdict_hash === s.verdict_hash, 'conflicting verdicts');
    byIndex.set(r.index, s);
  }
  const ordered = [...byIndex.values()].sort((a, b) => a.record.index - b.record.index);
  const position = ordered.findIndex(x => x.record.result === 'accepted');
  if (position < 0) return null;
  const accepted = ordered[position], r = accepted.record;
  const missing = ordered.slice(0, position + 1).findIndex((s, i) => s.record.index !== i);
  if (missing !== -1) return { status: 'waiting', index: r.index, reason: 'index ' + missing + ' unresolved' };
  check(digest(r.archive_sha256) && digest(r.export_sha256) && digest(r.log_sha256) &&
    ['leanchecker', 'nanoda', 'compare'].every(tool => r.tools?.[tool] === 'accept') &&
    address(r.payee) && r.commitment === C.commitment(bounty, r.payee, r.archive_sha256), 'invalid acceptance');
  return { accepted, prefix: ordered.slice(0, position + 1) };
}

function account(a, program, size) {
  check(a?.owner === program && a.executable === false && a.data?.[1] === 'base64', 'wrong account owner or encoding');
  const data = Buffer.from(a.data[0], 'base64');
  check(data.length === size && data.toString('base64') === a.data[0], 'wrong account layout');
  return data;
}

// Before processing or paying a solver, check the exact signed funding
// transaction independently. Directory jobs must also identify the most
// recent successful Post at this address in finalized transaction history.
async function funding(rpc,p,b,slot,round) {
  const post = round ? round.post : p.post;
  check(post,'the public funding transaction is not enrolled');
  const tx=await rpc('getTransaction',[post,{encoding:'json',maxSupportedTransactionVersion:1,...FIN}]);
  check(tx?.meta?.err===null && tx.transaction?.signatures?.[0]===post && uint(tx.slot) && tx.slot<=slot &&
    uint(tx.blockTime) && tx.blockTime>0 && tx.blockTime<b.expiry, 'missing finalized funding');
  const {list,keys}=instructionsOf(tx);
  const signer=keys.indexOf(b.sponsor);
  check(signer>=0 && signer<tx.transaction.message.header?.numRequiredSignatures,'missing sponsor signature');
  if (round) check(signer === 0 && tx.transaction.message.header.numRequiredSignatures === 1 &&
    tx.transaction.signatures.length === 1 && Array.isArray(tx.meta.innerInstructions) &&
    list.every(i=>i.inner ? i.program===M.SYSTEM :
      i.program===M.LIGHTHOUSE ? M.fundingAssertion(i.data,i.keys,b.sponsor,b.address) &&
        !list.some(child=>child.inner && child.top===i.top) :
      [p.market,M.SYSTEM,'ComputeBudget111111111111111111111111111111'].includes(i.program)),
    'unexpected sponsor transaction');
  const actual=list.filter(i=>!i.inner && [p.market,M.SYSTEM].includes(i.program));
  const expected=M.postCanonical({...(round || firstVault(p.market,p.config,p.envHash)),sponsor:b.sponsor}).ixs;
  expected.push(M.transfer({from:b.sponsor,to:b.address,lamports:round?.stake ?? FIRST.gross}));
  check(actual.length===expected.length && expected.every((ix,j)=>{
    const got=actual[j];
    return ix.programId===got.program && got.keys.length===ix.keys.length &&
      ix.keys.every((meta,k)=>meta.pubkey===got.keys[k]) && Buffer.from(ix.data).equals(Buffer.from(got.data));
  }),'wrong vault, funding source or stake');
  return tx.slot;
}

// The RPC supplies one finalized bank for the deployment and, for paid
// checks, the specific vault. Free publications only need the active checker.
export async function marketSnapshot({ pins: p, rpc, key }, bounty = null) {
  const addresses = bounty === null ? [p.market, p.config] : [p.market, p.config, bounty];
  const response = await rpc('getMultipleAccounts', [addresses, { encoding: 'base64', ...FIN }]);
  const [program, config, accountInfo] = response.value;
  const slot = response.context.slot;
  check(uint(slot) && program?.executable === true && program.owner === LOADER, 'market not deployed');
  const release = await verifyRelease(rpc, p.market, { bytes:FIRST.marketBytes, sha256:FIRST.marketSha256 }, slot);
  const now = await rpc('getBlockTime', [slot]);
  const c = M.decodeConfig(account(config, p.market, M.CONFIG_SIZE));
  check(uint(now) && now && c && c.delay >= MIN_DELAY && c.delay <= 2592000 && uint(c.nextFrom) &&
    (!release.authority || release.authority === M.adminAt(c,now)) && c.leanMint === FIRST.leanMint &&
    M.checkerAt(c, now) === keyOf(key), 'invalid config or inactive checker');
  return { c, now, slot, accountInfo };
}

export async function snapshot(ctx, bounty, round = null) {
  const {pins:p,rpc} = ctx;
  const {c,now,slot,accountInfo} = await marketSnapshot(ctx,bounty);
  if (accountInfo === null) return { status: 'closed' };
  const b = M.decodeBounty(account(accountInfo, p.market, M.BOUNTY_SIZE), bounty);
  check(b && b.config === p.config && [M.SOL, M.LEAN].includes(b.kind) &&
    uint(b.expiry + b.grace) && b.grace <= 7776000, 'invalid bounty');
  if (b.state === M.PAID || b.state === M.REFUNDING) return { status: 'closed' };
  check(b.state === M.OPEN, 'not open');
  if (b.expiry + b.grace <= now) return { status: 'expired' };
  const data = Buffer.from(accountInfo.data[0], 'base64');
  if (b.delay >= MIN_DELAY && b.delay <= 2592000) return { status: 'delayed', b, data, now, slot };
  const derived = round || firstVault(p.market,p.config,p.envHash);
  if (round) {
    check(p.directory && round.market === p.market && round.config === p.config &&
      b.statementHash === round.statementHash && b.envHash === round.envHash &&
      b.programId === round.programId && b.buildHash === round.buildHash &&
      M.isCanonical(p.market,bounty,b) && address(b.sponsor) && address(b.feeVault) &&
      b.sponsor !== b.feeVault, 'public vault does not match statement');
  } else check(matchesVault(derived,b), 'vault differs from the reviewed challenge');
  check(b.delay === 0 && b.kind === M.SOL && derived.address === bounty && derived.base === c.canonBase &&
    derived.baseBump === c.canonBump && !b.vault && b.refundOwner === b.sponsor, 'not an instant SOL vault');
  check(b.base >= 4120320n && uint(accountInfo.lamports) && b.base <= BigInt(accountInfo.lamports) &&
    !b.winner && !b.commitment && !b.verdictHash && !b.awardTime && !b.awardIndex, 'corrupt open vault');
  const payout = M.solPayout(accountInfo.lamports, b);
  check(b.contributed <= payout.reward, 'invalid escrow');
  const postSlot=await funding(rpc,p,b,slot,round);
  return { b, data, payout, slot, now, postSlot };
}

// Only a finalized successful invocation of the approved program can authenticate
// the index and expiry. Direct and nested instructions both carry these fields.
// Stop at Post to prevent accidentally using a previous round at the same address.
async function submission({ pins: p, rpc }, bounty, slot, index, expiry, round = null) {
  let before, found;
  for (let page = 0; page < 50; page++) {
    const rows = await rpc('getSignaturesForAddress', [bounty, { before, limit: 1000, minContextSlot: slot, ...FIN }]);
    for (const row of rows) {
      if (row.err || row.slot > slot) continue;
      const tx = await rpc('getTransaction', [row.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, ...FIN }]);
      check(tx?.meta?.err === null && tx.slot === row.slot && tx.transaction.signatures[0] === row.signature, 'incomplete finalized history');
      const marketIxs = instructionsOf(tx).list.filter(i => i.program === p.market && i.keys[1] === bounty);
      if (marketIxs.some(i => i.data[0] === 3)) {
        const subs = boundSubmits(tx,p.market).filter(s => s.bounty === bounty && s.index === index && s.expiry === expiry);
        check(subs.length <= 1, 'ambiguous Submit data');
        if (subs.length) {
          const [sub] = subs;
          check(address(sub.prover) && uint(sub.blockTime) && sub.blockTime > 0, 'invalid finalized Submit');
          check(!found, 'ambiguous posting');
          found = { ...sub, slot: row.slot, signature: row.signature };
          if (!round) return found;
        }
      }
      if (marketIxs.some(i => i.data[0] === 2)) {
        check(round && row.signature === round.post && found, 'Submit missing in current vault');
        return found;
      }
    }
    if (rows.length < 1000) break;
    before = rows.at(-1).signature;
  }
  C.fail('finalized Submit not found');
}

// S1 for a pinned service. The caller still enforces the upload, authorization,
// kernel and comparison rules in sign.mjs, including refusal and lapse timing.
export async function checkChain(ctx, bounty, index, job) {
  check(job?.proof == null && job?.type !== 'proof', 'not a paid submission');
  check(await ctx.rpc('getGenesisHash', []) === GENESIS, 'wrong cluster genesis');
  check(address(bounty) && uint(index), 'invalid bounty or index');
  const round = job?.directory ? D.validateJob(job,ctx.pins) : null;
  const s = await snapshot(ctx, bounty, round);
  check(!s.status && s.b && index < s.b.submissions && s.payout.reward >= (round?.stake ?? FIRST.gross), 'inactive or missing submission');
  if (round) check(job.index === index && D.signedUpload(job.statement_auth,s.b.statementHash,s.b.sponsor),
    'unauthorized posting wallet');
  const submit = await submission(ctx, bounty, s.slot, index, s.b.expiry, round);
  check(submit.slot>=s.postSlot,'submission predates funding');
  return { now: s.now, owner: ctx.pins.market, data: s.data, submit };
}

async function verifyPrefix(ctx, prefix, { b, slot, now, postSlot }, round) {
  const { pins: p, key, api, rpc } = ctx;
  // Exact signatures were sealed during S1. Re-read those transactions at
  // finality without rescanning every unrelated transfer to the vault.
  const history = new Map();
  for (const s of prefix) {
    const r = s.record, link = binding(s, key);
    check((link.directory?.post_signature ?? null) === (round?.post ?? null), 'mixed postings');
    if (!history.has(link.signature)) {
      const tx = await rpc('getTransaction', [link.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, ...FIN }]);
      check(tx?.meta?.err === null && tx.slot <= slot && tx.slot === link.slot &&
        tx.transaction.signatures[0] === link.signature, 'missing finalized transaction');
      history.set(link.signature, tx);
    }
    const tx = history.get(link.signature);
    const subs = boundSubmits(tx,p.market).filter(x=>x.bounty === b.address && x.index === r.index && x.expiry === b.expiry);
    check(subs.length === 1 && address(subs[0].prover), 'invalid Submit signer or posting');
    const [sub] = subs;
    check(r.index < b.submissions && link.expiry === b.expiry && link.slot === tx.slot && link.slot>=postSlot &&
      link.blockTime === sub.blockTime && sub.commitment === r.commitment &&
      sub.payee === r.payee && r.statement_hash === b.statementHash && r.env_hash === b.envHash &&
      r.env_hash === p.envHash && r.build_hash === (b.buildHash ?? ''), 'verdict and finalized Submit differ');
    if (r.result === 'lapsed') check(now > sub.blockTime + p.reveal, 'reveal window still open');
    if (r.result === 'refused') check(r.reason === 'bad-payee' ||
      (['not-invited', 'no-verdict', 'over-budget'].includes(r.reason) && now >= sub.blockTime + p.refuseAfter),
      'invalid or premature refusal');
    check(published(await api.verdict(s.verdict_hash), s), 'missing published verdict');
  }
}

// The exact on-chain guard is bExpiry (u64), appended to Award for an instant
// vault only. Release draws from the bounty and credits the snapshotted fee
// vault. No signer transfer, token account creation or fallback Award is added.
export function bundle(p, checker, b, accepted) {
  const r = accepted.record;
  const names = [b.address, r.payee, b.sponsor, b.feeVault];
  check(matches(r, p) && r.bounty === b.address && b.config === p.config && b.kind === M.SOL &&
    b.state === M.OPEN && b.delay === 0 && M.isCanonical(p.market, b.address, b) &&
    names.every(address) && new Set(names).size === names.length && !names.includes(p.market) &&
    !names.includes(p.config) && ![b.address, r.payee].includes(checker), 'ineligible payment accounts');
  const award = M.award({ market: p.market, checker, config: p.config, bounty: b.address, payee: r.payee,
    index: r.index, commitment: r.commitment, verdictHash: accepted.verdict_hash, expectedExpiry: b.expiry });
  check(award.data.length === 77 && Buffer.from(award.data).readBigUInt64LE(69) === BigInt(b.expiry), 'missing expiry guard');
  const release = M.releaseSol({ market: p.market, bounty: b.address, winner: r.payee, feeVault: b.feeVault, sponsor: b.sponsor });
  return [award, release];
}

export function unsignedTx(ixs, checker, blockhash = M.SYSTEM) {
  return buildTransaction(ixs, checker, blockhash, [{ publicKey: checker, sign: () => Buffer.alloc(64) }]);
}

export function payeeSimulation(checker, rec, expectedExpiry) {
  const ix = M.award({ ...rec, checker, verdictHash: '00'.repeat(32), expectedExpiry });
  return unsignedTx([ix], checker).bytes;
}

const serial = p => [p.cluster, p.market, p.config, p.bounty, p.expiry].join(':');
const inFlight = new Set();
const fileFor = (state, work) => join(state, 'instant', C.hex(C.sha256(serial(work))) + '.json');

// Nothing is resubmitted on an ambiguous response until a *finalized* block
// height is beyond the old blockhash and the signature was checked in history.
async function reconcile({ rpc, key }, file, work) {
  const prior = read(file);
  if (!prior) return null;
  const saved = unseal(key, prior);
  check(serial(saved) === serial(work), 'wrong saved payout');
  if (saved.status === 'paid') return saved;
  check(saved.status === 'sent' && uint(saved.expires) && saved.signature?.length <= 88 &&
    C.b58dec(saved.signature, 64), 'invalid pending transaction');
  const height = await rpc('getBlockHeight', [FIN]);
  check(uint(height), 'invalid finalized height');
  const response = await rpc('getSignatureStatuses', [[saved.signature], { searchTransactionHistory: true }]);
  const status = response.value[0];
  if (status?.confirmationStatus === 'finalized') {
    check(uint(status.slot) && (status.err === null || typeof status.err === 'string' ||
      (status.err && typeof status.err === 'object')), 'malformed finalized status');
    if (status.err) return null;
    const paid = { ...saved, status: 'paid', slot: status.slot };
    persist(file, seal(key, paid));
    return paid;
  }
  if (status === null && height > saved.expires) return null;
  return { ...saved, status: 'unconfirmed' };
}

// One asynchronous pass. Tests provide an in-memory signer, mock RPC and mock
// service. The real caller also checks the policy and backend before its jobs.
export async function payOnce(ctx, work) {
  const { rpc, state, pins: p, key, records, send } = ctx;
  const { bounty, expiry } = work;
  check(address(bounty) && uint(expiry) && expiry > 0 && p.cluster === MAINNET &&
    serial(work) === serial({ ...p, bounty, expiry }), 'wrong payment scope');
  const lock = serial(work);
  if (inFlight.has(lock)) return { status: 'busy' };
  inFlight.add(lock);
  try {
    const file = fileFor(state, work);
    const ordered = firstProof(records(), p, key, bounty, expiry);
    if (!ordered || ordered.status) return ordered;
    const { accepted, prefix } = ordered;
    const info = { ...work, index: accepted.record.index, verdict_hash: accepted.verdict_hash };
    const service = await checkService(ctx);
    const directory = binding(accepted,key).directory;
    check(!directory || D.enabled(p,service), 'public admission unavailable');
    const round = directory ? D.derive(p,directory,accepted.record.statement_hash) : null;
    const prior = await reconcile(ctx, file, work);
    if (prior) return prior;
    const current = await snapshot(ctx, bounty, round);
    if (current.status) return { status: current.status };
    const { b, slot, payout } = current;
    if (b.expiry !== expiry) return { status: 'superseded' };
    if (payout.reward < (round?.stake ?? FIRST.gross)) return { status: 'unfunded' };
    await verifyPrefix(ctx, prefix, current,round);
    const latest=await submission(ctx,bounty,slot,accepted.record.index,b.expiry,round);
    check(latest.signature===binding(accepted,key).signature,'award belongs to an earlier posting');
    const checker = keyOf(key);
    const ixs = bundle(p, checker, b, accepted);
    if (send !== true) return { ...info, status: 'due' };
    const recent = await rpc('getLatestBlockhash', [{ ...FIN, minContextSlot: slot }]);
    const { blockhash, lastValidBlockHeight: expires } = recent.value;
    check(address(blockhash) && uint(expires) && uint(recent.context.slot) && recent.context.slot >= slot, 'invalid finalized blockhash');
    // A simulation gets no valid signature. Disk state must be durable before
    // anyone else gets a valid signed transaction, even the simulation node.
    const dry = unsignedTx(ixs, checker, blockhash);
    const sim = await rpc('simulateTransaction', [dry.bytes.toString('base64'),
      { encoding: 'base64', sigVerify: false, minContextSlot: slot, ...FIN }]);
    check(sim?.value?.err === null, 'atomic payment simulation failed');
    const t = buildTransaction(ixs, checker, blockhash, [{ publicKey: checker, sign: key.sign }]);
    const intent = { ...info, signature: t.signature, expires, status: 'sent' };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    persist(file, seal(key, intent));
    const sent = await rpc('sendTransaction', [t.bytes.toString('base64'),
      { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', minContextSlot: slot }]);
    check(sent === intent.signature, 'unconfirmed submission');
    return intent;
  } finally { inFlight.delete(lock); }
}

export function workFor(s, { pins, key }) {
  const r = s.record;
  if (!matches(r, pins) || r.result !== 'accepted' || !s.binding) return null;
  const { expiry } = binding(s, key);
  return { cluster: pins.cluster, market: pins.market, config: pins.config, bounty: r.bounty, expiry };
}

// Rebuild this in-memory queue from the durable signed journal at startup.
// Run even without fresh uploads and immediately on every new resolution.
export function payoutQueue(ctx, report) {
  const pending = new Map(), last = new Map();
  const include = s => {
    if (s?.record?.kind !== 'check' || s.checker !== keyOf(ctx.key)) return;
    try {
      const work = workFor(s, ctx);
      if (!work) return;
      // A paid journal entry needs neither history reads nor backend calls on
      // restart. Never trust a terminal marker without its local signature.
      const prior = read(fileFor(ctx.state, work));
      if (prior) {
        const saved = unseal(ctx.key, prior);
        if (saved.status === 'paid' && serial(saved) === serial(work)) return;
      }
      pending.set(serial(work), work);
    } catch { report('unknown', { status: 'invalid local binding' }); }
  };
  for (const s of ctx.records()) if (s.record?.kind === 'check') include(s);
  async function run(bounty) {
    for (const [id, work] of pending) {
      if (bounty && bounty !== work.bounty) continue;
      try {
        const result = await payOnce(ctx, work);
        if (result && last.get(id) !== result.status) report(work.bounty, result);
        if (['paid', 'closed', 'expired', 'superseded'].includes(result?.status)) {
          pending.delete(id); last.delete(id);
        } else last.set(id, result?.status);
      } catch (e) {
        const reason = e instanceof Hold ? e.message : 'awaiting verified state';
        if (last.get(id) !== reason) report(work.bounty, { status: 'pending recheck', reason });
        last.set(id, reason);
      }
    }
  }
  return { include, run };
}
