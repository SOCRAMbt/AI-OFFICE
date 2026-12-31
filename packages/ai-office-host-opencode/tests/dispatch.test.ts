/**
 * Dispatch and hooks through the real core engine, with a fake OpenCode context
 * whose session.create validates its input like the host does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Model } from '@opencode/plugin'
import { Schema } from 'effect'
import { OfficeFactory } from 'ai-office-core'
import { OpenCodeAdapter } from '../src/OpenCodeAdapter.js'
import { plugin } from '../src/v2.js'

// A real dispatch loads the agent catalog, which takes seconds.
vi.setConfig({ testTimeout: 60_000 })

type Tools = Record<string, { execute: (input: unknown, ctx: unknown) => Promise<{ content: string }> }>

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aio-oc-'))
  writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test":"node -e 0"}}')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function fakeContext(parentModel?: { id: string; providerID: string }) {
  const tools: Tools = {}
  const hooks: Record<string, (event: unknown) => Promise<void>> = {}
  const created: Array<Record<string, any>> = []
  const ctx = {
    location: { directory: dir },
    options: {} as Record<string, unknown>,
    session: {
      create: vi.fn(async (input: Record<string, any>) => {
        if (input['model'] !== undefined) Schema.decodeUnknownSync(Model.Ref)(input['model'])
        if (input['parentID'] === '') throw new Error('invalid parentID')
        created.push(input)
        return { id: `ses_child${created.length}` }
      }),
      prompt: vi.fn(async (_input: unknown) => ({})),
      get: vi.fn(async (_input: unknown) => ({ location: { directory: dir }, model: parentModel })),
      synthetic: vi.fn(async (_input: unknown) => ({})),
      hook: vi.fn(async (name: string, fn: (event: unknown) => Promise<void>) => {
        hooks[`session.${name}`] = fn
      }),
    },
    tool: {
      transform: async (fn: (editor: { add: (t: any) => void }) => void) => fn({ add: (t) => (tools[t.name] = t) }),
      hook: async (name: string, fn: (event: unknown) => Promise<void>) => {
        hooks[`tool.${name}`] = fn
      },
    },
    permission: { hook: async () => {} },
    event: { subscribe: async function* () {} },
  }
  return { ctx, tools, hooks, created }
}

async function start(fake: ReturnType<typeof fakeContext>) {
  const adapter = new OpenCodeAdapter()
  await adapter.initialize({ projectRoot: dir })
  adapter.setContext(fake.ctx as never)
  const factory = new OfficeFactory({ host: adapter })
  adapter.setOfficeFactory(factory)
  const office = factory.getPrimary(dir)
  await adapter.registerTools(office)
  await adapter.registerScopeGuardHooks()
  await adapter.registerContextHooks()
  return { adapter, office }
}

const planner = { sessionID: 'ses_planner', agent: 'build', messageID: 'msg_1' }

const plan = (tools: Tools) =>
  tools['oficina_plan']!.execute(
    {
      objective: 'x',
      cards: [
        {
          title: 'Create hello.txt',
          type: 'docs',
          requiredCapabilities: ['technical writing'],
          scope: { mayTouch: ['hello.txt'], forbidden: [] },
          acceptance: ['exists'],
          gate: 'npm test',
          dependsOn: [],
        },
      ],
    },
    planner,
  )

const dispatch = (tools: Tools) => tools['oficina_dispatch']!.execute({ agentId: 'build', spawn: true }, planner)

const readState = () => JSON.parse(readFileSync(path.join(dir, '.oficina', 'state.json'), 'utf8'))

const write = (hooks: Record<string, (e: unknown) => Promise<void>>, sessionID: string) =>
  hooks['tool.execute.before']!({ tool: 'write', sessionID, id: 'call_1', input: { filePath: 'other.txt' } })

describe('dispatch through the OpenCode adapter', () => {
  it('spawns a subagent with a valid session.create input and the parent model', async () => {
    const fake = fakeContext({ id: 'big-pickle', providerID: 'opencode' })
    await start(fake)
    await plan(fake.tools)
    await dispatch(fake.tools)

    expect(fake.created.length).toBeGreaterThan(0)
    expect(fake.created[0]).toMatchObject({
      parentID: 'ses_planner',
      agent: 'general',
      model: { id: 'big-pickle', providerID: 'opencode' },
      location: { directory: expect.any(String) },
    })
    expect(fake.created[0]!['model']).not.toHaveProperty('provider')
    expect(fake.ctx.session.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 'ses_child1' }))
    expect(Object.keys(readState().sessions)).toContain('ses_child1')
  })

  it('omits the model when neither the config nor the parent has one', async () => {
    const fake = fakeContext(undefined)
    await start(fake)
    await plan(fake.tools)
    await dispatch(fake.tools)

    expect(fake.created.length).toBeGreaterThan(0)
    expect(fake.created[0]).not.toHaveProperty('model')
  })

  it('reports the spawn as failed when the prompt fails', async () => {
    const fake = fakeContext({ id: 'm', providerID: 'opencode' })
    fake.ctx.session.prompt.mockRejectedValue(new Error('boom'))
    await start(fake)
    await plan(fake.tools)
    const result = await dispatch(fake.tools)

    expect(result.content).toContain('Spawn falló')
    expect(Object.keys(readState().sessions)).toHaveLength(0)
  })

  it('promptSession throws when the host rejects the prompt', async () => {
    const fake = fakeContext()
    fake.ctx.session.prompt.mockRejectedValue(new Error('boom'))
    const { adapter } = await start(fake)
    await expect(adapter.promptSession('ses_x', 'hi')).rejects.toThrow('boom')
  })
})

describe('coordinator write block', () => {
  const planOnly = async () => {
    const fake = fakeContext()
    await start(fake)
    await plan(fake.tools)
    return fake
  }

  it('blocks the planning session and names oficina_stop', async () => {
    const fake = await planOnly()
    expect(readState().status).toBe('running')
    await expect(write(fake.hooks, 'ses_planner')).rejects.toThrow('oficina_stop')
  })

  it('leaves an unrelated session alone when no worker is bound', async () => {
    await planOnly()
    // A later OpenCode process: it knows nothing about who planned.
    const later = fakeContext()
    await start(later)
    await expect(write(later.hooks, 'ses_other')).resolves.toBeUndefined()
  })

  // Was "blocks": plan invariants 1 and 2 (any number of sessions per project, and a
  // run never binds a session that is not part of it), so an abandoned run locks nobody out.
  it('leaves an unrelated session alone while a bound worker is alive', async () => {
    const fake = await planOnly()
    await dispatch(fake.tools)
    const later = fakeContext()
    await start(later)
    await expect(write(later.hooks, 'ses_other')).resolves.toBeUndefined()
  })

  it('does not block when the bound worker session no longer exists', async () => {
    const fake = await planOnly()
    await dispatch(fake.tools)
    const later = fakeContext()
    later.ctx.session.get.mockImplementation(async (input: unknown) => {
      if ((input as { sessionID: string }).sessionID.startsWith('ses_child')) throw new Error('not found')
      return { location: { directory: dir }, model: undefined }
    })
    await start(later)
    await expect(write(later.hooks, 'ses_other')).resolves.toBeUndefined()
  })

  it('unblocks the planner after oficina_stop', async () => {
    const fake = await planOnly()
    await fake.tools['oficina_stop']!.execute({ action: 'halt', agentId: 'build', reason: 't' }, planner)
    await expect(write(fake.hooks, 'ses_planner')).resolves.toBeUndefined()
  })
})

describe('a directory without a run', () => {
  it('is not given a .oficina by setup or by the hooks', async () => {
    const fake = fakeContext()
    const cleanup = await plugin.setup(fake.ctx as never)
    await write(fake.hooks, 'ses_a')
    await fake.hooks['tool.execute.before']!({ tool: 'read', sessionID: 'ses_a', id: 'call_2', input: {} })
    await fake.hooks['tool.execute.after']!({ tool: 'read', sessionID: 'ses_a', id: 'call_2', input: {} })
    await fake.hooks['session.context']!({ sessionID: 'ses_a', system: [] })
    await fake.hooks['session.compaction']!({ sessionID: 'ses_a', system: [] })

    expect(existsSync(path.join(dir, '.oficina'))).toBe(false)
    if (cleanup) await cleanup()
  })
})

describe('auto-continuation', () => {
  it('nudges the coordinator about the run and a spawned worker only about its own card', async () => {
    const first = fakeContext()
    await start(first)
    await plan(first.tools)
    await dispatch(first.tools)

    const later = fakeContext()
    later.ctx.event.subscribe = async function* () {
      yield { type: 'session.idle', data: { sessionID: 'ses_child1' } }
      yield { type: 'session.idle', data: { sessionID: 'ses_planner' } }
    } as never
    await start(later)

    await vi.waitFor(() => expect(later.ctx.session.synthetic).toHaveBeenCalledTimes(2), { timeout: 30_000 })
    const [worker, coordinator] = later.ctx.session.synthetic.mock.calls.map(
      (c) => c[0] as unknown as { sessionID: string; text: string },
    )
    expect(worker!.sessionID).toBe('ses_child1')
    expect(worker!.text).toContain('card T-00')
    expect(worker!.text).not.toContain('auto-continuacion')
    expect(coordinator!.sessionID).toBe('ses_planner')
    expect(coordinator!.text).toContain('auto-continuacion')
  })
})

describe('a card from plan to done', () => {
  it('closes after the worker submits, a called reviewer approves and the coordinator gates it', async () => {
    writeFileSync(path.join(dir, 'package.json'), `{"scripts":{"test":"node -e \\"console.log('1 passed')\\""}}`)
    const fake = fakeContext()
    await start(fake)
    await plan(fake.tools)
    await dispatch(fake.tools)

    const owner = readState().cards['T-00'].owner as string
    const worker = { sessionID: 'ses_child1', agent: 'general', messageID: 'msg_2' }
    const call = async (name: string, args: unknown, ctx: unknown) =>
      (await fake.tools[name]!.execute(args, ctx)).content

    await call('oficina_assign', { agentId: owner, cardId: 'T-00' }, worker)
    expect(String((fake.ctx.session.prompt.mock.calls[0]![0] as { text: string }).text)).toContain('oficina_evidence')
    writeFileSync(path.join(dir, 'hello.txt'), 'hello\n')
    // C06: the reference has to exist.
    await call('oficina_evidence', { action: 'add', agentId: owner, cardId: 'T-00', requirementIndex: 0, kind: 'artifact', ref: 'hello.txt' }, worker)
    const submitted = await call(
      'oficina_submit',
      { agentId: owner, cardId: 'T-00', handoff: 'Created hello.txt', evidence: '$ npm test\n1 passed (exit 0)' },
      worker,
    )
    expect(readState().cards['T-00'].state, submitted).toBe('review')

    // C07: the coordinator calls a reviewer, which works in its own session.
    await call('oficina_call', { cardId: 'T-00' }, planner)
    const reviewer = readState().cards['T-00'].reviewer as string
    const reviewed = await call(
      'oficina_review',
      { agentId: reviewer, cardId: 'T-00', verdict: 'approved', reason: 'hello.txt exists', review: 'Read hello.txt in full. No findings.' },
      { sessionID: 'ses_child2', agent: 'general', messageID: 'msg_3' },
    )
    const gated = await call('oficina_gate', { cardId: 'T-00' }, planner)

    const state = readState()
    expect(state.cards['T-00'].state, `${reviewed}\n${gated}`).toBe('done')
    expect(state.status).toBe('delivered')
  })
})
