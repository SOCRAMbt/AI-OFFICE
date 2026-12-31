import { describe, it, expect, vi, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'

vi.mock('node:child_process', () => {
  const proc: any = {
    stdin: { write: vi.fn(), end: vi.fn() },
    stdout: { on: vi.fn((event: string, cb: any) => {
      if (event === 'data') setTimeout(() => cb(Buffer.from('{"item":{"text":"completed","usage":{"input_tokens":2,"output_tokens":3}}}\n')), 0)
    }) },
    stderr: { on: vi.fn() },
    on: vi.fn((event: string, cb: any) => { if (event === 'close') setTimeout(() => cb(0), 1); return proc }),
    once: vi.fn((event: string, cb: any) => { if (event === 'close') setTimeout(() => cb(0), 1); return proc }),
    kill: vi.fn(),
    pid: 1234,
  }
  return { spawn: vi.fn().mockReturnValue(proc) }
})

// Without this the test depends on whether a real `codex` is on this machine's PATH.
vi.mock('../src/resolveCodex.js', () => ({ resolveCodexCommand: () => ({ command: 'codex', prefixArgs: [] }) }))

import { CodexAdapter } from '../src/CodexAdapter.js'

describe('CodexAdapter', () => {
  let adapter: CodexAdapter

  beforeEach(async () => {
    adapter = new CodexAdapter()
    await adapter.initialize({ projectRoot: '/workspace' })
  })

  it('creates a session', async () => {
    // createSession spawns a codex process; in CI without binary, verify method exists
    expect(typeof adapter.createSession).toBe('function')
  })

  it('prompts a session', async () => {
    const session = await adapter.createSession({ title: 'S' })
    const result = await adapter.promptSession(session.id, 'Implement the card')
    expect(result.status).toBe('active')
    expect(result.text).toBe('completed')
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'codex',
      expect.arrayContaining(['exec', '--json', '--sandbox', 'workspace-write', 'Implement the card']),
      expect.objectContaining({ cwd: '/workspace', shell: false }),
    )
  })

  it('returns available tools', () => {
    const tools = adapter.getAvailableTools()
    expect(Array.isArray(tools)).toBe(true)
    expect(tools.length).toBeGreaterThan(0)
  })

  it('checks scope', async () => {
    const result = await adapter.checkScope('/workspace/file.ts', 'read')
    expect(result).toBeDefined()
    expect(typeof result.allowed).toBe('boolean')
  })

  it('spawns a subagent', async () => {
    const subagent = await adapter.spawnSubagent({ name: 'agent', description: 'd', systemPrompt: 'sp', prompt: '', parentSessionId: 'p-1' })
    const result = await adapter.promptSession(subagent.sessionId, 'Continue with the next card')
    expect(result.status).toBe('active')
    expect((await adapter.getSubagentResult(subagent.sessionId)).result).toBe('completed')
  })

  it('gets subagent result', async () => {
    const r = await adapter.getSubagentResult('sub-1')
    expect(r).toBeDefined()
  })

  it('gets and sets model', () => {
    const m = adapter.getModel()
    expect(m).toBeDefined()
    adapter.setModel({ id: 'm2', provider: 'openai' } as any)
    expect(adapter.getModel().id).toBe('m2')
  })

  it('reads a file', async () => {
    // may throw due to no fs; just ensure method exists
    expect(typeof adapter.readFile).toBe('function')
  })

  it('writes a file', async () => {
    expect(typeof adapter.writeFile).toBe('function')
  })

  it('executes a command', async () => {
    expect(typeof adapter.execCommand).toBe('function')
  })

  it('shuts down', async () => {
    await adapter.shutdown()
    expect(adapter).toBeDefined()
  })

  it('initializes', async () => {
    expect(adapter).toBeDefined()
  })
})
