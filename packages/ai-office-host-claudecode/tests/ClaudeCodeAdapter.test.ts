import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock the native `claude` CLI the adapter orchestrates (no model SDK involved).
vi.mock('node:child_process', () => {
  const proc: any = {
    stdin: { write: vi.fn(), end: vi.fn() },
    stdout: { on: vi.fn((event: string, cb: any) => {
      if (event === 'data') setTimeout(() => cb(Buffer.from('{"result":"completed","usage":{"input_tokens":2,"output_tokens":3}}\n')), 0)
    }) },
    stderr: { on: vi.fn() },
    on: vi.fn((event: string, cb: any) => { if (event === 'close') setTimeout(() => cb(0), 1); return proc }),
    once: vi.fn((event: string, cb: any) => { if (event === 'close') setTimeout(() => cb(0), 1); return proc }),
    kill: vi.fn(),
    pid: 4321,
  }
  return { spawn: vi.fn().mockReturnValue(proc) }
})

import { spawn } from 'node:child_process'
import { ClaudeCodeAdapter } from '../src/ClaudeCodeAdapter.js'

describe('ClaudeCodeAdapter (native CLI orchestration)', () => {
  let adapter: ClaudeCodeAdapter

  beforeEach(async () => {
    adapter = new ClaudeCodeAdapter()
    await adapter.initialize({ projectRoot: '/workspace' })
  })

  it('initializes without requiring any API key', () => {
    // The adapter never reads a key; initialization succeeds on its own.
    expect(adapter).toBeDefined()
  })

  it('creates a session', async () => {
    const session = await adapter.createSession({ title: 'Test Session' })
    expect(session.id).toContain('claude')
  })

  it('prompts a session through the `claude` CLI (not a model SDK)', async () => {
    const session = await adapter.createSession({ title: 'S' })
    const result = await adapter.promptSession(session.id, 'Implement the card')
    expect(result.status).toBe('active')
    expect(result.text).toBe('completed')
    expect(result.usage?.total).toBe(5)
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining(['-p', 'Implement the card', '--output-format', 'json']),
      expect.objectContaining({ cwd: '/workspace', shell: false }),
    )
  })

  it('returns available tools', () => {
    const tools = adapter.getAvailableTools()
    expect(Array.isArray(tools)).toBe(true)
    expect(tools.length).toBeGreaterThan(0)
  })

  it('checks scope', async () => {
    const ok = await adapter.checkScope('/workspace/file.ts', 'read')
    expect(ok.allowed).toBe(true)
    const denied = await adapter.checkScope('/workspace/.env', 'read')
    expect(denied.allowed).toBe(false)
  })

  it('spawns a subagent and reads its result', async () => {
    const sub = await adapter.spawnSubagent({ name: 'agent', description: 'd', systemPrompt: 'sp', prompt: 'p', parentSessionId: 'p-1' })
    expect(sub.name).toBe('agent')
    const r = await adapter.getSubagentResult(sub.sessionId)
    expect(r.result).toBe('completed')
  })

  it('gets and sets model (host-selected, passed to the CLI)', () => {
    adapter.setModel({ id: 'opus', provider: 'anthropic' } as any)
    expect(adapter.getModel().id).toBe('opus')
  })

  it('exposes filesystem + exec helpers', () => {
    expect(typeof adapter.readFile).toBe('function')
    expect(typeof adapter.writeFile).toBe('function')
    expect(typeof adapter.execCommand).toBe('function')
  })

  it('shuts down', async () => {
    await adapter.shutdown()
    expect(adapter).toBeDefined()
  })
})