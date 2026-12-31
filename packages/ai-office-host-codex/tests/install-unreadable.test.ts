// An agent file that cannot be read may be the user's own: it is never overwritten.
import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    readFile: (async (file: string, ...rest: unknown[]) => {
      if (String(file).endsWith('ai-office-worker.toml')) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return (fs.readFile as (...a: unknown[]) => Promise<unknown>)(file, ...rest)
    }) as typeof fs.readFile,
  }
})

const { installAgents } = await import('../src/install.js')

describe('installAgents', () => {
  it('skips a file it cannot read', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'codex agents '))
    const plugin = path.join(root, 'plugin')
    const dest = path.join(root, 'dest')
    mkdirSync(path.join(plugin, 'agents'), { recursive: true })
    mkdirSync(dest)
    writeFileSync(path.join(plugin, 'agents', 'worker.toml'), 'ours')
    writeFileSync(path.join(dest, 'ai-office-worker.toml'), 'theirs')
    const result = await installAgents(plugin, dest)
    expect(result.written).toEqual([])
    expect(result.skipped).toEqual([path.join(dest, 'ai-office-worker.toml')])
    expect(readFileSync(path.join(dest, 'ai-office-worker.toml'), 'utf8')).toBe('theirs')
    rmSync(root, { recursive: true, force: true })
  })
})
