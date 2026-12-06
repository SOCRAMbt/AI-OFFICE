import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testDir, '..')

describe('Claude Code native plugin structure', () => {
  const manifestPath = path.join(root, '.claude-plugin', 'plugin.json')

  it('has a manifest at the valid .claude-plugin/plugin.json path', () => {
    expect(existsSync(manifestPath)).toBe(true)
  })

  it('manifest is valid JSON with a kebab-case name', () => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(typeof manifest.version).toBe('string')
  })

  it('bundles a skill whose frontmatter name matches its directory', () => {
    const skillsDir = path.join(root, 'skills')
    expect(existsSync(skillsDir)).toBe(true)
    const skillName = readdirSync(skillsDir)[0]
    const skillMd = path.join(skillsDir, skillName, 'SKILL.md')
    expect(existsSync(skillMd)).toBe(true)
    const body = readFileSync(skillMd, 'utf-8')
    expect(body).toMatch(new RegExp(`name:\\s*${skillName}`))
  })

  it('bundles agents, commands and hooks', () => {
    expect(readdirSync(path.join(root, 'agents')).some((f) => f.endsWith('.md'))).toBe(true)
    expect(readdirSync(path.join(root, 'commands')).some((f) => f.endsWith('.md'))).toBe(true)
    const hooks = JSON.parse(readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf-8'))
    expect(hooks.hooks).toBeDefined()
  })

  it('ships helper scripts referenced by hooks', () => {
    const hooksDir = path.join(root, 'hooks')
    const files = readdirSync(hooksDir)
    expect(files.some((f) => f.endsWith('.mjs') || f.endsWith('.js'))).toBe(true)
    expect(statSync(hooksDir).isDirectory()).toBe(true)
  })
})