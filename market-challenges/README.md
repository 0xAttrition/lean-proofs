# Lean AMM v2 market statement kit

[RequireSolvent](../INSTANT.md) is the first sponsored problem. Check the live vault before submitting. The other two problems are available for practice.

| Problem | Statement package | Editable starter |
| --- | --- | --- |
| Both vaults, including overflow | [RequireSolvent.tar.gz](RequireSolvent.tar.gz) | [Solution.lean](Starters/RequireSolvent/Solution.lean) |
| Position holder authorization | [RequireHolder.tar.gz](RequireHolder.tar.gz) | [Solution.lean](Starters/RequireHolder/Solution.lean) |
| Cumulative vesting | [RefreshVesting.tar.gz](RefreshVesting.tar.gz) | [Solution.lean](Starters/RefreshVesting/Solution.lean) |

Each compressed package contains the eight files in the equally named directory. Read its own README for the exact scope and proof instructions. The package starts at `Bounty.lean`. An independent solution starts at `Solution.lean` and must prove `Solution.target : Bounty.Target`. The starters intentionally contain no theorem. Keep them separate from the statement packages.

## What is bound

`index.json` records the statement manifest hash, compressed archive digest, archive size, source program and target cluster. The environment hash comes from the matching entry in the local checker environment catalog. It is a local image reference. Confirm the intended checker's actual environment before using it as a market parameter.

Each statement names the mainnet AMM v2 program. Its README identifies the reference ELF digest. The Lean task concerns the exact source imported by the package. There is no `program.so`, so the binary build hash is empty. Expect the checker's `MODEL_LEVEL` and `NO_SANITY` flags. The latter indicates the optional standalone sanity theorems are absent.

## Independent local checks

The following checks use a trusted market checkout and the three **unpacked statement directories**. Run them from the checkout root with the kit available under `market-challenges/`.

```sh
set -eu
for task in RequireSolvent RequireHolder RefreshVesting
do
  nice -n 19 node checker/common.mjs lint "market-challenges/$task"
  nice -n 19 node checker/common.mjs statement-hash "market-challenges/$task"
done
```

Compare the outputs with `index.json`. Verify `SHA256SUMS` against an independently trusted copy before relying on file contents. USTAR archives use sorted file names, regular-file mode 0644, zero timestamps and a timestamp-free gzip header.

The offline validation used the pinned AMM replay sources and checker dependencies. Each package compiled separately and its exported statement passed the Lean default kernel, Nanoda and the statement mode of `checker/Compare.lean`. This exercises the statements only. A real solution still needs the market's isolated build, export comparison and protocol checks.
