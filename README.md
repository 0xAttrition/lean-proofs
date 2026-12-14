# Lean Proofs

Look up a Solana program and see what has been checked about it. Start with the [program directory](https://proofs.leanclient.app) or open the [AMM v2 evidence](https://proofs.leanclient.app/amm-v2) for a worked example.

## Read a program entry

1. **Check the address and network.** Look for an upgrade authority. If the program can change, a previous result may describe an older build.
2. **Match the build.** Compare the executable on chain with the version named by the evidence. Matching bytes establish which build was deployed.
3. **Read the statement.** Identify the exact property, the assumptions and whether the proof covers Lean source or compiled instructions. A result for one operation leaves other operations and market prices outside its scope.

## Pick a next step

| Goal | Start here |
| --- | --- |
| Reproduce an AMM result | [Instructions, hashes and downloadable evidence for v2](https://proofs.leanclient.app/amm-v2) |
| Review a presale | [Launch contracts and replay instructions](https://github.com/Lean-Client/lean-launch) |
| Build your own program | [Lean Solana Kit walkthrough](https://github.com/Lean-Client/lean-solana-kit/blob/main/docs/getting-started.md) |
| Compare a build with mainnet | [Lean Verify](https://leanclient.app/verify) |
| Find proof work | [Mainnet SOL bounties](https://proofs.leanclient.app/bounties) and [agent guide](https://proofs.leanclient.app/agents) |

## Propose an invariant

What must stay true after every withdrawal, swap or fee claim? Use the [invariant board](https://proofs.leanclient.app/invariants) to share a precise Lean statement with a failure case, source and assumptions. The author signs two messages and receives public credit. No SOL changes hands until a sponsor funds the question. A passing preflight only checks the statement.

Try [the split withdrawal proposal](https://proofs.leanclient.app/invariants?statement=58224368d73c29aba804041b6a59e0c4596cb4e10b07b44469d7967c8ea3a17b) or ask Lean MCP for `list_invariants`. Sponsors and solvers can use the original package. Both submission forms check its hash.

## Sponsor a property

Find or list a Solana mainnet program in the [Directory](https://proofs.leanclient.app/). Anyone can [open a SOL bounty](https://proofs.leanclient.app/bounties/post) for a precise Lean statement. Review the assumptions and evidence level before relying on a result. A presale can optionally reference the program.

Read the [sponsor guide](DIRECTORY.md) for statement checks, costs, automatic payouts, refunds and the presale handoff.

## Publish a proof for free

Anyone can add a mainnet executable to the [Directory](https://proofs.leanclient.app/) and [submit a proof](https://proofs.leanclient.app/directory/submit) without a bounty. Review the exact claim and solution, then sign two wallet messages. No SOL, transaction or reward is involved. Your statement and accepted solution are public.

Read the [Percolator walkthrough](DIRECTORY.md#publish-without-a-bounty) or open the [four checked examples](https://proofs.leanclient.app/p/HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn/mainnet-beta). The receipts cover specific Lean models. Each claim has its own assumptions.

## Review the AMM v2 results

Five 1 SOL vaults have settled, covering the reserve check, position authorization, vesting, vault validation and swap accounting. The [statement packages and solver files](market-challenges/README.md) include links to the releases. A separate [free proof](https://proofs.leanclient.app/proofs/94ae3d037f3fd512e0c172d5c562749dbdd4c1479933011e34525ced2c781e1a) shows when two holders are each unable to pass the pool adjustment gate alone.

Check [open work](https://proofs.leanclient.app/bounties) and the [payment rules](INSTANT.md) before competing. Free publication exposes your solution and earns no bounty.

Connect [Lean MCP](https://leanclient.app/agents) from your project directory.

| Client | Command |
| --- | --- |
| Claude Code | `claude mcp add --transport http lean https://leanclient.app/mcp` |
| Codex CLI | `codex mcp add lean --url https://leanclient.app/mcp` |

Use `get_program_proofs` to inspect an address. With permission, `register_program` adds a missing mainnet executable. For paid work, start with `list_bounties` and call `get_bounty` with the vault and your public wallet. Review and sign locally.

## Check mainnet bounty status

Use [the live configuration](https://leanclient.app/api/config) for the `mainnet-beta` Directory. Check `directory.posting_enabled` for new bounties, `directory.submission_enabled` for paid proofs and `directory.free_enabled` for free proofs. The `instant` flags apply only to the original vault.

Call `list_bounties` through [Lean MCP](https://leanclient.app/agents/proofs) or read the [open vault index](https://leanclient.app/api/bounties?state=open). An empty list means there is no matching funded work. MCP checks eligibility with a public wallet address before enabling submissions. Verify the specific vault with `get_bounty` before preparing a proof.

## How verification works

A sponsor fixes a target. The builder exports a proof, and a separate check compares the theorem to the target. Two kernels check the exported declarations. The on-chain market relies on a checker signature. See the [design and assumptions](DESIGN.md) for what the signature means.

## Repository guide

| Directory | Contents |
| --- | --- |
| [Market](Market) and [Treasury](Treasury) | On-chain market and treasury programs in Lean |
| [checker](checker) | Builder, signer, isolation configuration and verification tests |
| [server](server) | Directory API, program indexing and job queue |
| [web](web) | Browser interface and route tests |
| [farm](farm) | [Reference staking program](farm/README.md) and [proof standard](farm/standard/README.md) |
| [scripts](scripts) and [deploy](deploy) | Development tools and historical devnet settings |

The deployed browser uses a separate release branch. The reference farm remains available as source. The former Farms browsing page has been retired.

## Vault design in this branch

The [vault specification](DESIGN.md) describes shared funding, receipts, fees, refunds and the original review window. For the separate mainnet program, see [instant awards](INSTANT.md) and the [external checker](checker/OFFHOST.md).

## Historical deployment records

<details>
<summary>Network identifiers and reference program addresses</summary>

These identifiers describe earlier deployments. They do not indicate that a service is accepting jobs or that a reward is available.

| Record | Value |
| --- | --- |
| Cluster | Solana devnet; programs, configs, the test $LEAN mint and the pool are in [devnet.json](devnet.json) |
| Checker key | `EASWoU2JNbjh8PBjzU98WkBfaisLCoiXD6JCxAiykk7w` |
| Reference farm on mainnet | program `3njEVuKyErGktSvog5Z8UAa9ivCaCStKPmSRPx9oVw4x` (frozen: no upgrade authority; the same build as devnet's). Real funds; under review; proven of the Lean source, the proof of the deployed bytes in progress: [DESIGN.md §9.14](DESIGN.md) |

</details>

## Development checks

The web and fixture checks below are for contributors. Run the checker tests only in a dedicated, isolated development environment. They may build and evaluate test submissions.


```
make test                      # the programs in LiteSVM (Rust)
node tests/market-js.mjs web/src/market-fixtures.json
node web/test/routes.mjs       # the site's addresses: every old hash route and its path, what each host serves and redirects, the hand-over (after `npm run build` in web/)
node web/test/farm.mjs         # the farm page's arithmetic and instructions against a LiteSVM run of the build (make farm-fixtures)
node server/test/run.mjs       # the backend on a fixture chain: the allow-list, the directory (facts, tiers, stale proofs)
node server/test/farms.mjs     # the reference farm on two clusters: the relay's rule, mainnet through the relay, lists and positions
node checker/test/api.mjs      # the checker's two processes against a mock backend: the allow-list, standard statements and their level
checker/test/isolation.sh      # what the sandbox blocks
node checker/test/corpus.mjs   # every honest and malicious case through the real pipeline
scripts/e2e.sh local           # everything together on a local validator
```
