import { describe, it, expect, beforeEach } from 'vitest'
import { CursorAdapter } from '../src/CursorAdapter.js'

describe('CursorAdapter (retired — no headless execution surface)', () => {
  let adapter: CursorAdapter

  beforeEach(async () => {
    adapter = new CursorAdapter()
    await adapter.initialize({ projectRoot: '/workspace' })
  })

  it('initializes without any VS Code/chat API', () => {
    expect(adapter).toBeDefined()
  })

  it('creates a session', async () => {
    const session = await adapter.createSession({ title: 'Test Session' })
    expect(session.id).toContain('cursor-session')
  })

  it('refuses prompt execution (no fabricated chat API)', async () => {
    const session = await adapter.createSession({ title: 'S' })
    const result = await adapter.promptSession(session.id, 'Hello')
    expect(result.status).toBe('failed')
    expect(result.error).toMatch(/headless|configuration surface/i)
  })

  it('returns available tools', () => {
    expect(adapter.getAvailableTools().length).toBeGreaterThan(0)
  })

  it('checks scope', async () => {
    expect((await adapter.checkScope('src/file.ts', 'write')).allowed).toBe(true)
    expect((await adapter.checkScope('.env', 'read')).allowed).toBe(false)
  })

  it('spawns a subagent that reports the retirement', async () => {
    const sub = await adapter.spawnSubagent({ name: 'agent', description: 'd', systemPrompt: 'sp', prompt: 'p', parentSessionId: 'p-1' })
    expect(sub.status).toBe('failed')
    expect((await adapter.getSubagentResult(sub.sessionId)).success).toBe(false)
  })

  it('gets and sets model', () => {
    adapter.setModel({ id: 'm2', provider: 'cursor' } as any)
    expect(adapter.getModel().id).toBe('m2')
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