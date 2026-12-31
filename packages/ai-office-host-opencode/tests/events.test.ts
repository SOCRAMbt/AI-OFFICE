/**
 * OpenCode 2.6.7 ends a turn with `session.execution.succeeded` and does not
 * emit `session.idle` (seen on the real host). Both must count as idle, once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeHost, type FakeHost } from './fakeHost.js'

// A real dispatch loads the agent catalog, which takes seconds.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let host: FakeHost
afterEach(async () => {
  await host.cleanup()
})

/** One card, one seated worker that has delivered nothing. */
async function seatedWorker(): Promise<string> {
  host = await fakeHost()
  const coordinator = host.newSession()
  const card = {
    title: 'Create hello.js',
    type: 'implementation',
    requiredCapabilities: ['javascript'],
    scope: { mayTouch: ['hello.js'], forbidden: [] },
    acceptance: ['hello.js exists'],
    gate: 'npm test',
    dependsOn: [],
  }
  await host.call('oficina_plan', { objective: 'x', cards: [card] }, coordinator, 'build')
  const out = await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, coordinator, 'build')
  expect(host.spawned, out).toHaveLength(1)
  return host.spawned[0]!
}

const nudges = (sessionID: string) =>
  host.pushed.filter((p) => p.sessionID === sessionID && p.text.includes('you are not done')).length

describe('turn-end events of the real host', () => {
  it('a worker whose execution ends with work owed is sent back to it', async () => {
    const worker = await seatedWorker()

    await host.emit({ type: 'session.execution.succeeded', data: { sessionID: worker } })

    await vi.waitFor(() => expect(nudges(worker)).toBe(1), { timeout: 20_000 })
  })

  it('counts one turn once when a host emits both events', async () => {
    const worker = await seatedWorker()

    await host.emit({ type: 'session.execution.succeeded', data: { sessionID: worker } })
    await host.emit({ type: 'session.idle', data: { sessionID: worker } })
    // Events are handled in order: once the failure has freed the seat, both ran.
    await host.emit({ type: 'session.execution.failed', data: { sessionID: worker } })

    await vi.waitFor(() => expect(host.state().sessions[worker]).toBeUndefined(), { timeout: 20_000 })
    expect(nudges(worker)).toBe(1)
  })
})

const resumes = (sessionID: string) =>
  host.pushed.filter((p) => p.sessionID === sessionID && p.text.includes('auto-continuacion')).length

describe('coordinator auto-continuation', () => {
  // On 2.6.7 a child that ends wakes its parent by itself; pushing the
  // coordinator meanwhile made it call a second reviewer for the same card.
  it('waits while a seated agent is still running', async () => {
    const worker = await seatedWorker()
    const coordinator = host.state().coordinator.sessionId as string

    await host.emit({ type: 'session.execution.started', data: { sessionID: worker } })
    await host.emit({ type: 'session.execution.succeeded', data: { sessionID: coordinator } })
    // Events are handled in order: once the worker is nudged, the one above ran.
    await host.emit({ type: 'session.execution.succeeded', data: { sessionID: worker } })

    await vi.waitFor(() => expect(nudges(worker)).toBe(1), { timeout: 20_000 })
    expect(resumes(coordinator)).toBe(0)
  })

  it('resumes it once nobody is running', async () => {
    const worker = await seatedWorker()
    const coordinator = host.state().coordinator.sessionId as string

    await host.emit({ type: 'session.execution.started', data: { sessionID: worker } })
    await host.emit({ type: 'session.execution.interrupted', data: { sessionID: worker } })
    await host.emit({ type: 'session.execution.succeeded', data: { sessionID: coordinator } })

    await vi.waitFor(() => expect(resumes(coordinator)).toBe(1), { timeout: 20_000 })
  })
})
