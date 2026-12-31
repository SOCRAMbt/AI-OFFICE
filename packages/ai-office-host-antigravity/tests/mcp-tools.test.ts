// AG2: the MCP tool layer over core `buildTools`.
import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { callTool, listTools } from '../src/desk/tools.js'
import { ROOT, card, office, openRun, preTool, seatWorkers, state, workspace } from './helpers.js'

describe('identity stamped by the hook (D2)', () => {
  it('exposes the core tools plus oficina_join and oficina_call', () => {
    const names = listTools(workspace()).map((t) => t.name)
    for (const name of ['oficina_plan', 'oficina_board', 'oficina_evidence', 'oficina_join', 'oficina_call']) {
      expect(names).toContain(name)
    }
  })

  it('rejects every call without a stamp and creates nothing', async () => {
    const ws = workspace()
    const out = await callTool('oficina_board', {})
    expect(out.isError).toBe(true)
    expect(out.text).toContain('hooks')
    expect(existsSync(path.join(ws, '.oficina'))).toBe(false)
  })

  it('rejects a stamp the model wrote by hand, and a replayed one', async () => {
    const ws = workspace()
    const forged = await callTool('oficina_board', { __caller: { session: ROOT, root: ROOT, workspace: ws, nonce: 'made-up' } })
    expect(forged.isError).toBe(true)
    const out = await preTool(ws, ROOT, 'call_mcp_tool', { ServerName: 'ai-office_office', ToolName: 'oficina_board', Arguments: {} })
    const args = (out.overwrite as any).Arguments
    expect((await callTool('oficina_board', args)).isError).toBeFalsy()
    expect((await callTool('oficina_board', args)).isError).toBe(true)
  })

  it('overwrites whatever __caller the model sent', async () => {
    const ws = workspace()
    const out = await preTool(ws, 'conv-x', 'call_mcp_tool', {
      ServerName: 'ai-office_office',
      ToolName: 'oficina_board',
      Arguments: { __caller: { session: ROOT } },
    })
    expect((out.overwrite as any).Arguments.__caller.session).toBe('conv-x')
  })

  it('stamps eager MCP tools and arguments sent as a JSON string', async () => {
    const ws = workspace()
    const eager = await preTool(ws, ROOT, 'mcp_ai-office_office_oficina_board', {})
    expect((eager.overwrite as any).__caller.session).toBe(ROOT)
    const text = await preTool(ws, ROOT, 'call_mcp_tool', { ServerName: 'ai-office_office', ToolName: 'oficina_board', Arguments: '{}' })
    expect(JSON.parse((text.overwrite as any).Arguments).__caller.session).toBe(ROOT)
  })

  it('leaves other MCP servers alone', async () => {
    const out = await preTool(workspace(), ROOT, 'call_mcp_tool', { ServerName: 'other', ToolName: 'x', Arguments: {} })
    expect(out).toEqual({})
  })
})

describe('one coordinator per run (D8)', () => {
  it('keeps a second root conversation from gating, dispatching or replacing it', async () => {
    const ws = workspace()
    await openRun(ws)
    const before = await state(ws)
    const second = { rootConversationId: 'conv-other' }
    for (const [tool, args] of [
      ['oficina_gate', { cardId: 'T-01' }],
      ['oficina_dispatch', {}],
    ] as const) {
      const out = await office(ws, 'conv-other', tool, args, second)
      expect(out.isError, tool).toBe(true)
      expect(out.text, tool).toContain('oficina_plan')
    }
    // Planning opens a run of its own instead of being refused.
    const planned = await office(ws, 'conv-other', 'oficina_plan', { objective: 'mine', cards: [card('T-09', 'z')] }, second)
    expect(planned.isError, planned.text).toBeFalsy()
    const after = await state(ws)
    expect(after.coordinator?.sessionId).toBe(ROOT)
    expect(after.objective).toBe(before.objective)
    expect(after.cards).toEqual(before.cards)
  })
})

describe('seats', () => {
  it('seats a worker on its card and survives a new server process (C17)', async () => {
    const ws = workspace()
    const [first] = await seatWorkers(ws)
    const after = await state(ws)
    expect(after.sessions[first!]?.kind).toBe('work')
    expect(after.cards[after.sessions[first!]!.cardId!]?.state).toBe('in_progress')
  })

  it('a subagent without a seat can only look at the board', async () => {
    const ws = workspace()
    await openRun(ws)
    expect((await office(ws, 'conv-stray', 'oficina_board')).isError).toBeFalsy()
    expect((await office(ws, 'conv-stray', 'oficina_mesa', { agentId: 'build' })).text).toContain('OFICINA')
  })

  it('the coordinator does not join', async () => {
    const ws = workspace()
    const [ticket] = await openRun(ws)
    const out = await office(ws, ROOT, 'oficina_join', { ticket: ticket!.replace('AI-OFFICE ticket ', '') })
    expect(out.isError).toBe(true)
  })

  it('rejects evidence that points to nothing (C06)', async () => {
    const ws = workspace()
    const [first] = await seatWorkers(ws)
    const cardId = (await state(ws)).sessions[first!]!.cardId!
    const out = await office(ws, first!, 'oficina_evidence', {
      action: 'add', cardId, kind: 'artifact', ref: 'does/not/exist.txt', requirementIndex: 0,
    })
    expect(out.text).toMatch(/no existe|not found|inexistente|rechaz/i)
  })
})
