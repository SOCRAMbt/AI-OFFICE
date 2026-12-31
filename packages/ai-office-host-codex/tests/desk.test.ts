// X3-X6 of docs/plan/03-codex.md. Cnn = contract row of 01-opencode.md section 1.
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HANDLERS } from '../src/hooks/desk.js'
import { callTool } from '../src/office/tools.js'
import { addFile, card, decision, project, ticketsIn, TOOL } from './harness.js'

const slow = { timeout: 120_000 }

describe('without an office (C14)', slow, () => {
  let p: ReturnType<typeof project>
  beforeAll(() => { p = project() })
  afterAll(() => p.cleanup())

  it('every handler is a no-op that creates nothing in the project', async () => {
    for (const handler of HANDLERS) {
      expect(await p.hook(handler, { tool_name: 'Read', tool_input: {} }), handler).toEqual({})
    }
    expect(await p.before('apply_patch', addFile('src/a.js'))).toEqual({})
    expect(await p.before('Bash', { command: 'echo x > package.json' })).toEqual({})
    expect(await p.before('spawn_agent', { message: 'anything' })).toEqual({})
    expect(existsSync(path.join(p.root, '.oficina'))).toBe(false)
  })
})

describe('identity, roles and scope (C01, C02, C10, C11, C15)', slow, () => {
  let p: ReturnType<typeof project>
  let ticket = ''
  let cardId = ''

  beforeAll(async () => {
    p = project()
    const plan = await p.call('oficina_plan', { objective: 'two files', cards: [card('Write src module', 'src'), card('Write docs page', 'docs')] })
    expect(plan.isError, plan.text).toBeFalsy()
    await p.beatAll()
    const dispatch = await p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 })
    expect(dispatch.isError, dispatch.text).toBeFalsy()
    const tickets = Object.values(p.state().tickets) as Array<{ id: string; cardId: string }>
    cardId = p.state().order[0]
    ticket = tickets.find((t) => t.cardId === cardId)!.id
    expect(ticketsIn(dispatch.text)).toContain(ticket)
  }, 120_000)
  afterAll(() => p.cleanup())

  it('refuses a call without a seal, with a forged one, or replayed', async () => {
    expect((await callTool('oficina_board', {}, { script: p.script })).isError).toBe(true)
    const pre = (await p.before(`${TOOL}oficina_board`, {})) as any
    const sealed = pre.hookSpecificOutput.updatedInput
    const forged = { ...sealed, __caller: { ...sealed.__caller, agent: 'other' } }
    expect((await callTool('oficina_board', forged, { script: p.script })).isError).toBe(true)
    expect((await callTool('oficina_status', sealed, { script: p.script })).isError).toBe(true)
    expect((await callTool('oficina_board', sealed, { script: p.script })).isError).toBeFalsy()
    expect((await callTool('oficina_board', sealed, { script: p.script })).text).toMatch(/replay/i)
  })

  it('keeps a second root session away from the run, and lets it plan its own', async () => {
    const coordinator = p.state().coordinator.sessionId
    const objective = p.state().objective
    for (const [name, args] of [
      ['oficina_dispatch', { agentId: 'build' }],
      ['oficina_gate', { cardId }],
      ['oficina_stop', { agentId: 'build' }],
    ] as const) {
      const out = await p.call(name, args, undefined, 'second')
      expect(out.text, name).toContain('[OFICINA]')
    }
    const own = await p.call('oficina_plan', { objective: 'mine', cards: [card('Other', 'src')] }, undefined, 'second')
    expect(own.isError, own.text).toBeFalsy()
    expect(p.state().coordinator.sessionId).toBe(coordinator)
    expect(p.state().objective).toBe(objective)
    expect(p.state().halt).toBeFalsy()
    expect(decision(await p.before('apply_patch', addFile('.oficina/state.json'), undefined, 'second'))).toBe('deny')
    expect(await p.before('apply_patch', addFile('src/free.js'), undefined, 'second')).toEqual({})
  })

  it('gives an unseated subagent no write access and no tools', async () => {
    expect(decision(await p.before('apply_patch', addFile('src/a.js'), 'w1'))).toBe('deny')
    expect((await p.call('oficina_bus', { action: 'receive' }, 'w1')).isError).toBe(true)
    expect((await p.call('oficina_board', {}, 'w1')).isError).toBeFalsy()
  })

  it('seats a worker once and hands it the engine briefing (C19)', async () => {
    const joined = await p.call('oficina_join', { ticket }, 'w1')
    expect(joined.isError, joined.text).toBeFalsy()
    expect(joined.text).toContain('Write src module')
    expect((await p.call('oficina_join', { ticket }, 'w2')).isError).toBe(true)
    expect(p.state().sessions['codex:w1'].cardId).toBe(cardId)
    expect(p.state().cards[cardId].state).toBe('in_progress')
  })

  it('confines the worker to its card, by patch and by shell', async () => {
    expect(await p.before('apply_patch', addFile('src/out.js'), 'w1')).toEqual({})
    expect(await p.before('apply_patch', addFile(`.oficina/artifacts/${cardId}/handoff.md`), 'w1')).toEqual({})
    for (const file of [
      'package.json', '../outside.js', '.oficina/state.json', '.oficina/artifacts/OTHER/x.md',
      `.oficina/artifacts/${cardId}/gates.md`, '.codex/config.toml', '.agents/x', 'src/.env', 'src/.npmrc', 'src/k.pem', 'src/id_rsa',
    ]) {
      expect(decision(await p.before('apply_patch', addFile(file), 'w1')), file).toBe('deny')
    }
    for (const command of [
      'echo x > package.json', 'Set-Content -Path package.json -Value x', 'echo k > src/.env',
      `apply_patch <<'EOF'\n${addFile('package.json').command}\nEOF`,
    ]) {
      expect(decision(await p.before('Bash', { command }, 'w1')), command).toBe('deny')
    }
    expect(decision(await p.before('apply_patch', { command: 'garbage' }, 'w1'))).toBe('deny')
  })

  it('denies links inside the scope that lead outside, and broken ones', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'codex out '))
    symlinkSync(outside, path.join(p.root, 'src', 'way-out'), 'junction')
    const gone = path.join(outside, 'gone')
    mkdirSync(gone)
    symlinkSync(gone, path.join(p.root, 'src', 'broken'), 'junction')
    rmSync(gone, { recursive: true })
    expect(decision(await p.before('apply_patch', addFile('src/way-out/a.js'), 'w1'))).toBe('deny')
    expect(decision(await p.before('apply_patch', addFile('src/broken/a.js'), 'w1'))).toBe('deny')
    rmSync(path.join(p.root, 'src', 'way-out'), { recursive: true, force: true })
    rmSync(path.join(p.root, 'src', 'broken'), { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  it('refuses nested launches and codex exec from a member (C09)', async () => {
    expect(decision(await p.before('spawn_agent', { message: 'help me' }, 'w1'))).toBe('deny')
    expect(decision(await p.before('Bash', { command: 'codex exec "do it"' }, 'w1'))).toBe('deny')
    expect(decision(await p.before('Bash', { command: 'npx @openai/codex --full-auto exec x' }, 'w1'))).toBe('deny')
    expect(await p.before('Bash', { command: 'git status' }, 'w1')).toEqual({})
  })

  it('detects an interpreter write outside the card (tripwire)', async () => {
    const input = { tool_name: 'Bash', tool_input: { command: 'node build.js' }, tool_use_id: 'trip', agent_id: 'w1' }
    await p.hook('pre-shell', { hook_event_name: 'PreToolUse', ...input })
    writeFileSync(path.join(p.root, 'sneaky.txt'), 'x')
    const after = (await p.hook('post-tool', { hook_event_name: 'PostToolUse', ...input })) as any
    expect(after.hookSpecificOutput.additionalContext).toContain('sneaky.txt')
    rmSync(path.join(p.root, 'sneaky.txt'))
    expect(p.state().cards[cardId].violations.join()).toContain('sneaky.txt')
  })

  it('pushes a message once, and keeps the member until it delivers, with a cap (C04, C12)', async () => {
    const owner = p.state().cards[cardId].owner
    const sent = await p.call('oficina_bus', { action: 'send', kind: 'QUESTION', to: [owner], subject: cardId, body: 'ready?' })
    expect(sent.isError, sent.text).toBeFalsy()
    const push = (await p.hook('post-tool', { tool_name: 'Read', tool_input: {}, agent_id: 'w1' })) as any
    expect(push.hookSpecificOutput.additionalContext).toContain('QUESTION')
    expect(await p.hook('post-tool', { tool_name: 'Read', tool_input: {}, agent_id: 'w1' })).toEqual({})
    for (let i = 0; i < 3; i++) {
      expect(((await p.hook('subagent-stop', { agent_id: 'w1' })) as any).decision).toBe('block')
    }
    expect(await p.hook('subagent-stop', { agent_id: 'w1' })).toEqual({})
    expect(p.state().sessions['codex:w1']).toBeUndefined()
    await p.hook('post-tool', { tool_name: 'Read', tool_input: {}, agent_id: 'w1' })
    expect(p.state().sessions['codex:w1']).toBeUndefined()
  })

  it('blocks the coordinator from finishing with open cards, and only the coordinator (C12)', async () => {
    expect(((await p.hook('stop', {})) as any).decision).toBe('block')
    expect(await p.hook('stop', { session_id: 'third' })).toEqual({})
    // The second session has its own run by now: it is held to that one only.
    expect(((await p.hook('stop', { session_id: 'second' })) as any).reason).toContain('"mine"')
  })

  it('halt wins over every block', async () => {
    const out = await p.call('oficina_stop', { action: 'halt' })
    expect(out.isError, out.text).toBeFalsy()
    expect(await p.hook('stop', {})).toEqual({})
    expect(decision(await p.before('spawn_agent', { message: 'x' }))).toBe('deny')
  })
})

describe('tickets and limits (C09, C17)', slow, () => {
  let p: ReturnType<typeof project>
  let tickets: string[] = []
  beforeAll(async () => {
    p = project()
    await p.call('oficina_plan', { objective: 'two files', maxParallelAgents: 2, cards: [card('Write src module', 'src'), card('Write docs page', 'docs')] })
    await p.beatAll()
    await p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 })
    tickets = Object.keys(p.state().tickets)
    expect(tickets).toHaveLength(2)
  }, 120_000)
  afterAll(() => p.cleanup())

  it('lets exactly one of two simultaneous launches take the last ticket, readable or not', async () => {
    expect(await p.before('spawn_agent', { message: `AI-OFFICE ticket ${tickets[0]}` })).toEqual({})
    expect(decision(await p.before('spawn_agent', { message: `AI-OFFICE ticket ${tickets[0]}` }))).toBe('deny')
    // v2 spawn_agent: the message is encrypted, so no ticket can be read from it.
    const race = await Promise.all([p.before('spawn_agent', { message: 'gAAAA-encrypted' }), p.before('spawn_agent', { message: 'gAAAA-encrypted' })])
    expect(race.map(decision).filter((d) => d === 'deny')).toHaveLength(1)
    expect(Object.values(p.state().tickets).every((t: any) => t.claimedAt)).toBe(true)
  })

  it('keeps the counters on disk: a full run refuses resumes of an unseated agent', async () => {
    for (const tool of ['send_input', 'resume_agent', 'followup_task']) {
      expect(decision(await p.before(tool, { target: 'ghost' })), tool).toBe('deny')
      expect(decision(await p.before(tool, { target: 'ghost' }, 'w1')), tool).toBe('deny')
    }
    await p.call('oficina_join', { ticket: tickets[0] }, 'w1')
    expect(await p.before('send_input', { target: 'w1' })).toEqual({})
  })

  it('does not free a slot when a stop is blocked', async () => {
    const seats = Object.keys(p.state().sessions).length
    expect(((await p.hook('subagent-stop', { agent_id: 'w1' })) as any).decision).toBe('block')
    expect(Object.keys(p.state().sessions)).toHaveLength(seats)
  })
})

describe('heartbeats (D6, C15)', slow, () => {
  let p: ReturnType<typeof project>
  beforeAll(async () => {
    p = project()
    await p.call('oficina_plan', { objective: 'one file', cards: [card('Write src module', 'src')] })
  }, 120_000)
  afterAll(() => p.cleanup())

  const dispatch = () => p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 })
  const beats = () => path.join(p.data, 'beats')

  it('refuses dispatch while any handler is missing, and names it', async () => {
    // pre-office cannot be missing here: the dispatch call itself goes through it.
    for (const missing of HANDLERS.filter((h) => h !== 'pre-office')) {
      rmSync(beats(), { recursive: true, force: true })
      await p.beatAll('main', missing)
      const out = await dispatch()
      expect(out.isError, missing).toBe(true)
      expect(out.text, missing).toContain(missing)
    }
  })

  it('does not count beats of another session, of an old bundle, or forged', async () => {
    rmSync(beats(), { recursive: true, force: true })
    await p.beatAll('someone-else')
    expect((await dispatch()).isError).toBe(true)

    await p.beatAll()
    writeFileSync(p.script, '// bundle v2\n')
    const stale = await dispatch()
    expect(stale.isError).toBe(true)
    expect(stale.text).toContain('pre-patch')

    await p.beatAll()
    for (const session of readdirSync(beats())) {
      const file = path.join(beats(), session, 'stop.json')
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), mac: '00' }))
    }
    const forged = await dispatch()
    expect(forged.isError).toBe(true)
    expect(forged.text).toContain('stop')
  })

  it('reports enforcement and dispatches once all nine beat', async () => {
    rmSync(beats(), { recursive: true, force: true })
    expect((await p.call('oficina_status', {})).text).toContain('enforcement: off')
    await p.beatAll()
    expect((await p.call('oficina_status', {})).text).toContain('enforcement: on')
    const out = await dispatch()
    expect(out.isError, out.text).toBeFalsy()
  })

  it('allows one probe subagent before the first dispatch only', async () => {
    const fresh = project()
    await fresh.call('oficina_plan', { objective: 'o', cards: [card('Write src module', 'src')] })
    expect((await fresh.call('oficina_doctor')).text).toContain('canary')
    expect(await fresh.before('spawn_agent', { message: 'probe' })).toEqual({})
    await fresh.hook('subagent-start', { agent_id: 'probe' })
    expect(decision(await fresh.before('spawn_agent', { message: 'probe' }))).toBe('deny')
    fresh.cleanup()
    process.env.AI_OFFICE_CODEX_DATA = p.data
  })
})

describe('lifecycle: evidence, help, independent review, gate (C03-C08, C13)', slow, () => {
  let p: ReturnType<typeof project>
  let order: string[] = []
  beforeAll(async () => {
    p = project()
    await p.call('oficina_plan', { objective: 'two files', maxParallelAgents: 3, cards: [card('Write src module', 'src'), card('Write docs page', 'docs')] })
    await p.beatAll()
    await p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 })
    const byCard: Record<string, string> = {}
    for (const t of Object.values(p.state().tickets) as any[]) byCard[t.cardId] = t.id
    order = p.state().order
    await p.call('oficina_join', { ticket: byCard[order[0]!] }, 'w1')
    await p.call('oficina_join', { ticket: byCard[order[1]!] }, 'w2')
  }, 120_000)
  afterAll(() => p.cleanup())

  it('delivers with evidence and sends the finished worker to help', async () => {
    const [first] = order as [string]
    writeFileSync(path.join(p.root, 'src', 'out.js'), 'export default 1\n')
    const added = await p.call('oficina_evidence', { action: 'add', cardId: first, requirementIndex: 0, kind: 'artifact', ref: 'src/out.js' }, 'w1')
    expect(added.isError, added.text).toBeFalsy()
    const submitted = await p.call('oficina_submit', { cardId: first, handoff: 'wrote src/out.js', evidence: 'ok' }, 'w1')
    expect(submitted.isError, submitted.text).toBeFalsy()
    expect(submitted.text).toContain(`with card ${order[1]}`)
    // Already sent: stopping does not send it to the same card twice.
    expect(await p.hook('subagent-stop', { agent_id: 'w1' })).toEqual({})
  })

  it('only an independent reviewer records the verdict, and it cannot write', async () => {
    const [first] = order as [string]
    const self = await p.call('oficina_review', { cardId: first, verdict: 'approved', reason: 'r', review: 'r' }, 'w1')
    expect(self.text).toContain('[OFICINA]')
    const called = await p.call('oficina_call', { cardId: first, purpose: 'review' })
    expect(called.isError, called.text).toBeFalsy()
    const [ticket] = ticketsIn(called.text) as [string]
    expect(await p.before('spawn_agent', { message: `AI-OFFICE ticket ${ticket}` })).toEqual({})
    expect((await p.call('oficina_join', { ticket }, 'r1')).isError).toBeFalsy()
    expect(decision(await p.before('apply_patch', addFile('src/out.js'), 'r1'))).toBe('deny')
    const verdict = await p.call('oficina_review', { cardId: first, verdict: 'approved', reason: 'read it', review: 'read src/out.js' }, 'r1')
    expect(verdict.isError, verdict.text).toBeFalsy()
    const gate = await p.call('oficina_gate', { cardId: first })
    expect(gate.isError, gate.text).toBeFalsy()
    expect(p.state().cards[first].state, gate.text).toBe('done')
  })
})
