// AG3: PreToolUse / PostToolUse translated to the core guard.
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { runKeyFor } from 'ai-office-core'

import { handle } from '../src/hooks/desk.js'
import { ROOT, event, preTool, seatWorkers, state, workspace, card, office, openRun } from './helpers.js'

/** A worker plus the area of its card. */
async function worker(ws: string) {
  const [id] = await seatWorkers(ws)
  const s = await state(ws)
  const area = s.cards[s.sessions[id!]!.cardId!]!.scope.mayTouch[0]!.replace('/**', '')
  return { id: id!, area, other: area === 'a' ? 'b' : 'a' }
}

describe('guard translator', () => {
  it('is a no-op that creates nothing without a run', async () => {
    const ws = workspace()
    for (const [name, args] of [
      ['write_file', { TargetFile: path.join(ws, 'x.txt') }],
      ['run_command', { CommandLine: 'echo hi > x.txt' }],
      ['define_subagent', {}],
      ['invoke_subagent', { Subagents: [{ Prompt: 'do it' }] }],
    ] as const) {
      expect(await preTool(ws, ROOT, name, args), name).toEqual({})
    }
    expect(existsSync(path.join(ws, '.oficina'))).toBe(false)
  })

  it('lets a worker write inside its card only', async () => {
    const ws = workspace()
    const { id, area, other } = await worker(ws)
    for (const name of ['write_file', 'edit_file']) {
      expect(await preTool(ws, id, name, { TargetFile: path.join(ws, area, 'ok.ts') })).toEqual({})
      expect((await preTool(ws, id, name, { TargetFile: path.join(ws, other, 'no.ts') })).decision).toBe('deny')
    }
    expect((await preTool(ws, id, 'run_command', { CommandLine: `echo x > ${other}/no.ts`, Cwd: ws })).decision).toBe('deny')
  })

  it('protects office state and host config', async () => {
    const ws = workspace()
    const { id } = await worker(ws)
    for (const target of [
      path.join(ws, '.oficina', 'state.json'),
      path.join(ws, '.agents', 'hooks.json'),
      path.join(homedir(), '.gemini', 'config', 'mcp_config.json'),
    ]) {
      for (const who of [id, ROOT]) {
        expect((await preTool(ws, who, 'write_file', { TargetFile: target })).decision, `${who} ${target}`).toBe('deny')
      }
    }
  })

  it('denies a symlink that leaves the card', async () => {
    const ws = workspace()
    const { id, area, other } = await worker(ws)
    mkdirSync(path.join(ws, other), { recursive: true })
    mkdirSync(path.join(ws, area), { recursive: true })
    symlinkSync(path.join(ws, other), path.join(ws, area, 'link'), 'junction')
    expect((await preTool(ws, id, 'write_file', { TargetFile: path.join(ws, area, 'link', 'x.ts') })).decision).toBe('deny')
  })

  it('denies a member a write with no readable path, and unknown tools', async () => {
    const ws = workspace()
    const { id } = await worker(ws)
    expect((await preTool(ws, id, 'write_file', { Mystery: 1 })).decision).toBe('deny')
    expect((await preTool(ws, id, 'brand_new_tool', {})).decision).toBe('deny')
    expect((await preTool(ws, id, 'call_mcp_tool', { ServerName: 'other', ToolName: 'write' })).decision).toBe('deny')
    expect((await preTool(ws, id, 'define_subagent', {})).decision).toBe('deny')
    expect(await preTool(ws, id, 'read_file', { AbsolutePath: path.join(ws, '.oficina', 'state.json') })).toEqual({})
  })

  it('keeps a subagent with no seat read-only', async () => {
    const ws = workspace()
    await worker(ws)
    expect((await preTool(ws, 'conv-stray', 'write_file', { TargetFile: path.join(ws, 'a', 'x') })).decision).toBe('deny')
  })

  it('denies writes when the state is corrupt', async () => {
    const ws = workspace()
    const { id, area } = await worker(ws)
    writeFileSync(path.join(ws, '.oficina', 'state.json'), '{ broken')
    expect((await preTool(ws, id, 'write_file', { TargetFile: path.join(ws, area, 'x') })).decision).toBe('deny')
    // Reading is how the user recovers from it.
    expect(await preTool(ws, id, 'read_file', { AbsolutePath: path.join(ws, '.oficina', 'state.json') })).toEqual({})
    expect((await preTool(ws, id, 'invoke_subagent', {})).decision).toBe('deny')
  })

  it('records what a shell command wrote outside the card (tripwire)', async () => {
    const ws = workspace()
    const { id, other } = await worker(ws)
    const toolCall = { id: 'call-1', name: 'run_command', args: { CommandLine: 'node build.js', Cwd: ws } }
    expect(await handle('PreToolUse', event(ws, id, { toolCall }))).toEqual({})
    mkdirSync(path.join(ws, 'elsewhere'), { recursive: true })
    writeFileSync(path.join(ws, 'elsewhere', 'leak.txt'), 'x')
    await handle('PostToolUse', event(ws, id, { toolCall }))
    const s = await state(ws)
    expect(s.cards[s.sessions[id]!.cardId!]!.violations?.join()).toContain('elsewhere/leak.txt')
    expect(other).toBeDefined()
  })
})

describe('a session that is not part of the open run', () => {
  const other = { rootConversationId: 'conv-other' }

  it('is held to resolved paths for office state and host config', async () => {
    const ws = workspace()
    await worker(ws)
    mkdirSync(path.join(ws, '.oficina'), { recursive: true })
    const run = (args: Record<string, unknown>) => preTool(ws, 'conv-other', 'run_command', args, other)
    expect((await run({ CommandLine: 'echo x > state.json', Cwd: path.join(ws, '.oficina') })).decision).toBe('deny')
    for (const target of ['.codex/hooks.json', '.agents/plugins/ai-office/hooks.json']) {
      const out = await preTool(ws, 'conv-other', 'write_file', { TargetFile: path.join(ws, target) }, other)
      expect(out.decision, target).toBe('deny')
    }
    const home = path.join(homedir(), '.gemini', 'config', 'mcp_config.json')
    expect((await preTool(ws, 'conv-other', 'write_file', { TargetFile: home }, other)).decision).toBe('deny')
    expect(await preTool(ws, 'conv-other', 'write_file', { TargetFile: path.join(ws, 'free.md') }, other)).toEqual({})
    expect(await run({ CommandLine: 'echo x > free.md', Cwd: ws })).toEqual({})
  })
})

describe('the reviewer of a second run', () => {
  it('is pointed at the artifacts of that run', async () => {
    const ws = workspace()
    await openRun(ws)
    const extra = { rootConversationId: 'conv-second' }
    const call = (who: string, tool: string, args: Record<string, unknown>) => office(ws, who, tool, args, extra)
    const plan = await call('conv-second', 'oficina_plan', { objective: 'second', cards: [card('T-01', 'c')] })
    expect(plan.isError, plan.text).toBeFalsy()
    const dispatch = await call('conv-second', 'oficina_dispatch', {})
    const ticket = /AI-OFFICE ticket (tk-[0-9a-f]{12})/.exec(dispatch.text)![1]!
    await preTool(ws, 'conv-second', 'invoke_subagent', { Subagents: [{ Prompt: `AI-OFFICE ticket ${ticket}` }] }, extra)
    expect((await call('conv-w2', 'oficina_join', { ticket })).isError).toBeFalsy()
    const run = path.join(ws, '.oficina', 'runs', runKeyFor('conv-second'))
    const read = () => JSON.parse(readFileSync(path.join(run, 'state.json'), 'utf8'))
    const id = read().order[0] as string
    mkdirSync(path.join(ws, 'c'), { recursive: true })
    writeFileSync(path.join(ws, 'c', 'out.js'), 'export default 1')
    const sent = await call('conv-w2', 'oficina_submit', { cardId: id, handoff: 'c/out.js', evidence: 'ok' })
    expect(sent.isError, sent.text).toBeFalsy()
    const out = await call('conv-second', 'oficina_call', { cardId: id, purpose: 'review' })
    expect(out.isError, out.text).toBeFalsy()
    const tickets = read().tickets
    const prompts = Object.values(tickets as Record<string, { kind: string; prompt: string }>).filter((t) => t.kind === 'review')
    expect(prompts.map((t) => t.prompt).join()).toContain(`.oficina/runs/${runKeyFor('conv-second')}/artifacts/${id}/`)
  })
})
