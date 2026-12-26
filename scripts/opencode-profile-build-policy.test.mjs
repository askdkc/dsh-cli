import assert from 'node:assert/strict'
import { test } from 'node:test'
import YAML from 'yaml'
import { declineUndecidedBuilds, undecidedOptionalBuilds } from './opencode-profile-build-policy.mjs'

const declineUndecidedKiokukoBuild = policy => declineUndecidedBuilds(policy, ['kiokuko-dsh'])

for (const [name, yaml] of [
  ['missing allowBuilds', 'minimumReleaseAge: 1440\n'],
  ['missing package decision', 'allowBuilds:\n  other-allowed: true\n  other-denied: false\n'],
  ['pnpm undecided placeholder', 'allowBuilds:\n  kiokuko-dsh: set this to true or false\n  other-allowed: true\n  other-denied: false\n  other-undecided: set this to true or false\n'],
]) {
  test(`declines optional compilation for ${name} without mutating existing policy`, () => {
    const policy = YAML.parse(yaml)
    const original = structuredClone(policy)
    if (policy.allowBuilds) Object.freeze(policy.allowBuilds)
    Object.freeze(policy)
    const result = declineUndecidedKiokukoBuild(policy.allowBuilds)
    assert.deepEqual(result, { ...original.allowBuilds, 'kiokuko-dsh': false })
    assert.deepEqual(policy, original)
  })
}

for (const decision of [true, false, null, 0, '', 'true', 'false', 'unexpected']) {
  test(`rejects existing or invalid decision ${JSON.stringify(decision)} without changing policy`, () => {
    const allowBuilds = Object.freeze({ 'kiokuko-dsh': decision, other: true })
    assert.throws(() => declineUndecidedKiokukoBuild(allowBuilds), /never overwrite an existing build decision/)
    assert.deepEqual(allowBuilds, { 'kiokuko-dsh': decision, other: true })
  })
}

test('a declined decision cannot be overwritten on a repeated attempt', () => {
  const declined = declineUndecidedKiokukoBuild(undefined)
  assert.throws(() => declineUndecidedKiokukoBuild(declined), /never overwrite an existing build decision/)
  assert.deepEqual(declined, { 'kiokuko-dsh': false })
})

test('recognizes pnpm 11 and 12 diagnostics for optional hooks only', () => {
  for (const message of [
    '[ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: kiokuko-dsh@0.2.60\n',
    'Error: ERR_PNPM_IGNORED_BUILDS\n\n  × adding a new package\n  ╰─▶ Ignored build scripts: kiokuko-dsh@0.2.60\n',
  ]) {
    assert.deepEqual(undecidedOptionalBuilds(message), ['kiokuko-dsh'])
    assert.deepEqual(undecidedOptionalBuilds(message.replace('kiokuko-dsh@0.2.60', 'kiokuko-dsh@0.2.60, other@1.0.0')), [])
    assert.deepEqual(undecidedOptionalBuilds(message.replace('ERR_PNPM_IGNORED_BUILDS', 'ERR_OTHER')), [])
  }
})

test('a mixed diagnostic declines only the named optional hooks', () => {
  const message = 'Error: ERR_PNPM_IGNORED_BUILDS\nIgnored build scripts: core-js@3.52.0, kiokuko-dsh@0.2.99'
  const names = undecidedOptionalBuilds(message)
  assert.deepEqual(names, ['core-js', 'kiokuko-dsh'])
  assert.deepEqual(declineUndecidedBuilds({ other: true }, names), { other: true, 'core-js': false, 'kiokuko-dsh': false })
  assert.throws(() => declineUndecidedBuilds({ 'core-js': true }, names), /never overwrite/)
  for (const extra of [', unknown@1.0.0', ', core-js@3.52.0', '\nIgnored build scripts: other@1.0.0']) {
    assert.deepEqual(undecidedOptionalBuilds(message + extra), [])
  }
})
