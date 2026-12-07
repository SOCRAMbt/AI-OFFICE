import { describe, it, expect, beforeAll } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const packageRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..')
const cliEntry = path.join(packageRoot, 'dist', 'index.js')

async function cli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [cliEntry, ...args], {
      cwd: packageRoot,
      env: { ...process.env, ...env },
    })
    return { stdout, stderr, code: 0 }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number }
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code: e.code ?? 1 }
  }
}

beforeAll(async () => {
  try {
    await fs.access(cliEntry)
  } catch {
    // Use npx tsc which will find typescript from the root workspace
    await run('npx', ['tsc', '-p', 'tsconfig.build.json'], {
      cwd: packageRoot,
      timeout: 300_000,
      shell: true,
    })
  }
}, 300_000)

describe('CLI E2E (smoke)', () => {
  it('build compiles the CLI', async () => {
    await run('npx', ['tsc', '-p', 'tsconfig.build.json'], {
      cwd: packageRoot,
      timeout: 300_000,
      shell: true,
    })
    await expect(fs.access(cliEntry)).resolves.toBeUndefined()
  })

  it('help prints usage', async () => {
    const { stdout, code } = await cli(['--help'])
    expect(code).toBe(0)
    expect(stdout).toContain('AI-OFFICE')
  })

  it('version prints the version number', async () => {
    const { stdout, code } = await cli(['--version'])
    expect(code).toBe(0)
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('help lists only the installable platforms', async () => {
    const { stdout, code } = await cli(['--help'])
    expect(code).toBe(0)
    expect(stdout).toContain('opencode')
    expect(stdout).toContain('claude-code')
    expect(stdout).toContain('antigravity')
  })

  it('config --list shows antigravity and notes retired platforms', async () => {
    const { stdout, code } = await cli(['config', '--list'])
    expect(code).toBe(0)
    expect(stdout).toContain('antigravity')
    expect(stdout).toContain('proof-of-done')
  })

  it('install --platform antigravity copies the COMPLETE plugin into a temp workspace', async () => {
    const tmp = await fs.mkdtemp(path.join(packageRoot, '.tmp-agy-'))
    try {
      const { code, stdout } = await cli(['install', '--platform', 'antigravity', '--target', tmp, '--json'])
      expect(code).toBe(0)
      const dest = path.join(tmp, '.agents', 'plugins', 'ai-office')
      // Manifest + every component must be present.
      await expect(fs.access(path.join(dest, 'plugin.json'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'hooks.json'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'skills', 'ai-office', 'SKILL.md'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'rules', 'AGENTS.md'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'agents', 'reviewer.md'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'scripts', 'session_start.mjs'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'scripts', 'verify.mjs'))).resolves.toBeUndefined()
      // The JSON result reports where it landed.
      const jsonLine = stdout.trim().split('\n').find((l) => l.startsWith('{'))
      expect(jsonLine).toBeDefined()
      expect(JSON.parse(jsonLine!).installedTo).toContain(path.join('.agents', 'plugins', 'ai-office'))
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  it('install --platform codex copies the COMPLETE plugin and wires the marketplace', async () => {
    const tmp = await fs.mkdtemp(path.join(packageRoot, '.tmp-cdx-'))
    try {
      const { code, stdout } = await cli(['install', '--platform', 'codex', '--target', tmp, '--json'])
      expect(code).toBe(0)
      const dest = path.join(tmp, '.codex', 'plugins', 'ai-office')
      // Official Codex layout: manifest overlay + skills + hooks (no ghost CLI commands).
      await expect(fs.access(path.join(dest, '.codex-plugin', 'plugin.json'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'skills', 'ai-office', 'SKILL.md'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'hooks', 'hooks.json'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(dest, 'hooks', 'session_start.mjs'))).resolves.toBeUndefined()
      // Personal/repo marketplace entry so the Codex plugin browser discovers it.
      const marketplace = JSON.parse(
        await fs.readFile(path.join(tmp, '.agents', 'plugins', 'marketplace.json'), 'utf-8'),
      )
      const entry = marketplace.plugins.find((p: { name: string }) => p.name === 'ai-office')
      expect(entry).toBeDefined()
      expect(entry.source.path).toBe('./.codex/plugins/ai-office')
      expect(entry.policy.installation).toBe('AVAILABLE')
      expect(entry.interface.displayName).toBe('AI-OFFICE')
      // --json: stdout is a single pure JSON line.
      const jsonLine = stdout.trim().split('\n').find((l) => l.startsWith('{'))
      expect(jsonLine).toBeDefined()
      expect(stdout.trim().split('\n').length).toBe(1)
      expect(JSON.parse(jsonLine!).installedTo).toContain(path.join('.codex', 'plugins', 'ai-office'))
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  it('hook scope-check fails fast without OFICINA_FILE_PATH (exit 1, no office side effects)', async () => {
    const { code, stderr } = await cli(['hook', 'scope-check'], { OFICINA_FILE_PATH: '' })
    expect(code).toBe(1)
    expect(stderr).toContain('OFICINA_FILE_PATH')
  })

  it('hook tripwire fails fast without OFICINA_FILE_PATH (exit 1, no office side effects)', async () => {
    const { code, stderr } = await cli(['hook', 'tripwire'], { OFICINA_FILE_PATH: '' })
    expect(code).toBe(1)
    expect(stderr).toContain('OFICINA_FILE_PATH')
  })

  it('install --platform gemini is retired with a clear error', async () => {
    const { code, stderr } = await cli(['install', '--platform', 'gemini', '--json'])
    expect(code).toBe(1)
    expect(stderr).toContain('retirado')
    expect(stderr).toContain('proof-of-done')
  })

  it('install --platform cursor is retired with a clear error', async () => {
    const { code, stderr } = await cli(['install', '--platform', 'cursor', '--json'])
    expect(code).toBe(1)
    expect(stderr).toContain('retirado')
  })

  it('install --platform grok is retired with a clear error', async () => {
    const { code, stderr } = await cli(['install', '--platform', 'grok', '--json'])
    expect(code).toBe(1)
    expect(stderr).toContain('retirado')
  })
})