import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { ammEvidence as evidence } from '../src/ammEvidence.js'
import { checkPublicText, checkSources, pack, unpack, verifyPublished } from './amm-evidence.mjs'

const archive = readFileSync(new URL('..' + evidence.archive, import.meta.url))
const folder = evidence.archive.split('/').at(-1).slice(0, -7)
const files = unpack(archive, folder)

test('the published module and reproducible archive match without a local AMM checkout', () => {
  assert.equal(JSON.stringify(verifyPublished()), JSON.stringify(evidence))
  const reversed = Object.fromEntries(Object.entries(files).reverse())
  assert(pack(reversed).data.equals(archive))
  assert(evidence.archive.includes(evidence.sourceRef))
  assert(evidence.sourceSha256.startsWith(evidence.sourceRef))
  assert(evidence.replay.includes(evidence.archiveSha256))
  assert(evidence.replay.includes('https://proofs.leanclient.app' + evidence.archive))
  assert(files['replay.sh'].includes(evidence.sha256))
  assert(files['replay.sh'].indexOf(evidence.sha256) < files['replay.sh'].indexOf('CheckCompiledV2.lean'))
  const lock = JSON.parse(files['lake-manifest.json'])
  for (const { url, revision } of evidence.dependencies) {
    assert(lock.packages.some(p => p.url === url && p.rev === revision && p.inputRev === revision))
    assert(files['lakefile.toml'].includes(revision))
  }
})

test('every tag has a replay case, and every reference names a real declaration at the cited line', () => {
  const { handlers, claims } = evidence
  assert.deepEqual(handlers.map(h => h.tag), [0, 1, 2, 3, 4, 5, 6, 7, 8])
  for (const { tag } of handlers) {
    assert(claims.some(c => c.kind === 'replay' && c.tags.includes(tag)))
    assert(claims.some(c => c.kind === 'compiled' && c.tags.includes(tag)))
  }
  assert.equal(new Set(claims.map(c => c.id)).size, claims.length)
  for (const c of claims) {
    const leaf = c.name.split('.').at(-1)
    const decl = files[c.file].split('\n')[c.line - 1]
    const [command, symbol] = decl.split(/\s+/)
    assert.equal(command, c.kind === 'replay' ? 'def' : 'theorem')
    assert.equal(symbol.split('.').at(-1), leaf)
    assert(c.name.endsWith('.' + symbol))
    assert(c.assumptions && c.limits && c.title && c.statement)
    assert(c.tags.every(tag => handlers[tag]?.tag === tag))
  }
})

test('the snapshot records the release separately from its offline replay', () => {
  assert(files['README.md'].includes(evidence.program))
  assert(files['README.md'].includes('480486410'))
  assert(files['README.md'].includes('89,232'))
  assert(files['README.md'].includes(evidence.sha256))
  assert(files['replay.sh'].includes('ELAN_TOOLCHAIN=' + evidence.toolchain))
  assert(evidence.claims.some(c => c.name.endsWith('.Lock.lock_success') && c.tags.includes(5)))
  assert(evidence.claims.some(c => c.name.endsWith('.checked_swap') && c.tags.includes(3)))
  for (const [id, suffix] of [
    ['compiled-helper', '.Coverage.helper'],
    ['compiled-swap-covered', '.Coverage.swap_covered'],
    ['compiled-swap-source-solvent', '.Coverage.swap_source_solvent'],
    ['source-swap-step-books', '.Reserves.swapStep_books'],
    ['source-solvent', '.Reserves.Trace.solvent']
  ]) {
    assert(evidence.claims.some(c => c.id === id && c.name.endsWith(suffix) && c.tags.includes(3)))
  }
  assert(files['scripts/CheckCompiledV2.lean'].includes('unless Coverage.swapCoverageOK code'))
  for (const [id, suffix] of [
    ['compiled-create-success', '.Create.create_success'],
    ['compiled-fresh-helper', '.Create.fresh_helper'],
    ['compiled-create-fresh', '.Create.create_fresh']
  ]) {
    assert(evidence.claims.some(c => c.id === id && c.name.endsWith(suffix) && c.tags.includes(8)))
  }
  assert(files['scripts/CheckCompiledV2.lean'].includes('unless Create.createFreshOK code'))
  for (const [id, suffix] of [
    ['compiled-mint-helper', '.Nft.mint_helper'],
    ['compiled-create-mint', '.Nft.create_mint'],
    ['compiled-issue-order', '.Issue.issue_order']
  ]) {
    assert(evidence.claims.some(c => c.id === id && c.name.endsWith(suffix) && c.tags.includes(8)))
  }
  for (const [id, suffix] of [
    ['source-split-cap', '.Withdrawals.split_cap'],
    ['source-full-burn', '.Withdrawals.full_burn'],
    ['source-conservation', '.FeeLedger.conservation']
  ]) {
    assert(evidence.claims.some(c => c.id === id && c.name.endsWith(suffix)))
  }
  assert(files['scripts/CheckCompiledV2.lean'].includes('unless Issue.issueOK code'))
  assert.equal(files['scripts/CheckCompiledV2.lean'].match(/if Issue[.]issueOK [(]code[.]set!/g).length, 8)
  assert(files['LeanAmmV2/Proofs/CompiledNft.lean'].includes('theorem mint_source'))
  assert(files['LeanAmmV2/Proofs/CompiledIssue.lean'].includes('theorem issue_order'))
  assert.equal(files['scripts/CheckCompiledV2.lean'].match(/if Create[.]createFreshOK [(]code[.]set!/g).length, 6)
  assert(files['LeanAmmV2/Proofs/CompiledPosition.lean'].includes('theorem fresh_source'))
  assert(files['README.md'].includes('59 expected failures'))
  assert(files['README.md'].includes('twenty-three rejected modifications'))
  assert.equal(files['scripts/CheckCompiledV2.lean'].match(/if Coverage\.swapCoverageOK \(code\.set!/g).length, 3)
  assert(!/curl|wget|solana (?:program|transfer)/.test(files['replay.sh']))
})

test('new files, changes to reviewed source, generated scripts or dependencies fail closed', () => {
  assert(Object.keys(files).every(f => !/key|\.so\b|\.env|^\.|\.git|\.\./i.test(f)))
  for (const extra of ['../escape.lean', 'build/extra.so', '.settings']) {
    assert.throws(() => checkSources({ ...files, [extra]: 'abc' }), /incorrect export files/)
  }
  for (const path of ['LeanAmmV2/Program.lean', 'replay.sh', 'lake-manifest.json']) {
    assert.throws(() => checkSources({ ...files, [path]: files[path] + '\n' }), /review the source|unexpected generated/)
  }
  for (const unsafe of ['~/' + 'test', 'https://' + 'untrusted.invalid', '\0', JSON.stringify(Array(64).fill(0))]) {
    assert.throws(() => checkPublicText('fixture', unsafe), /rejected|unexpected URL/)
  }
})

test('the reader rejects alternate entries, paths, byte edits, padding and appended data', () => {
  const raw = gunzipSync(archive)
  for (const offset of [0, 156, 512, raw.length - 1]) {
    const copy = Buffer.from(raw)
    copy[offset] ^= 1
    assert.throws(() => unpack(gzipSync(copy), folder))
  }
  assert.throws(() => unpack(archive, '../other'))
  assert.throws(() => unpack(Buffer.concat([archive, Buffer.alloc(512)]), folder))
})
