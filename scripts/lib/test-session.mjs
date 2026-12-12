import { Context } from '@deepseek-ai/cordis'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'

// Detached fixtures still need the store's request-header state registration.
// Tests using projections pass the service where their projections are registered.
const runtime = new Context()
await runtime.plugin(PersistedSessionData)
await runtime.plugin(SessionStore)

export function createTestSession(id, events, header, inheritedEventCount, sessionData = runtime.sessionData) {
  const log = checkSessionLog(id, header, events, inheritedEventCount, 'snapshot')
  return Session.fromData(new ArraySessionData(log, sessionData), { mode: 'create' })
}

export function restoreTestSession(id, events, header, inheritedEventCount, eventState) {
  const log = checkSessionLog(id, header, events, inheritedEventCount, eventState)
  return Session.fromData(new ArraySessionData(log, runtime.sessionData), { mode: 'restore' })
}
