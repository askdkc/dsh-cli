/** In-memory handoff for channel fixtures whose agents consume plain event arrays. */
export const sessionDataFixture = {
  async create(sessionId, meta, { seed, inheritedEventCount }) {
    return { sessionId, meta, seed, inheritedEventCount }
  },
}
