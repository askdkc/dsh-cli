/** Exercise the production patch verifiers against release-independent source fixtures. */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { parseDocument, stringify } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'dsh-patch-regression-'))
const tui = join(scratch, 'tui')
const source = join(scratch, 'deepseek-harness')
const web = join(source, 'packages/bundle/web-app')
const base = join(source, 'packages/bundle/base')
const installedPatch = readFileSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-web-app/cordis.patch.yml')), 'utf8')
const installedManifest = JSON.parse(readFileSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-web-app/package.json')), 'utf8'))
const env = { ...process.env, DSH_HARNESS_SOURCE_ROOT: source, DSH_REQUIRE_UPSTREAM_BASELINE: '1' }
const run = (script, extraEnv = {}, args = []) => spawnSync(process.execPath,
  ['--import', 'tsx/esm', join(tui, 'scripts', script), ...args],
  { cwd: root, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 30000 })
const check = (script, pass, pattern, extraEnv, args) => {
  const result = run(script, extraEnv, args)
  assert.equal(result.status === 0, pass, result.stdout + result.stderr)
  if (pattern) assert.match(result.stdout + result.stderr, pattern)
}
try {
  for (const path of [join(tui, 'scripts'), join(web, 'presets'), base]) mkdirSync(path, { recursive: true })
  writeFileSync(join(tui, 'package.json'), JSON.stringify({ type: 'module' }))
  symlinkSync(join(root, 'node_modules'), join(tui, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const path of ['scripts/verify-patch-surface.ts', 'scripts/verify-web-coexistence.mjs', 'cordis.patch.yml', 'patch-surface.snapshot.json']) {
    copyFileSync(join(root, path), join(tui, path))
  }
  copyFileSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-web-app/presets/standard.patch.yml')), join(web, 'presets/standard.patch.yml'))
  writeFileSync(join(base, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(web, 'cordis.patch.yml'), installedPatch)
  for (const version of ['0.1.7-rc.2', '0.2.1-alpha', '0.2.2-alpha.7', '99.0.0', installedManifest.version]) {
    writeFileSync(join(web, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-web-app', version }))
    check('verify-patch-surface.ts', true)
    check('verify-web-coexistence.mjs', true)
  }
  // Same release label, different source and published Workflow support.
  const workflow = parseDocument(installedPatch, { logLevel: 'silent' })
  workflow.contents.items = workflow.contents.items.filter(row => !['workflow-ptc', 'tool-workflow'].includes(row.get('id')))
  const withoutWorkflow = workflow.toString()
  writeFileSync(join(web, 'cordis.patch.yml'), withoutWorkflow)
  check('verify-patch-surface.ts', true)
  for (const id of ['workflow-ptc', 'tool-workflow']) {
    writeFileSync(join(web, 'cordis.patch.yml'), withoutWorkflow + stringify([{ id, disabled: true }]))
    check('verify-patch-surface.ts', false, /webAppDisablesBeyondTui/)
  }
  // Simulate a future source bundle removing Goal from both base and Web.
  // Its disable still exists in the installed baseline but has no source target.
  const retiredPatch = parseDocument(installedPatch, { logLevel: 'silent' })
  retiredPatch.contents.items = retiredPatch.contents.items.filter(row => row.get('id') !== 'tool-goal')
  const withoutGoal = retiredPatch.toString()
  writeFileSync(join(web, 'cordis.patch.yml'), withoutGoal)
  check('verify-patch-surface.ts', true)
  check('verify-web-coexistence.mjs', true)
  // A still-declared host row is not retired, even when Web stops disabling it.
  for (const row of [
    { id: 'tool-goal', name: 'test-goal' },
    { id: 'host-tools', group: true, config: [{ id: 'tool-goal', name: 'test-goal' }] },
  ]) {
    writeFileSync(join(base, 'cordis.patch.yml'), stringify([{ insert: [row] }]))
    check('verify-patch-surface.ts', false, /disablesBeyondWebApp/)
  }
  writeFileSync(join(base, 'cordis.patch.yml'), '[]\n')
  // Being declared by Web also prevents the legacy override exemption.
  writeFileSync(join(web, 'cordis.patch.yml'), withoutGoal + stringify([{ insert: [{ id: 'tool-goal', name: 'test-goal' }] }]))
  check('verify-patch-surface.ts', false, /disablesBeyondWebApp/)
  writeFileSync(join(web, 'cordis.patch.yml'), withoutGoal)
  const originalTuiPatch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  writeFileSync(join(tui, 'cordis.patch.yml'), `${originalTuiPatch}\n- id: unexpected-tui-disable\n  disabled: true\n`)
  check('verify-patch-surface.ts', false, /disablesBeyondWebApp/)
  writeFileSync(join(tui, 'cordis.patch.yml'), originalTuiPatch)
  rmSync(join(base, 'cordis.patch.yml'))
  check('verify-patch-surface.ts', false, /required source baseline missing/)
  writeFileSync(join(base, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(web, 'cordis.patch.yml'), installedPatch)
  // Same release label may describe different harmless Web-only additions.
  writeFileSync(join(web, 'cordis.patch.yml'), `${installedPatch}\n- insert:\n    - id: web-only-future-feature\n      name: test-feature\n`)
  check('verify-patch-surface.ts', true)
  writeFileSync(join(web, 'cordis.patch.yml'), `${installedPatch}\n- insert:\n    - id: dsh-cli\n      name: conflicting-plugin\n`)
  check('verify-patch-surface.ts', false, /insertsSharedWithWebApp/)
  check('verify-web-coexistence.mjs', false, /reuses official loader ids/)
  const before = readFileSync(join(tui, 'patch-surface.snapshot.json'), 'utf8')
  check('verify-patch-surface.ts', false, /insertsSharedWithWebApp/, {}, ['--snapshot'])
  assert.equal(readFileSync(join(tui, 'patch-surface.snapshot.json'), 'utf8'), before)
  writeFileSync(join(web, 'cordis.patch.yml'), `${installedPatch}\n- id: unexpected-web-disable\n  disabled: true\n`)
  check('verify-patch-surface.ts', false, /webAppDisablesBeyondTui/)
  writeFileSync(join(web, 'cordis.patch.yml'), installedPatch)
  writeFileSync(join(tui, 'cordis.patch.yml'), `${readFileSync(join(root, 'cordis.patch.yml'), 'utf8')}\n- id: unexpected-tui-disable\n  disabled: true\n`)
  check('verify-patch-surface.ts', false, /disablesBeyondWebApp/)
  copyFileSync(join(root, 'cordis.patch.yml'), join(tui, 'cordis.patch.yml'))
  const snapshot = JSON.parse(before)
  snapshot.inserts.pop()
  writeFileSync(join(tui, 'patch-surface.snapshot.json'), JSON.stringify(snapshot))
  check('verify-patch-surface.ts', false, /TUI inserts/)
  writeFileSync(join(tui, 'patch-surface.snapshot.json'), before)
  rmSync(source, { recursive: true })
  for (const script of ['verify-patch-surface.ts', 'verify-web-coexistence.mjs']) {
    check(script, false, /required source baseline missing/)
    check(script, false, /required source baseline missing/, { DSH_REQUIRE_UPSTREAM_BASELINE: '0' })
    check(script, true, undefined, { DSH_HARNESS_SOURCE_ROOT: undefined, DSH_REQUIRE_UPSTREAM_BASELINE: '0' })
  }
  console.log('patch-surface regression OK (release labels, retired overrides, ownership failures, snapshot guard, source presence)')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
