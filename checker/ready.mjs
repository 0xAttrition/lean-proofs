// Fixed-fixture admission check for a dedicated external worker. No job
// inputs, polls, uploads, verdicts, signing, transactions or persistent writes.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './common.mjs';
import * as Off from './offhost.mjs';
import { runKernels } from './kernels.mjs';
import { FIRST } from '../web/src/firstVault.js';

export function options(args,e) {
  const [role,flag] = args;
  if (!['build','sign'].includes(role) || args.length > 2 || (args.length === 2 && flag !== '--connected') ||
      e.LPM_PROFILE !== 'offhost-mainnet' || ![undefined,'0'].includes(e.LPM_SEND))
    throw Error('Use an enrolled worker role with sending disabled.');
  return { role, connected:flag === '--connected' };
}

export function fixture() {
  const metadata = { version:1, env:FIRST.environment, cluster:'mainnet-beta', program:null, verify:null, campaign:null };
  const file = (path,body) => ({ path,data:Buffer.from(body + '\n') });
  const statement = C.checkPackage([
    file('README.md','Fixed commissioning exercise. No reward.'),
    file('bounty.json',JSON.stringify(metadata)),
    file('Bounty.lean','def Bounty.Target : Prop := True'),
  ]);
  const solution = C.checkArchive([file('Solution.lean','import Bounty\ntheorem Solution.target : Bounty.Target := True.intro')]);
  if (C.lintFiles(statement).length) throw Error('Invalid commissioning statement.');
  return { statement,solution };
}

function exercise(role) {
  const { statement,solution } = fixture();
  const root = mkdtempSync('/tmp/lpm-ready-');
  try {
    const pkg = join(root,'statement'), sol = join(root,'solution'), out = join(root,'out');
    C.writeFiles(pkg,statement);
    if (role === 'build') C.writeFiles(sol,solution);
    const args = role === 'build' ? ['solution',pkg,sol,out] : ['statement',pkg,out];
    const res = spawnSync('bash',[join(C.HERE,'build.sh'),...args],{stdio:'ignore'});
    if (res.error || res.status !== 0 || readFileSync(join(out,'rc'),'utf8').trim() !== '0' ||
        readFileSync(join(out,'statement_hash'),'utf8').trim() !== C.manifestHash(statement))
      throw Error('The fixed build did not complete.');
    const output = join(out,role === 'build' ? 'solution.ndjson' : 'xs.ndjson');
    const bytes = statSync(output).size;
    if (!(bytes > 0 && bytes <= 268435456)) throw Error('Missing or oversized export.');
    if (role === 'sign' && runKernels(null,output,true,Number(process.env.LPM_KERNEL_TIMEOUT || 1800)).result !== 'accept')
      throw Error('Statement export failed independent validation.');
  } finally { rmSync(root,{recursive:true,force:true}); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let stage = 'enrollment';
  try {
    Off.rejectHandoffHost();
    const { role,connected } = options(process.argv.slice(2),process.env);
    const profile = Off.localProfile(role,process.env);
    if (!profile) throw Error('Missing worker profile.');
    if (connected) {
      stage = 'read-only API and chain verification';
      await Off.connect(profile,process.env);
    }
    stage = role === 'build' ? 'fixed solution build' : 'fixed statement build and kernel checks';
    exercise(role);
    console.log(role + ' external fixture passed' + (connected ? ' with deployment checks' : ' without API or chain reads'));
  } catch {
    console.error('External worker readiness failed at ' + stage + '. No work leased or payment sent.');
    process.exitCode = 1;
  }
}
