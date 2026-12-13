# Lean AMM v2 · Swap reserves and fees

Characterize when `swapBooks` succeeds and prove how it updates the pool. The frozen statement is `Bounty.Target` in `Bounty.lean`. Unfold it and `AmmChallenges.SwapBooks.Goal` in `Bounty/SwapBooks.lean` to see the quantifiers.

## Scope

Read `Bounty/LeanAmmV2/Program.lean` lines 70–81 for the fields, 450–458 for `creditLp` and 936–943 for `swapBooks`. The only initial hypothesis is that the numeric pool data address `d` plus 1024 is strictly below 2⁶⁴. Cover all four combinations of the helper's flags, including combinations the enclosing swap instruction may never choose.

| Direction | Fee charged on | New reserve A | New reserve B | Fee token |
| --- | --- | --- | --- | --- |
| A → B | Input | `newIn` | `newOut` | A |
| A → B | Output | `newIn` | `newOut` | B |
| B → A | Input | `newOut` | `newIn` | B |
| B → A | Output | `newOut` | `newIn` | A |

Prove that a successful final state exists if and only if all three conditions hold in the initial state.

- Either `lpFee` is zero or total liquidity is positive.
- The fee token's outstanding LP fees plus `lpFee` are strictly below 2⁶⁴.
- The fee token's outstanding protocol fees plus `protoFee` are strictly below 2⁶⁴.

Add the fees as natural numbers. A sum of 2⁶⁴ − 1 fits. A sum of 2⁶⁴ fails. The protocol fee can be positive even when liquidity and the LP fee are both zero.

For every successful result, prove the reserve assignments in the table and preservation of total liquidity. The fee token's LP and protocol balances must increase by exactly `lpFee` and `protoFee`, respectively. The opposite token keeps both fee balances and both 64-bit words of its LP fee accumulator.

The helper receives the new reserves and fee amounts as arguments. Pricing, fee calculation, the fee token's 128-bit accumulator formula, other memory, error states and token transfers are outside the statement. This task covers one Lean source helper. It excludes binary refinement, transaction execution and on-chain state.

## Prepare a proof

Use the checker's `lean-4.36.0-kit-0.2.0` environment. Keep the complete statement package unchanged. Work in a separate file named `Solution.lean`. Start with these imports and add your own proof under the indicated declaration.

```lean
import Bounty

open LeanSVM LeanSVM.CPI LeanAmmV2
open AmmChallenges.SwapBooks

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
