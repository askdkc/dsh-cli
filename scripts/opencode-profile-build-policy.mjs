import assert from 'node:assert/strict'

const optionalBuilds = new Set(['kiokuko-dsh', 'core-js'])

/** Decline the optional hooks reported by pnpm without overriding existing decisions. */
export function declineUndecidedBuilds(allowBuilds, names) {
  const result = { ...allowBuilds }
  for (const name of names) {
    assert.ok(optionalBuilds.has(name), 'unexpected build script')
    const decision = result[name]
    assert.ok(decision === undefined || decision === 'set this to true or false', 'never overwrite an existing build decision')
    result[name] = false
  }
  return result
}

/** Accept only an unambiguous pnpm 11/12 diagnostic listing known optional hooks. */
export function undecidedOptionalBuilds(message) {
  const code = /(?:^|\n)(?:\[ERR_PNPM_IGNORED_BUILDS\]|Error: ERR_PNPM_IGNORED_BUILDS)(?:\s|$)/u.test(message)
  const lists = [...message.matchAll(/Ignored build scripts: ([^\r\n]+)/gu)]
  if (!code || lists.length !== 1) return []
  const names = []
  for (const item of lists[0][1].trim().split(/,\s*/u)) {
    const name = /^([a-z-]+)@[0-9][0-9A-Za-z.+-]*$/u.exec(item)?.[1]
    if (!optionalBuilds.has(name) || names.includes(name)) return []
    names.push(name)
  }
  return names
}
