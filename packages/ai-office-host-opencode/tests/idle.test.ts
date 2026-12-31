/**
 * Mesa, bus and "you are not done yet" (C03, C04, C12, C13, C17) plus the
 * remaining contract points that need a running desk (C14, C15, C18, C19).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fakeHost, type FakeHost } from './fakeHost.js'

// A real dispatch loads the agent catalog, which takes seconds.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let host: FakeHost
afterEach(async () => {
  await host.cleanup()
})

const card = (file: string, acceptance = [`${file} exists`]) => ({
  title: `Create ${file}`,
  type: 'implementation',
  requiredCapabilities: ['javascript'],
  scope: { mayTouch: [file], forbidden: [] },
  acceptance,
  gate: 'npm test',
  dependsOn: [],
})

const FILES = ['hello.js', 'world.js']

/** Plans `count` cards with a cap of `cap` and dispatches them. */
async function dispatched(count = 2, cap = 2) {
  host = await fakeHost()
  const coordinator = host.newSession()
  await host.call('oficina_plan', { objective: 'x', cards: FILES.slice(0, count).map((f) => card(f)) }, coordinator, 'build')
  if (cap !== 2) {
    await host.office.runUnderLock(async (state) => {
      state.maxParallelAgents = cap
      await host.office.saveState(state)
    })
  }
  const out = await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, coordinator, 'build')
  expect(host.spawned, out).toHaveLength(count)
  const seats = (host.state().order as string[]).slice(0, count).map((cardId) => {
    const found = Object.entries<any>(host.state().sessions).find(([, s]) => s.cardId === cardId)!
    return { cardId, session: found[0], owner: found[1].agentId as string }
  })
  return { coordinator, seats }
}

type Seat = Awaited<ReturnType<typeof dispatched>>['seats'][number]

async function submit(seat: Seat) {
  const file = host.state().cards[seat.cardId].scope.mayTouch[0] as string
  writeFileSync(path.join(host.dir, file), 'export {}\n')
  await host.call(
    'oficina_evidence',
    { action: 'add', agentId: seat.owner, cardId: seat.cardId, requirementIndex: 0, kind: 'artifact', ref: file },
    seat.session,
  )
  const out = await host.call(
    'oficina_submit',
    { agentId: seat.owner, cardId: seat.cardId, handoff: `Created ${file}`, evidence: '$ npm test\n1 passed (exit 0)' },
    seat.session,
  )
  expect(host.state().cards[seat.cardId].state, out).toBe('review')
  return out
}

const to = (sessionID: string) => host.pushed.filter((p) => p.sessionID === sessionID).map((p) => p.text)

async function idle(sessionID: string) {
  await host.emit({ type: 'session.idle', data: { sessionID } })
}

const help = (from: Seat, target: Seat) =>
  host.call(
    'oficina_bus',
    { action: 'send', kind: 'HELP_REQUEST', agentId: from.owner, subject: from.cardId, to: [target.owner], body: 'look at this' },
    from.session,
  )

describe('C03 mesa', () => {
  it('a seated session views, reads and responds; a taken card is not claimed twice; a child stays out', async () => {
    const { seats } = await dispatched()
    const [a, b] = seats as [Seat, Seat]
    expect(await host.call('oficina_mesa', { action: 'view', agentId: a.owner }, a.session)).toContain(b.owner)
    await help(a, b)
    const inbox = await host.call('oficina_mesa', { action: 'read', agentId: b.owner }, b.session)
    expect(inbox).toContain('look at this')
    const messageId = /m-[0-9a-f]{6,}/.exec(inbox)![0]
    const answered = await host.call(
      'oficina_mesa',
      // `to` is explicit: core sends a response without it to nobody (reported to the core owner).
      { action: 'respond', agentId: b.owner, messageId, kind: 'HELP_ACCEPT', body: 'on it', to: [a.owner] },
      b.session,
    )
    expect(await host.call('oficina_bus', { action: 'receive', agentId: a.owner }, a.session), answered).toContain('on it')
    await host.call('oficina_mesa', { action: 'offer', agentId: a.owner, kind: 'NOTICE', body: 'free soon', to: [b.owner] }, a.session)
    expect(await host.call('oficina_bus', { action: 'receive', agentId: b.owner }, b.session)).toContain('free soon')
    await host.call('oficina_mesa', { action: 'claim', agentId: a.owner, cardId: b.cardId }, a.session)
    expect(host.state().cards[b.cardId].owner).toBe(b.owner)
    const child = host.newSession(a.session)
    expect(await host.call('oficina_mesa', { action: 'view', agentId: a.owner }, child)).toContain('sesión hija')
  })
})

describe('C04 the bus is pushed', () => {
  it('a new message is announced once, after a tool call of its recipient', async () => {
    const { seats } = await dispatched()
    const [a, b] = seats as [Seat, Seat]
    await help(a, b)
    for (let i = 0; i < 2; i++) {
      await host.hooks['tool.execute.after']!({ tool: 'read', sessionID: b.session, id: `r${i}` })
    }
    expect(to(b.session)).toHaveLength(1)
    expect(to(b.session)[0]).toContain(a.owner)
    expect(to(a.session)).toHaveLength(0)
  })

  it('an idle seat is told about new mail, owing something or not, and only once', async () => {
    const { seats } = await dispatched()
    const [a, b] = seats as [Seat, Seat]
    const notice = (from: Seat, target: Seat) =>
      host.call(
        'oficina_bus',
        { action: 'send', kind: 'NOTICE', agentId: from.owner, subject: from.cardId, to: [target.owner], body: 'fyi' },
        from.session,
      )
    await notice(a, b)
    await idle(b.session)
    await idle(b.session)
    expect(to(b.session)[0]).toContain('new message(s)')
    expect(to(b.session)[0]).toContain('not done')
    expect(to(b.session)[1]).not.toContain('new message(s)')

    await submit(a)
    await notice(b, a)
    await idle(a.session)
    // The event is handled in the background; a slow runner needs more than `settle`.
    expect(to(a.session).join('\n')).toContain('new message(s)')
  })

  it('an unanswered directed request keeps a delivered worker at the desk', async () => {
    const { seats } = await dispatched()
    const [a, b] = seats as [Seat, Seat]
    await help(b, a)
    await submit(a)
    await idle(a.session)
    expect(to(a.session).join('\n')).toContain('unanswered')
    expect(host.state().sessions[a.session]).toBeDefined()
  })
})

describe('C12 no early exit, C17 counters survive a reload', () => {
  it('an idle worker with debt is nudged three times in all, then gives up its seat', async () => {
    const { seats } = await dispatched(1)
    const [a] = seats as [Seat]
    await idle(a.session)
    await idle(a.session)
    expect(to(a.session)).toHaveLength(2)
    expect(to(a.session)[0]).toContain('not done')

    const before = host
    const reloaded = await fakeHost({}, before)
    await before.shutdown()
    host = reloaded
    await idle(a.session)
    await idle(a.session)
    expect(to(a.session)).toHaveLength(3)
    expect(host.state().sessions[a.session]).toBeUndefined()
    await before.cleanup()
  })

  it('halt silences the nudges', async () => {
    const { coordinator, seats } = await dispatched(1)
    await host.call('oficina_stop', { action: 'halt', agentId: 'build', reason: 't' }, coordinator, 'build')
    await idle(seats[0]!.session)
    await idle(coordinator)
    expect(host.pushed).toHaveLength(0)
  })

  it('the coordinator resume count is kept on disk and an unrelated session is not nudged', async () => {
    const { coordinator } = await dispatched(1)
    const other = host.newSession()
    await idle(other)
    await idle(coordinator)
    expect(to(other)).toHaveLength(0)
    expect(to(coordinator)).toHaveLength(1)
    expect(host.state().coordinator.resumes).toBe(1)
  })

  it('a failed session frees its seat and the card can be taken up again', async () => {
    const { coordinator, seats } = await dispatched(1)
    const [a] = seats as [Seat]
    await host.emit({ type: 'session.execution.failed', data: { sessionID: a.session } })
    expect(host.state().sessions[a.session]).toBeUndefined()
    await idle(a.session)
    expect(host.state().sessions[a.session]).toBeUndefined()
    const out = await host.call('oficina_call', { cardId: a.cardId, purpose: 'rework', agentId: a.owner }, coordinator, 'build')
    expect(host.state().sessions[host.spawned.at(-1)!], out).toMatchObject({ kind: 'work', cardId: a.cardId })
  })
})

describe('C13 a finished worker helps the teammate with most left', () => {
  it('gets the order in the submit answer, tells the owner, then leaves', async () => {
    const { coordinator, seats } = await dispatched(2, 3)
    const [a, b] = seats as [Seat, Seat]
    // No event has been emitted: the order does not depend on a hook.
    expect(await submit(a)).toContain(`Help ${b.owner}`)
    expect(await host.call('oficina_bus', { action: 'receive', agentId: b.owner }, b.session)).toContain(b.cardId)
    expect(host.state().sessions[a.session].assisted).toEqual([b.cardId])
    // A tool that frees finished seats must not throw the helper off the desk.
    await host.call('oficina_dispatch', { agentId: 'build' }, coordinator, 'build')
    expect(host.state().sessions[a.session]).toBeDefined()
    await idle(a.session)
    expect(to(a.session).join('\n')).not.toContain('Help ')
    expect(host.state().sessions[a.session]).toMatchObject({ released: true })
  })

  it('does not hold the slot a waiting review needs', async () => {
    const { seats } = await dispatched(2)
    const [a] = seats as [Seat]
    expect(await submit(a)).not.toContain('Help ')
    await idle(a.session)
    expect(to(a.session).join('\n')).not.toContain('Help ')
    expect(host.state().sessions[a.session]).toMatchObject({ released: true })
  })
})

describe('C14 C15 C18 C19', () => {
  it('C14 events in a project without a run create nothing', async () => {
    host = await fakeHost()
    const sid = host.newSession()
    await idle(sid)
    await host.emit({ type: 'session.execution.failed', data: { sessionID: sid } })
    await host.native('write', { filePath: 'a.js' }, sid)
    await host.hooks['tool.execute.after']!({ tool: 'read', sessionID: sid, id: 'x' })
    expect(existsSync(path.join(host.dir, '.oficina'))).toBe(false)
  })

  it('C15 a corrupt state denies writes instead of letting them through', async () => {
    const { seats } = await dispatched(1)
    writeFileSync(path.join(host.dir, '.oficina', 'state.json'), '{not json')
    await expect(host.native('write', { filePath: 'hello.js' }, seats[0]!.session)).rejects.toThrow('OFICINA')
  })

  it('C18 repeated gate failures escalate the card', async () => {
    host = await fakeHost({ 'package.json': '{"scripts":{"test":"node -e \\"process.exit(1)\\""}}' })
    const coordinator = host.newSession()
    await host.call('oficina_plan', { objective: 'x', cards: [card('hello.js')] }, coordinator, 'build')
    await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, coordinator, 'build')
    const owner = host.state().cards['T-00'].owner as string
    let worker = host.spawned[0]!
    const seen: string[] = []
    for (let attempt = 0; attempt < 3; attempt++) {
      await submit({ cardId: 'T-00', session: worker, owner })
      await host.call('oficina_call', { cardId: 'T-00' }, coordinator, 'build')
      const reviewer = host.state().cards['T-00'].reviewer as string
      await host.call(
        'oficina_review',
        { agentId: reviewer, cardId: 'T-00', verdict: 'approved', reason: 'ok', review: 'Read it in full.' },
        host.spawned.at(-1)!,
      )
      seen.push(await host.call('oficina_gate', { cardId: 'T-00' }, coordinator, 'build'))
      if (attempt < 2) {
        await host.call('oficina_call', { cardId: 'T-00', purpose: 'rework', agentId: owner }, coordinator, 'build')
        worker = host.spawned.at(-1)!
      }
    }
    expect(host.state().cards['T-00'].state, seen.join('\n---\n')).toBe('blocked_escalated')
  })

  it('C19 the worker gets the engine briefing, and no one launches around it', async () => {
    host = await fakeHost()
    const coordinator = host.newSession()
    await host.call('oficina_plan', { objective: 'x', cards: [card('hello.js', ['unique-criterion-42'])] }, coordinator, 'build')
    await host.call('oficina_dispatch', { agentId: 'build', spawn: true }, coordinator, 'build')
    expect(host.prompts.join('\n')).toContain('unique-criterion-42')
    await expect(host.native('subagent', { prompt: 'fake briefing' }, coordinator)).rejects.toThrow('OFICINA')
  })
})
