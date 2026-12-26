import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import YAML from 'yaml'
import approvals from './harness-release-approvals.json' with { type: 'json' }
import { exclusions, lockedStandaloneVersion, reportLockChanges, verifyWorkspace } from './lib/harness-release-policy.mjs'

const entry = { resolution: { integrity: 'sha512-original' } }
function verifyFixture(t, key, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-policy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const packages = Object.fromEntries(approvals.cordisExempt.map(id => [id, entry]))
  packages[key] = entry
  writeFileSync(join(dir, 'pnpm-lock.yaml'), YAML.stringify({ lockfileVersion: '9.0', packages }))
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), YAML.stringify({
    verifyDepsBeforeRun: false,
    minimumReleaseAge: 1440,
    minimumReleaseAgeStrict: true,
    minimumReleaseAgeIgnoreMissingTime: false,
    minimumReleaseAgeExclude: exclusions('root'),
    ...overrides,
  }))
  verifyWorkspace('root', dir)
}

const agent = '@deepseek-ai/dsh-agent'
const version = approvals.root.dshVersions[0]

test('standalone builds select the single locked host independently of dist-tags or subpackages', () => {
  const packages = { '@deepseek-ai/dsh-agent@2.0.0': entry, '@deepseek-ai/dsh@1.0.0-rc.1': entry }
  assert.equal(lockedStandaloneVersion(packages), '1.0.0-rc.1')
  assert.throws(() => lockedStandaloneVersion({}), /one locked/)
  assert.throws(() => lockedStandaloneVersion({ ...packages, '@deepseek-ai/dsh@2.0.0': entry }), /one locked/)
  assert.throws(() => lockedStandaloneVersion({ '@deepseek-ai/dsh@latest': entry }), /exact package/)
})

test('updates and standalone staging resolve floating first-party tags to the tested root versions', () => {
  const read = path => YAML.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
  const locked = read('../pnpm-lock.yaml').importers['.'].dependencies
  const root = read('../pnpm-workspace.yaml')
  const standalone = read('../standalone/pnpm-workspace.yaml')
  for (const name of ['kiokuko-dsh', 'agenticreplay']) {
    const version = locked[name].version.split('(')[0]
    assert(approvals.firstPartyExempt.includes(`${name}@${version}`))
    for (const config of [root, standalone]) {
      assert.equal(config.overrides?.[`${name}@latest`], version, `pin ${name}@latest to the root lockfile`)
    }
  }
})

test('multiple releases apply only to approved names in their own workspace', () => {
  const policy = structuredClone(approvals)
  policy.root.dshVersions.push('999.0.0-alpha.2')
  const keys = exclusions('root', policy)
  assert(keys.includes(`${agent}@${version}`))
  assert(keys.includes(`${agent}@999.0.0-alpha.2`))
  assert(!keys.includes(`${policy.standaloneOnlyDshNames[0]}@999.0.0-alpha.2`))
  assert(!exclusions('standalone', policy).includes(`${agent}@999.0.0-alpha.2`))
})

for (const key of [`${agent}@999.0.0-alpha.2`, `@deepseek-ai/dsh-new-plugin@${version}`,
  '@deepseek-ai/unknown@1.0.0', 'kiokuko-dsh@999.0.0']) {
  test(`reject unapproved ${key}`, t => {
    assert.throws(() => verifyFixture(t, key), /unapproved release/)
  })
}

test('known native and legacy packages retain the age gate', t => {
  for (const key of [approvals.sharedKnown[0], approvals.root.extraKnown[0]]) {
    assert(!exclusions('root').includes(key))
    verifyFixture(t, key)
  }
})

test('reject broad exemptions in either approvals or workspace', t => {
  for (const key of ['@deepseek-ai/*', '@deepseek-ai/dsh-*', `@deepseek-ai/dsh-*@${version}`, agent]) {
    const policy = structuredClone(approvals)
    policy.firstPartyExempt.push(key)
    assert.throws(() => exclusions('root', policy), /exact package/)
    assert.throws(() => verifyFixture(t, `${agent}@${version}`, {
      minimumReleaseAgeExclude: [...exclusions('root'), key],
    }), /run pnpm sync/)
  }
})

test('reject weakened age settings', t => {
  for (const overrides of [{ minimumReleaseAge: 0 }, { minimumReleaseAgeStrict: false },
    { minimumReleaseAgeIgnoreMissingTime: true }, { verifyDepsBeforeRun: true }]) {
    assert.throws(() => verifyFixture(t, `${agent}@${version}`, overrides), assert.AssertionError)
  }
})

test('report third-party additions and reject changed or removed integrity', t => {
  const log = t.mock.method(console, 'log', () => {})
  const packages = { 'third-party@1.0.0': entry }
  verifyFixture(t, 'third-party@1.0.0')
  reportLockChanges({}, packages, 'staging')
  assert.deepEqual(log.mock.calls[0].arguments, ['staging: + third-party@1.0.0'])
  for (const integrity of ['sha512-changed', undefined]) {
    assert.throws(() => reportLockChanges(packages, { 'third-party@1.0.0': { resolution: { integrity } } },
      'staging'), /integrity changed/)
  }
})
