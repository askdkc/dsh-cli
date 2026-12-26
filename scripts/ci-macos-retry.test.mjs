import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import YAML from 'yaml'

// Exercise the exact github-script body with recorded API shapes and no write token.
const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/retry-macos.yml', import.meta.url), 'utf8'))
const { retry } = workflow.jobs
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
const runScript = new AsyncFunction('github', 'context', 'core', retry.steps[0].with.script)
const repo = { owner: 'owner', repo: 'repo' }
const run = {
  id: 10, workflow_id: 100, head_branch: 'master', head_repository: { id: 1 },
  status: 'completed', conclusion: 'failure', run_number: 4, run_attempt: 1,
}
const platform = {
  id: 11, name: 'platform-smoke', labels: ['macos-latest'], runner_id: 0, runner_name: '',
  steps: [], conclusion: 'cancelled', check_run_url: 'https://api.github.com/repos/owner/repo/check-runs/21',
}
const standalone = {
  ...platform, id: 12, name: 'standalone-smoke (macos-15-intel, node24-macos-x64)',
  labels: ['macos-15-intel'], check_run_url: 'https://api.github.com/repos/owner/repo/check-runs/22',
}
const gate = { name: 'ci-gate', conclusion: 'failure' }
const allocation = {
  annotation_level: 'failure',
  message: 'The job was not acquired by Runner of type hosted even after multiple attempts',
}
const notice = {
  annotation_level: 'notice',
  message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.',
}

async function replay(jobs, { event = run, runs = [event], annotations = () => [allocation, notice] } = {}) {
  const requests = []
  const github = {
    rest: {
      checks: { listAnnotations: Symbol('listAnnotations') },
      actions: { async listWorkflowRuns(params) {
        assert.equal(params.workflow_id, run.workflow_id)
        assert.equal(params.branch, run.head_branch)
        return { data: { workflow_runs: runs } }
      } },
    },
    async paginate(route, params) {
      if (route === github.rest.checks.listAnnotations) return annotations(params.check_run_id)
      assert.equal(route, 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt_number}/jobs')
      assert.equal(params.run_id, run.id)
      assert.equal(params.attempt_number, event.run_attempt)
      return jobs
    },
    async request(route, params) { requests.push([route, params]) },
  }
  await runScript(github, { repo, payload: { workflow_run: event } }, { info() {}, notice() {} })
  return requests
}

test('only the first two failed attempts of CI can enter the write job, without checkout', () => {
  assert.deepEqual(workflow.on.workflow_run, { workflows: ['CI'], types: ['completed'] })
  assert.match(retry.if, /workflow_run\.path == '\.github\/workflows\/ci\.yml'/)
  assert.match(retry.if, /workflow_run\.conclusion == 'failure'/)
  assert.match(retry.if, /workflow_run\.run_attempt <= 2$/)
  assert.equal(retry['runs-on'], 'ubuntu-latest')
  assert.deepEqual(retry.permissions, { actions: 'write', checks: 'read' })
  assert.equal(retry.steps.length, 1)
  assert.match(retry.steps[0].uses, /^actions\/github-script@[a-f0-9]{40}$/)
})

test('retry a single unassigned job, including the dependent gate for standalone', async () => {
  for (const jobs of [[platform, { name: 'ci-gate', conclusion: 'success' }], [standalone, gate]]) {
    assert.deepEqual(await replay(jobs), [
      ['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: jobs[0].id }],
    ])
  }
})

test('queue one batch only when every affected macOS job has allocation evidence', async () => {
  const jobs = [platform, standalone, gate]
  assert.deepEqual(await replay(jobs), [
    ['POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs', { ...repo, run_id: run.id }],
  ])
  assert.deepEqual(await replay(jobs, { annotations: id => id === 21 ? [allocation] : [notice] }), [])
})

test('never retry a notice alone, a user cancellation, a test failure or mixed failures', async () => {
  for (const evidence of [[], [notice], [{ ...allocation, message: 'The operation was canceled.' }]]) {
    assert.deepEqual(await replay([platform], { annotations: () => evidence }), [])
  }
  for (const jobs of [
    [gate], [platform, gate], [{ ...platform, labels: ['ubuntu-latest'] }],
    [standalone, { ...gate, conclusion: 'cancelled' }],
    [{ ...platform, runner_id: 47 }], [{ ...platform, steps: [{ conclusion: 'failure' }] }],
    [standalone, gate, { name: 'upstream-contract', labels: ['ubuntu-latest'], conclusion: 'failure' }],
  ]) assert.deepEqual(await replay(jobs), [])
})

test('a newer run, manual retry or missing run makes the original event stale', async () => {
  for (const runs of [[], [{ ...run, run_attempt: 2 }], [{ ...run, status: 'queued' }],
    [run, { ...run, id: 13, run_number: 5 }]]) {
    assert.deepEqual(await replay([platform], { runs }), [])
  }
})

test('only a failed automatic retry can request the final attempt', async () => {
  const event = { ...run, run_attempt: 2, triggering_actor: { login: 'github-actions[bot]' } }
  assert.deepEqual(await replay([standalone, gate], { event }), [
    ['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: standalone.id }],
  ])
  for (const triggering_actor of [undefined, { login: 'maintainer' }]) {
    assert.deepEqual(await replay([standalone, gate], { event: { ...event, triggering_actor } }), [])
  }
})
