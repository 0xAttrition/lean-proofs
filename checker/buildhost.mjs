#!/usr/bin/env node
// The build host's side of the checker API (DESIGN.md §5.4; B1 and B4 of §3.5). Holds no key and signs nothing.
//   LPM_API=https://… LPM_TOKEN=… (or LPM_TOKEN_FILE) LPM_ALLOW=FILE|open LPM_RPC=… LPM_MARKET=… [LPM_CLUSTER=devnet] node buildhost.mjs
// Loop: GET /internal/jobs?role=build&limit=1; for each check job, fetch the archive (archive_sha256) and the
// statement package (statement_file: the sha256 of its .tar.gz) from /internal/files, re-checked by hash; run
// build.sh solution (the sandbox); POST /internal/jobs/:id/export: the exit code, the build log and the export
// (common.mjs api() gives the format). Under an allow-list (LPM_ALLOW, common.mjs) no sandbox starts unless a
// listed wallet signed the statement package's upload and a listed wallet signed the submission's Submit
// transaction, which this process reads from the chain itself (LPM_RPC, LPM_MARKET).
// Enrolled Directory workers can also accept an unpaid proof with a distinct
// publication signature and a verified preflight, through proof.mjs.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as C from './common.mjs';
import * as Off from './offhost.mjs';
import { authorizeBuild, revealWindow, checkService } from './instant.mjs';
import * as D from './directory.mjs';
import * as Proof from './proof.mjs';

const E = process.env;
Off.rejectHandoffHost();
const profile = Off.localProfile('build', E);
const A = profile ? await Off.connect(profile, E) : C.api(E.LPM_API ?? C.fail('LPM_API is not set'), C.apiToken());
C.allowList(); // (stops here when LPM_ALLOW is not set)
const a = profile?.approval;
const pins = a && { cluster:E.LPM_CLUSTER, market:a.market, config:a.config,
  envHash:a.digest.slice(7), post:a.post||null, receipt:a.receipt, reveal:revealWindow(E.LPM_CLUSTER,E.LPM_REVEAL),
  directory:a.public_bounties === true, refuseAfter:Number(E.LPM_REFUSE_AFTER || 86400) };
const service = pins && {api:A,pins,rpc:(m,p)=>C.rpc(E.LPM_RPC,m,p)};
for (;;) {
  let jobs = [], free = false;
  try {
    await C.syncAllow(A);
    const remote = pins?.directory && await checkService(service);
    const directory = D.enabled(pins,remote);
    free = D.freeEnabled(pins,remote);
    jobs = await A.jobs('build', 1, pins ? {post:pins.post,directory,free} : null);
  } catch (e) { console.error(profile ? 'builder awaiting scoped API' : e.message); }
  for (const job of jobs) {
    const publication = job.type === 'proof' && free;
    if (!publication && (job.type !== 'check' || job.proof != null)) continue;
    const d = mkdtempSync(join(tmpdir(), 'lpm-b-'));
    try {
      let arc, pkg;
      if (publication) {
        ({arc,pkg} = await Proof.inputs(service,job));
      } else {
        if (service) await authorizeBuild(service,job);
        arc = await A.file(job.archive_sha256);
        pkg = await A.file(job.statement_file);
        if (job.directory) D.validatePackage(job,pins,pkg);
        // (a public node that refuses the read for a while, e.g. its rate limit, must not cost the job its whole lease)
        let sub;
        for (let i = 0; ; i++) {
          try { sub = await C.submissionAllowed({ rpc: E.LPM_RPC, market: E.LPM_MARKET, fixture: E.LPM_CHAIN_FIXTURE }, job, arc); break; } catch (e) {
            if (i >= 14) throw e;
            console.log(`job ${job.id} (${job.bounty} #${job.index}): chain: ${e.message}; again in 20 s`);
            await new Promise((r) => setTimeout(r, 20000));
          }
        }
        const why = !sub.ok ? sub.why : !C.statementWallet(job, pkg, E.LPM_CLUSTER || 'devnet') ? 'no allow-listed wallet signed the statement package\'s upload' : null;
        if (why) { console.log(`job ${job.id} (${job.bounty} #${job.index}): not built: ${why}`); continue; }
      }
      writeFileSync(join(d, 'archive.tar.gz'), arc);
      writeFileSync(join(d, 'package.tar.gz'), pkg);
      const run = spawnSync('bash', [join(C.HERE, 'build.sh'), 'solution', join(d, 'package.tar.gz'), join(d, 'archive.tar.gz'), join(d, 'out')], { stdio: 'inherit' });
      const rd = (n) => existsSync(join(d, 'out', n)) ? readFileSync(join(d, 'out', n)) : Buffer.alloc(0);
      const code = rd('rc').toString().trim();
      // A missing isolation runtime is a retriable worker fault, not a
      // rejected solution. Leave the lease to expire without an export.
      if (profile && (run.error || run.status == null || run.status === 125 || !code || Number(code) === 125))
        C.fail('build sandbox unavailable');
      const log = rd('build.log'), exp = rd('solution.ndjson');
      await A.postExport(job.id, { exitCode: Number(code || 1), log: log.subarray(0, 8 << 20), exp });
    } catch (e) { console.error(profile ? 'build job failed' : `job ${job.id}: ${e.message}`); }
    finally { rmSync(d, { recursive: true, force: true }); }
  }
  if (process.env.LPM_ONCE && jobs.length) break; // tests: one batch of jobs, then exit
  await new Promise((r) => setTimeout(r, jobs.length ? 1000 : 10000));
}
