/**
 * Any number of sessions run at once in one project (plan "motor-mcp",
 * invariant 1): each plans and dispatches in its own run.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeHost, type FakeHost } from './fakeHost.js'

// A real dispatch loads the agent catalog, which takes seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 })

let host: FakeHost
afterEach(async () => {
  await host.cleanup()
})

const card = (file: string) => ({
  title: `Create ${file}`,
  type: 'implementation',
  requiredCapabilities: ['javascript'],
  scope: { mayTouch: [file], forbidden: [] },
  acceptance: [`${file} exists`],
  gate: 'npm test',
  dependsOn: [],
})

const plan = (sessionID: string, file: string) =>
  host.call('oficina_plan', { objective: file, cards: [card(file)] }, sessionID, 'build')

const ownRuns = () =>
  readdirSync(path.join(host.dir, '.oficina', 'runs')).map((key) =>
    JSON.parse(readFileSync(path.join(host.dir, '.oficina', 'runs', key, 'state.json'), 'utf8')),
  )

describe('several sessions in one project', () => {
  it('a second session plans its own run instead of being refused', async () => {
    host = await fakeHost()
    const first = host.newSession()
    const second = host.newSession()
    await plan(first, 'hello.js')

    const out = await plan(second, 'world.js')

    expect(out).not.toContain('solo coordinador')
    expect(host.state().objective).toBe('hello.js')
    expect(ownRuns().map((s) => s.objective)).toEqual(['world.js'])
  })

  it('its workers sit in its run and write only its scope', async () => {
    host = await fakeHost()
    const first = host.newSession()
    const second = host.newSession()
    await plan(first, 'hello.js')
    await plan(second, 'world.js')

    const out = await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, second, 'build')

    expect(host.spawned, out).toHaveLength(1)
    const worker = host.spawned[0]!
    expect(Object.keys(ownRuns()[0].sessions)).toEqual([worker])
    expect(host.state().sessions).toEqual({})
    await host.native('write', { filePath: path.join(host.dir, 'world.js') }, worker)
    await expect(host.native('write', { filePath: path.join(host.dir, 'hello.js') }, worker)).rejects.toThrow('OFICINA')
  })

  it('a session with no run may still launch agents, and cannot touch the office state', async () => {
    host = await fakeHost()
    const first = host.newSession()
    await plan(first, 'hello.js')
    await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, first, 'build')
    const bystander = host.newSession()

    await host.native('subagent', { agent: 'explore', prompt: 'look around' }, bystander)
    await expect(
      host.native('write', { filePath: path.join(host.dir, '.oficina', 'state.json') }, bystander),
    ).rejects.toThrow('OFICINA')
  })
})

describe('review findings', () => {
  it('a seated worker stays bound when the host cannot describe its session', async () => {
    host = await fakeHost()
    const first = host.newSession()
    await plan(first, 'hello.js')
    await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, first, 'build')
    const worker = host.spawned[0]!
    host.sessions.delete(worker)

    await expect(host.native('subagent', { agent: 'explore', prompt: 'x' }, worker)).rejects.toThrow('OFICINA')
  })

  it('points a reviewer at the artifacts of its own run', async () => {
    host = await fakeHost()
    const first = host.newSession()
    const second = host.newSession()
    await plan(first, 'hello.js')
    await plan(second, 'world.js')
    await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, second, 'build')
    const worker = host.spawned[0]!
    const cardId = ownRuns()[0].order[0]
    writeFileSync(path.join(host.dir, 'world.js'), 'export default 1')
    const sent = await host.call('oficina_submit', { cardId, handoff: 'world.js', evidence: 'ok' }, worker, ownRuns()[0].sessions[worker].agentId)

    const out = await host.call('oficina_call', { cardId, purpose: 'review' }, second, 'build')

    const key = readdirSync(path.join(host.dir, '.oficina', 'runs'))[0]
    expect(host.prompts.at(-1), `${sent}\n${out}`).toContain(`.oficina/runs/${key}/artifacts/${cardId}/`)
  })
})
