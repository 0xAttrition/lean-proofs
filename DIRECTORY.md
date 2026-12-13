# From a mainnet program to a proof bounty

Start in the [Directory](https://proofs.leanclient.app/). Look up the exact program address, or list a Solana mainnet program that is missing. Anyone can fund a property they want checked, including someone other than the program author. Listing an address creates no award or endorsement.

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
