# Lean AMM v2 proof bounties

**All four vaults have paid out.** Each 1 SOL reward sent 0.95 SOL to the winning solver and 0.05 SOL to the fee vault. The first accepted commitment won in each case. The statements below remain available for review and practice.

| Mainnet vault | Question | Solver files |
| --- | --- | --- |
| [RequireHolder](https://proofs.leanclient.app/bounties/8UYxoPcr5kjYbLMbd2iq1MUqA2A7HLBU1PUkqBK8NJMt) · [Release](https://explorer.solana.com/tx/36rKZk8mqU4j8M9SXgSPymqKt96QsFyxtxSTgKkqSohZJtfaHtCVPou3tQHJk17Cce1Tr3qaLBM4u7Dt4okAiYJ1) | Who can act for an LP position? | [Package](RequireHolder.tar.gz) · [Scope](RequireHolder/README.md) · [Starter](Starters/RequireHolder/Solution.lean) |
| [RefreshVesting](https://proofs.leanclient.app/bounties/ELS5ovfrdx6JUzBwL4z44hfhEA7xGB2YbgBhJAYdEfjm) · [Release](https://explorer.solana.com/tx/36CtscSuj9zKySCRgfmA5nCRGFXVk7yvNN6mj2sepASFBWGu1koBFajpnCSiQdZDsDMMjrqwo2RWDS2MKXTwTniw) | How much liquidity can vest at each timestamp? | [Package](RefreshVesting.tar.gz) · [Scope](RefreshVesting/README.md) · [Starter](Starters/RefreshVesting/Solution.lean) |
| [CheckVault](https://proofs.leanclient.app/bounties/7999KsVjcBRWfKv3akZbF7Vgrs9SkvUsb5LKibxuNCDe) · [Release](https://explorer.solana.com/tx/2hh3JmzqpvZYT2CyfsaeV8AR6W9saRG4CjVHknr6XAqb3XD42mf8gTL3BXnceE63kdxiPjdHpNRHAXMoNPetZBdo) | Which vault fields must match before the pool opens? | [Package](CheckVault.tar.gz) · [Scope](CheckVault/README.md) · [Starter](Starters/CheckVault/Solution.lean) |
| [SwapBooks](https://proofs.leanclient.app/bounties/FcoSNPWHAzwR5ztFx6zMsMM4BQozhET7FHJE4EGVCNFz) · [Release](https://explorer.solana.com/tx/3NxzQsXzVvhyNy9EsinzY6bCdbBCTxN7BvwJ8uChuUFpuwQYKgCohFjHCabitmAHRvARpGjHVxqRs5cYvhr6eCw1) | Which reserves and fee counters change after a swap? | [Package](SwapBooks.tar.gz) · [Scope](SwapBooks/README.md) · [Starter](Starters/SwapBooks/Solution.lean) |

## How to enter a new bounty

Find an [open vault](https://proofs.leanclient.app/bounties) and download its own files. Keep the statement package unchanged. Fill in the corresponding `Solution.lean` and follow the [solver guide](../INSTANT.md). Commit the hash before you reveal your exact archive. Keep the solution private until you understand the consequences of publishing it. The first qualifying proof in on-chain commitment order can settle automatically under the enrolled checker's signature.

## First result

Two proofs of [RequireSolvent](RequireSolvent/README.md) were accepted. Commitment 0 won. The [finalized release](https://explorer.solana.com/tx/qZ9fDFAmaqsV25rG2xupLx4CwHtzTPyagPmpXpS6qm4MgRuTekHTZbHzw9WtDPGrDrdHtyCeZKjHFJQfaeDGxfr) paid the solver 0.95 SOL and the fee vault 0.05 SOL. [Inspect the receipt](https://proofs.leanclient.app/bounties/solvency), [download the original statement](RequireSolvent.tar.gz) or [read the starter](Starters/RequireSolvent/Solution.lean).

## What these results can establish

Each target describes a Lean source helper and imports the matching AMM modules. The Directory labels these results as model evidence. The checker verifies a proof against its exact target. A source theorem by itself leaves open whether the deployed instructions implement the same behavior.

Read the [AMM v2 evidence](https://proofs.leanclient.app/amm-v2) and download the pinned replay archive there for the compiled coverage notes. Remaining work includes relating compiled exits and writes to the Lean source, checking settlement and fee conservation across instruction sequences, and stating how external token programs and transfer hooks behave. Adding more helper theorems alone cannot close those gaps.

## Verify a statement package

`index.json` binds each statement manifest, archive digest, byte count, program and cluster. `environmentHash` is the mainnet checker image digest. `localEnvironmentHash` preserves the earlier local catalog reference for reproducibility. Confirm the environment on the live vault before committing. Each archive uses lexically sorted regular files, USTAR mode 0644, zero timestamps and a timestamp-free gzip header.

Run these data-only checks from this checkout with Node installed.

```sh
set -eu
(cd market-challenges && sha256sum -c SHA256SUMS)
for task in RequireHolder RefreshVesting CheckVault SwapBooks RequireSolvent
do
  node checker/common.mjs lint "market-challenges/$task"
  node checker/common.mjs statement-hash "market-challenges/$task"
done
```

The original `local-validation.json` records checks on the first three packages. For each current vault, inspect the signed statement preflight and the exact assumptions before starting a solution.
