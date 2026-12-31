import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Structural validation mirroring the official Antigravity plugin schema:
// https://antigravity.google/docs/build-plugins/#manifest-file-pluginjson
describe('Antigravity native plugin structure', () => {
  const manifestPath = path.join(root, 'plugin.json')

  it('has a plugin.json manifest at the plugin root', () => {
    expect(existsSync(manifestPath)).toBe(true)
  })

  it('manifest declares the official $schema and a kebab-case name', () => {
    const m = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    expect(m.$schema).toBe('https://antigravity.google/schemas/v1/plugin.json')
    expect(m.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(typeof m.displayName).toBe('string')
    expect(typeof m.version).toBe('string')
  })

  it('suggestedPrompts has at most 3 entries', () => {
    const m = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    expect(Array.isArray(m.suggestedPrompts)).toBe(true)
    expect(m.suggestedPrompts.length).toBeLessThanOrEqual(3)
  })

  it('bundles a skill whose frontmatter name matches its directory', () => {
    const skillsDir = path.join(root, 'skills')
    const skillName = readdirSync(skillsDir)[0]
    const body = readFileSync(path.join(skillsDir, skillName, 'SKILL.md'), 'utf-8')
    expect(body).toMatch(new RegExp(`name:\\s*${skillName}`))
    expect(body).toMatch(/description:/)
  })

  it('bundles an always-on rule at rules/AGENTS.md', () => {
    expect(existsSync(path.join(root, 'rules', 'AGENTS.md'))).toBe(true)
  })

  it('bundles a subagent with name + description frontmatter', () => {
    const agentsDir = path.join(root, 'agents')
    const agentFile = readdirSync(agentsDir).find((f) => f.endsWith('.md'))!
    const body = readFileSync(path.join(agentsDir, agentFile), 'utf-8')
    expect(body).toMatch(/name:/)
    expect(body).toMatch(/description:/)
  })

  it('bundles lifecycle hooks referencing existing scripts', () => {
    const hooks = JSON.parse(readFileSync(path.join(root, 'hooks.json'), 'utf-8'))
    const group = Object.values(hooks)[0] as any
    expect(group.enabled).toBe(true)
    // Tool events group their hooks under a matcher; the others are flat.
    const refs: string[] = []
    for (const evt of ['PreToolUse', 'PostToolUse', 'PreInvocation', 'Stop']) {
      expect(group[evt], evt).toBeDefined()
      for (const h of group[evt]) for (const c of h.hooks ?? [h]) refs.push(c.command)
    }
    for (const cmd of refs) {
      const rel = cmd.split(' ')[1]
      expect(existsSync(path.join(root, rel))).toBe(true)
    }
  })

  it('declares the office MCP server under the key the hook seals', () => {
    const mcp = JSON.parse(readFileSync(path.join(root, 'mcp_config.json'), 'utf-8'))
    const plugin = JSON.parse(readFileSync(path.join(root, 'plugin.json'), 'utf-8'))
    expect(`${plugin.name}_${Object.keys(mcp.mcpServers)[0]}`).toBe('ai-office_office')
    expect(existsSync(mcp.mcpServers.office.args[0].replace('${PLUGIN_ROOT}', root))).toBe(true)
  })

  it('does NOT use the Gemini CLI or ~/.gemini/commands', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8'))
    expect(pkg.name).toBe('ai-office-host-antigravity')
    // No dependency on any Gemini CLI package.
    const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })
    expect(deps.some((d) => d.includes('gemini'))).toBe(false)
  })
})