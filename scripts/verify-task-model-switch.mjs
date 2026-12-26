/** Real model-switch/binding/input FIFO, with an offline canonical-host fixture. */
import { sessionDataFixture } from './lib/seeded-session-fixture.mjs'
import './lib/fake-home.mjs'
import assert from 'node:assert/strict'
import { createChannelOwner } from '../lib/types/dsh-adapter/channel/owner.js'
import { createChannelBinding } from '../lib/types/dsh-adapter/channel/binding.js'
import { createModelSwitchAction } from '../lib/types/dsh-adapter/channel/model-switch.js'
import { createTaskWorkflowProjection } from '../lib/types/dsh-adapter/channel/task-workflow.js'
import { createInputDelivery } from '../lib/types/dsh-adapter/channel/input-delivery.js'

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const settle = () => new Promise(resolve => setImmediate(resolve))
const canonical = (sessionId, revision) => ({ sessionId, taskId: 'canonical-task', runId: 'canonical-task',
  state: 'Pending', revision, generation: 3, request: 'Continue the same task', reason: 'Interrupted', evidence: [], allowedOps: ['resume'] })

async function exercise(failure, serviceDisappears = false) {
  const owner = createChannelOwner()
  const messages = [], warnings = []
  const makeHandle = (id, parentSession) => {
    const value = { disposed: 0, agent: { id, status: 'idle', session: { id, seq: 0,
      header: { id, parentSession }, snapshotEvents: () => [] },
      followup: message => messages.push(message), steer: message => messages.push(message),
    }, async dispose() { value.disposed++ } }
    return value
  }
  const old = makeHandle(`source-${failure}`)
  const binding = createChannelBinding(old.agent, old, owner)
  let target, task = canonical(old.agent.session.id, 12)
  const entered = deferred(), completed = deferred()
  let available = true
  const host = {
    snapshot: async agent => ({ sessionId: agent.session.id, task: task.sessionId === agent.session.id ? task : null }),
    operate: async () => { throw new Error('Unexpected operation') },
    handoff: async (source, next, expected, signal) => {
      assert.equal(source, old.agent)
      assert.equal(next, target.agent)
      assert.equal(old.disposed, 0)
      assert.deepEqual(expected, { taskId: 'canonical-task', revision: 12, generation: 3 })
      assert.equal(signal.aborted, false)
      entered.resolve()
      await completed.promise
      task = canonical(next.session.id, 13)
    },
  }
  const services = {
    sessionData: sessionDataFixture,
    agents: {
      async createFromData(data) {
        assert.equal(data.meta.parentSession, old.agent.session.id)
        target = makeHandle(data.sessionId, data.meta.parentSession)
        return target
      },
    },
  }
  const ctx = { get: key => services[key], on: () => () => {}, logger: { warn: message => warnings.push(message) } }
  const state = { cwd: process.env.HOME, rows: [], todos: [], working: false,
    agentId: old.agent.id, sessionId: old.agent.session.id, agentBindingGeneration: binding.bind(),
    emit: () => {}, notify: message => warnings.push(message) }
  const projection = createTaskWorkflowProjection({ discover: () => available ? host : undefined, capture: binding.capture,
    current: binding.isCurrent, rows: () => state.todos, publish: rows => { state.todos = rows }, warn: state.notify })
  owner.own(projection.dispose)
  await projection.refresh()
  const composer = { snapshot: () => new Map(), captureDraftImages: (_text, images) => images, clearStagedImages() {} }
  const delivery = createInputDelivery(ctx, owner, binding, () => state, state.notify, () => {}, () => {}, composer,
    () => undefined, () => {}, agent => projection.captureInputWait(agent))
  // The first view emit after adoption can synchronously enqueue real input.
  // It must not race the SQLite owner CAS that starts after this callback.
  state.emit = () => { if (target && binding.agent === target.agent) delivery.dispatchUserText('new target input', 'followup') }
  const noop = () => {}
  const action = createModelSwitchAction(ctx, state, {
    owner, binding, rowIds: { value: 0 }, settleCompaction: async () => {},
    prepareTaskHandoff: () => projection.prepareHandoff(), holdTaskInput: agent => projection.holdInput(agent),
    resetProjector: noop, resetSubagents: noop, resetJobs: noop, replay: noop, settleReplay: noop,
    bindAgent: () => { state.agentBindingGeneration = binding.bind(); projection.rebind() },
    refreshCommands: noop, refreshLoadedContext: async () => {}, refreshSkillCommands: async () => {},
    clearStagedImages: delivery.clearStagedImages, dropModelCompletion: noop, notify: state.notify,
  })
  const switching = action('fixture', 'new-model')
  await entered.promise
  await settle()
  assert.equal(binding.agent, target.agent)
  assert.equal(old.disposed, 0, 'native source remains live throughout handoff')
  assert.equal(messages.length, 0, 'first emitted target input remains parked in the actual FIFO')
  delivery.dispatchUserText('second held input', 'followup')
  let retired = false
  const retirement = binding.waitForDisposal(old.agent.session.id).then(() => { retired = true })
  await settle()
  assert.equal(retired, false, '/resume source must await the handoff before reacquiring it')
  if (serviceDisappears) available = false
  if (failure) completed.reject(new Error('Canonical CAS conflict'))
  else completed.resolve()
  assert.equal(await switching, true, 'model adoption has committed independently of task ownership')
  await retirement; await settle(); await settle()
  assert.equal(old.disposed, 1)
  assert.equal(target.disposed, 0)
  if (failure) {
    assert.equal(messages.length, 0)
    assert.ok(warnings.some(text => text.includes('CAS conflict')))
    assert.ok(warnings.some(text => text.includes('Resend')))
    assert.equal(task.sessionId, old.agent.session.id)
    assert.equal(state.todos.length, 0)
    delivery.dispatchUserText('fresh input', 'followup')
    await settle(); await settle()
    assert.deepEqual(messages.map(message => message.content[0].text), ['fresh input'])
  } else {
    assert.deepEqual(messages.map(message => message.content[0].text), ['new target input', 'second held input'])
    assert.equal(state.todos[0].taskId, 'canonical-task')
    assert.equal(state.todos[0].revision, 13)
  }
  owner.dispose()
}

await exercise(false)
await exercise(true)
await exercise(true, true)
console.log('PASS: model handoff preserves native source, holds real target input, fences failed sends, retires once, and accepts fresh input after failure')
