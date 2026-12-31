// What the installed Antigravity 2.36 actually does: tool names and argument
// encodings from its transcripts (names and keys only), hook and MCP contracts
// from the docs and protobuf descriptors it ships.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { handle } from '../src/hooks/desk.js'
import { callTool } from '../src/desk/tools.js'
import { card, event, office, preTool, ROOT, seatWorkers, state, workspace } from './helpers.js'

const pluginDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file: string): string => readFileSync(path.join(pluginDir, file), 'utf-8')
const WRITERS = ['write_to_file', 'replace_file_content', 'multi_replace_file_content']
const READERS = ['view_file', 'list_dir', 'grep_search', 'find_by_name', 'read_url_content']

async function worker(ws: string) {
  const [id] = await seatWorkers(ws)
  const s = await state(ws)
  const area = s.cards[s.sessions[id!]!.cardId!]!.scope.mayTouch[0]!.replace('/**', '')
  return { id: id!, area, other: area === 'a' ? 'b' : 'a' }
}

describe('native tool names', () => {
  it('checks the scope of every native write tool', async () => {
    const ws = workspace()
    const { id, area, other } = await worker(ws)
    for (const name of WRITERS) {
      expect(await preTool(ws, id, name, { TargetFile: path.join(ws, area, 'ok.ts') }), name).toEqual({})
      expect((await preTool(ws, id, name, { TargetFile: path.join(ws, other, 'no.ts') })).decision, name).toBe('deny')
      expect((await preTool(ws, ROOT, name, { TargetFile: path.join(ws, '.oficina', 'state.json') })).decision, name).toBe('deny')
    }
  })

  it('lets a member read with the native read tools', async () => {
    const ws = workspace()
    const { id } = await worker(ws)
    for (const name of READERS) expect(await preTool(ws, id, name, { AbsolutePath: path.join(ws, 'x') }), name).toEqual({})
  })

  it('decodes JSON-encoded arguments', async () => {
    const ws = workspace()
    const { id, area, other } = await worker(ws)
    const quoted = (dir: string) => JSON.stringify(path.join(ws, dir, 'x.ts'))
    expect(await preTool(ws, id, 'write_to_file', { TargetFile: quoted(area) })).toEqual({})
    expect((await preTool(ws, id, 'write_to_file', { TargetFile: quoted(other) })).decision).toBe('deny')
  })

  it('launches from a Subagents list sent as a JSON string', async () => {
    const ws = workspace()
    await office(ws, ROOT, 'oficina_plan', { objective: 'o', cards: [card('T-01', 'a')] })
    const dispatch = await office(ws, ROOT, 'oficina_dispatch', {})
    const ticket = /AI-OFFICE ticket tk-[0-9a-f]{12}/.exec(dispatch.text)![0]
    const out = await preTool(ws, ROOT, 'invoke_subagent', { Subagents: JSON.stringify([{ Prompt: ticket }]) })
    expect(out.decision).toBe('allow')
    const launched = (out.overwrite as { Subagents: Array<{ TypeName: string }> }).Subagents
    expect(launched[0]!.TypeName).toBe('ai-office-worker')
  })

  it('gives the subagents the native tool names', () => {
    for (const name of ['view_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']) {
      expect(read('agents/ai-office-worker.md')).toContain(`- ${name}`)
    }
    expect(read('agents/reviewer.md')).toContain('- view_file')
    expect(read('agents/reviewer.md')).not.toMatch(/- (write_to_file|replace_file_content|multi_replace_file_content)/)
  })
})

describe('host contracts', () => {
  it('injects a system message as the nested object the host parses', async () => {
    const ws = workspace()
    const { id } = await worker(ws)
    const agentId = (await state(ws)).sessions[id]!.agentId
    const sent = await office(ws, ROOT, 'oficina_bus', { action: 'send', to: [agentId], kind: 'NOTICE', subject: 'T-01' })
    expect(sent.isError, sent.text).toBeFalsy()
    const out = await handle('PreInvocation', event(ws, id))
    const [step] = out.injectSteps as Array<{ systemMessage: { systemMessage: string } }>
    expect(step!.systemMessage.systemMessage).toContain('AI-OFFICE bus')
  })

  it('starts the MCP server from ${PLUGIN_ROOT}', () => {
    expect(JSON.parse(read('mcp_config.json')).mcpServers.office.args).toEqual(['${PLUGIN_ROOT}/mcp/server.mjs'])
  })
})

describe('several sessions in one project', () => {
  const TWO = 'conv-second'
  const second = { rootConversationId: TWO }
  const plan = { objective: 'second', cards: [card('T-01', 'c')] }

  it('gives a second session its own run and leaves the first alone', async () => {
    const ws = workspace()
    await seatWorkers(ws)
    const before = await state(ws)

    const planned = await office(ws, TWO, 'oficina_plan', plan, second)
    expect(planned.isError, planned.text).toBeFalsy()
    const dispatch = await office(ws, TWO, 'oficina_dispatch', {}, second)
    const ticket = /AI-OFFICE ticket tk-[0-9a-f]{12}/.exec(dispatch.text)![0]
    // Its agent slots are its own: the first run already uses both of its own.
    const launch = await preTool(ws, TWO, 'invoke_subagent', { Subagents: [{ Prompt: ticket }] }, second)
    expect(launch.decision, String(launch.reason)).toBe('allow')
    const joined = await office(ws, 'conv-second-worker', 'oficina_join', { ticket: ticket.split(' ').pop()! }, second)
    expect(joined.isError, joined.text).toBeFalsy()

    expect((await state(ws)).objective).toBe(before.objective)
    const mine = await preTool(ws, 'conv-second-worker', 'write_to_file', { TargetFile: path.join(ws, 'c', 'x') }, second)
    expect(mine).toEqual({})
  })

  it('does not block a session that has no run, except on office state', async () => {
    const ws = workspace()
    await seatWorkers(ws)
    for (const [name, args] of [
      ['write_to_file', { TargetFile: path.join(ws, 'a', 'x') }],
      ['invoke_subagent', { Subagents: [{ Prompt: 'do it' }] }],
      ['define_subagent', {}],
    ] as const) {
      expect(await preTool(ws, TWO, name, args, second), name).toEqual({})
    }
    const state = path.join(ws, '.oficina', 'state.json')
    expect((await preTool(ws, TWO, 'write_to_file', { TargetFile: state }, second)).decision).toBe('deny')
    expect((await preTool(ws, TWO, 'run_command', { CommandLine: 'echo x > .oficina/state.json', Cwd: ws }, second)).decision).toBe('deny')
    expect(await handle('Stop', event(ws, TWO, second))).toEqual({})
  })
})

describe('bad input', () => {
  it('says what is wrong and what to do', async () => {
    const ws = workspace()
    await seatWorkers(ws)
    const joined = await office(ws, 'conv-x', 'oficina_join', {})
    expect(joined.isError).toBe(true)
    expect(joined.text).toMatch(/ticket/)
    expect(joined.text).toMatch(/oficina_join/)
    expect((await callTool('oficina_board', null)).isError).toBe(true)
  })
})
