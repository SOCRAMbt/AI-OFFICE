// X1: the common contract (01-opencode.md section 1) seen through the Codex adapter,
// plus the review findings F1-F3 on T-03.
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { addFile, card, decision, project, ticketsIn, TOOL } from './harness.js'

const slow = { timeout: 120_000 }
type P = ReturnType<typeof project>

/** Plans and dispatches; returns the ticket of each card in board order. */
async function open(p: P, cards = [card('Write src module', 'src'), card('Write docs page', 'docs')], maxParallelAgents = 3) {
  const plan = await p.call('oficina_plan', { objective: 'contract', maxParallelAgents, cards })
  expect(plan.isError, plan.text).toBeFalsy()
  await p.beatAll()
  const dispatch = await p.call('oficina_dispatch', { agentId: 'x', maxComplements: 0 })
  expect(dispatch.isError, dispatch.text).toBeFalsy()
  const tickets = Object.values(p.state().tickets) as Array<{ id: string; cardId: string }>
  return (p.state().order as string[]).map((id) => tickets.find((t) => t.cardId === id)!.id)
}

/** Delivery of the first card, approval by an independent agent, then the gate. */
async function closeFirst(p: P, evidence: boolean) {
  const first = p.state().order[0] as string
  writeFileSync(path.join(p.root, 'src', 'out.js'), 'export default 1\n')
  if (evidence) {
    await p.call('oficina_evidence', { action: 'add', cardId: first, requirementIndex: 0, kind: 'artifact', ref: 'src/out.js' }, 'w1')
  }
  await p.call('oficina_submit', { cardId: first, handoff: 'src/out.js', evidence: 'ok' }, 'w1')
  const called = await p.call('oficina_call', { cardId: first, purpose: 'review' })
  const [ticket] = ticketsIn(called.text) as [string]
  await p.before('spawn_agent', { message: `AI-OFFICE ticket ${ticket}` })
  await p.call('oficina_join', { ticket }, 'r1')
  await p.call('oficina_review', { cardId: first, verdict: 'approved', reason: 'read', review: 'read src/out.js' }, 'r1')
  const gate = await p.call('oficina_gate', { cardId: first })
  return { first, gate }
}

describe('review findings', slow, () => {
  let p: P
  let tickets: string[] = []
  beforeAll(async () => {
    p = project()
    tickets = await open(p)
    await p.before('spawn_agent', { message: `AI-OFFICE ticket ${tickets[0]}` })
    await p.call('oficina_join', { ticket: tickets[0] }, 'w1')
  }, 120_000)
  afterAll(() => p.cleanup())

  it('F2: a second root session claims no ticket', async () => {
    for (const message of [`AI-OFFICE ticket ${tickets[1]}`, 'encrypted']) {
      expect(await p.before('spawn_agent', { message }, undefined, 'second')).toEqual({})
    }
    expect(p.state().tickets[tickets[1]!].claimedAt).toBeUndefined()
    expect(await p.before('spawn_agent', { message: `AI-OFFICE ticket ${tickets[1]}` })).toEqual({})
  })

  it('F1: a subagent of a second root session cannot join with a ticket read from disk', async () => {
    const stolen = await p.call('oficina_join', { ticket: tickets[1] }, 'intruder', 'second')
    expect(stolen.isError, stolen.text).toBe(true)
    expect(p.state().sessions['codex:intruder']).toBeUndefined()
    expect(p.state().tickets[tickets[1]!]).toBeDefined()
    // It is not part of this run: its own files are its business, the office state is not.
    expect(await p.before('apply_patch', addFile('docs/x.md'), 'intruder', 'second')).toEqual({})
    expect(decision(await p.before('apply_patch', addFile('.oficina/state.json'), 'intruder', 'second'))).toBe('deny')
    // Nor borrow the id of a seated member.
    const borrowed = await p.call('oficina_bus', { action: 'receive' }, 'w1', 'second')
    expect(borrowed.isError, borrowed.text).toBe(true)
  })

  it('F3: a shell that changes directory cannot smuggle a patch or a redirect', async () => {
    const patch = `apply_patch <<'EOF'\n${addFile('src/a.js').command}\nEOF`
    for (const command of [`cd docs && ${patch}`, `Set-Location docs; ${patch}`, `(pushd docs && ${patch})`, 'cd docs && echo x > src/a.js']) {
      expect(decision(await p.before('Bash', { command }, 'w1')), command).toBe('deny')
    }
    const office = `cd .oficina && apply_patch <<'EOF'\n${addFile('state.json').command}\nEOF`
    expect(decision(await p.before('Bash', { command: office }))).toBe('deny')
    const contextLine = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/a.js\n@@\n cd docs\n+x\n*** End Patch\nEOF"
    expect(await p.before('Bash', { command: contextLine }, 'w1')).toEqual({})
    expect(await p.before('Bash', { command: 'cd docs && git status' }, 'w1')).toEqual({})
  })
})

describe('contract C01-C17', slow, () => {
  let p: P
  let tickets: string[] = []
  beforeAll(async () => {
    p = project()
    tickets = await open(p)
    await p.call('oficina_join', { ticket: tickets[0] }, 'w1')
    await p.call('oficina_join', { ticket: tickets[1] }, 'w2')
  }, 120_000)
  afterAll(() => p.cleanup())

  const owners = () => (p.state().order as string[]).map((id) => p.state().cards[id].owner as string)

  it('C01: the model cannot choose who it is', async () => {
    const [first, other] = owners() as [string, string]
    const sent = await p.call('oficina_bus', { action: 'send', agentId: other, kind: 'STATUS', to: ['build'], subject: 'id', body: 'x' }, 'w1')
    expect(sent.isError, sent.text).toBeFalsy()
    const inbox = await p.call('oficina_bus', { action: 'receive' })
    expect(inbox.text).toContain(`de ${first} — id`)
  })

  it('C02: roles decide the tools', async () => {
    expect((await p.call('oficina_dispatch', {}, 'w1')).isError).toBe(true)
    expect((await p.call('oficina_gate', { cardId: p.state().order[0] }, 'w1')).isError).toBe(true)
    expect((await p.call('oficina_plan', { objective: 'x', cards: [card('X', 'src')] }, 'unseated')).isError).toBe(true)
  })

  it('C03/C05: one owner per card, seating claims it', () => {
    const [a, b] = owners()
    expect(a).not.toBe(b)
    for (const id of p.state().order as string[]) expect(p.state().cards[id].state).toBe('in_progress')
  })

  it('C04/C17: a message is pushed once, and the mark survives on disk', async () => {
    const [first] = owners() as [string]
    await p.call('oficina_bus', { action: 'send', kind: 'QUESTION', to: [first], subject: 'q', body: '?' })
    const push = (await p.hook('post-tool', { tool_name: 'Read', tool_input: {}, agent_id: 'w1' })) as any
    expect(push.hookSpecificOutput.additionalContext).toContain('QUESTION')
    const registry = JSON.parse(readFileSync(path.join(p.root, '.oficina', 'codex', 'registry.json'), 'utf8'))
    expect(registry.notified[first].length).toBeGreaterThan(0)
    expect(registry.members.w1.agentId).toBe(first)
    expect(p.state().coordinator.sessionId).toBe('main')
  })

  it('C07: the author cannot review', async () => {
    const out = await p.call('oficina_review', { cardId: p.state().order[0], verdict: 'approved', reason: 'r', review: 'r' }, 'w1')
    expect(out.isError, out.text).toBe(true)
  })

  it('C09: a launch needs a ticket and a blocked stop keeps the slot', async () => {
    expect(decision(await p.before('spawn_agent', { message: 'no ticket' }))).toBe('deny')
    const seats = Object.keys(p.state().sessions).length
    expect(((await p.hook('subagent-stop', { agent_id: 'w2' })) as any).decision).toBe('block')
    expect(Object.keys(p.state().sessions)).toHaveLength(seats)
  })

  it('C10/C11: no write outside the card, on the engine or on the host config', async () => {
    for (const file of ['package.json', 'docs/x.md', 'src/.env', '.oficina/state.json', '.codex/config.toml']) {
      expect(decision(await p.before('apply_patch', addFile(file), 'w1')), file).toBe('deny')
    }
    expect(decision(await p.before('apply_patch', addFile('.codex/config.toml')))).toBe('deny')
  })

  it('C12: neither a worker nor the coordinator stops with debt', async () => {
    expect(((await p.hook('subagent-stop', { agent_id: 'w1' })) as any).decision).toBe('block')
    expect(((await p.hook('stop', {})) as any).decision).toBe('block')
  })

  it('C19: the briefing comes from the engine and the ticket works once', async () => {
    expect((await p.call('oficina_join', { ticket: tickets[0] }, 'w9')).isError).toBe(true)
  })

  it('C16: what was not proven on a real host is declared', () => {
    const readme = readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
    expect(readme).toContain('not verified against a real Codex CLI')
    expect(readme).toContain('outside the model sandbox')
    expect(readme).toMatch(/resume.*fork.*compact/is)
  })
})

describe('contract: no office, broken state (C14, C15)', slow, () => {
  it('creates nothing without a run and fails closed with a broken one', async () => {
    const p = project()
    expect(await p.before('apply_patch', addFile('src/a.js'), 'w1')).toEqual({})
    expect(existsSync(path.join(p.root, '.oficina'))).toBe(false)
    await p.call('oficina_plan', { objective: 'o', cards: [card('Write src module', 'src')] })
    writeFileSync(path.join(p.root, '.oficina', 'state.json'), '{broken')
    expect(decision(await p.before('apply_patch', addFile('src/a.js'), 'w1'))).toBe('deny')
    expect((await p.before(`${TOOL}oficina_board`, {}) as any).hookSpecificOutput.updatedInput.__caller.mac).toBeTruthy()
    p.cleanup()
  })
})

describe('contract: closing a card (C06, C08, C13)', slow, () => {
  async function seated(maxParallelAgents = 3) {
    const p = project()
    const tickets = await open(p, undefined, maxParallelAgents)
    await p.call('oficina_join', { ticket: tickets[0] }, 'w1')
    await p.call('oficina_join', { ticket: tickets[1] }, 'w2')
    return p
  }

  it('C06: without evidence the card is not DONE', async () => {
    const p = await seated()
    const { first, gate } = await closeFirst(p, false)
    expect(p.state().cards[first].state, gate.text).not.toBe('done')
    p.cleanup()
  })

  it('C08: with a failing test the card is not DONE', async () => {
    const p = await seated()
    writeFileSync(path.join(p.root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(1)"' } }))
    const { first, gate } = await closeFirst(p, true)
    expect(gate.text).toContain('FAIL')
    expect(p.state().cards[first].state, gate.text).not.toBe('done')
    p.cleanup()
  })

  it('C13/X6: nobody is sent to help while a review waits for a free slot', async () => {
    const p = await seated(2)
    const first = p.state().order[0] as string
    writeFileSync(path.join(p.root, 'src', 'out.js'), '1\n')
    await p.call('oficina_evidence', { action: 'add', cardId: first, requirementIndex: 0, kind: 'artifact', ref: 'src/out.js' }, 'w1')
    const submitted = await p.call('oficina_submit', { cardId: first, handoff: 'src/out.js', evidence: 'ok' }, 'w1')
    expect(submitted.isError, submitted.text).toBeFalsy()
    expect(submitted.text).not.toContain(`with card ${p.state().order[1]}`)
    expect(await p.hook('subagent-stop', { agent_id: 'w1' })).toEqual({})
    p.cleanup()
  })
})
