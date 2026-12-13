import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, lstatSync, realpathSync, existsSync } from 'node:fs'
import { resolve, dirname, join, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { strict as assert } from 'node:assert'

const program = 'E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs'
const destination = 'FPgQsNzM9kyPYP9bVM5513mDJNbqKGLkAtirSGC9h37F'
const sha256 = '487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640'
const size = 44616
const toolchain = 'leanprover/lean4:v4.36.0'
const dependencies = [
  { name: 'lean-svm', revision: '0b534f9df7dbb53c39579a1c89f827b26ae20e42', url: 'https://github.com/aeyakovenko/lean-svm' },
  { name: 'lean-solana-kit', revision: '490190a5da8e195a93a172203863c15a6e5abf7f', url: 'https://github.com/Lean-Client/lean-solana-kit' },
]
const digest = data => createHash('sha256').update(data).digest('hex')
const expectedEntry = 'def entrypoint (input : Ptr) : SolanaM Unit := run Keys.feeMain0 Keys.feeMain1 Keys.feeMain2 Keys.feeMain3 input'

// Deliberately use the public fee destination alone. Do not read deployment configuration.
function publicEntry() {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let number = 0n
  for (const symbol of destination) {
    const index = alphabet.indexOf(symbol)
    assert(index >= 0)
    number = number * 58n + BigInt(index)
  }
  const address = Buffer.from(number.toString(16).padStart(64, '0'), 'hex')
  assert.equal(address.length, 32)
  const words = Array.from({ length: 4 }, (_, i) =>
    'def feeMain' + i + ' : UInt64 := ' + address.readBigUInt64LE(i * 8)).join('\n')
  return `import LeanAmmV2.Program

-- Public protocol fee destination ${destination}, split into four little-endian words.
namespace LeanAmmV2.Keys
${words}
end LeanAmmV2.Keys

namespace LeanAmmV2
open LeanSVM

${expectedEntry}

end LeanAmmV2
`
}

function project() {
  const name = 'lean-amm'
  const manifest = {
    version: '1.3.0', packagesDir: '.lake/packages',
    packages: [...dependencies].reverse().map(({ name, url, revision }) => ({
      url, type: 'git', subDir: null, scope: '', rev: revision, name: '«' + name + '»',
      manifestFile: 'lake-manifest.json', inputRev: revision, inherited: false, configFile: 'lakefile.toml',
    })),
    name: '«' + name + '»', lakeDir: '.lake', fixedToolchain: false,
  }
  const requirements = dependencies.map(({ name, url, revision }) => `[[require]]
name = "${name}"
git = "${url}"
rev = "${revision}"
`).join('\n')
  return {
    'lean-toolchain': toolchain + '\n',
    'lake-manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    'lakefile.toml': `name = "${name}"
version = "0.1.0"
defaultTargets = ["LeanAmmV2.Entry"]

${requirements}
[[lean_lib]]
name = "LeanAmm"

[[lean_lib]]
name = "LeanAmmV2"
globs = ["LeanAmmV2.+"]
`,
    'LeanAmmV2/Entry.lean': publicEntry(),
  }
}

const compiledModules = [
  'Compiled', 'CompiledAccounts', 'CompiledAdjust', 'CompiledBalances', 'CompiledClaim',
  'CompiledClaimArgs', 'CompiledCoverage', 'CompiledEntry', 'CompiledFees', 'CompiledFlow', 'CompiledHeaders',
  'CompiledIsolation', 'CompiledIssue', 'CompiledNft', 'CompiledLock', 'CompiledLockEntry', 'CompiledMemory', 'CompiledOwner', 'CompiledPosition', 'CompiledPure', 'CompiledRecords', 'CompiledReject', 'CompiledReplay', 'CompiledSwap',
]
const sourceFiles = [
  'LeanAmm/Math', 'LeanAmm/Program', 'LeanAmm/Verify',
  'LeanAmmV2/Calls', 'LeanAmmV2/Fees', 'LeanAmmV2/Program', 'LeanAmmV2/Proofs', 'LeanAmmV2/Wide',
  ...['FeeLedger', 'Fees', 'Locks', 'Reserves', 'Steps', 'Wide', 'Withdrawals', ...compiledModules].map(name => 'LeanAmmV2/Proofs/' + name),
  'scripts/AxiomsV2', 'scripts/CheckCompiledV2',
].map(path => path + '.lean')

function readLocal(root, path, max = 1024 * 1024) {
  const location = resolve(root, path)
  const rel = relative(root, location)
  assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'path escaped source')
  assert(realpathSync(location) === location, 'symlink rejected at ' + path)
  const stat = lstatSync(location)
  assert(stat.isFile() && stat.size > 0 && stat.size <= max, 'invalid file at ' + path)
  return readFileSync(location)
}
function sourceSnapshot(root) {
  const files = project()
  for (const file of sourceFiles) files[file] = readLocal(root, file).toString('utf8')
  const entry = readLocal(root, 'LeanAmmV2/Entry.lean').toString('utf8').split('\n')
  assert(entry.includes(expectedEntry), 'production entry changed')
  const candidate = readLocal(root, 'build/lean_amm_v2.so')
  assert.equal(candidate.length, size)
  assert.equal(digest(candidate), sha256, 'local candidate changed')
  assert.equal(readLocal(root, 'lean-toolchain').toString().trim(), toolchain)
  const lock = JSON.parse(readLocal(root, 'lake-manifest.json'))
  for (const dep of dependencies) assert(lock.packages.some(p => p.name === '«' + dep.name + '»' &&
    p.url === dep.url && p.rev === dep.revision), 'dependency changed for ' + dep.name)
  return files
}

// Each statement points to a declaration. Keep executable cases distinct from Lean theorems.
const handlers = [
  [0, 'Create pool', 'Fund the two vaults and issue the first position NFT.',
    'The funding and NFT checks use example accounts. Arbitrary mint and authority configurations remain open.'],
  [1, 'Add liquidity', 'Compute the new liquidity and round each required deposit up.',
    'The arithmetic starts with the amounts received. The sequence model assumes exact refunds and token transfers. Replays exercise examples.'],
  [2, 'Remove liquidity', 'Round each proportional withdrawal down and check both minimums.',
    'Minimums apply to gross amounts. A token can withhold part of the transfer.'],
  [3, 'Swap', 'Price against real plus virtual reserves, split the fee and check the output balance.',
    'The two vault checks concern the initial account records. Final settlement and token behavior are separate.'],
  [4, 'Claim LP fees', 'Use the position’s fee checkpoint to calculate earnings and pay accrued fees.',
    'The fee model bounds aggregate earnings when recorded liquidity matches all positions. Individual payouts and token transfers need separate checks.'],
  [5, 'Lock liquidity', 'Move unlocked units into permanent and vesting balances.',
    'The compiled result covers permanent locking without current or requested vesting. General schedules and later operations remain open.'],
  [6, 'Claim protocol fees', 'Check the configured recipient and clear the selected fee balance.',
    'The compiled proof follows the checks and transfer arguments. Final settlement depends on the token program.'],
  [7, 'Adjust range', 'Check the liquidity restrictions and apply the new reserve settings.',
    'Excluding other holders requires a consistent total across positions. Account relationships depend on additional assumptions.'],
  [8, 'Open position', 'Create an empty position and issue its NFT in a fixed pool.',
    'The compiled checks include the original NFT mint and both signed call results. Actual token changes have example coverage only.'],
].map(([tag, name, summary, limits]) => ({ tag, name, summary, limits }))

const allTags = handlers.map(h => h.tag)
const successfulRun = 'The decoded instructions pass the stated checks. The kit starts at entry zero with a valid input layout and the given tag, then exits with code zero.'
const fixtureLimit = 'This is one synthetic execution in the kit. It does not establish the outcome for every account layout.'
const fixtureSetup = 'The source and interpreter use the same serialized accounts and modeled token transfers.'

function claimsFor(files) {
  const rows = []
  function add(kind, module, name, tags, title, statement, assumptions, limits) {
    const file = 'LeanAmmV2/Proofs/' + module + '.lean'
    const leaf = name.split('.').at(-1)
    const id = kind + '-' + leaf.replace(/([a-z])([A-Z])/g, '$1-$2').replaceAll('_', '-').toLowerCase()
    const pattern = kind === 'replay' ? 'def ' : 'theorem '
    const lines = files[file].split('\n')
    let namespace = '', line = 0
    for (const [i, raw] of lines.entries()) {
      if (raw.startsWith('namespace ')) namespace = raw.trim().slice(10)
      if (raw.startsWith('end ')) namespace = ''
      if (raw.startsWith(pattern) && namespace + '.' + raw.slice(pattern.length).split(/\s+/)[0] === name) {
        assert(!line, 'duplicate declaration ' + name)
        line = i + 1
      }
    }
    assert(line, 'missing ' + name + ' in ' + file)
    rows.push({ id, kind, title, statement, assumptions, limits, name, file, line, tags })
  }
  const source = (module, symbol, ...rest) =>
    add('source', module, 'LeanAmmV2.Proofs.' + symbol, ...rest)
  const compiled = (module, symbol, ...rest) =>
    add('compiled', 'Compiled' + module, 'LeanAmmV2.Compiled.Flow.' + symbol, ...rest)
  const replay = (symbol, tag, title, statement, setup = fixtureSetup, limits = fixtureLimit) =>
    add('replay', 'CompiledReplay', 'LeanAmmV2.Compiled.Replay.' + symbol, [tag], title, statement, setup, limits)

  source('Steps', 'addStep_ok', [1], 'Deposits cover the new shares',
    'The liquidity increase is positive and meets the requested minimum. Each required payment rounds up in proportion to reserves and stays within the amount supplied.',
    'The source addStep calculation succeeds with the observed deposits, real reserves and outstanding liquidity.',
    'This statement ends at the computed payments. External token movements and refunds are separate steps.')
  source('Withdrawals', 'Withdrawals.split_cap', [2], 'Splitting a withdrawal cannot improve the gross payout',
    'For each token, all payouts together are at most the floor of the original reserve times the total burned share. This holds for any number of consecutive partial burns.',
    'Starting liquidity is positive. Each step runs removeStep successfully and subtracts both gross payouts and the burned liquidity, as in removeLiquidity.',
    'No other reserve changes intervene. Separate LP fees and transfer deductions are outside the bound.')
  source('Withdrawals', 'Withdrawals.full_burn', [2], 'A complete burn accounts for both real reserves',
    'When a sequence burns all starting liquidity, gross payouts equal the full original reserves on both sides. Neither real reserve nor any liquidity remains.',
    'The trace starts with positive liquidity. Only successful removeStep calculations and their three reserve and liquidity subtractions occur.',
    'This is a conditional accounting result. It does not establish that holders can burn locked liquidity, or that every transfer succeeds.')
  source('FeeLedger', 'FeeLedger.conservation', [1,2,3,4,8], 'Settled and outstanding LP earnings stay within fee credits',
    'Across arbitrary fee credits and independently timed settlements for one token, settled earnings plus unrounded outstanding accrual stay within cumulative fees. The model uses the actual earned, shlDiv and add128 arithmetic, including accumulator wrap.',
    'The model starts empty. Positions open at the current checkpoint, a weight changes only at settlement and each credit uses the sum of all current weights.',
    'This is an aggregate upper bound. It leaves open exact individual entitlements, pending counter writes, token payouts and completeness of the on-chain position list.')
  source('Steps', 'removeStep_ok', [2], 'Withdrawals round down',
    'Each gross payout equals the position’s proportional share rounded down. It meets the specified minimum and stays within the corresponding reserve.',
    'The source removeStep calculation succeeds for the requested liquidity reduction.',
    'A transfer fee may reduce the amount that reaches the recipient.')
  source('Reserves', 'Reserves.swapStep_books', [3], 'Each swap assigns fees to exactly one side',
    'The new input reserve and its retained fees equal the initial reserve plus the net deposit. The output reserve, gross payout and retained fees sum to the original output reserve. Only one side accrues fees.',
    'The source swapStep computation succeeds. It checks the compounding limit and both effective reserve additions.',
    'The equations describe the returned amounts. The later counter writes and token transfers remain separate.')
  source('Reserves', 'Reserves.Trace.solvent', [1,2,3,4,6,7], 'A ledger model preserves vault backing across operations',
    'Throughout any finite mix of these modeled operations, each vault continues to cover the real reserve, unpaid LP fees and protocol fees. Its initial excess stays unchanged. The proof includes a concrete deposit, reverse swap, withdrawal and both fee claims.',
    'Start with funded reserves and zero fee debt. The model uses successful swapStep, addStep and removeStep results, exact net receipts and gross debits, non-wrapping reserve additions, exact fee bookkeeping and claims bounded by accrued debt.',
    'This is a model of accounting. The proof does not show that every compiled instruction, external authority or transfer hook follows those rules. Individual LP entitlements remain open.')
  source('Steps', 'swapIn_ok', [3], 'Swaps with the fee on input',
    'The total fee rounds up on received input. The curve prices the remainder. The protocol cut fits inside the fee, the output is positive and below the real reserve, and the effective reserve product cannot fall.',
    'The swapIn calculation succeeds and the compounding share is at most 10,000 basis points.',
    'This covers the supplied reserves and rates. The token transfers and the origin of those inputs are separate questions.')
  source('Steps', 'swapOut_ok', [3], 'Swaps with the fee on output',
    'Gross output is the constant-product quote rounded down and stays below the real reserve. The fee rounds up on that output, includes the protocol cut and leaves a positive payout. The effective reserve product cannot fall.',
    'The swapOut calculation succeeds and the compounding share is at most 10,000 basis points.',
    'The computed payout can differ from the receiving account’s net increase.')
  source('Fees', 'protocolRate_toNat', [3], 'The protocol share follows three brackets',
    'Below 0.5% the protocol takes half the fee rate. From 0.5% through 1% it takes 0.25%. Above 1% it adds one tenth of the excess over 1% to that 0.25%.',
    'The input is a 64-bit rate in parts per billion. Integer division rounds down.',
    'This formula splits the pool fee. Conversion from rates to integer token amounts is a separate operation.')
  source('Fees', 'protocolRate_le', [3], 'The protocol share fits inside the fee',
    'For every possible fee word, the protocol rate is at most the supplied fee rate.',
    'Both rates use the same parts-per-billion units.',
    'Account transfers and rounding of charged amounts require separate checks.')
  source('Fees', 'protocolRate_step', [3], 'A one-unit fee change has a bounded effect',
    'Increasing the fee by one part per billion changes the protocol rate by zero or one part per billion.',
    'Adding one to the 64-bit input must fit without wrapping.',
    'The bound applies to the rate. A token payment also depends on trade size.')
  source('Fees', 'lpRate_le', [3], 'The combined rate has a ceiling',
    'The rate returned by lpRate is at most 890 million parts per billion, or 89%.',
    'The base and variable inputs are 64-bit words.',
    'This proves the ceiling on the output. It leaves the time schedule and volatility calculation open.')
  source('Wide', 'Wide.earned_toNat', [4], 'Position earnings use a precise rounding rule',
    'The accumulator difference wraps modulo 2¹²⁸. Multiplying it by position liquidity and dividing by 2⁶⁴ rounds down, with the result capped at 2⁶⁴ − 1.',
    'The current and checkpoint accumulators each use two 64-bit words.',
    'Whether those checkpoints represent the correct historical fees requires a separate accounting argument.')
  source('Wide', 'Wide.distribute_le', [4], 'One distribution stays within its budget',
    'Summing the rounded earnings across a list of positions gives at most the fee amount allocated for that distribution.',
    'All positions use the same fee increment, computed from their summed liquidity with 64 fractional bits.',
    'Repeated updates, checkpoint changes and withdrawals are outside this single-step result.')
  source('Locks', 'lockStep_ok', [5], 'Locking preserves liquidity',
    'Permanent and vesting balances increase by precisely the units taken from unlocked liquidity. At least one unit moves. A positive new vesting amount requires an empty vesting balance.',
    'The lockStep function reports success.',
    'The proof concerns balances. Schedule dates and position ownership are separate inputs.')
  source('Locks', 'vestStep_keeps', [5], 'Vesting moves units without creating them',
    'The vesting balance cannot grow, and the sum of unlocked and vesting units stays constant.',
    'The two original balances sum to less than 2⁶⁴.',
    'This statement does not determine which release time a clock should supply.')
  source('Locks', 'adjustOk_spec', [7], 'An adjustment requires all liquidity to be free',
    'The pool is adjustable. Its permanent lock is zero. The position has no permanent or vesting lock and its unlocked units equal total liquidity.',
    'The adjustOk predicate accepts the supplied fields.',
    'The predicate checks values. Their correspondence to the intended accounts requires separate evidence.')
  source('Locks', 'adjust_no_other_liquidity', [7], 'Other positions have zero liquidity',
    'Every other position has zero units when the adjustment gate accepts and all position balances add up to the pool total.',
    'The supplied list includes all other liquidity and the position-sum invariant holds.',
    'This uses the invariant as a premise. It leaves preservation of that invariant across all instructions open.')
  source('Wide', 'mulDiv_ok', [1, 2, 3], 'Rounded-down multiplication is exact',
    'The quotient equals the full mathematical product divided by a positive denominator, rounded down. The calculation leaves program state unchanged.',
    'The source mulDiv helper succeeds on 64-bit inputs.',
    'The theorem gives the result on success. Large products can lead to a rejected quotient.')
  source('Wide', 'mulDivCeil_ok', [1, 3], 'Rounded-up multiplication is exact',
    'The quotient equals the full mathematical product divided by a positive denominator, rounded up. The calculation leaves program state unchanged.',
    'The source mulDivCeil helper succeeds on 64-bit inputs.',
    'This covers the arithmetic primitive. Each caller still has to supply the correct values.')



  compiled('Entry', 'entry', allTags, 'The entry code reaches the right branch',
    'After traversing the serialized accounts, the interpreter reaches the branch for the instruction tag with the expected account count, first account pointer, instruction length and stack pointer.',
    'The program starts at zero, passes entryOK and receives a nonempty instruction in the kit’s InputLaidOut format.',
    'This establishes dispatch. Each branch has its own behavior after that point.')
  compiled('Reject', 'no_payload', allTags, 'Empty instructions leave input unchanged',
    'With no instruction bytes the source and interpreter return the same invalid-instruction error. All bytes in the input region stay unchanged.',
    'The decoded entry and empty-instruction blocks match the specified instructions and the parsed length is zero.',
    'This covers the early error before any handler is entered.')
  compiled('Headers', 'malformed', allTags, 'Malformed instruction headers are rejected',
    'The source and interpreter agree on the error for an unknown tag, a short instruction for tags 0–7, or an account count other than seven for tag 8. Every input-region byte remains unchanged.',
    'The entry point is zero, earlyOK passes and the kit can identify a tag in the serialized input.',
    'Errors deeper inside a well-formed request need separate analysis.')
  compiled('Records', 'records', [3], 'The swap parser binds the supplied accounts',
    'The parser requires at least 11 accounts. The first ten are full records. The pool, authority, mints, vaults, user token accounts and input token program point to their corresponding input records.',
    'The checked swap parser starts at instruction 3246 with the supplied layout, saved pointers and stack frame, and the run succeeds.',
    'This binds addresses to record positions. Ownership, signatures and the token programs’ behavior are separate checks.')
  compiled('Swap', 'swap_success', [3], 'Every successful swap passes the balance check',
    'Both pricing branches compute the protocol share from the observed fee word and read length-checked token balances around payout. The later reading covers the earlier reading plus the observed minimum, without wrapping.',
    successfulRun,
    'This result concerns observed values. Identifying the same account and the original minimum requires further evidence.')
  compiled('Coverage', 'Coverage.helper', [3], 'The vault check reports the exact error or success',
    'The helper returns the status for overflow in either sum, a short vault, insufficient backing or success. Its only possible write is the temporary balance word. The source helper has the same status, as shown by source_exact.',
    'The decoded helper and nested reader match the checked instruction blocks. Execution starts at instruction 1019 with two caller frames and arbitrary argument values.',
    'This helper reads the supplied addresses. The separate entry proof identifies those addresses for swaps.')
  compiled('Coverage', 'Coverage.swap_covered', [3], 'Both vaults cover their obligations before a swap',
    'The original direction byte selects the input and output vault records. Each has at least 165 bytes of data. Its starting balance covers the corresponding real reserve, unpaid LP fees and protocol fees in unbounded arithmetic.',
    successfulRun + ' The proof checks the call sites, both overflow branches, read-only helpers, clock and intervening writes.',
    'Coverage is a condition at entry. It does not show that all sufficiently funded swaps succeed or that external transfers preserve backing.')
  compiled('Coverage', 'Coverage.swap_source_solvent', [3], 'A successful machine swap passes the source solvency gate',
    'On the original serialized input, the Lean requireSolvent helper succeeds for the same pool and the same two vaults in token order and leaves the input unchanged.',
    successfulRun + ' The certificate binds the vault checks to the original records, without assuming helper outcomes.',
    'The result links one source check to the compiled swap. It leaves the full execution and final settlement open.')
  compiled('Memory', 'swap_minimum', [3], 'The minimum comes from the original request',
    'Both payout readings use input record 8, the user’s output token account. Their increase covers the exact 64-bit minimum at byte offset 10 of the original instruction.',
    successfulRun + ' The swapWritesOK check and SwapCalls condition preserve the relevant pointers and minimum across direct stores and helper calls.',
    'SwapCalls is an explicit assumption about external effects. This alone does not bind the pointer to the intended token owner.')
  compiled('Isolation', 'checkedRun_sound', [3], 'The write monitor preserves the interpreter result',
    'An accepted monitored execution has the same result as the ordinary interpreter at the same step budget. Every visited instruction nested below the handler satisfies the monitor’s access check.',
    'The monitored interpreter returns an outcome. Nested stores, clock writes and cross-program account writebacks must satisfy the stated bounds.',
    'The monitor runs in the replay checker. A deployed execution need not pass it.')
  compiled('Isolation', 'checked_swap', [3], 'Monitored swaps respect the original minimum',
    'Both payout readings use the output account at input record 8. The balance increase covers the exact minimum at instruction offset 10. The ordinary interpreter reaches the same successful exit.',
    'The program starts at zero with a valid swap layout. Both swap instruction checks pass and the monitored interpreter returns a successful exit.',
    'The monitor discharges the memory-preservation premise for accepted runs. Unmonitored runs still need independent write bounds or SwapCalls.')
  const lockCase = 'The tag 5 request has four accounts and at least 49 bytes. The existing vesting balance, cliff amount, per-period amount and period count are zero.'
  compiled('LockEntry', 'Lock.setup', [5], 'Lock setup preserves the input',
    'After account parsing, validation, the clock read and position refresh, the interpreter reaches the lock calculation with the original input bytes and the expected pool, position and instruction pointers.',
    successfulRun + ' ' + lockCase,
    'This follows a successful path. It leaves open which signers and account combinations can reach that path.')
  compiled('Lock', 'Lock.lock_success', [5], 'Permanent locks update both counters exactly',
    'The source lock step accepts a positive request. The pool and position permanent counters each rise by that amount without wrapping. Available liquidity falls by the same amount, and every input-region byte agrees with the source ledger update.',
    successfulRun + ' ' + lockCase,
    'The theorem describes the immediate ledger update. It does not establish subsequent behavior or arbitrary vesting schedules.')
  compiled('Lock', 'Lock.Outcome.conserved', [5], 'A permanent lock preserves the position total',
    'Available liquidity plus permanently locked liquidity has exactly the same total before and after the lock.',
    'The outcome satisfies the compiled permanent-lock theorem. ' + lockCase,
    'The result covers the two balances of this position. It makes no claim about other positions in the pool.')
  compiled('Lock', 'Lock.Outcome.allLocked', [5], 'A full permanent lock leaves no free balance',
    'Locking all available liquidity leaves both the position’s unlocked balance and its vesting balance at zero.',
    'The compiled permanent-lock outcome holds and the requested amount equals the original available liquidity. ' + lockCase,
    'This concerns the immediate result. Later operations require their own proofs.')
  compiled('Claim', 'claim_success', [6], 'Fee claims check the recipient before clearing',
    'A successful claim checks all four words of the configured token owner and clears the selected fee word. A zero claim exits there. A positive claim forwards the amount and checked destination to the transfer helper.',
    successfulRun + ' The claim check uses the configured public fee destination.',
    'This traces the selected values. Actual credit to the recipient depends on the external transfer.')
  compiled('Adjust', 'adjust_success', [7], 'A range change must retain real funding',
    'A successful adjustment passes the positive-liquidity and adjustment gates. At least one real reserve is positive, each real-plus-virtual reserve fits in 1 through 2⁶⁴ − 1, and five final writes determine the exit state.',
    successfulRun,
    'The theorem follows registers and memory readings. Other positions require the position-sum premise.')
  compiled('Adjust', 'no_other', [7], 'The compiled gate excludes competing liquidity',
    'Every other listed position has zero liquidity at the accepted adjustment gate.',
    'The gate is authorized, the two relevant reads are disjoint from a temporary stack word and the positions sum to pool liquidity.',
    'The theorem assumes complete position totals and the specified memory separation.')

  compiled('Position', 'Create.create_success', [8], 'An adjustable pool cannot open a second position',
    'Every successful Open position call has seven full account records. The first account has its signer flag set and the original pool has its adjustable flag cleared. The check reads the entry accounts before any NFT operations.',
    successfulRun + ' The checker follows all six serialized account advances and certifies the validation calls as read-only.',
    'The runtime supplies the signer flags. This establishes a necessary condition for success, without proving the NFT issue or final ledger.')
  compiled('Position', 'Create.fresh_helper', [8], 'The new account check agrees with the Lean source',
    'The compiled helper and Create.fresh_source give the same result for arbitrary arguments. They agree on the signer, writable flag, all four owner words, data size and zero first word. Every return leaves memory unchanged.',
    'The checker matches the fresh-account helper and its nested public key comparison. The proof starts at instruction 220 with a handler caller.',
    'A zero first data word does not require all account bytes to be zero. This result concerns one helper.')
  compiled('Position', 'Create.create_fresh', [8], 'The check applies to the original position account',
    'The original fourth account (record 3) passes the source checkFresh for the parsed program ID and exactly 320 data bytes. The same successful execution reaches instruction 640 with all input bytes unchanged.',
    successfulRun + ' The parsed program ID must lie in the input region so an instruction length cannot wrap it into stack space.',
    'The proof ends before NFT validation and issuance. It does not establish general transaction success or later settlement.')

  compiled('Nft', 'Nft.mint_helper', [8], 'Every position mint check agrees with the source',
    'The helper and Nft.mint_source accept the same mint and authority inputs. Every rejection returns badNft. Neither changes memory. Both compare all four words of the token program and authority.',
    'The decoded blocks for the mint validation and nested comparisons match. The helper starts at instruction 291 with the handler caller.',
    'This check compares account values. It does not derive the authority address or issue a token.')
  compiled('Nft', 'Nft.create_mint', [8], 'The position mint starts with no supply or freeze authority',
    'Record 4 must be an initialized 82-byte classic SPL Token mint, with zero supply, zero decimals, no freeze authority and mint authority equal to the key in record 2. The source check accepts the original input.',
    successfulRun + ' The parsed program ID lies in the input region. The proof tracks the original account pointers and establishes that input bytes remain unchanged through mint validation.',
    'The check concerns initial mint state. Authority derivation and token-program effects require separate verification.')
  compiled('Issue', 'Issue.issue_order', [8], 'Both signed token calls must report success',
    'The opening call receives the original accounts and zero initial liquidity. The execution writes the MintTo opcode and amount one, makes a signed call with three account infos, writes the authority-removal bytes, then makes another signed call with two account infos. Each call has one signer group and returns zero.',
    successfulRun + ' The parsed program ID lies in the input region. The control-flow certificate follows the same execution through both call sites and their return checks.',
    'This proves the selected stores and call results. It does not prove every descriptor or payload byte at invocation, signature enforcement, final supply, ownership or actual authority removal.')

  replay('createCase', 0, 'A funded pool issues its first NFT',
    'With deposits of 10,000 and 20,000 units, vault coverage and balance conservation pass. The first position holds all positive liquidity, the NFT supply is one and mint authority is removed.',
    'Fresh accounts use a modeled token program with an added mint-authority removal operation.',
    'A separate empty-funding example fails. Other mint configurations remain open.')
  replay('addCase', 1, 'A proportional deposit adds 10,000 units',
    'The position and pool gain 10,000 liquidity units for deposits of 10,000 and 20,000. Both vaults cover their obligations and the paired balances reconcile.',
    fixtureSetup, 'One additional case raises the requested minimum by one and fails. Other deposit ratios need separate evidence.')
  replay('removeCase', 2, 'A proportional withdrawal reduces liquidity',
    'Removing 10,000 liquidity units reduces the pool and position totals together. The vaults still cover their obligations and paired balances reconcile.',
    fixtureSetup, 'The example uses a transferable balance and gross minimums. Transfer fees could reduce the net amount.')
  replay('swapCase', 3, 'A swap is checked against an independent calculation',
    'For a 10,000-unit input, the test recomputes the curve output, rounded fee, protocol split, LP accrual and balance changes. Source and interpreter agree on the result.',
    'The base case uses a flat fee, zero virtual reserves and an output-side charge.',
    'All 15 swap cases also pass the nested write monitor. The modeled transfers sample reverse trades, compounding, withholding and a falling balance.')
  replay('feesCase', 4, 'A position collects 15 units',
    'The payout increases the recipient’s A balance by 15 and clears both the position’s pending amount and the pool’s matching obligation.',
    'The position starts with 15 pending units and the vault holds funds to cover them.',
    'A pending amount above the pool credit fails in a second example. Longer claim histories remain open.')
  replay('lockCase', 5, 'Permanent and vesting balances reconcile',
    'The fixture moves 100,000 units to the permanent lock and 20,000 into vesting. The three position balances sum to the original unlocked amount.',
    'The position starts with one million unlocked units and the fixture supplies a fixed schedule.',
    'Separate cases cover locking the entire position, adding to existing locks and rejecting overflowing counters.')
  replay('claim', 6, 'A protocol payout clears the balance',
    'A claim for 600 units clears the A fee balance and credits that amount to the designated account. The vault and recipient balances reconcile.',
    'The destination’s token owner matches the configured public address.',
    'Other cases cover zero and positive B payouts and a mismatch in each owner word. They use a token model.')
  replay('adjustCase', 7, 'An adjustment updates the range',
    'The test checks the requested real reserves, virtual reserves of 3,000 and 4,000, the B reference balance, liquidity and both vaults.',
    'A single unlocked position owns all liquidity in an adjustable pool.',
    'A second success case moves funds on both sides. Failures include locked funds, a partial holder and overflow.')
  replay('createPositionCase', 8, 'A new position starts empty',
    'The position count increases by one, unlocked liquidity starts at zero and the holder receives one NFT with mint authority removed.',
    'The pool has a fixed range. The model adds mint-authority removal to the kit’s token operations.',
    'Failure cases cover an adjustable pool, missing signer flags, write access, owner, size and reinitialization. The full token runtime is outside this test.')

  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  return rows
}

const limitations = [
  'The release record identifies the program deployed at mainnet slot 480,486,410. Offline replay checks its build hash. Verify current on-chain bytes separately because the program can be upgraded.',
  'Lean checks specific source functions and conditional theorems about the kit’s sBPF interpreter. General equivalence between the source and every compiled execution remains open.',
  'The ELF decoder, interpreter and modeled external calls determine what the compiled checks mean. The nested write monitor checks replay runs. The minimum-output result for unmonitored swaps requires helper-call assumptions or a proof of the write bounds. The initial vault coverage proof is independent of that monitor.',
  'Replay compares synthetic inputs and account bytes before error rollback. Signatures, token extensions, transfer hooks and settlement in the full runtime need independent checks.',
]

const replayScript = `#!/bin/sh
set -eu
export LEAN_NUM_THREADS=4
export ELAN_TOOLCHAIN=${toolchain}

sha256sum -c SOURCE-SHA256SUMS
mkdir -p build
lake --no-cache build LeanAmmV2.Entry
lake --no-cache exe lean-svm build LeanAmmV2.Entry LeanAmmV2.entrypoint -o build/lean_amm_v2.so
printf '%s  %s\\n' '${sha256}' 'build/lean_amm_v2.so' | sha256sum -c -
lake --no-cache build LeanAmmV2.Proofs
lake --no-cache env lean scripts/AxiomsV2.lean
lake --no-cache env lean scripts/CheckSource.lean
lake --no-cache build LeanAmmV2.Proofs.Compiled LeanAmmV2.Proofs.CompiledOwner
lake --no-cache env lean scripts/CheckCompiledV2.lean
`

// Include every theorem in the source modules in addition to the selected printed declarations.
const checkSource = `import Lean.Util.CollectAxioms
import LeanAmmV2.Proofs

open Lean in
run_cmd do
  let env ← getEnv
  let mut count : Nat := 0
  let mut modules : Nat := 0
  for mod in env.header.moduleNames, data in env.header.moduleData do
    if mod.toString.startsWith "LeanAmmV2.Proofs." &&
        !(mod.toString.startsWith "LeanAmmV2.Proofs.Compiled") then
      modules := modules + 1
      for c in data.constants do
        if c.isTheorem then
          count := count + 1
          for ax in ← collectAxioms c.name do
            unless #[\`\`propext, \`\`Classical.choice, \`\`Quot.sound].contains ax do
              throwError "{c.name} uses an unexpected axiom"
  unless modules ≥ 7 && count ≥ 31 do throwError "Source proof modules missing"
  logInfo m!"Axiom check passed for {count} theorem declarations in {modules} source proof modules."
`

function readme() {
  return `# Lean AMM v2 proof replay

Solana mainnet program — ${program}
Finalized deployment slot — 480486410
Executable size — ${size} bytes
Executable SHA-256 — ${sha256}

The recorded deployment allocated 89,232 bytes of program storage after
the upgradeable loader header. The first 44,616 bytes contain the executable.
The remaining 44,616 were zero-filled. The digest above covers the executable
alone. To compare the release with a fresh read, verify the loader, program
data address and authority, then hash the executable and check the remaining
bytes separately. This archive makes no such read.

The immutable source reference is the SHA-256 of SOURCE-SHA256SUMS. Its first
16 hex digits appear in the archive name. All paths in the manifest are
relative to this folder. This snapshot stands on its own without an AMM Git
checkout. It contains source and checks only.

## Running the checks

Use Linux with a POSIX shell, GNU coreutils, Git, a C build toolchain and
Elan with ${toolchain}. Install that Lean version first if necessary.

    elan toolchain install ${toolchain}
    nice -n 19 sh replay.sh

Lake fetches the following dependencies on the first run. Access to these
repositories and their pinned revisions is required unless already cached.

${dependencies.map(d => '- ' + d.url + ' at ' + d.revision).join('\n')}

The script stops on error. First it verifies the source manifest. Then it
builds the production entry point with lean-svm and checks the full ELF
hash before running any proof or fixture checks. The check creates
build/lean_amm_v2.so locally. No blockchain connection is needed.

The source proof build checks LeanAmmV2/Proofs.lean and its imports.
scripts/AxiomsV2.lean prints the dependencies of selected theorems.
scripts/CheckSource.lean checks the source proof modules. The compiled
proof build and scripts/CheckCompiledV2.lean check the sBPF interpreter
theorems, decoded instruction blocks, deliberately altered instruction
arrays and replay cases. Expect 18 successful cases, 59 expected failures,
and twenty-three rejected modifications of the decoded program. Both theorem checks
reject any axiom outside
propext, Classical.choice and Quot.sound.

## Can an adjustable pool open another position?

CompiledPosition.lean follows a successful Open position instruction
from entry. Create.create_success establishes seven full records, the
owner signer flag and a zero adjustable flag on the initial pool.
Create.fresh_helper and Create.fresh_source agree on the result and
unchanged memory for the new account check, including each failure.
Create.create_fresh connects this to the original fourth record. It
requires the parsed program ID to be inside the input region. This
checks the signer, write access, program owner, size and first data word.
Signature validation belongs to the runtime.

CompiledNft.lean follows an original mint and authority through the
complete mint validation helper. CompiledIssue.lean checks the opening
arguments, selected MintTo and SetAuthority payload stores and two
successful signed calls on the same execution. The proof does not
establish the entire CPI descriptor, signer seeds or actual token effects.
Ten extra failure cases cover the mint checks and rejection of either call.

## Can splitting a withdrawal or delaying fee settlement pay more?

Withdrawals.lean bounds the total gross output across any consecutive
burns by the initial pro-rata floor. A full burn accounts for both real
reserves exactly. It excludes intervening reserve changes and fee claims.

FeeLedger.lean proves an aggregate upper bound on earnings for one token
with arbitrary credit and settlement times. It tracks the actual UInt64
arithmetic including wrap. The pool liquidity must equal all current
weights at each credit. Positions begin at the current checkpoint and
can change weight only on settlement. Neither proof verifies the whole
handler, token transfers, or individual LP entitlements.

## What does the vault proof cover?

CompiledCoverage.lean follows a successful swap from entry to both
solvency calls. It binds the checks to the initial pool and vault records.
The source requireSolvent check accepts those same accounts.

Reserves.lean separately proves conservation over mixed operations in a
ledger model. It assumes exact gross debits, net receipts, successful
reserve arithmetic, precise fee updates and claims within recorded debt.
The mixed_example theorem gives a concrete trace. Neither argument proves
that every transfer hook or token program produces the modeled effects.

## Source boundary

LeanAmmV2/Program.lean contains the nine handlers. LeanAmm contains the
shared v1 source modules imported by this build. LeanAmmV2/Entry.lean is
a minimal reproduction of the production entry definition. Its four public
constants are the 32 bytes from base58 decoding the fee destination
${destination}, read as four consecutive little-endian
64-bit words. Only the production entry is included. The Lake configuration
uses the pinned revisions above and omits unrelated targets.

The protocol share comes out of a single pool fee. The LP share can remain
owed to providers or compound into the reserves. The source theorems check
both fee directions, bounds on the split and the rate ceiling.
They leave the full time and volatility schedule open.

## What a passing run means

${limitations.map(s => '- ' + s).join('\n')}

The entry, header and empty-input theorems cover the shared instruction path.
The swap proofs bind the parsed account records and check the payout minimum
under stated write restrictions. The checker also runs a nested write monitor
on swap examples. That monitor is separate from the instructions deployed
on Solana. The permanent-lock proof compares every input-region byte with
the expected source ledger update for successful requests with no current or new
vesting. The protocol-claim and adjustment results concern specified observations
on successful executions. New-position checks are described above.
Other handlers have arithmetic results
where listed and executable examples. In particular, the NFT examples
use a modeled authority removal operation. Read the exact statements and
hypotheses in LeanAmmV2/Proofs and examine the fixtures in CompiledReplay.lean.
`
}

function supportFiles() {
  return { 'README.md': readme(), 'replay.sh': replayScript, 'scripts/CheckSource.lean': checkSource }
}



// A newly added proof or source edit needs review before its bytes can be made public.
// Recompute this pin only from the reviewed files listed in sourceFiles.
const reviewedDigest = 'f7c7e51f5045a1f0b4a6487da4f6a22c44a8f360e8824f34e8c0d54508e0dd80'
const checksumList = (files, paths = Object.keys(files)) =>
  [...paths].sort().map(file => digest(files[file]) + '  ' + file + '\n').join('')

function checkPublicText(file, text) {
  assert.equal(typeof text, 'string')
  const blocked = [
    /[\x00-\x08\x0b-\x1f\x7f\ufffd]/,
    /(?:^|[^a-z])(?:helius|api[_-]?key|secret[_-]?key|private[_-]?key|access[_-]?token|passphrase|bearer|mnemonic)\b/i,
    /(?:^|[^a-z])(?:\.ssh\/|\.config\/|~\/|\/(?:home|tmp|Users|root|etc|var)\/)|(?:^|\/)id\.json\b/i,
    /\.(?:pem|key|p12)\b|keypair\.(?:json|txt)\b|-----BEGIN [^-]+-----/i,
    /\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){31,}\s*\]/,
    /(?:^|[^a-z\d])[a-z\d+/]{80,}={0,2}(?:[^a-z\d]|$)/i,
  ]
  for (const pattern of blocked) assert(!pattern.test(text), 'sensitive content rejected in ' + file)
  const urls = text.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"')]+/gi) || []
  for (const url of urls) assert(dependencies.some(d => d.url === url), 'unexpected URL in ' + file)
}

function checkSources(files) {
  const expected = { ...project(), ...supportFiles() }
  assert.deepEqual(Object.keys(files).sort(), [...sourceFiles, ...Object.keys(expected)].sort(), 'incorrect export files')
  for (const [file, text] of Object.entries(files)) {
    checkPublicText(file, text)
    if (Object.hasOwn(expected, file)) assert(text === expected[file], 'unexpected generated content in ' + file)
  }
  // The replay must actually load every public module. A declared theorem in a
  // disconnected source file is not evidence that a replay has checked it.
  const reached = new Set()
  function visit(file) {
    if (reached.has(file)) return
    assert(Object.hasOwn(files, file), 'unresolved local import')
    reached.add(file)
    for (const [, mod] of files[file].matchAll(/^import (LeanAmm[\w.]*)$/gm)) {
      visit(mod.replaceAll('.', '/') + '.lean')
    }
  }
  for (const entry of ['LeanAmmV2/Entry.lean', 'scripts/AxiomsV2.lean', 'scripts/CheckSource.lean', 'scripts/CheckCompiledV2.lean']) {
    visit(entry)
  }
  for (const file of sourceFiles) assert(reached.has(file), 'replay does not import ' + file)
  const actual = digest(checksumList(files, sourceFiles))
  assert(actual === reviewedDigest, 'review the source changes before publication, new allowlist SHA-256 ' + actual)
  const entries = ['createPool', 'addLiquidity', 'removeLiquidity', 'swap', 'claimFees', 'lock', 'claimProtocol', 'adjust', 'createPosition']
  entries.forEach((name, tag) => assert(files['LeanAmmV2/Program.lean'].includes('if op == ' + tag + ' then ' + name + ' '), 'handler changed'))
  claimsFor(files)
}


const prefix = 'lean-amm-v2-' + sha256.slice(0, 12) + '-'
const folderName = manifest => prefix + digest(manifest).slice(0, 16)
const maxSize = 4 * 1024 * 1024
const block = 512
const padded = length => Math.ceil(length / block) * block

// Small, fixed USTAR subset. Every entry is regular UTF-8 text with no owner, mtime or local path.
function tar(files, folder) {
  const parts = []
  for (const file of Object.keys(files).sort()) {
    const path = folder + '/' + file
    assert(/^[a-zA-Z0-9._/-]{1,99}$/.test(path) && !path.includes('..') && !path.startsWith('/'))
    const body = Buffer.from(files[file])
    const header = Buffer.alloc(block)
    const octal = (offset, length, number) => {
      const digits = number.toString(8)
      assert(digits.length < length)
      header.write(digits.padStart(length - 1, '0'), offset, 'ascii')
    }
    header.write(path, 0, 'ascii')
    octal(100, 8, 0o644)
    octal(108, 8, 0)
    octal(116, 8, 0)
    octal(124, 12, body.length)
    octal(136, 12, 0)
    header.fill(32, 148, 156)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    octal(329, 8, 0)
    octal(337, 8, 0)
    octal(148, 7, header.reduce((sum, n) => sum + n, 0))
    header[154] = 0
    parts.push(header, body, Buffer.alloc(padded(body.length) - body.length))
  }
  const data = Buffer.concat([...parts, Buffer.alloc(2 * block)])
  assert(data.length < maxSize)
  return data
}

function compress(data) {
  const compressed = gzipSync(data, { level: 9 })
  compressed[9] = 255 // neutral OS identifier
  return compressed
}

function pack(files) {
  checkSources(files)
  const manifest = checksumList(files)
  const folder = folderName(manifest)
  const data = compress(tar({ ...files, 'SOURCE-SHA256SUMS': manifest }, folder))
  return { folder, data, manifest }
}

function unpack(data, folder) {
  const raw = gunzipSync(data, { maxOutputLength: maxSize })
  const all = [...sourceFiles, ...Object.keys(project()), ...Object.keys(supportFiles()), 'SOURCE-SHA256SUMS'].sort()
  const files = {}
  let start = 0
  for (const file of all) {
    const header = raw.subarray(start, start + block)
    const name = header.toString('utf8', 0, 100).split('\0')[0]
    assert(name === folder + '/' + file && header[156] === 48, 'unexpected archive entry')
    const field = header.toString('ascii', 124, 135)
    assert(/^[0-7]{11}$/.test(field), 'invalid tar member size')
    const bytes = parseInt(field, 8)
    start += block
    assert(bytes > 0 && bytes <= 1024 * 1024 && start + bytes <= raw.length, 'bad archive member length')
    files[file] = raw.toString('utf8', start, start + bytes)
    start += padded(bytes)
  }
  const manifest = files['SOURCE-SHA256SUMS']
  delete files['SOURCE-SHA256SUMS']
  assert(manifest === checksumList(files), 'source checksum mismatch')
  assert(folder === folderName(manifest), 'incorrect source reference')
  const rebuilt = pack(files)
  assert(data.equals(rebuilt.data), 'noncanonical archive')
  return files
}


function evidence(files, bundle) {
  const { data, folder, manifest } = bundle
  const sourceSha256 = digest(manifest)
  const sourceRef = sourceSha256.slice(0, 16)
  const archive = '/amm-evidence/' + folder + '.tar.gz'
  const archiveSha256 = digest(data)
  const replay = `(
  set -eu
  work=$(mktemp -d)
  cd "$work"
  curl -fsSL 'https://proofs.leanclient.app${archive}' -o proofs.tar.gz
  printf '%s  %s\\n' '${archiveSha256}' proofs.tar.gz | sha256sum -c -
  tar -xzf proofs.tar.gz
  cd ${folder}
  nice -n 19 sh replay.sh
)`
  return {
    program, sha256, size, toolchain, sourceRef, sourceSha256, archive, archiveSha256, replay,
    dependencies, limitations, handlers, claims: claimsFor(files),
  }
}

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const modulePath = join(web, 'src/ammEvidence.js')
const moduleHeader = '// Generated by scripts/amm-evidence.mjs. Verify with --check.\nexport const ammEvidence = '
const moduleText = details => moduleHeader + JSON.stringify(details, null, 2) + '\n'

function verifyPublished() {
  const text = readLocal(web, 'src/ammEvidence.js').toString('utf8')
  assert(text.startsWith(moduleHeader), 'unexpected evidence module')
  const details = JSON.parse(text.slice(moduleHeader.length))
  assert(/^[0-9a-f]{16}$/.test(details.sourceRef))
  const folder = prefix + details.sourceRef
  const path = 'amm-evidence/' + folder + '.tar.gz'
  assert.equal(details.archive, '/' + path)
  const data = readLocal(web, path, maxSize)
  assert.equal(digest(data), details.archiveSha256, 'download digest mismatch')
  const files = unpack(data, folder)
  assert(text === moduleText(evidence(files, pack(files))), 'evidence does not match the archive')
  return details
}

function publish(files) {
  const bundle = pack(files)
  const { folder, data } = bundle
  const details = evidence(files, bundle)
  unpack(data, folder)
  const directory = join(web, 'amm-evidence')
  mkdirSync(directory, { recursive: true })
  assert(realpathSync(directory) === directory && realpathSync(dirname(modulePath)) === dirname(modulePath))
  const location = join(directory, folder + '.tar.gz')
  if (existsSync(location)) {
    assert(data.equals(readLocal(directory, folder + '.tar.gz', maxSize)), 'existing download has other bytes')
  } else {
    writeFileSync(location, data, { flag: 'wx' })
  }
  if (existsSync(modulePath)) {
    assert(realpathSync(modulePath) === modulePath && lstatSync(modulePath).isFile())
    assert(readLocal(web, 'src/ammEvidence.js').toString('utf8').startsWith(moduleHeader))
  }
  writeFileSync(modulePath, moduleText(details))
  return verifyPublished()
}

export { sourceFiles, pack, unpack, checkPublicText, checkSources, verifyPublished, evidence, supportFiles }

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let result
  if (args.length === 1 && args[0] === '--check') {
    result = verifyPublished()
  } else if (args.length === 2 && args[0] === '--source') {
    result = publish({ ...sourceSnapshot(realpathSync(args[1])), ...supportFiles() })
  } else {
    throw new Error('Use --check or --source <v2-checkout>')
  }
  console.log(result.archive)
  console.log('SHA-256 ' + result.archiveSha256)
  console.log(result.claims.length + ' evidence statements across ' + result.handlers.length + ' handlers verified.')
}
