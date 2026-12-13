// Entirely offline. Inputs are synthetic host and daemon facts, ephemeral local
// files and stubbed HTTP responses. No identity, service or Docker probes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs';
import * as C from '../common.mjs';
import * as O from '../offhost.mjs';
import { fixture, options } from '../ready.mjs';

const key = n => C.b58enc(Buffer.alloc(32, n));
const hash = n => C.hex(C.sha256(Buffer.from('fixture ' + n)));
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
import { FIRST } from '../../web/src/firstVault.js';
function candidate(role) {
  const approval = {
    version: 1, role, uid: 1500, build_host: O.machineDigest('1'.repeat(32)), sign_host: O.machineDigest('2'.repeat(32)),
    api: 'https://worker.example.org', market: key(4), config: key(5), receipt: key(6),
    digest: 'sha256:' + hash(7), environment: FIRST.environment,
    ...(role === 'sign' && { state: '/var/lib/worker-state', state_id: hash(8) }),
  };
  const e = {
    LPM_PROFILE: 'offhost-mainnet', LPM_CLUSTER: 'mainnet-beta', LPM_ALLOW: 'open',
    LPM_MARKET: approval.market, LPM_INSTANT_MARKET: approval.market,
    LPM_CONFIG: approval.config, LPM_INSTANT_CONFIG: approval.config,
    LPM_API: approval.api, LPM_RPC: 'https://endpoint.example.org/', LPM_BACKEND_KEY: approval.receipt,
    LPM_ENV: approval.environment, LPM_IMAGE: 'ghcr.io/lean-client/lean-proof-env@' + approval.digest,
    DOCKER_HOST: 'unix:///run/user/1500/docker.sock',
    ...(role === 'build' ? { LPM_BUILD_TOKEN_FILE: 'build credential' } :
      { LPM_SIGN_TOKEN_FILE: 'sign credential', LPM_KEY: 'signer only', LPM_STATE: approval.state }),
  };
  const host = {
    uid: 1500, euid: 1500, machine: approval[role + '_host'],
    dockerGroup: false, rootfulSocket: false, envDigest: approval.digest,
  };
  return { role, e, approval, host };
}

test('ordinary legacy local devnet stays local, while partially configured public workers fail closed', () => {
  for (const role of ['build', 'sign']) {
    assert.equal(O.localProfile(role, {}), null);
    assert.equal(O.localProfile(role, { LPM_CLUSTER: 'devnet', LPM_ALLOW: 'open' }), null);
    assert.throws(()=>O.localProfile(role, { LPM_CLUSTER: 'mainnet-beta', LPM_ALLOW: 'invited' }));
  }
  for (const bad of [
    { LPM_PROFILE: '' }, { LPM_PROFILE: 'devnet' }, { LPM_INSTANT_MARKET: '' }, { LPM_INSTANT_CONFIG: key(1) },
    { LPM_SIGN_TOKEN_FILE: 'fixture' }, { LPM_BUILD_TOKEN_FILE: 'fixture' },
    { LPM_CLUSTER: 'mainnet-beta', LPM_ALLOW: 'open' },
    { LPM_CLUSTER: 'mainnet-beta', LPM_ALLOW: 'open', LPM_CHAIN_FIXTURE: 'fixture' },
  ]) assert.throws(() => O.requested(bad));
  assert.equal(O.requested(candidate('build').e), true);
  assert.throws(() => O.requested(candidate('sign').e, false));
});

test('the handoff host is denied before identity reads, even when its marker is inaccessible', () => {
  const missing = () => { throw Object.assign(Error('missing'), { code: 'ENOENT' }); };
  O.rejectHandoffHost(missing);
  assert.throws(() => O.rejectHandoffHost(() => ({})));
  assert.throws(() => O.rejectHandoffHost(path => path.endsWith('.md') ? missing() : {}));
  assert.throws(() => O.rejectHandoffHost(() => { throw Object.assign(Error('unreadable'), { code: 'EACCES' }); }));
  for (const id of ['', '0'.repeat(32), 'not a machine identity']) assert.throws(() => O.machineDigest(id));
});

test('both approved roles require separate matched machine identities, user IDs and the same pinned deployment', () => {
  for (const role of ['build', 'sign']) {
    const { e, approval: a, host } = candidate(role);
    O.validateEnrollment(role, e, a, host);
    const post='2'.repeat(88);
    assert.throws(()=>O.validateEnrollment(role,{...e,LPM_VAULT_POST:post},a,host));
    assert.throws(()=>O.validateEnrollment(role,{...e,LPM_SEND:'1'},a,host));
    O.validateEnrollment(role,{...e,LPM_VAULT_POST:post},{...a,post},host);
    const publicEnv = {...e,LPM_VAULT_POST:post,LPM_PUBLIC_BOUNTIES:'1'};
    const publicHost = {...a,post,public_bounties:true};
    O.validateEnrollment(role,publicEnv,publicHost,host);
    assert.throws(()=>O.validateEnrollment(role,publicEnv,{...a,post},host));
    assert.throws(()=>O.validateEnrollment(role,{...e,LPM_VAULT_POST:post},publicHost,host));
    assert.throws(()=>O.validateEnrollment(role,{...publicEnv,LPM_PUBLIC_BOUNTIES:'yes'},publicHost,host));
    const other = role === 'build' ? 'sign' : 'build';
    for (const change of [
      { version: 2 }, { role: other }, { uid: 1 }, { build_host: a.sign_host }, { sign_host: a.build_host },
      { sign_host: '' }, { build_host: '' }, { api: 'https://wrong.example.org' }, { market: key(20) },
      { config: key(10) }, { receipt: key(8) }, { environment: 'other' }, { digest: 'sha256:' + hash(9) },
    ]) assert.throws(() => O.validateEnrollment(role, e, { ...a, ...change }, host));
    for (const change of [
      { machine: a[other + '_host'] }, { machine: hash(40) }, { uid: 0 }, { euid: 0 },
      { dockerGroup: true }, { rootfulSocket: true }, { envDigest: 'sha256:' + hash(10) },
    ]) assert.throws(() => O.validateEnrollment(role, e, a, { ...host, ...change }));
    for (const change of [
      { LPM_PROFILE: 'legacy' }, { LPM_CLUSTER: 'devnet' }, { LPM_ALLOW: 'file' },
      { LPM_MARKET: key(10) }, { LPM_CONFIG: key(12) }, { LPM_INSTANT_CONFIG: key(10) },
      { LPM_INSTANT_MARKET: key(11) }, { LPM_BACKEND_KEY: key(22) }, { LPM_API: 'https://other.example.org' },
      { LPM_RPC: 'http://endpoint.example.org' }, { LPM_RPC: 'https://user@rpc.example.org' },
      { LPM_BUILD_TIMEOUT: '3601' }, { LPM_KERNEL_TIMEOUT: '0' }, { LPM_EXPORT_CAP: '268435457' },
      { LPM_MEM: '24g' }, { TMPDIR: '/other' }, { DOCKER_HOST: 'unix:///run/docker.sock' }, { DOCKER_HOST: 'tcp://localhost:2375' },
      { LPM_IMAGE: 'local:latest' }, { LPM_IMAGE: 'registry.example.org/image@' + a.digest },
    ]) assert.throws(() => O.validateEnrollment(role, { ...e, ...change }, a, host));
    for (const field of ['LPM_TOKEN', 'LPM_TOKEN_FILE', 'LPM_CHAIN_FIXTURE', 'LPM_LOCK', 'LPM_OTHER_RPC',
      'LPM_CGROUP', 'LPM_ONCE', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS', 'NODE_OPTIONS', 'LD_PRELOAD',
      'CHECKER_TOKEN', 'CHECKER_BUILD_TOKEN', 'CHECKER_SIGN_TOKEN', 'RECEIPT_KEY', 'CRANK_KEY', 'BUYBACK_KEY'])
      assert.throws(() => O.validateEnrollment(role, { ...e, [field]: '' }, a, host));
  }
});

test('a builder cannot have signer or state credentials, nor can one signer hold both service tokens', () => {
  const b = candidate('build'), s = candidate('sign');
  for (const field of ['LPM_SIGN_TOKEN_FILE', 'LPM_KEY', 'LPM_SEND', 'LPM_STATE'])
    assert.throws(() => O.validateEnrollment('build', { ...b.e, [field]: 'forbidden' }, b.approval, b.host));
  for (const change of [{ LPM_SIGN_TOKEN_FILE: '' }, { LPM_BUILD_TOKEN_FILE: 'x' }, { LPM_KEY: '' },
    { LPM_STATE: '/tmp' }, { LPM_SEND: 'yes' }, { LPM_KEY: s.e.LPM_SIGN_TOKEN_FILE }])
    assert.throws(() => O.validateEnrollment('sign', { ...s.e, ...change }, s.approval, s.host));
  assert.throws(() => O.validateEnrollment('sign', s.e, { ...s.approval, state_id: '' }, s.host));
});

test('rootless Docker, effective cgroup controls, root-owned runsc path and exact local image digest are mandatory', () => {
  const image = candidate('build').e.LPM_IMAGE;
  const info = { SecurityOptions: ['name=rootless'], CgroupVersion: '2', CgroupDriver: 'systemd',
    MemoryLimit: true, SwapLimit: true, PidsLimit: true, CpuCfsQuota: true, Runtimes: { runsc: { path: '/usr/bin/runsc' } } };
  assert.equal(O.validateRuntime(info, [image], image), '/usr/bin/runsc');
  for (const change of [
    { SecurityOptions: 'name=rootless' }, { SecurityOptions: [] }, { SecurityOptions: ['name=seccomp'] }, { CgroupVersion: '1' },
    { CgroupDriver: 'none' }, { MemoryLimit: false }, { SwapLimit: false }, { PidsLimit: false },
    { CpuCfsQuota: false }, { Runtimes: {} }, { Runtimes: { runsc: { path: '/usr/bin/runc' } } },
    { Runtimes: { runsc: { path: '/usr/bin/runsc', runtimeArgs: ['--override'] } } },
  ]) assert.throws(() => O.validateRuntime({ ...info, ...change }, [image], image));
  for (const digests of [[], null, ['other@sha256:' + hash(7)]]) assert.throws(() => O.validateRuntime(info, digests, image));
});

test('a persistent and matched private signer volume is mandatory, with one writer and no stale lock after exit', () => {
  const { approval } = candidate('sign');
  const volume = { path: approval.state, uid: approval.uid, mode: 0o700, id: approval.state_id, fs: 0xef53 };
  O.validateVolume(approval, volume);
  for (const change of [{ uid: 0 }, { mode: 0o755 }, { id: hash(12) }, { path: '/tmp' },
    { fs: 0x01021994 }, { fs: 0x794c7630 }, { fs: 0x858458f6 }]) assert.throws(() => O.validateVolume(approval, { ...volume, ...change }));
  const path = mkdtempSync('/tmp/offhost-lock-');
  let fd;
  try {
    fd = O.lockState(path);
    assert.throws(() => O.lockState(path));
    closeSync(fd); fd = undefined;
    fd = O.lockState(path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmdirSync(path);
  }
});

test('the authenticated role endpoint and public service must match before polling', () => {
  for (const role of ['build', 'sign']) {
    const worker = candidate(role), a = worker.approval;
    const info = { role, cluster: 'mainnet-beta', market_program: a.market, config: a.config };
    const service = { ...info, receipt_key: a.receipt, checking: 'open',
      instant:{post_signature:null,market_sha256:FIRST.marketSha256,env_hash:hash(7)} };
    O.validateRole(worker, info, service, genesis);
    for (const change of [{ role: 'legacy' }, { role: role === 'build' ? 'sign' : 'build' }, { cluster: 'devnet' },
      { market_program: key(54) }, { config: key(55) }]) assert.throws(() => O.validateRole(worker, { ...info, ...change }, service, genesis));
    for (const change of [{ cluster: 'devnet' }, { receipt_key: key(55) }, { checking: 'allow-list' }])
      assert.throws(() => O.validateRole(worker, info, { ...service, ...change }, genesis));
    assert.throws(() => O.validateRole(worker, info, service, 'other'));
  }
});

test('offhost API client refuses cross-role calls and redirects, and sends no bearer on public paths', async t => {
  const calls = [], origin = 'https://worker.example.org', id = '1234567890abcdef', token = 'a'.repeat(52);
  const file = Buffer.from('fixture'), h = C.hex(C.sha256(file));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.ok(url.startsWith(origin + '/'));
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, url.startsWith(origin + '/internal/') ? 'Bearer ' + token : undefined);
    if (url.includes('/files/')) return new Response(file);
    return Response.json({ jobs: [], log_sha256: h, export_sha256: null });
  });
  for (const role of ['build', 'sign']) {
    const api = C.api(origin, token, role);
    await api.role(); await api.jobs(role); await api.config(); await api.file(h);
    const exportJob = () => api.postExport(id, { exitCode: 1, log: file, exp: Buffer.alloc(0) });
    const resultJob = () => api.postResult(id, {});
    if (role === 'build') { await exportJob(); await api.verdict(h); await assert.rejects(api.last(), /capability/); }
    else { await resultJob(); await api.last(); await api.verdict(h); }
    const before = calls.length;
    await assert.rejects(role === 'build' ? resultJob() : exportJob(), /capability/);
    await assert.rejects(api.jobs(role === 'build' ? 'sign' : 'build'), /capability/);
    await assert.rejects(api.allow([]), /capability/);
    await assert.rejects(api.file('../jobs'), /capability/);
    assert.equal(calls.length, before);
  }
});

test('commissioning exercises are fixed, role-limited, unsigned and make no request by default', () => {
  for (const role of ['build','sign']) {
    const {e} = candidate(role);
    assert.deepEqual(options([role],e),{role,connected:false});
    assert.deepEqual(options([role,'--connected'],e),{role,connected:true});
    for (const args of [[],['other'],[role,'--send'],[role,'file'],[role,'--connected','extra']])
      assert.throws(()=>options(args,e));
    assert.throws(()=>options([role],{...e,LPM_SEND:'1'}));
    assert.throws(()=>options([role],{}));
  }
  const {statement,solution} = fixture();
  assert.equal(C.manifestHash(statement),C.manifestHash(fixture().statement));
  assert.equal(C.bountyJson(statement).program,null);
  assert.deepEqual(C.lintFiles(statement),[]);
  assert.equal(solution.length,1);
  assert.equal(solution[0].path,'Solution.lean');
  assert.match(solution[0].data.toString(),/True.intro/);
  for (const file of ['build.sh','sandbox.sh']) {
    const src = readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.match(src,/node "\$here\/offhost.mjs" host \|\| exit 125/);
  }
});

test('solution elaboration belongs only to the builder, preflight and kernels only to the signer', () => {
  assert.equal(O.roleForCommand(['sh', '/checker/build.sh', 'solution']), 'build');
  for (const argv of [['sh', '/checker/build.sh', 'statement'], ['leanchecker'], ['nanoda_bin'], ['con-ron'],
    ['lean', '--run', '/checker/Standard.lean'], ['lean', '--run', '/compare/Compare.lean']])
    assert.equal(O.roleForCommand(argv), 'sign');
  for (const argv of [[], ['bash'], ['sh /checker/build.sh solution'], ['lean', '--run', 'Solution.lean'], ['sh', '/checker/build.sh', 'custom']])
    assert.throws(() => O.roleForCommand(argv));
  const shell = readFileSync(new URL('../sandbox.sh', import.meta.url), 'utf8');
  for (const flag of ['--runtime=runsc', '--pull=never', '--network none', '--read-only', '--cap-drop ALL',
    '--security-opt no-new-privileges', '--user 65534:65534', '--pids-limit 512', '/usr/bin/env -i',
    'offhost.mjs" sandbox', '{{.HostConfig.Runtime}}', '--memory-swap', '--cpus']) assert.ok(shell.includes(flag));
  assert.doesNotMatch(shell, /\bpkill\b/);
});

test('public health headers are independent of the original funding signal',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async (_url,{headers})=>{
    requests.push(headers);
    return Response.json({jobs:[]});
  });
  const post='2'.repeat(88),checker=key(9);
  for (const role of ['sign','build']) {
    const api=C.api('https://worker.example.org','fixture',role);
    await api.jobs(role,1,{checker,post});
    const legacy=requests.pop();
    assert.equal(legacy['x-vault-post'],post);
    assert.equal(legacy['x-directory-version'],undefined);
    await api.jobs(role,1,{checker,post,free:true});
    assert.equal(requests.pop()['x-free-proof-version'],undefined);
    for (const ready of [{checker,directory:true,post},{checker,directory:true}]) {
      await api.jobs(role,1,ready);
      const h=requests.pop();
      assert.equal(h['x-vault-post'],ready.post);
      assert.equal(h['x-vault-checker'],role==='sign' && ready.post ? checker : undefined);
      assert.equal(h['x-directory-version'],'1');
      assert.equal(h['x-directory-checker'],role==='sign' ? checker : undefined);
      assert.equal(h['x-free-proof-version'],undefined);
      await api.jobs(role,1,{...ready,free:true});
      assert.equal(requests.pop()['x-free-proof-version'],'1');
    }
  }
  await C.api('https://worker.example.org','fixture').jobs('build',1,{directory:true,free:true});
  assert.equal(requests.pop()['x-free-proof-version'],undefined);
  await C.api('https://worker.example.org','fixture','sign').jobs('sign',1,{directory:true,free:true});
  assert.equal(requests.pop()['x-free-proof-version'],undefined);
});

test('capped file reads reject an overlong response before it can become a worker input',async t=>{
  const data = Buffer.from('synthetic');
  t.mock.method(globalThis,'fetch',async()=>new Response(data));
  const api = C.api('https://worker.example.org','fixture','build');
  const hash = C.hex(C.sha256(data));
  assert.deepEqual(await api.file(hash,data.length),data);
  await assert.rejects(api.file(hash,data.length-1),/size limit/);
  await assert.rejects(api.file('0'.repeat(64),data.length),/hash mismatch/);
});
