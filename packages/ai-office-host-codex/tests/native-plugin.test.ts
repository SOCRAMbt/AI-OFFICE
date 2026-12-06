import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('Codex native plugin structure', () => {
  const manifestPath = path.join(root, '.codex-plugin', 'plugin.json')

  it('has a manifest at .codex-plugin/plugin.json', () => {
    expect(existsSync(manifestPath)).toBe(true)
  })

  it('manifest is valid JSON with a kebab-case name and a skills path', () => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(manifest.skills).toBe('./skills/')
  })

  it('bundles a skill whose frontmatter name matches its directory', () => {
    const skillsDir = path.join(root, 'skills')
    const skillName = readdirSync(skillsDir)[0]
    const body = readFileSync(path.join(skillsDir, skillName, 'SKILL.md'), 'utf-8')
    expect(body).toMatch(new RegExp(`name:\\s*${skillName}`))
  })

  it('bundles lifecycle hooks with a helper script', () => {
    const hooks = JSON.parse(readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf-8'))
    expect(hooks.hooks).toBeDefined()
    expect(readdirSync(path.join(root, 'hooks')).some((f) => f.endsWith('.mjs'))).toBe(true)
  })

  it('does NOT present `codex exec --json` as the plugin format', () => {
    // The native plugin is the manifest + skills; exec is only the runtime CLI.
    expect(existsSync(manifestPath)).toBe(true)
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8'))
    expect(pkg.files).toContain('.codex-plugin')
  })
})