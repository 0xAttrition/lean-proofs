# Lean AMM v2 · Vault account checks

Prove exactly when `checkVault` succeeds and that success leaves the entire state unchanged. The frozen statement is `Bounty.Target` in `Bounty.lean`. Unfold it and `AmmChallenges.CheckVault.Goal` in `Bounty/CheckVault.lean` to see the quantifiers.

## Scope

Read `Bounty/LeanAmmV2/Program.lean` lines 223–234. For every initial state and any four account views, prove both directions of the equivalence. Use the raw fields below, with no assumptions about account validity or distinctness.

| Field in initial memory | Required value |
| --- | --- |
| Vault program owner at `vault + 40` | Key at `tokProg + 8` |
| 64-bit data length at `vault + 80` | At least 165 |
| Token mint at `d` | Key at `mint + 8` |
| Token owner at `d + 32` | Key at `auth + 8` |
| 64-bit amount at `d + 64` | Zero |
| 32-bit delegate option tag at `d + 72` | Zero |
| 8-bit state at `d + 108` | Nonzero |
| 32-bit close authority option tag at `d + 129` | Zero |

Here `d = vault + 88` is the start of the vault data. Compare all four little-endian 64-bit words of each key. A state byte of 2 passes the same test as 1. Data beyond the 165-byte base layout can be present. A zero option tag places no condition on the bytes of the unused key.

The helper compares the vault program owner to the supplied program key. Identifying supported token programs, validating the mint, interpreting extensions and establishing that tokens can move are outside this task. The statement covers one Lean source helper. It excludes binary refinement, transaction execution and on-chain state.

## Prepare a proof

Use the checker's `lean-4.36.0-kit-0.2.0` environment. Keep the complete statement package unchanged. Work in a separate file named `Solution.lean`. Start with these imports and add your own proof under the indicated declaration.

```lean
import Bounty

open LeanSVM LeanSVM.CPI LeanAmmV2
open AmmChallenges.CheckVault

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
