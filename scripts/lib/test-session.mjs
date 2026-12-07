import { checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

export function createTestSession(id, events, header, inheritedEventCount) {
  const log = checkSessionLog(id, header, events, inheritedEventCount, 'snapshot')
  return Session.fromData(new ArraySessionData(log), { mode: 'create' })
}

export function restoreTestSession(id, events, header, inheritedEventCount, eventState) {
  const log = checkSessionLog(id, header, events, inheritedEventCount, eventState)
  return Session.fromData(new ArraySessionData(log), { mode: 'restore' })
}
