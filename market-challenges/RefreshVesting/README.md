# Lean AMM v2 · Cumulative vesting releases

Prove successful refreshVesting updates the four liquidity counters as scheduled. The frozen statement is `Bounty.Target` in `Bounty.lean`. Unfold it and `AmmChallenges.RefreshVesting.Goal` in `Bounty/RefreshVesting.lean` to see the exact quantifiers.

## Scope

Read lines 387–391, 404–409 and 440–448. Let `u` be unlocked liquidity, `v` still vesting, `d` already released, `c` the cliff, `a` the cliff amount, `p` the per-period amount, `n` the period count and `f` the period length. All values come from the initial position. Use the same time unit for the supplied time and the schedule.

The only hypotheses are the following.

- The numeric position address plus 320 is strictly below 2⁶⁴.
- Either there are zero periods or the period length is positive.
- Remaining plus released liquidity equals the scheduled total, `v + d = a + p × n`.
- Both `a + p × n` and `u + v` are strictly below 2⁶⁴.

Before the cliff the scheduled amount is zero. From the cliff onward it is `a + p × min(n, floor((now − c) / f))`. With zero periods the count is zero even when the period length is zero. The new cumulative release is the greater of the old release and the scheduled amount. Its increase moves from vesting to unlocked liquidity. Permanently locked liquidity stays unchanged.

Cover zero remaining vesting, the exact cliff, partial periods, completion and a repeated or earlier time. An existence proof for a successful final state is required. The problem excludes establishing the input bounds from a lock instruction or proving an unchanged memory frame beyond the stated fields.

The line numbers refer to `Bounty/LeanAmmV2/Program.lean`. This task covers one Lean source helper. Binary refinement, transaction execution and on-chain state are outside the statement.

## Prepare a proof

Use the checker's `lean-4.36.0-kit-0.2.0` environment. Keep the complete statement package unchanged. Work in a separate file named `Solution.lean`. Start with these imports and add your own proof under the indicated declaration.

```lean
import Bounty

open LeanSVM LeanSVM.CPI LeanAmmV2
open AmmChallenges.RefreshVesting

-- Add one top-level theorem using this exact header.
-- theorem Solution.target : Bounty.Target
-- Keep all proof arguments inside the theorem.
```

The commented header is a starting point. The archive needs a complete theorem named `Solution.target`, without parameters or universe arguments, whose type is exactly `Bounty.Target`. Introducing assumptions before the colon or spelling out an equivalent proposition changes that type.

## Automated checks

- The statement and solution are built separately. The checker compares the declarations reachable from `Bounty.Target` in both exports. All must be identical.
- The solution export must pass the Lean kernel, Nanoda and the declaration comparison. The only permitted axioms in the dependency graph are `propext`, `Classical.choice` and `Quot.sound`. Unsafe declarations, proof gaps and native evaluation shortcuts fail these checks.
- Submit a gzip-compressed tar with `Solution.lean` at its root. Optional auxiliary Lean files go only under `Solution/`, with alphanumeric or underscore path components. Exclude the statement, toolchain, build files, binaries, generated outputs and links. Limits are 10 MiB compressed, 50 MiB unpacked and 500 entries.
- For a single-file solution, run `tar -czf solution.tar.gz Solution.lean` in your own source directory. Retain the exact archive bytes for any commitment and reveal. Proof acceptance is only one condition of the market protocol. Check the matching statement hash, environment, cluster and current market terms independently.

## Source reference

The reference release is Lean AMM v2 on Solana mainnet-beta. The program address and executable digest identify the associated release. This source-only package carries no executable or verification of deployed bytes. The checker computes no binary build hash for it.

The package contains the four required source modules from the [public AMM v2 replay archive](https://proofs.leanclient.app/amm-evidence/lean-amm-v2-487a7a9b77bd-18fd332bac82f418.tar.gz). Their paths gain the `Bounty/` prefix. In module imports only, `LeanAmmV2.` becomes `Bounty.LeanAmmV2.`. The definitions retain their original namespaces. The task imports the program directly and defines its own specification.

| Input | Reference |
| --- | --- |
| Mainnet program | `E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs` |
| Release ELF SHA-256 | `487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640` |
| Archive SHA-256 | `5ce47fd9a4609650c5188b7cb2d2830b1d97d40e0d8ec5d1701844a32bd58874` |
| Original Program.lean SHA-256 | `5ec81108b53bc1adf10738172ad8c8eb5115f8366ad5b1ec19d6fe7b93e53472` |
| Lean | `leanprover/lean4:v4.36.0` |
| lean-svm | `0b534f9df7dbb53c39579a1c89f827b26ae20e42` |
| lean-solana-kit | `490190a5da8e195a93a172203863c15a6e5abf7f` |

To reproduce the statement hash, sort all package file paths by byte order. For each file append its lowercase SHA-256 hex digest, two spaces, the relative path and a newline. Hash that complete UTF-8 manifest with SHA-256. The compressed archive has a separate digest.
