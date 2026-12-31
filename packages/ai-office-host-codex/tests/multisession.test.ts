// Invariant 1 of the engine plan: any number of sessions run at once in one project.
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runKeyFor } from 'ai-office-core'
import { addFile, card, decision, project, ticketsIn } from './harness.js'

const slow = { timeout: 120_000 }

describe('two sessions, one project', slow, () => {
  let p: ReturnType<typeof project>
  const tickets: Record<string, string> = {}
  const runState = (session: string) =>
    JSON.parse(readFileSync(path.join(p.root, '.oficina', 'runs', runKeyFor(session), 'state.json'), 'utf8'))

  beforeAll(async () => {
    p = project()
    for (const [session, dir] of [['main', 'src'], ['second', 'docs']] as const) {
      const plan = await p.call('oficina_plan', { objective: session, cards: [card(`Write ${dir}`, dir)] }, undefined, session)
      expect(plan.isError, plan.text).toBeFalsy()
      await p.beatAll(session)
      const dispatch = await p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 }, undefined, session)
      expect(dispatch.isError, dispatch.text).toBeFalsy()
      const state = session === 'main' ? p.state() : runState(session)
      tickets[session] = ticketsIn(dispatch.text).find((id) => state.tickets[id]?.kind === 'work')!
    }
  }, 120_000)
  afterAll(() => p.cleanup())

  it('gives the second session its own run and leaves the first one alone', () => {
    expect(p.state().objective).toBe('main')
    expect(p.state().coordinator.sessionId).toBe('main')
    expect(runState('second').objective).toBe('second')
    expect(runState('second').coordinator.sessionId).toBe('second')
    expect(readdirSync(path.join(p.root, '.oficina', 'runs'))).toEqual([runKeyFor('second')])
  })

  it('seats a worker in each run, only with the ticket of its own run', async () => {
    const stolen = await p.call('oficina_join', { ticket: tickets.second }, 'w1', 'main')
    expect(stolen.isError, stolen.text).toBe(true)
    for (const [session, agent] of [['main', 'w1'], ['second', 'w2']] as const) {
      expect(await p.before('spawn_agent', { message: `AI-OFFICE ticket ${tickets[session]}` }, undefined, session)).toEqual({})
      const joined = await p.call('oficina_join', { ticket: tickets[session] }, agent, session)
      expect(joined.isError, joined.text).toBeFalsy()
    }
    expect(runState('second').sessions['codex:w2']).toBeDefined()
    expect(p.state().sessions['codex:w2']).toBeUndefined()
  })

  it('holds each worker to its own card', async () => {
    expect(await p.before('apply_patch', addFile('src/a.js'), 'w1', 'main')).toEqual({})
    expect(await p.before('apply_patch', addFile('docs/a.md'), 'w2', 'second')).toEqual({})
    expect(decision(await p.before('apply_patch', addFile('docs/a.md'), 'w1', 'main'))).toBe('deny')
    expect(decision(await p.before('apply_patch', addFile('src/a.js'), 'w2', 'second'))).toBe('deny')
  })

  it('does not count the other run against this one', async () => {
    writeFileSync(path.join(p.root, 'docs', 'out.js'), 'export default 1\n')
    const sent = await p.call('oficina_submit', { cardId: runState('second').order[0], handoff: 'docs/out.js', evidence: 'ok' }, 'w2', 'second')
    expect(sent.isError, sent.text).toBeFalsy()
    expect(p.state().cards[p.state().order[0]].state).toBe('in_progress')
    expect(((await p.hook('stop', { session_id: 'second' })) as any).reason).toContain('"second"')
  })

  it('lets a third session without a run work, but not touch any run', async () => {
    expect(await p.before('apply_patch', addFile('free.md'), undefined, 'third')).toEqual({})
    expect(await p.before('apply_patch', addFile('free.md'), 'helper', 'third')).toEqual({})
    expect(await p.before('Bash', { command: 'echo x > free.md' }, undefined, 'third')).toEqual({})
    expect(decision(await p.before('apply_patch', addFile('.oficina/state.json'), undefined, 'third'))).toBe('deny')
    expect(decision(await p.before('Bash', { command: 'echo x > .OFICINA/state.json' }, undefined, 'third'))).toBe('deny')
    const gate = await p.call('oficina_gate', { cardId: p.state().order[0] }, undefined, 'third')
    expect(gate.isError).toBe(true)
    expect(gate.text).toContain('oficina_plan')
  })

  it('resolves where a bystander writes, not just how it spells it', async () => {
    const workdir = path.join(p.root, '.oficina')
    expect(decision(await p.before('Bash', { command: 'echo x > state.json', workdir }, undefined, 'third'))).toBe('deny')
    for (const file of ['.codex/hooks.json', '.agents/plugins/ai-office/hooks.json']) {
      expect(decision(await p.before('apply_patch', addFile(file), undefined, 'third')), file).toBe('deny')
      expect(decision(await p.before('Bash', { command: `echo x > ${file}` }, undefined, 'third')), file).toBe('deny')
    }
  })

  it('points a reviewer at the artifacts of its own run', async () => {
    const id = runState('second').order[0]
    const out = await p.call('oficina_call', { cardId: id, purpose: 'review' }, undefined, 'second')
    expect(out.isError, out.text).toBeFalsy()
    const prompts = Object.values(runState('second').tickets as Record<string, { kind: string; prompt: string }>)
      .filter((t) => t.kind === 'review')
      .map((t) => t.prompt)
    expect(prompts.join()).toContain(`.oficina/runs/${runKeyFor('second')}/artifacts/${id}/`)
  })

  it('tells a session what is on its own board', async () => {
    const out = (await p.hook('session-start', { session_id: 'second' })) as any
    expect(out.hookSpecificOutput.additionalContext).toContain('Objective: second')
  })
})
