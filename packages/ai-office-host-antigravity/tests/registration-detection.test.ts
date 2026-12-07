import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Importing the adapter module registers it with the core AdapterFactory at load
// time (registerAdapter('antigravity', createAntigravityAdapter, false)).
import '../src/AntigravityAdapter.js'
import { AdapterFactory, detectPlatform, isPlatformRegistered } from 'ai-office-core/host'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const verifyScript = path.join(pkgDir, 'scripts', 'verify.mjs')
const syncScript = path.join(pkgDir, 'scripts', 'sync-plugin-version.mjs')

const K = {
  agySession: 'ANTIGRAVITY' + '_SESSION_ID',
  agyCli: 'ANTIGRAVITY' + '_CLI',
  google: 'GOOGLE' + '_API_KEY',
  gemini: 'GEMINI' + '_API_KEY',
  grok: 'GROK' + '_API_KEY',
  xai: 'XAI' + '_API_KEY',
  ocDir: 'OPENCODE' + '_CONFIG_DIR',
  ocSession: 'OPENCODE' + '_SESSION_ID',
  codex: 'CODEX' + '_SESSION_ID',
  claude: 'CLAUDE' + '_CODE' + '_ENTRYPOINT',
}
const ENV_KEYS = [
  K.agySession, K.agyCli, K.google, K.gemini, K.grok, K.xai,
  K.ocDir, K.ocSession, K.codex, K.claude,
]
const saved: Record<string, string | undefined> = {}
for (const k of ENV_KEYS) saved[k] = process.env[k]
function clearEnv() { for (const k of ENV_KEYS) delete process.env[k] }
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] } })

describe('Antigravity registration + AdapterFactory (E2E wiring)', () => {
  it('registers antigravity at module load', () => {
    expect(isPlatformRegistered('antigravity')).toBe(true)
  })

  it('AdapterFactory.create("antigravity") resolves to a working adapter', async () => {
    const adapter = await AdapterFactory.create('antigravity', { projectRoot: process.cwd() })
    expect(adapter).toBeDefined()
    const session = await adapter.createSession({ title: 'factory' })
    expect(session.id).toContain('antigravity')
    await adapter.shutdown()
  })
})

describe('autodetection: ANTIGRAVITY_* priority, retired keys ignored', () => {
  it('ANTIGRAVITY_SESSION_ID alone detects antigravity', () => {
    clearEnv()
    process.env[K.agySession] = 's-1'
    expect(detectPlatform()).toBe('antigravity')
  })

  it('ANTIGRAVITY_* wins even when a GOOGLE key is present', () => {
    clearEnv()
    process.env[K.google] = 'ambient-google-key'
    process.env[K.agySession] = 's-1'
    expect(detectPlatform()).toBe('antigravity')
  })

  it('retired provider keys alone never select a platform', () => {
    clearEnv()
    process.env[K.google] = 'x'
    process.env[K.gemini] = 'x'
    process.env[K.grok] = 'x'
    process.env[K.xai] = 'x'
    expect(detectPlatform()).toBeNull()
  })
})

describe('plugin.json version tracks the workspace version', () => {
  it('plugin.json version === workspace root package.json version', () => {
    const manifest = JSON.parse(readFileSync(path.join(pkgDir, 'plugin.json'), 'utf-8'))
    const ws = JSON.parse(readFileSync(path.resolve(pkgDir, '..', '..', 'package.json'), 'utf-8'))
    expect(manifest.version).toBe(ws.version)
  })

  it('sync-plugin-version.mjs --check exits 0 when in sync', () => {
    const r = spawnSync(process.execPath, [syncScript, '--check'], { encoding: 'utf-8' })
    expect(r.status).toBe(0)
  })
})

describe('verify.mjs Stop hook performs REAL gate verification', () => {
  const tmpDirs: string[] = []
  function makeOffice(state: unknown): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'agy-verify-'))
    tmpDirs.push(dir)
    // Place .oficina two levels deep to exercise the upward walk.
    const root = path.join(dir, 'a', 'b')
    mkdirSync(path.join(root, '.oficina'), { recursive: true })
    writeFileSync(path.join(root, '.oficina', 'state.json'), JSON.stringify(state))
    return root
  }
  afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }) })

  function runVerify(cwd: string) {
    return spawnSync(process.execPath, [verifyScript], { cwd, input: '{}', encoding: 'utf-8' })
  }

  it('allows stop when no AI-OFFICE office is in scope', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'agy-nooffice-'))
    tmpDirs.push(dir)
    const r = runVerify(dir)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({})
  })

  it('blocks stop when pendingGates remain', () => {
    const root = makeOffice({ pendingGates: ['build', 'test'], cards: {} })
    const r = runVerify(root)
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.decision).toBe('block')
    expect(out.reason).toContain('pending')
  })

  it('blocks stop when an active card has no verified result', () => {
    const root = makeOffice({ pendingGates: [], cards: { 'T-01': { state: 'in_progress', result: null } } })
    const r = runVerify(root)
    const out = JSON.parse(r.stdout)
    expect(out.decision).toBe('block')
    expect(out.reason).toContain('T-01')
  })

  it('allows stop when the office is verified (all cards done)', () => {
    const root = makeOffice({ pendingGates: [], cards: { 'T-01': { state: 'done', result: 'ok' } } })
    const r = runVerify(root)
    expect(JSON.parse(r.stdout)).toEqual({})
  })

  it('fails OPEN on a corrupt state file (never bricks stop)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'agy-corrupt-'))
    tmpDirs.push(dir)
    mkdirSync(path.join(dir, '.oficina'), { recursive: true })
    writeFileSync(path.join(dir, '.oficina', 'state.json'), '{ not valid json')
    const r = runVerify(dir)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({})
  })
})