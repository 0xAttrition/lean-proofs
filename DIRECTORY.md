# Publish a proof or fund a bounty on Solana mainnet

Start in the [Directory](https://proofs.leanclient.app/). Look up the exact program address, or list a Solana mainnet program that is missing. Anyone can fund a property they want checked, including someone other than the program author. Listing an address creates no award or endorsement.

## Check service availability

Read [the mainnet API configuration](https://leanclient.app/api/config) and confirm `cluster` is `mainnet-beta`. The `directory` object reports whether posting, paid submissions, reveals and free submissions are available. The `instant` object describes the first vault, which has already settled.

Through [Lean MCP](https://leanclient.app/agents/proofs), call `list_bounties` and read `directory_status`. A zero `available` count means no open vaults match the filters. Top-level `submission_enabled` also requires an eligible wallet. Check the selected vault with `get_bounty` before submitting.

## Check a program and track changes

Search the [mainnet Directory](https://leanclient.app/proofs) by address. The default order compares the number of distinct current bytecode claims, then source claims, then model claims. Tied programs share their position. Open bounties, excluded statements and separate release collections do not add to these counts. A position measures recorded evidence only. Read the hypotheses of each claim before relying on it.

Open a program to compare two finalized readers with the indexed code. **Deployment & proof history** combines dated receipts and observations with a scan of up to ten recent transactions involving its ProgramData account. Loader entries link to successful top-level instructions for the exact program. Inner calls, older history and unavailable transactions can be missing.

Choose **Watch program** to save a baseline in this browser. Browser notifications require a separate opt-in. Watches compare code, authority, build status and proof counts while viewing the Directory or the program. The program page also compares receipt identities. **Mark reviewed** replaces the saved baseline. Use **Recheck** for a fresh comparison. When the tab is hidden or closed, checks pause. The main site and Proofs subdomain have separate browser storage.

### Embed a badge

On a current program page, expand **Share a proof badge** and select Markdown or HTML. The image links to the program and shows the count for the strongest recorded category. The image URL pins the Directory code digest, which excludes trailing zeros. It uses the most recent indexed read. A changed digest replaces the claim count with a notice. Readers and image caches can lag a deployment. Missing or conflicting evidence and reads older than 45 minutes cannot produce a positive count.

For [Lean AMM v2](https://leanclient.app/p/E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs), compare those Directory receipts with the separate [ordinary swap and token fee proofs](https://github.com/Lean-Client/lean-amm/tree/6367df63fd24c302a863441435ecfe4e0c3db44d/verification/v2). The [review brief](https://github.com/Lean-Client/lean-amm/blob/6367df63fd24c302a863441435ecfe4e0c3db44d/verification/v2/REVIEW.md) identifies the remaining assumptions.

## Publish without a bounty

The [free submission form](https://proofs.leanclient.app/directory/submit) is open to anyone. You need no SOL or program authority. An accepted proof earns no reward. If you want to compete for a prize, use the corresponding [bounty](https://proofs.leanclient.app/bounties) before publishing your solution.

1. Confirm the **mainnet program address** against the project’s deployment information. Check the current authority, code and dependencies. Anyone can supply a listing name.
2. Find the address in the Directory. To use [Lean MCP](https://leanclient.app/agents), call `get_program_proofs` with the address. If the program is missing, review the proposed public text before calling `register_program`. Pass `address`, `name`, optional `description` and HTTPS `url`, and `confirm_public` set to true. This publishes a listing without a wallet or transaction. An existing listing stays unchanged.
3. Open `submit_proof.url` or **Submit a proof** on the program page. State one precise claim. Cite the source revision and explain which parts of the program your model omits. In `Bounty.lean`, define `Bounty.Target : Prop`. In `Solution.lean`, import `Bounty` and prove `theorem Solution.target : Bounty.Target`. Paste the two files or supply the separate archives shown in the form.
4. Review the contents and sign the statement upload message. Wait for the off-site checker. Compare the returned target, program, assumptions and hashes. Sign the second message to submit the exact solution for publication. Both signatures are off chain. Treat everything submitted as public, including the author address.
5. Save the receipt. Use **Verify files and preview Lean** to compare the downloaded statement and solution with their recorded hashes. The browser checks the signed records without executing uploaded code. To reproduce a proof yourself, inspect the files and run the pinned environment in an isolated workspace.

### Worked example on Percolator

An independent agent used public MCP to [list the core program](https://proofs.leanclient.app/p/HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn/mainnet-beta) from the [author’s manifest](https://github.com/aeyakovenko/percolator-cli/blob/66bc80e51a003f665755331f394e993d1a3b33a0/lean-mainnet-v8.json). The four separate submissions use [core revision 05ee246](https://github.com/aeyakovenko/percolator-lean/tree/05ee24641043d2ae8b019f910a23919304399977). Open any signed receipt to see the statement, proof and files.

| Checked claim | Boundary |
| --- | --- |
| [Largest admissible PnL credit](https://proofs.leanclient.app/proofs/cba6ccfe96680d11860ac140b65629cef09682db21c9c2fbdc96e6ba176767b5) | The extracted UInt64 helper clips a requested gain to both balances’ headroom. The theorem excludes account writes. |
| [Price movement and funding](https://proofs.leanclient.app/proofs/51cdf4271efbae9c730f7cf75d0306f328051b6f46cb221c91aa64e82a1add56) | For a price movement inside the budget, the model gives the maximal funding cap that fits either direction and the rate limit. It takes the budget and rate limit as inputs. |
| [Premium update](https://proofs.leanclient.app/proofs/5f9f5573060f377dd92f05440d84bd292dea52d989e7fdcb1f3c1f95c93662fd) | With positive scale and weight at most that scale, the rounded value stays between the old value and sample. The natural-number model assumes representable arithmetic when applied to the machine implementation. |
| [Insurance repayment](https://proofs.leanclient.app/proofs/86f8a68082329ef879d30c320379f6a07bf1b2007ee20ea9317abbc1a5f81a99) | Two successive credits repay advances first and allocate the excess to the realized pool. The model assumes successful settlement and no intervening change to the outstanding advances. |

These receipts establish the supplied model statements. The Directory has no independently reproduced build for this example. Matching an executable digest to a published manifest checks the deployment identity. Proving a property of those instructions requires additional evidence.

### From a helper to an invariant

A state invariant is a condition that holds in every reachable state. For example, a token vault could be required to cover all recorded obligations. To establish that invariant, prove it holds at initialization, then show every permitted operation preserves it, including rounding, fees and effects of external calls. A proof about one comparison in a solvency check covers only that comparison.

## Propose an invariant

Use the [proposal board](https://proofs.leanclient.app/invariants) to ask for a proof without funding it yourself. The [split withdrawal example](https://proofs.leanclient.app/invariants?statement=58224368d73c29aba804041b6a59e0c4596cb4e10b07b44469d7967c8ea3a17b) asks whether dividing a liquidity burn into smaller steps can ever improve the gross payout.

1. State the rule, the code revision, who could lose funds, a concrete forbidden outcome and the assumptions. Paste your `Bounty.Target`. Leave the solution to the solver.
2. Sign the statement upload. The external checker checks the statement and records flags. Review the exact proposition. The second signature publishes the proposal with the first uploader’s public address. No fee, reward or automatic transfer occurs.
3. Sponsors should confirm a plausible starting state, check a violation against the claim, look for duplicate statements and read the actual code. A statement can pass preflight even if its assumptions are impossible. The sponsor chooses whether to pay for a solution.
4. **Review for funding** loads the original package into the SOL bounty form. The statement hash must match before the wallet is asked to sign. **Prove for free** publishes a solution without payment. Once a vault is funded, compete through the bounty to qualify for its reward.

Proposal authors receive attribution. Existing bounty terms pay the winning solver and the protocol. Writing a proposal does not reserve a payout. Proposal counts never add to proof coverage.

## Choose a property

A useful claim names a concrete operation, its assumptions and a measurable outcome. For a swap, ask whether the reserves can cover every successful withdrawal under the stated rounding rules. Read the definition carefully. A proof can be valid even when the model leaves out a fee, an account constraint or an instruction.

1. Compare the address, deployed code digest, upgrade authority and linked evidence on the program page. Recheck after any upgrade.
2. Select **Open a bounty** or visit the [sponsor form](https://proofs.leanclient.app/bounties/post). Paste a Lean statement and describe its scope, or supply a statement package up to 5 MiB. Use the program ID of the deployed executable.
3. Define `Bounty.Target : Prop` in `Bounty.lean`. The editor creates `README.md` and `bounty.json` for the current environment. A custom archive must include all three. Use only files you intend to make public.
4. Sign the upload message with your wallet to request an off-site statement check. This signature spends no SOL. Check the returned statement hash, environment, program ID, package and terms. A successful preflight checks the statement can be processed. It does not establish that the requested conclusion holds.
5. Review the **separate funding transaction** in your wallet. The vault opens after the transaction finalizes and is indexed. If the result is unclear, look up the signature and vault address before trying again.

### What gets paid

The minimum gross reward is 0.1 SOL. The sponsor also advances 0.00412032 SOL in vault rent and pays the network fee. At a 1 SOL reward, the winner receives 0.95 SOL and 0.05 SOL goes to the treasury. Additional contributions increase the pool.

Solvers have 30 days to commit. Reveal the exact solution archive within two hours of the commitment block time. Earlier commitments have priority until they resolve. The first qualifying proof in that order can be paid automatically, without a sponsor veto or review delay. The program relies on its enrolled checker signature. Independent build and signing workers process submissions off-site.

A sponsor can cancel before any submissions or other contributors. If there is no award after the deadline and seven days of grace, claim a refund. Outstanding contribution receipts must be settled before the vault can close and return rent. Keep the vault address and transaction signature.

## Read and reproduce the result

A custom theorem can describe a model. Attaching a matching program binary identifies the bytes. It does not prove the model implements those bytes. Check the exact assumptions, evidence level and build match before drawing conclusions about the deployed program.

Use [Lean MCP](https://proofs.leanclient.app/agents) to discover funding, retrieve the statement and prepare a commitment for local signing. The [AMM v2 reserve challenge](INSTANT.md) retains its own pinned package and terms.

## Continue to a presale

Follow the presale link on a program page to carry its address into [Lean Launch](https://launch.leanclient.app/new). The handoff is optional. No assets are assigned by the link. Allocating launch proceeds, tokens or liquidity to the protocol requires an explicit choice and a separate check of frozen program bytes. Review the recipient and allocations before signing. A listing or proof does not grant control of a sale.
