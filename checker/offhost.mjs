// Opt-in enrollment and startup checks for the two dedicated external hosts.
// Imports do no probing. The legacy development profile is left alone.
import { accessSync, constants, lstatSync, realpathSync, readFileSync, statfsSync,
  openSync, closeSync } from 'node:fs';
import { isIP } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './common.mjs';
import { FIRST } from '../web/src/firstVault.js';
import { verifyRelease } from './release.mjs';

const PROFILE = 'offhost-mainnet';
const MAINNET = 'mainnet-beta';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const APPROVAL = '/etc/lean-proof-market/offhost.json';
const IMAGE = 'ghcr.io/lean-client/lean-proof-env@';
const ROOT_TOOLS = { PATH: '/usr/bin:/bin', HOME: '/nonexistent' };
const ensure = (ok, message) => { if (!ok) throw new Error('offhost: ' + message); };
const hex = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s) && !/^0+$/.test(s);
const exists = (e, field) => Object.hasOwn(e, field);
const absent = (e, fields) => fields.every(k => !exists(e, k));
const pub = s => {
  try { return typeof s === 'string' && s.length <= 44 && C.b58dec(s).some(b => b !== 0); } catch { return false; }
};

export function requested(e, service = true) {
  const selected = exists(e, 'LPM_PROFILE');
  const pinned = !absent(e, ['LPM_INSTANT_MARKET', 'LPM_INSTANT_CONFIG', 'LPM_BUILD_TOKEN_FILE', 'LPM_SIGN_TOKEN_FILE', 'LPM_PUBLIC_BOUNTIES']);
  const livePublic = service && e.LPM_CLUSTER === MAINNET;
  if (!selected && !pinned && !livePublic) return false;
  ensure(service && e.LPM_PROFILE === PROFILE, 'the dedicated service profile is required');
  return true;
}

export function machineDigest(id) {
  ensure(/^[0-9a-f]{32}$/.test(id) && !/^0+$/.test(id), 'missing stable machine identity');
  return C.hex(C.sha256(Buffer.from('lean-proof-market offhost v1\n' + id)));
}

// An unreadable marker is a refusal too. Do this before opening any machine
// identity, enrollment, service credential, state directory or Docker socket.
export function rejectHandoffHost(stat = lstatSync) {
  for (const marker of ['/home/ubuntu/HANDOFF-2026-12-12.md', '/home/ubuntu/handoff-files']) {
    try { stat(marker); }
    catch (e) { if (e.code === 'ENOENT') continue; }
    ensure(false, 'the handoff host cannot run public workers');
  }
}

function secureOrigin(value, originOnly = true) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && (!originOnly || u.origin === value) && !u.username && !u.password &&
      !isIP(u.hostname) && u.hostname.includes('.') && !/\.(?:internal|lan|localhost|local)$/.test(u.hostname);
  } catch { return false; }
}

export function validateEnrollment(role, e, a, host) {
  ensure(role === 'build' || role === 'sign', 'unknown worker role');
  const bounded = (n, max) => n == null || (/^[1-9][0-9]*$/.test(n) && Number(n) <= max);
  ensure(bounded(e.LPM_BUILD_TIMEOUT, 3600) && bounded(e.LPM_KERNEL_TIMEOUT, 3600) &&
    bounded(e.LPM_EXPORT_CAP, 268435456) && /^([1-9]|1[0-6])g$/.test(e.LPM_MEM ?? '16g') &&
    [e.TMPDIR, e.TMP, e.TEMP].every(d => d == null || d === '/tmp'), 'invalid sandbox limits or scratch path');
  ensure(a?.version === 1 && a.role === role && host.uid > 0 && a.uid === host.uid &&
    host.euid === host.uid && !host.dockerGroup && !host.rootfulSocket, 'unapproved service identity');
  ensure(hex(a.build_host) && hex(a.sign_host) && a.build_host !== a.sign_host &&
    a[role + '_host'] === host.machine, 'separate approved machines required');
  ensure(e.LPM_PROFILE === PROFILE && e.LPM_CLUSTER === MAINNET && e.LPM_ALLOW === 'open' &&
    pub(a.market) && pub(a.config) && a.market !== a.config && pub(a.receipt) &&
    a.market === e.LPM_MARKET && a.market === e.LPM_INSTANT_MARKET &&
    a.config === e.LPM_CONFIG && a.config === e.LPM_INSTANT_CONFIG &&
    a.receipt === e.LPM_BACKEND_KEY, 'wrong deployment pins');
  ensure([undefined,'0','1'].includes(e.LPM_PUBLIC_BOUNTIES) &&
    [undefined,false,true].includes(a.public_bounties) &&
    (e.LPM_PUBLIC_BOUNTIES === '1') === (a.public_bounties === true) &&
    (!a.public_bounties || a.post), 'public bounties require separate host enrollment');
  const post = a.post || null;
  ensure(post === (e.LPM_VAULT_POST || null) && (!post ||
    typeof post === 'string' && post.length <= 88 && C.b58dec(post,64).some(Boolean)) &&
    (e.LPM_SEND !== '1' || post), 'approved public funding transaction required');
  ensure(secureOrigin(a.api) && a.api === e.LPM_API && secureOrigin(e.LPM_RPC, false), 'unapproved service origin');
  ensure(e.LPM_ENV === a.environment && a.environment === FIRST.environment &&
    typeof a.digest === 'string' && a.digest.startsWith('sha256:') && hex(a.digest.slice(7)) &&
    a.digest === host.envDigest && e.LPM_IMAGE === IMAGE + a.digest, 'wrong environment or image');
  ensure(e.DOCKER_HOST === 'unix:///run/user/' + host.uid + '/docker.sock', 'local rootless Docker socket required');
  ensure(absent(e, ['LPM_TOKEN', 'LPM_TOKEN_FILE', 'LPM_CHAIN_FIXTURE', 'LPM_ONCE', 'LPM_OTHER_CLUSTER',
    'LPM_OTHER_RPC', 'LPM_LOCK', 'LPM_LOCKED', 'LPM_CGROUP', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS',
    'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_API_VERSION', 'CHECKER_TOKEN', 'CHECKER_BUILD_TOKEN',
    'CHECKER_SIGN_TOKEN', 'RECEIPT_KEY', 'CRANK_KEY', 'BUYBACK_KEY', 'BASH_ENV', 'ENV', 'NODE_OPTIONS',
    'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH']), 'legacy, mixed or unsafe settings');
  if (role === 'build') {
    ensure(e.LPM_BUILD_TOKEN_FILE && absent(e, ['LPM_SIGN_TOKEN_FILE', 'LPM_KEY', 'LPM_SEND', 'LPM_STATE']) &&
      !a.state && !a.state_id, 'builder must have only a build credential');
  } else {
    ensure(e.LPM_SIGN_TOKEN_FILE && e.LPM_KEY && e.LPM_SIGN_TOKEN_FILE !== e.LPM_KEY &&
      absent(e, ['LPM_BUILD_TOKEN_FILE']) && [undefined, '0', '1'].includes(e.LPM_SEND), 'invalid signer credentials');
    ensure(typeof a.state === 'string' && /^\/var\/lib\/[a-zA-Z0-9._/-]+$/.test(a.state) &&
      e.LPM_STATE === a.state && hex(a.state_id), 'persistent signer state required');
  }
}

export function validateRuntime(info, digests, image) {
  ensure(Array.isArray(info?.SecurityOptions) && info.SecurityOptions.includes('name=rootless') && info.CgroupVersion === '2' &&
    info.CgroupDriver === 'systemd' && info.MemoryLimit === true && info.SwapLimit === true &&
    info.PidsLimit === true && info.CpuCfsQuota === true, 'rootless Docker with cgroup v2 limits required');
  const runsc = info.Runtimes?.runsc;
  ensure(['/usr/bin/runsc', '/usr/local/bin/runsc'].includes(runsc?.path) &&
    (runsc.runtimeArgs == null || (Array.isArray(runsc.runtimeArgs) && !runsc.runtimeArgs.length)),
    'the runsc runtime must be registered without overrides');
  ensure(Array.isArray(digests) && digests.includes(image), 'the approved local image is missing');
  return runsc.path;
}

export function validateVolume(a, facts) {
  const localDisk = [0xef53, 0x58465342, 0x9123683e, 0x2fc12fc1]; // ext, XFS, Btrfs, ZFS
  ensure(facts.uid === a.uid && facts.mode === 0o700 && facts.id === a.state_id &&
    facts.path === a.state && Number.isInteger(facts.fs) && localDisk.includes(facts.fs >>> 0), 'wrong or nonpersistent signer volume');
}

function inspect(file, uid, type, mask) {
  const s = lstatSync(file);
  ensure(realpathSync(file) === file && s.uid === uid && s[type]() && !(s.mode & mask), 'unsafe path metadata');
  return s;
}

function trusted(file) {
  for (let d = dirname(file); d !== '/'; d = dirname(d)) inspect(d, 0, 'isDirectory', 0o022);
  return inspect(file, 0, 'isFile', 0o022);
}

function credential(file, uid) {
  ensure(typeof file === 'string' && /^\/run\/credentials\/[^/]+\/[^/]+$/.test(file),
    'use a dedicated service credential mount');
  const meta = inspect(file, uid, 'isFile', 0o077);
  ensure(meta.nlink === 1 && meta.size > 0 && meta.size <= 1024, 'invalid service credential metadata');
}

function rootfulAccess() {
  try { accessSync('/run/docker.sock', constants.W_OK); return true; }
  catch (e) { return !['ENOENT', 'EACCES'].includes(e.code); }
}

function runtime(e, uid) {
  const socket = '/run/user/' + uid + '/docker.sock';
  inspect(dirname(socket), uid, 'isDirectory', 0o077);
  inspect(socket, uid, 'isSocket', 0o007);
  trusted('/usr/bin/docker');
  function probe(args) {
    const r = spawnSync('/usr/bin/docker', ['--host', e.DOCKER_HOST, ...args], {
      env: ROOT_TOOLS, encoding: 'utf8', timeout: 10000, maxBuffer: 1 << 20 });
    ensure(r.status === 0, 'local runtime unavailable');
    return JSON.parse(r.stdout);
  }
  const info = probe(['info', '--format', '{{json .}}']);
  const digests = probe(['image', 'inspect', '--format', '{{json .RepoDigests}}', e.LPM_IMAGE]);
  const runtimePath = validateRuntime(info, digests, e.LPM_IMAGE);
  trusted(runtimePath);
  accessSync(runtimePath, constants.X_OK);
}

// flock is attached to the shared open file description. The helper exits
// immediately. The signer keeps the directory descriptor until it exits, so
// a crash releases the lock without a stale PID or a persistent lock file.
export function lockState(path) {
  const fd = openSync(path, 'r');
  const result = spawnSync('/usr/bin/flock', ['--nonblock', '3'], {
    stdio: ['ignore', 'ignore', 'ignore', fd], env: ROOT_TOOLS, timeout: 5000 });
  if (result.status !== 0) { closeSync(fd); ensure(false, 'signer state is locked or unavailable'); }
  return fd;
}

function checkState(a, lock) {
  const dir = inspect(a.state, a.uid, 'isDirectory', 0o077);
  const marker = join(a.state, '.lpm-volume');
  inspect(marker, a.uid, 'isFile', 0o077);
  validateVolume(a, { path: realpathSync(a.state), uid: dir.uid, mode: dir.mode & 0o777,
    fs: statfsSync(a.state).type, id: readFileSync(marker, 'utf8').trim() });
  if (lock) {
    trusted('/usr/bin/flock');
    const fd = lockState(a.state);
    process.once('exit', () => closeSync(fd));
  }
}

// Startup and each sandbox dispatch use the same host checks. No job, key or
// API token is read before the local admission decision.
export function localProfile(role, e, { service = true, sandbox = false } = {}) {
  if (!requested(e, service)) return null;
  try {
    rejectHandoffHost();
    ensure(process.platform === 'linux', 'Linux required');
    const uid = process.getuid(), euid = process.geteuid();
    ensure(uid > 0 && uid === euid, 'unprivileged account required');
    trusted(APPROVAL);
    const approval = JSON.parse(readFileSync(APPROVAL, 'utf8'));
    const machine = machineDigest(readFileSync('/etc/machine-id', 'utf8').trim());
    const groups = readFileSync('/etc/group', 'utf8').split('\n').map(line => line.split(':'));
    const dockerGroup = groups.some(([name, , gid]) => name === 'docker' && process.getgroups().includes(Number(gid)));
    const registry = JSON.parse(readFileSync(join(C.HERE, 'envs.json'), 'utf8'));
    const envDigest = registry.find(v => v.name === e.LPM_ENV)?.digest;
    validateEnrollment(role, e, approval, { uid, euid, machine, dockerGroup, rootfulSocket: rootfulAccess(), envDigest });
    const tokenFile = role === 'build' ? e.LPM_BUILD_TOKEN_FILE : e.LPM_SIGN_TOKEN_FILE;
    credential(tokenFile, uid);
    if (role === 'sign') { credential(e.LPM_KEY, uid); checkState(approval, !sandbox); }
    runtime(e, uid);
    return { role, tokenFile, approval };
  } catch { throw new Error('offhost: worker enrollment, storage or sandbox verification failed'); }
}

export function validateRole(profile, roleInfo, service, genesis) {
  const { approval: a, role } = profile;
  ensure(roleInfo?.role === role && roleInfo.cluster === MAINNET && roleInfo.market_program === a.market &&
    roleInfo.config === a.config && service?.cluster === MAINNET && service.market_program === a.market &&
    service.config === a.config && service.receipt_key === a.receipt && service.checking === 'open' &&
    service.instant?.post_signature === (a.post||null) && service.instant?.market_sha256===FIRST.marketSha256 &&
    service.instant?.env_hash===a.digest.slice(7) && genesis === GENESIS, 'backend role or public deployment mismatch');
}

export async function connect(profile, e) {
  try {
    const token = readFileSync(profile.tokenFile, 'utf8').trim();
    ensure(/^[A-Za-z0-9_-]{43,192}$/.test(token), 'invalid role token');
    const api = C.api(profile.approval.api, token, profile.role);
    validateRole(profile, await api.role(), await api.config(), await C.rpc(e.LPM_RPC, 'getGenesisHash', []));
    await verifyRelease((m,p)=>C.rpc(e.LPM_RPC,m,p),profile.approval.market,
      {bytes:FIRST.marketBytes,sha256:FIRST.marketSha256});
    return api;
  } catch { throw new Error('offhost: backend authentication or deployment verification failed'); }
}

export function roleForCommand(args) {
  const build = args.length === 3 && args[0] === 'sh' && args[1] === '/checker/build.sh';
  if (build && args[2] === 'solution') return 'build';
  if ((build && args[2] === 'statement') || ['leanchecker', 'nanoda_bin', 'con-ron'].includes(args[0]) ||
    (args[0] === 'lean' && args[1] === '--run' && ['/compare/Compare.lean', '/checker/Standard.lean'].includes(args[2]))) return 'sign';
  throw new Error('offhost: unknown sandbox command');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [command, ...args] = process.argv.slice(2);
    rejectHandoffHost();
    if (command !== 'host' || args.length) ensure(command === 'sandbox' && localProfile(roleForCommand(args), process.env, { sandbox: true }),
      'sandbox profile missing');
  } catch { console.error('offhost: refusing sandbox'); process.exitCode = 125; }
}
