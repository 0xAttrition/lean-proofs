# Two external checker hosts

This profile is inactive until explicitly enrolled on two separate machines. This profile ships with no host approvals, credentials or mainnet service units. Nothing here provisions infrastructure, enables uploads, starts a worker or authorizes payments. Keep the handoff server out of the worker pool.

The build host elaborates solutions inside gVisor. It cannot sign verdicts. The signer host verifies the upload receipt and finalized submission, runs the kernels and comparison in isolated containers, publishes the signed verdict and handles eligible payments. Statement preflight runs in a sandbox on the signer. Both hosts require their own unprivileged Linux service account and rootless daemon.

## Transfer a worker release

Use a reviewed commit and a new private output directory outside the checkout. For example, run `nice -n 19 python3 scripts/offhost-bundle.py COMMIT OUTPUT_DIRECTORY --staging` using the commit hash. The command packages committed files only. It checks the role-specific file list, JavaScript imports, executable bits and revision embedded in the signer. It makes no network requests.

The historical local image reference permits staging only. After publishing and verifying the image, commit its registry digest and rebuild from that new revision without `--staging`. Compare the tarball SHA-256 on each destination with the local manifest through a separate trusted channel. Transfer only the matching role's package. Install into a fresh root-owned directory with the file modes preserved. Enroll each machine separately. Never transfer a checkout, host credentials, a signer volume or receipts from the shared server.

## Enroll the hosts

An administrator provisions `/etc/lean-proof-market/offhost.json` separately on each dedicated machine. The file and its parent directories belong to root and are readable by the service user, with no group or other write access. Use a shared pair of distinct host digests in both approvals. The role and service UID are local to each machine.

| Field | Meaning |
| --- | --- |
| `version` | Number `1` |
| `role`, `uid` | `build` or `sign` and the matching nonzero numeric service UID |
| `build_host`, `sign_host` | Lowercase SHA-256 digests for the two approved hosts |
| `api` | Exact HTTPS API origin without a trailing slash |
| `market`, `config`, `receipt` | Approved instant program, config and backend receipt public keys |
| `post` | `null` during preflight. At activation use the approved finalized public funding transaction signature. |
| `environment`, `digest` | The environment name and immutable `sha256:…` digest in `checker/envs.json` |
| `state`, `state_id` | Signer only. A dedicated persistent directory under `/var/lib` and a random 64-character lowercase hex volume identifier |

Each host digest covers the UTF-8 text `lean-proof-market offhost v1`, one newline and that host's trimmed 32-character lowercase machine ID. Use independently provisioned machines. Keep the raw IDs, approvals and volume identifier off the repository. This check trusts the administrator and the host OS. It cannot attest to physical separation if an administrator clones identities or changes approvals.

On the signer, the service user owns the state directory with mode `0700` and a private `.lpm-volume` marker containing the approved identifier. Use a persistent ext, XFS, Btrfs or ZFS volume. Retain the entire directory, including `records.jsonl`, `instant-result.json` when present, and `instant/`. A directory lock permits one writer and releases on exit. Restore the original volume after a failure. Creating a replacement marker on an empty volume loses payment history.

## Runtime

Use Node 22 or 24 on both hosts, root-owned Docker CLI at `/usr/bin/docker`, root-owned `runsc` at `/usr/bin/runsc` or `/usr/local/bin/runsc`, and `flock` on the signer. Register the runtime as `runsc` with its absolute path and no argument overrides. Require cgroup v2 with systemd delegation for memory, swap, PID and CPU quota limits. The service user cannot be root, a member of the privileged Docker group or able to write the rootful daemon socket.

Follow [gVisor’s rootless Docker method](https://gvisor.dev/docs/user_guide/rootless/) using RootlessKit and a registered runtime. Check [Docker’s cgroup delegation requirements](https://docs.docker.com/engine/security/rootless/tips/) on each host, including CPU quota delegation. Verify the effective limits with a controlled workload before opening the queue.

Preload the approved image by digest on each host. The daemon must be able to bind the service's local scratch inputs under `/tmp`. A separate private mount namespace hiding those files from that daemon will prevent jobs from building. The container runs without network, host credentials or a writable root. The sandbox requires gVisor on every dispatch and never pulls an image.

## Scoped credentials and deployment settings

Give the new backend a dedicated origin, a private mainnet RPC setting, `MARKET_PROGRAM`, `MARKET_CONFIG`, an independent receipt identity and a durable `DATA_DIR`. Keep the older backend and volume separate. The dedicated backend requires `LPM_PROFILE=offhost-mainnet`, `CLUSTER=mainnet-beta`, `ALLOW_LIST=open` and distinct `CHECKER_BUILD_TOKEN` and `CHECKER_SIGN_TOKEN`. Omit the shared `CHECKER_TOKEN`. Each token must contain 43–192 ASCII letters, digits, underscores or hyphens. The two tokens are issued independently.

Give each controller only its own service credential file under `/run/credentials/<unit>/`. Use private regular files owned by the service account with no symlinks or extra hard links. The builder receives only `LPM_BUILD_TOKEN_FILE`. The signer receives `LPM_SIGN_TOKEN_FILE` and the separate checker signing credential through `LPM_KEY`. Keep all personal wallets, admin credentials, backend receipt signing material and unrelated services off both machines.

| Both controllers | Required setting |
| --- | --- |
| `LPM_PROFILE`, `LPM_CLUSTER`, `LPM_ALLOW` | `offhost-mainnet`, `mainnet-beta`, `open` |
| `LPM_API`, `LPM_RPC` | Approved API origin and a private HTTPS mainnet RPC setting |
| `LPM_MARKET`, `LPM_CONFIG` | The approved program and config |
| `LPM_INSTANT_MARKET`, `LPM_INSTANT_CONFIG` | Independently pinned to those same addresses |
| `LPM_VAULT_POST` | Omit during preflight. At activation use the funding signature in `post`, also set on the API. |
| `LPM_BACKEND_KEY` | Public receipt verification key |
| `LPM_ENV`, `LPM_IMAGE` | Approved name and `ghcr.io/lean-client/lean-proof-env@sha256:<digest>` |
| `DOCKER_HOST` | `unix:///run/user/<uid>/docker.sock` |

Signer only, set `LPM_STATE` to the enrolled volume. The reveal window defaults to 7,200 seconds on mainnet and the refusal threshold defaults to 86,400 seconds. Both must agree with the backend. Leave `LPM_SEND` unset while verifying readiness. Only the signer may use `LPM_SEND=1` after separate approval of the enrolled posting. Even with sends disabled, a running signer publishes verdicts. A separate decision to enable sends applies to pending accepted results too.

The build controller entry point is `checker/buildhost.mjs`. The signer entry point is `checker/sign.mjs serve`. Use low scheduling priority and at most four Lean threads. Both controllers verify the scoped identity at `GET /internal/role`, deployment pins and mainnet genesis before polling. Build access covers leased build inputs and export delivery. Sign access covers leased signing inputs and signed results. No shared token, chain fixture, development daemon override or local on-box deployment belongs in this profile.

## Public Directory bounties

The original AMM vault keeps its enrollment, environment, 1 SOL starting reward and posting signature. To admit additional vaults, enable `LPM_PUBLIC_BOUNTIES=1` on the dedicated API, then deploy the matching worker release to each external host. Set `public_bounties` to JSON `true` in each host's root-owned approval and set `LPM_PUBLIC_BOUNTIES=1` in each worker service environment. These settings must agree. Each worker requires Directory version 1 and a 100,000,000 lamport minimum to signal public readiness. The API requires both worker signals. The public fee probe can continue after the inaugural vault closes.

For each new statement the signer verifies a wallet signature over the mainnet manifest, reads the executable program at finality and compares any supplied program bytes. Trivial or refuted statements, missing probes and mismatched builds fail preflight. The signer stores the exact kernel-checked statement export under `xs/` on the persistent volume. Preserve it with the signed journal and monitor disk capacity. New preflights wait below 2 GiB free to reserve space for active jobs.

For each paid submission the workers verify the sponsor's upload signature, canonical vault, finalized posting transaction, minimum stake and commitment. Only the signer can award a payment. It checks the statement export against its own signed preflight, resolves earlier indices, verifies the current posting again and sends the bound Award and Release together. A program ID identifies the subject. A custom theorem's conclusions apply only to its explicit statement, even when the package includes a matching executable.

Keep public enrollment active until outstanding commitments and payments have been resolved. To pause new commitments, use the API switch below.

## Free proof publication

When the API advertises `directory.free_version` 1, enrolled Directory workers advertise `x-free-proof-version` 1 on job polls. A `proof` job requires a separate wallet signature consenting to publish the exact program, statement and solution archive without a transaction or reward. Both workers verify that consent, the statement upload signature, the active checker's signed preflight and the finalized program. The compressed solution archive is limited to 2 MiB. The builder can read a public verdict by hash without sending a credential.

The builder uses the existing solution sandbox. The signer requires the same preflight in its local journal, rechecks its cached statement export and runs both kernels and Compare on the solution export. A signed `proof` record can report acceptance or rejection. Publication uses the same durable acknowledgement journal as other records. It creates no submission index, payment binding or award, even if someone funds a bounty for the same statement.

## Commission the external workers

On the external hosts only, run the fixed fixture as that host's service identity, with the same mounts, users and limits. No submissions are fetched. The builder exports a fixed proof of `True`. The signer builds the fixed statement and checks its export with both kernels and Compare. Use the matching command on each machine. A readiness test takes the signer lock, so run it while that controller is stopped.

```sh
# Builder machine
nice -n 19 node checker/ready.mjs build
# Signer machine
nice -n 19 node checker/ready.mjs sign
```

After API deployment and verification of the new market, repeat each check with `--connected` to validate its authenticated role, genesis, market and checker image pins. This mode performs read-only requests. Neither invocation signs or uploads anything. This check cannot demonstrate a complete build-to-signer transfer. Rehearse a full cycle on dedicated test infrastructure before committing real funds.

## Pause and recovery

For new commitments the API requires `LPM_OPEN_SUBMISSIONS=1` and recent authenticated job polls from both roles for the exact posting. The signer must report the active key with sends enabled. The read-only fee probe checks the finalized market and funding, prices an unsigned Award and Release message and requires the signer's SOL balance to cover the fee and a zero-data account's rent reserve. It refreshes after 30 seconds and expires after 45 seconds. A cold or inconclusive probe omits the signer signal. Missing polls for 120 seconds, including during long builds, suspend new commitments. The readiness signal is operational, with no remote identity attestation. It cannot prevent direct on-chain interactions. Leave the switch unset when staging. After opening, set it to `0` for a pause while retaining the original posting and data volume. Existing commitments can still be revealed within their individual deadlines.

Run a single writer on a dedicated persistent API volume. Store its receipt identity, files and journal together. Each journal record binds its sequence, previous hash and market identity. Related updates such as a verdict and its completed job are written together. The API stops serving on a journal failure and refuses malformed replay. Restore the original journal and blobs as a consistent set. A full rollback of the volume can remove a valid tail without a local checksum error. Reconcile with the signer's original journal and public signatures before resuming.

For the legacy devnet API, the independent `LPM_PROFILE=devnet-archive` option disables package and proof uploads and job leasing. Updating that API or stopping its old workers is an operational change separate from this source release.

## Offline checks

From the repository root, the following checks use synthetic data. They never start a service, upload a proof or invoke a real Docker daemon.

```sh
nice -n 19 bash -n checker/sandbox.sh
nice -n 19 node --test --test-concurrency=1 checker/test/offhost.mjs checker/test/instant.mjs checker/test/release.mjs checker/test/availability.mjs
```

These checks cover admission decisions, credential scope, locking, signed proof ordering, atomic transaction encoding, failed sends and restart recovery. They do not establish that an external host is provisioned correctly or that the pinned Lean image runs under its installed gVisor build. Validate those on the two dedicated hosts with trusted fixtures before opening uploads.
