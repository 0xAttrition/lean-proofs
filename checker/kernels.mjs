// Shared checker and external host self-test. The inputs are Lean exports,
// never a repository, build command or directory supplied by a solver.
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as C from './common.mjs';

const lastLine = (s) => (s.trim().split('\n').filter((l) => l.trim()).pop() || '').slice(0, 300);
export function runKernels(xsFile, solFile, pp, kernelTimeout) {
  // Only the nested directory is visible to the remapped sandbox user.
  const root = mkdtempSync(join(tmpdir(), 'lpm-k-'));
  const d = join(root, 'e');
  try {
    mkdirSync(d); chmodSync(d, 0o755);
    copyFileSync(solFile, join(d, 'solution.ndjson')); chmodSync(join(d, 'solution.ndjson'), 0o644);
    if (xsFile) { copyFileSync(xsFile, join(d, 'xs.ndjson')); chmodSync(join(d, 'xs.ndjson'), 0o644); }
    writeFileSync(join(d, 'nanoda.json'), JSON.stringify({ export_file_path: '/in/e/solution.ndjson', permitted_axioms: ['propext', 'Classical.choice', 'Quot.sound'],
      unpermitted_axiom_hard_error: true, nat_extension: true, string_extension: true, pp_declars: pp ? ['Bounty.Target'] : [], pp_to_stdout: pp, print_success_message: true }));
    chmodSync(join(d, 'nanoda.json'), 0o644);
    const run = (args, t = kernelTimeout) => C.sandbox(args, { input: { e: d }, timeout: t });
    const lc = run(['leanchecker', '--from-export', '/in/e/solution.ndjson']);
    const nd = run(['nanoda_bin', '/in/e/nanoda.json']);
    const cmp = xsFile ? run(['lean', '--run', '/compare/Compare.lean', '/in/e/xs.ndjson', '/in/e/solution.ndjson'])
      : run(['lean', '--run', '/compare/Compare.lean', '/in/e/solution.ndjson']);
    const cr = run(['con-ron', '--jobs=2', '/in/e/solution.ndjson'], 600);
    const word = (r, ok) => r.rc === 124 ? 'timeout' : r.rc === 125 ? 'error' : ok ? 'accept' : 'reject';
    const tools = {
      leanchecker: word(lc, lc.rc === 0 && lc.out.includes('Lean default kernel accepts the solution')),
      nanoda: word(nd, nd.rc === 0 && /Checked \d+ declarations with no (typechecker )?errors/.test(nd.out)),
      compare: word(cmp, cmp.rc === 0 && cmp.out.trim().endsWith('compare: accept')),
      con_ron: cr.rc === 124 ? 'timeout' : cr.rc === 0 ? 'accepted' : /declin/i.test(cr.out) ? 'declined' : 'rejected',
    };
    const print = nd.out.split('\n').filter((l) => l && !/^Checked \d+ declarations/.test(l)).join('\n').trim();
    const log = `## leanchecker (rc ${lc.rc})\n${lc.out}\n## nanoda (rc ${nd.rc})\n${nd.out}\n## compare (rc ${cmp.rc})\n${cmp.out}\n## con-ron (rc ${cr.rc}, advisory)\n${cr.out}\n`;
    const req = [tools.leanchecker, tools.nanoda, tools.compare];
    const result = req.every((x) => x === 'accept') ? 'accept' : req.some((x) => x === 'timeout' || x === 'error') ? 'error' : 'reject';
    // the two kernels disagreeing is an error for the owner, not a verdict (§3.5). nanoda also refuses axioms
    // outside the three, which leanchecker does not judge: a nanoda refusal is a disagreement only when Compare
    // (which checks the axioms) accepts.
    const disagree = (tools.leanchecker === 'reject' && tools.nanoda === 'accept') ||
      (tools.leanchecker === 'accept' && tools.nanoda === 'reject' && tools.compare === 'accept');
    const reason = disagree ? 'the two kernels disagree' : result === 'accept' ? '' :
      tools.compare === 'reject' ? lastLine(cmp.out) : tools.leanchecker !== 'accept' ? `leanchecker: ${(lc.out.split('\n').find((l) => /rejects/.test(l)) || lastLine(lc.out)).slice(0, 300)}` :
      `nanoda: ${(nd.out.split('\n').find((l) => /error/i.test(l)) || lastLine(nd.out)).slice(0, 300)}`;
    return { result: disagree ? 'error' : result, reason, tools, print, log };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
