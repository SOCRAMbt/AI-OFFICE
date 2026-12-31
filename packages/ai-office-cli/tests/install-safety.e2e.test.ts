/**
 * Invariant: `install` never destroys user configuration.
 * Every run gets a throwaway HOME, USERPROFILE and CODEX_HOME.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { replaceFile } from '../src/safe-write.js'

const run = promisify(execFile)
const packageRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..')
const cliEntry = path.join(packageRoot, 'dist', 'index.js')

let home: string
let project: string

beforeAll(async () => {
  await fs.access(cliEntry).catch(() =>
    run('npx', ['tsc', '-p', 'tsconfig.build.json'], { cwd: packageRoot, shell: true, timeout: 300_000 }),
  )
}, 300_000)

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'aio-safe-home-'))
  project = await fs.mkdtemp(path.join(os.tmpdir(), 'aio-safe-proj-'))
})

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true })
  await fs.rm(project, { recursive: true, force: true })
})

async function install(platform: string, target = project) {
  const args = [cliEntry, 'install', '--platform', platform, '--target', target, '--json']
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex') }
  try {
    const { stdout, stderr } = await run(process.execPath, args, { cwd: packageRoot, env })
    return { code: 0, stderr, result: JSON.parse(stdout) as { backups?: string[] } }
  } catch (err) {
    const e = err as { stderr?: string; code?: number }
    return { code: e.code ?? 1, stderr: e.stderr ?? '', result: {} as { backups?: string[] } }
  }
}

const read = (file: string) => fs.readFile(file, 'utf-8')
const readJson = async (file: string) => JSON.parse(await read(file))
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

async function write(file: string, content: unknown): Promise<string> {
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
  return text
}

/** Every file under `dir` with its content, to prove nothing changed. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    out[path.relative(dir, file)] = await read(file)
  }
  return out
}

const agy = () => path.join(project, '.agents', 'plugins', 'ai-office')
const cdx = () => path.join(project, '.codex', 'plugins', 'ai-office')
const marketplace = () => path.join(project, '.agents', 'plugins', 'marketplace.json')

describe('antigravity', () => {
  it('keeps the files the user added to hooks, mcp and scripts', async () => {
    const mine = ['hooks/mine.mjs', 'mcp/my-server.mjs', 'mcp/traits/mine.md', 'scripts/deploy.sh']
    for (const file of mine) await write(path.join(agy(), file), `user ${file}`)
    expect((await install('antigravity')).code).toBe(0)
    for (const file of mine) expect(await read(path.join(agy(), file))).toBe(`user ${file}`)
  })

  it('moves a script of an older version, not listed anywhere, to a backup', async () => {
    const old = path.join(agy(), 'scripts', 'verify.mjs')
    await write(old, '// shipped by 5.3')
    const { code, result } = await install('antigravity')
    expect(code).toBe(0)
    await expect(fs.access(old)).rejects.toThrow()
    expect(await read(`${old}.bak`)).toBe('// shipped by 5.3')
    expect(result.backups).toContain(`${old}.bak`)
  })

  it('deletes an unmodified file it owns that is no longer shipped, and backs up a modified one', async () => {
    expect((await install('antigravity')).code).toBe(0)
    const manifest = path.join(agy(), '.ai-office-files.json')
    const owned = await readJson(manifest)
    await write(path.join(agy(), 'hooks', 'gone.mjs'), 'ours')
    await write(path.join(agy(), 'hooks', 'edited.mjs'), 'changed by the user')
    await write(manifest, { ...owned, 'hooks/gone.mjs': sha('ours'), 'hooks/edited.mjs': sha('ours') })
    expect((await install('antigravity')).code).toBe(0)
    const left = await fs.readdir(path.join(agy(), 'hooks'))
    expect(left.sort()).toEqual(['desk.mjs', 'edited.mjs.bak'])
  })

  it('upgrades an unmodified file without a backup and backs up a modified one', async () => {
    expect((await install('antigravity')).code).toBe(0)
    const manifest = path.join(agy(), '.ai-office-files.json')
    const hook = path.join(agy(), 'hooks', 'desk.mjs')
    const agent = path.join(agy(), 'agents', 'reviewer.md')
    await write(hook, 'the previous release')
    await write(manifest, { ...(await readJson(manifest)), 'hooks/desk.mjs': sha('the previous release') })
    await write(agent, 'my reviewer')
    expect((await install('antigravity')).code).toBe(0)
    await expect(fs.access(`${hook}.bak`)).rejects.toThrow()
    expect(await read(`${agent}.bak`)).toBe('my reviewer')
  })

  it('keeps the user MCP servers, env, other hooks and the disabled flag', async () => {
    const mcp = path.join(agy(), 'mcp_config.json')
    const hooks = path.join(agy(), 'hooks.json')
    const mcpBefore = await write(mcp, {
      mcpServers: { mine: { command: 'x' }, office: { command: 'node', env: { A: '1' } } },
    })
    const hooksBefore = await write(hooks, { mine: { enabled: true }, 'ai-office': { enabled: false } })
    expect((await install('antigravity')).code).toBe(0)
    const servers = (await readJson(mcp)).mcpServers
    expect(servers.mine).toEqual({ command: 'x' })
    expect(servers.office.env).toEqual({ A: '1' })
    expect(servers.office.args).toEqual([path.join(agy(), 'mcp', 'server.mjs')])
    const written = await readJson(hooks)
    expect(written.mine).toEqual({ enabled: true })
    expect(written['ai-office'].enabled).toBe(false)
    expect(written['ai-office'].PreToolUse).toBeDefined()
    expect(await read(`${mcp}.bak`)).toBe(mcpBefore)
    expect(await read(`${hooks}.bak`)).toBe(hooksBefore)
  })

  it.each(['mcp_config.json', 'hooks.json', '.ai-office-files.json'])(
    'aborts on a malformed %s and changes nothing',
    async (name) => {
      await write(path.join(agy(), name), '{ nope')
      await write(path.join(agy(), 'scripts', 'verify.mjs'), '// old')
      const before = await snapshot(project)
      const { code, stderr } = await install('antigravity')
      expect(code).toBe(1)
      expect(stderr).toContain(path.join(agy(), name))
      expect(stderr).toContain('Nothing was changed')
      expect(await snapshot(project)).toEqual(before)
    },
  )

  it('never follows its own file list outside the code folders', async () => {
    const outside = path.join(project, 'outside.txt')
    const inPlugin = path.join(agy(), 'notes.txt')
    await write(outside, 'mine')
    await write(inPlugin, 'mine')
    await write(path.join(agy(), '.ai-office-files.json'), {
      'hooks/../../../../outside.txt': sha('mine'),
      'notes.txt': sha('mine'),
    })
    expect((await install('antigravity')).code).toBe(0)
    expect(await read(outside)).toBe('mine')
    expect(await read(inPlugin)).toBe('mine')
  })

  it('keeps hook groups the user added and drops the ones older versions shipped', async () => {
    const hooks = path.join(agy(), 'hooks.json')
    const mine = { type: 'command', command: 'node my-stop.mjs' }
    await write(hooks, { 'ai-office': { Stop: [{ type: 'command', command: 'node ./scripts/verify.mjs' }, mine] } })
    expect((await install('antigravity')).code).toBe(0)
    const stop = (await readJson(hooks))['ai-office'].Stop
    expect(stop).toContainEqual(mine)
    expect(JSON.stringify(stop)).not.toContain('verify.mjs')
    expect(stop).toHaveLength(2)
  })

  it('installing again changes nothing', async () => {
    expect((await install('antigravity')).code).toBe(0)
    const before = await snapshot(project)
    const again = await install('antigravity')
    expect(again.code).toBe(0)
    expect(again.result.backups).toEqual([])
    expect(await snapshot(project)).toEqual(before)
  })
})

describe('codex', () => {
  it('backs up the marketplace and never clobbers an earlier backup', async () => {
    const first = await write(marketplace(), { name: 'mine', plugins: [{ name: 'other' }] })
    expect((await install('codex')).code).toBe(0)
    expect(await read(`${marketplace()}.bak`)).toBe(first)

    const second = await write(marketplace(), { name: 'mine', plugins: [{ name: 'later' }] })
    expect((await install('codex')).code).toBe(0)
    expect(await read(`${marketplace()}.bak`)).toBe(first)
    expect(await read(`${marketplace()}.bak.1`)).toBe(second)
  })

  it('keeps extra keys of its own marketplace entry and user MCP servers', async () => {
    await write(marketplace(), { name: 'mine', plugins: [{ name: 'ai-office', note: 'keep' }] })
    await write(path.join(cdx(), '.mcp.json'), { mcpServers: { mine: { command: 'x' } } })
    await write(path.join(cdx(), 'hooks', 'mine.mjs'), 'user')
    expect((await install('codex')).code).toBe(0)
    expect((await readJson(marketplace())).plugins[0].note).toBe('keep')
    const servers = (await readJson(path.join(cdx(), '.mcp.json'))).mcpServers
    expect(servers.mine).toEqual({ command: 'x' })
    expect(servers['ai-office']).toBeDefined()
    expect(await read(path.join(cdx(), 'hooks', 'mine.mjs'))).toBe('user')
  })

  it('backs up a plugin file the user changed', async () => {
    const hooks = path.join(cdx(), 'hooks', 'hooks.json')
    const mine = await write(hooks, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } })
    expect((await install('codex')).code).toBe(0)
    expect(await read(`${hooks}.bak`)).toBe(mine)
  })

  it.each([
    path.join('.codex', 'plugins', 'ai-office', '.mcp.json'),
    path.join('.codex', 'plugins', 'ai-office', 'hooks', 'hooks.json'),
    path.join('.codex', 'agents', '.ai-office-agents.json'),
  ])('aborts on a malformed %s and changes nothing', async (name) => {
    await write(path.join(project, name), '{ nope')
    const before = await snapshot(project)
    const { code, stderr } = await install('codex')
    expect(code).toBe(1)
    expect(stderr).toContain(path.join(project, name))
    expect(stderr).toContain('Nothing was changed')
    expect(await snapshot(project)).toEqual(before)
  })

  it('installing again changes nothing', async () => {
    expect((await install('codex')).code).toBe(0)
    const before = await snapshot(project)
    expect((await install('codex')).code).toBe(0)
    expect(await snapshot(project)).toEqual(before)
  })
})

describe('claude-code', () => {
  const file = () =>
    path.join(project, '.claude', 'plugins', 'ai-office-marketplace', '.claude-plugin', 'marketplace.json')

  it('keeps the other plugins of its marketplace and backs it up', async () => {
    const before = await write(file(), { name: 'ai-office', plugins: [{ name: 'other', source: './o' }] })
    expect((await install('claude-code')).code).toBe(0)
    expect((await readJson(file())).plugins.map((p: { name: string }) => p.name)).toEqual(['other', 'ai-office'])
    expect(await read(`${file()}.bak`)).toBe(before)
  })

  it('aborts on a malformed marketplace and changes nothing', async () => {
    await write(file(), '{ nope')
    const before = await snapshot(project)
    const { code, stderr } = await install('claude-code')
    expect(code).toBe(1)
    expect(stderr).toContain(file())
    expect(await snapshot(project)).toEqual(before)
  })
})

describe('opencode', () => {
  const manifest = () => path.join(project, '.opencode', 'package.json')

  it('keeps the first backup across upgrades', async () => {
    const original = await write(manifest(), { name: 'first' })
    expect((await install('opencode')).code).toBe(0)
    const later = await write(manifest(), { name: 'second' })
    expect((await install('opencode')).code).toBe(0)
    expect(await read(`${manifest()}.bak`)).toBe(original)
    expect(await read(`${manifest()}.bak.1`)).toBe(later)
  })

  it('refuses dependencies that are not an object', async () => {
    const before = await write(manifest(), { dependencies: 'oops' })
    const { code, stderr } = await install('opencode')
    expect(code).toBe(1)
    expect(stderr).toContain(manifest())
    expect(await read(manifest())).toBe(before)
  })
})

describe('review findings', () => {
  it("removes only the office's own hooks, not look-alikes of the user", async () => {
    const hooks = path.join(agy(), 'hooks.json')
    const users = [
      'node scripts/verify.mjs',
      'node ./tools/scripts/verify.mjs',
      'node ./scripts/verify.mjs --strict',
      'node ~/mine/hooks/session_start.mjs',
    ].map((command) => ({ type: 'command', command }))
    const old = { type: 'command', command: 'node ./scripts/verify.mjs' }
    await write(hooks, {
      'ai-office': { Stop: users, PreToolUse: [{ matcher: 'x', hooks: [old, users[0]] }] },
    })
    expect((await install('antigravity')).code).toBe(0)
    const written = (await readJson(hooks))['ai-office']
    for (const hook of users) expect(written.Stop).toContainEqual(hook)
    expect(written.PreToolUse).toContainEqual({ matcher: 'x', hooks: [users[0]] })
  })

  // A hard link keeps the old content only if the file is replaced, not rewritten in place.
  it('replaces files atomically', async () => {
    expect((await install('antigravity')).code).toBe(0)
    const targets = ['hooks.json', 'agents/reviewer.md', '.ai-office-files.json'].map((rel) => path.join(agy(), rel))
    await write(targets[0]!, { mine: { enabled: true } })
    await write(targets[1]!, 'my reviewer')
    await write(targets[2]!, {})
    const before = await Promise.all(targets.map(read))
    for (const file of targets) await fs.link(file, `${file}.link`)
    expect((await install('antigravity')).code).toBe(0)
    for (const [i, file] of targets.entries()) expect(await read(`${file}.link`), file).toBe(before[i])
    expect((await fs.readdir(agy())).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('replaces a single file atomically', async () => {
    const file = path.join(project, 'config.json')
    await write(file, 'old')
    await fs.link(file, `${file}.link`)
    await replaceFile(file, Buffer.from('new'), [])
    expect(await read(file)).toBe('new')
    expect(await read(`${file}.link`)).toBe('old')
  })
})
