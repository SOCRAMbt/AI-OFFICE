import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..')
const cliEntry = path.join(packageRoot, 'dist', 'index.js')
const hookEntry = path.resolve(packageRoot, '..', 'ai-office-host-claudecode', 'hooks', 'office.mjs')
const canary = 'SYNTHETIC_PRIVATE_CANARY'
let dir: string
let env: NodeJS.ProcessEnv

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aio-receipt-'))
  env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    CLAUDE_PLUGIN_DATA: path.join(dir, 'plugin-data'),
    AI_OFFICE_CLAUDE_VERSION: '2.1.295',
  }
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

function hook(event: string, sessionId: string, extra: object = {}) {
  return spawnSync(process.execPath, [hookEntry], {
    cwd: dir, env, encoding: 'utf8', timeout: 15_000,
    input: JSON.stringify({ hook_event_name: event, session_id: sessionId, cwd: dir, ...extra }),
  })
}

function start(sessionId = 's1') {
  const result = hook('UserPromptSubmit', sessionId, { prompt: `/ai-office:run --gate "npm test -- ${canary}" ${canary}` })
  expect(result.status).toBe(0)
}

async function setupTest(exitCode: number) {
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node gate.cjs' } }))
  await fs.writeFile(path.join(dir, 'gate.cjs'), `console.log(${JSON.stringify(canary)}); process.exit(${exitCode})`)
}

function receipt() {
  const result = spawnSync(process.execPath, [cliEntry, 'receipt', '--dir', dir], {
    cwd: dir, env, encoding: 'utf8', timeout: 15_000,
  })
  expect(result.stdout).toContain('Claude Code test gate')
  expect(result.stdout + result.stderr).not.toContain(canary)
  expect(result.stdout + result.stderr).not.toContain(dir)
  return result
}

const artifacts = (id: string) => path.join(dir, '.oficina', 'artifacts', `cc-${id}`)
const receiptPath = (id: string) => path.join(artifacts(id), 'gate-receipt.json')

async function failReceiptRename() {
  // A deterministic file-specific rename failure on an otherwise writable filesystem.
  const inject = path.join(dir, 'fail-rename.cjs')
  await fs.writeFile(inject, `const fs = require('node:fs'); const rename = fs.renameSync; fs.renameSync = (from, to) => { if (String(to).endsWith('gate-receipt.json')) throw Object.assign(new Error('synthetic rename failure'), {code: 'EBUSY'}); return rename(from, to) }; require('node:module').syncBuiltinESMExports();`)
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --require "${inject.replaceAll('\\', '/')}"`.trim()
}

async function actualGate(exitCode: number) {
  await setupTest(exitCode)
  start()
  const result = hook('Stop', 's1')
  expect(result.status).toBe(exitCode === 0 ? 0 : 2)
  const log = await fs.readFile(path.join(artifacts('s1'), 'gate.log'), 'utf8')
  expect(log).toContain(`exit: ${exitCode}`)
  expect(log).toContain(canary)
}

describe('read-only Claude Code gate receipt', () => {
  it('reports a real passed gate without copying private command or output', async () => {
    await actualGate(0)
    const saved = await fs.readFile(receiptPath('s1'), 'utf8')
    expect(saved).not.toContain(canary)
    expect(saved).not.toContain(dir)
    expect(Object.keys(JSON.parse(saved)).sort()).toEqual(['exitCode', 'outcome', 'runId', 'startedAt', 'version'])
    const result = receipt()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('PASSED')
    expect(result.stdout).toContain('Gate exit: 0')
    expect(result.stdout).toContain('not whole-run verification')
    expect(await fs.readFile(receiptPath('s1'), 'utf8')).toBe(saved)
  }, 20_000)

  it('reports the real failed gate and nonzero exit', async () => {
    await actualGate(7)
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
    expect(result.stdout).toContain('Gate exit: 7')
  }, 20_000)

  it('does not borrow an earlier pass after a new run in the same session', async () => {
    await actualGate(0)
    start()
    expect((await fs.readFile(path.join(artifacts('s1'), 'gate.log'), 'utf8')).startsWith('PASS')).toBe(true)
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
    expect(result.stdout).toContain('Gate exit: not recorded')
  }, 20_000)

  it('uses the latest recorded run start across sessions, even if an older run finishes later', async () => {
    await setupTest(0)
    start('older')
    start('newer')
    expect(hook('Stop', 'older').status).toBe(0)
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
    expect(result.stdout).toContain('Gate exit: not recorded')
  }, 20_000)

  it('does not let a stale in-flight gate overwrite the new run in the same session', async () => {
    await setupTest(0)
    await fs.writeFile(path.join(dir, 'gate.cjs'), `const fs = require('node:fs'); fs.writeFileSync('gate-started', ''); const timer = setInterval(() => { if (fs.existsSync('gate-release')) { clearInterval(timer); process.exit(0) } }, 10); setTimeout(() => process.exit(1), 12000).unref()`)
    start()
    const child = spawn(process.execPath, [hookEntry], { cwd: dir, env, stdio: ['pipe', 'ignore', 'ignore'] })
    const finished = new Promise<number | null>(resolve => child.once('close', resolve))
    child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: dir }))
    try {
      await expect.poll(async () => fs.stat(path.join(dir, 'gate-started')).then(() => true, () => false), { timeout: 8000 }).toBe(true)
      start()
    } finally {
      await fs.writeFile(path.join(dir, 'gate-release'), '')
      await finished
    }
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
    expect(result.stdout).toContain('Gate exit: not recorded')
  }, 25_000)

  it('does not verify a run for which no gate command was found', async () => {
    const init = hook('UserPromptSubmit', 's1', { prompt: `/ai-office:run ${canary}` })
    expect(init.status).toBe(0)
    expect(hook('Stop', 's1').status).toBe(2)
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
    expect(result.stdout).toContain('Gate exit: not recorded')
  }, 20_000)

  it('keeps limits and failed gate accounting active when the receipt path is obstructed', async () => {
    await setupTest(7)
    await fs.mkdir(receiptPath('s1'), { recursive: true })
    const init = hook('UserPromptSubmit', 's1', {
      prompt: '/ai-office:run --max-agents 1 --gate "npm test" synthetic',
    })
    expect(init.status).toBe(0)
    expect(init.stdout).toContain('AI-OFFICE run active')
    expect(hook('PreToolUse', 's1', { tool_name: 'Agent', tool_use_id: 'first' }).status).toBe(0)
    const second = hook('PreToolUse', 's1', { tool_name: 'Agent', tool_use_id: 'second' })
    expect(second.stdout).toContain('AI-OFFICE strict limit')
    expect(receipt().status).toBe(1)
    for (let failures = 1; failures <= 3; failures++) {
      const result = hook('Stop', 's1')
      expect(result.status).toBe(failures < 3 ? 2 : 0)
      const state = JSON.parse(await fs.readFile(path.join(dir, 'plugin-data', 's1.json'), 'utf8'))
      expect(state.failures).toBe(failures)
      expect(state.active).toBe(failures < 3)
    }
    expect(receipt().status).toBe(1)
    expect((await fs.stat(receiptPath('s1'))).isDirectory()).toBe(true)
  }, 25_000)

  it('persists state even if the legacy gate log directory cannot be created', async () => {
    await setupTest(7)
    const office = path.join(dir, '.oficina')
    await fs.mkdir(office)
    await fs.writeFile(path.join(office, 'artifacts'), canary)
    start()
    expect(hook('Stop', 's1').status).toBe(2)
    const state = JSON.parse(await fs.readFile(path.join(dir, 'plugin-data', 's1.json'), 'utf8'))
    expect(state.failures).toBe(1)
    expect(state.active).toBe(true)
    expect(receipt().status).toBe(1)
  }, 20_000)

  it('invalidates an old pass after an atomic receipt rename fails, without borrowing another pass', async () => {
    await actualGate(0)
    start('older')
    expect(hook('Stop', 'older').status).toBe(0)
    // The actual hook still runs with a real stale receipt and real on-disk state.
    await failReceiptRename()
    start()
    const result = receipt()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('NOT VERIFIED')
  }, 25_000)

  it('leaves invalid evidence for a newly started session when rename fails', async () => {
    await actualGate(0)
    await failReceiptRename()
    start('newer')
    expect(await fs.readFile(receiptPath('newer'), 'utf8')).toBe('')
    expect(receipt().status).toBe(1)
  }, 20_000)

  it('does not mutate a linked file when receipt invalidation fails', async () => {
    const target = path.join(dir, 'private-data')
    await fs.writeFile(target, canary)
    await fs.mkdir(artifacts('s1'), { recursive: true })
    await fs.link(target, receiptPath('s1'))
    await failReceiptRename()
    start()
    expect(await fs.readFile(target, 'utf8')).toBe(canary)
    expect(await fs.readFile(receiptPath('s1'), 'utf8')).toBe(canary)
    expect(receipt().status).toBe(1)
  }, 20_000)

  it('rejects tied run start times and contradictory status or exit evidence', async () => {
    await actualGate(0)
    const saved = JSON.parse(await fs.readFile(receiptPath('s1'), 'utf8'))
    await fs.mkdir(artifacts('s2'), { recursive: true })
    await fs.writeFile(receiptPath('s2'), JSON.stringify({ ...saved, runId: randomUUID() }))
    expect(receipt().status).toBe(1)
    await fs.writeFile(receiptPath('s2'), JSON.stringify({ ...saved, runId: randomUUID(), startedAt: saved.startedAt + 1, exitCode: 7 }))
    expect(receipt().status).toBe(1)
  }, 20_000)

  it('fails closed for legacy, missing or malformed evidence without writing anything', async () => {
    const absent = receipt()
    expect(absent.status).toBe(1)
    await expect(fs.access(path.join(dir, '.oficina'))).rejects.toThrow()
    await fs.mkdir(artifacts('legacy'), { recursive: true })
    await fs.writeFile(path.join(artifacts('legacy'), 'gate.log'), `PASS\ncommand: ${canary}\nexit: 0\n`)
    expect(receipt().status).toBe(1)
    await fs.writeFile(receiptPath('legacy'), JSON.stringify({ outcome: 'passed', exitCode: 0, raw: canary }))
    expect(receipt().status).toBe(1)
    expect(await fs.readFile(receiptPath('legacy'), 'utf8')).toContain(canary)
  }, 20_000)
})
