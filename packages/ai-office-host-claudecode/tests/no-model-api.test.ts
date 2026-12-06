import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Guard: AI-OFFICE orchestrates hosts, never model APIs. This test fails if a
// direct model SDK, endpoint, or API key ever reappears in this package.
// Forbidden tokens are assembled from fragments so this file never contains them.
const testDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testDir, '..')
const selfPath = path.join(testDir, 'no-model-api.test.ts')

const FORBIDDEN: string[] = [
  '@anthropic-ai' + '/sdk',
  '@google/generative' + '-ai',
  'api.' + 'x.ai',
  'ANTHROPIC' + '_API_KEY',
  'GEMINI' + '_API_KEY',
  'GOOGLE' + '_API_KEY',
  'GROK' + '_API_KEY',
  'XAI' + '_API_KEY',
  'from ' + "'openai'",
  'from ' + '"openai"',
  'require(' + "'openai')",
  'require(' + '"openai")',
  '"openai":',
]

const SKIP_DIRS = new Set(['node_modules', 'dist', '.turbo', 'coverage', '.git'])
const TEXT_EXT = new Set(['.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.mdc', '.yaml', '.yml'])

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (SKIP_DIRS.has(entry)) continue
    if (full === selfPath) continue
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (TEXT_EXT.has(path.extname(entry))) out.push(full)
  }
}

describe('no direct model API / SDK / keys (regression guard)', () => {
  it('contains no forbidden SDK, endpoint, or API key references', () => {
    const files: string[] = []
    walk(root, files)
    expect(files.length).toBeGreaterThan(0)

    const offenders: string[] = []
    for (const file of files) {
      const content = readFileSync(file, 'utf-8')
      for (const token of FORBIDDEN) {
        if (content.includes(token)) {
          offenders.push(`${path.relative(root, file)} -> ${token}`)
        }
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })

  it('package.json declares no model SDK dependency', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8'))
    const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.peerDependencies || {}) }
    const depNames = Object.keys(allDeps)
    expect(depNames).not.toContain('@anthropic-ai/sdk')
    expect(depNames).not.toContain('@google/generative-ai')
    expect(depNames).not.toContain('openai')
  })
})