import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import semver from 'semver'
import YAML from 'yaml'
import approvals from '../harness-release-approvals.json' with { type: 'json' }

const root = join(import.meta.dirname, '../..')
const directories = { root, standalone: join(root, 'standalone') }
const packageName = key => key.slice(0, key.lastIndexOf('@'))

function checkExact(key) {
  const name = packageName(key)
  const version = key.slice(name.length + 1)
  assert(/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(name) && semver.valid(version) === version,
    `Expected exact package@version approval: ${key}`)
}

export function exclusions(workspace, policy = approvals) {
  const { dshVersions, extraExempt } = policy[workspace]
  const names = [...policy.rootDshNames]
  if (workspace === 'standalone') names.push('@deepseek-ai/dsh', ...policy.standaloneOnlyDshNames)
  const keys = [
    ...policy.firstPartyExempt, ...extraExempt, ...policy.cordisExempt,
    ...dshVersions.flatMap(version => names.map(name => `${name}@${version}`)),
  ]
  keys.forEach(checkExact)
  assert.equal(new Set(keys).size, keys.length, 'Duplicate release approval')
  return keys.sort()
}

function syncWorkspace(workspace) {
  const path = join(directories[workspace], 'pnpm-workspace.yaml')
  const text = readFileSync(path, 'utf8')
  const document = YAML.parseDocument(text)
  if (document.errors.length) throw document.errors[0]
  const list = document.get('minimumReleaseAgeExclude')
  assert(YAML.isSeq(list), `Missing minimumReleaseAgeExclude in ${path}`)
  const [start, end] = list.range
  const items = exclusions(workspace).map(key => `- '${key}'`).join('\n  ')
  writeFileSync(path, text.slice(0, start) + items + '\n' + text.slice(end))
}

export function verifyWorkspace(workspace, dir = directories[workspace]) {
  const read = file => YAML.parse(readFileSync(join(dir, file), 'utf8'))
  const config = read('pnpm-workspace.yaml')
  assert.equal(config.minimumReleaseAge, 1440)
  assert.equal(config.minimumReleaseAgeStrict, true)
  assert.equal(config.minimumReleaseAgeIgnoreMissingTime, false)
  if (workspace === 'root') assert.equal(config.verifyDepsBeforeRun, false)
  const exempt = exclusions(workspace)
  assert.deepEqual(config.minimumReleaseAgeExclude.toSorted(), exempt,
    `${workspace}: run pnpm sync:harness-release-policy after reviewing approvals`)

  const known = [...approvals.sharedKnown, ...approvals[workspace].extraKnown]
  known.forEach(checkExact)
  const allowed = new Set([...exempt, ...known])
  const protectedNames = new Set(exempt.map(packageName))
  const { lockfileVersion, packages } = read('pnpm-lock.yaml')
  assert.equal(lockfileVersion, '9.0')
  assert(packages && Object.keys(packages).length, 'Missing locked packages')
  const lockedNames = new Set()
  for (const [key, entry] of Object.entries(packages)) {
    const name = packageName(key)
    if (key.startsWith('@deepseek-ai/') || protectedNames.has(name)) {
      assert(allowed.has(key), `${workspace}: unapproved release ${key}`)
      assert(entry.resolution?.integrity, `${workspace}: missing integrity for ${key}`)
      lockedNames.add(name)
    }
  }
  for (const key of approvals.cordisExempt) {
    assert(Object.hasOwn(packages, key), `${workspace}: missing approved ${key}`)
  }
  if (workspace === 'standalone') assert(lockedNames.has('@deepseek-ai/dsh'), 'Missing standalone dsh')
  return packages
}

// Several releases may be approved during an update. Only the one actually
// locked by the standalone template may be packaged.
export function lockedStandaloneVersion(packages) {
  const prefix = '@deepseek-ai/dsh@'
  const hosts = Object.keys(packages).filter(key => key.startsWith(prefix))
  assert.equal(hosts.length, 1, 'Expected one locked standalone DSH host')
  checkExact(hosts[0])
  return hosts[0].slice(prefix.length)
}

export function reportLockChanges(before, after, label) {
  for (const [key, entry] of Object.entries(after)) {
    if (Object.hasOwn(before, key)) {
      assert.equal(entry.resolution?.integrity, before[key].resolution?.integrity,
        `${label}: integrity changed for ${key}`)
    } else {
      console.log(`${label}: + ${key}`)
    }
  }
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) console.log(`${label}: - ${key}`)
  }
}

function update(workspace) {
  const cwd = directories[workspace]
  const before = verifyWorkspace(workspace)
  const path = join(cwd, 'pnpm-lock.yaml')
  const original = readFileSync(path)
  const selector = workspace === 'root' ? '@deepseek-ai/dsh-*' : '@deepseek-ai/dsh'
  try {
    // standalone has no packageManager field. Keep the root pnpm version after changing cwd.
    const pnpm = process.env.npm_execpath
    assert(pnpm && process.env.npm_config_user_agent?.startsWith('pnpm/'), 'Run updates via pnpm')
    const args = ['update', selector, '--lockfile-only', '--ignore-scripts', '--no-save']
    if (/\.[cm]?js$/.test(pnpm)) execFileSync(process.execPath, [pnpm, ...args], { cwd, stdio: 'inherit' })
    else execFileSync(pnpm, args, { cwd, stdio: 'inherit' })
    reportLockChanges(before, verifyWorkspace(workspace), workspace)
  } catch (error) {
    writeFileSync(path, original)
    throw error
  }
}

if (import.meta.main) {
  const [, , action, workspace] = process.argv
  if (action === 'update' && Object.hasOwn(directories, workspace)) {
    update(workspace)
  } else {
    assert(['sync', 'verify'].includes(action), 'Expected sync, verify or update <root|standalone>')
    for (const name of Object.keys(directories)) {
      if (action === 'sync') syncWorkspace(name)
      else verifyWorkspace(name)
      console.log(`${name}: ${action} OK (${exclusions(name).length} exact exclusions)`)
    }
  }
}
