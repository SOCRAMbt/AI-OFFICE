#!/usr/bin/env node
/**
 * verify-release.mjs — Verificación post-publicación en npm.
 *
 * Comprueba que los 9 workspaces públicos estén publicados en la versión
 * esperada (la del paquete workspace, o `--version <v>` para forzar) y que
 * `dist-tags.latest` apunte a ella. No publica: solo lee el registry.
 *
 * Uso:
 *   node scripts/verify-release.mjs               # versión = package.json workspace
 *   node scripts/verify-release.mjs --version 5.0.5
 *   node scripts/verify-release.mjs --retries 5   # reintenta por propagación
 *
 * Exit 0 = los 9 paquetes verificados. Exit 1 = alguno falta o difiere.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const forcedVersion = flag('--version', null)
const retries = Number(flag('--retries', '5'))
const retryDelayMs = Number(flag('--retry-delay', '3000'))

const packagesDir = path.join(root, 'packages')
const workspaces = readdirSync(packagesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(packagesDir, d.name, 'package.json'))
  .filter((p) => {
    try {
      const pkg = JSON.parse(readFileSync(p, 'utf-8'))
      return pkg.name && pkg.private !== true
    } catch {
      return false
    }
  })

if (workspaces.length === 0) {
  console.error('verify-release: no public workspaces found under packages/')
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function npmView(name, field) {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  // Windows: npm is npm.cmd — execFile without a shell gives ENOENT.
  const isWindows = process.platform === 'win32'
  const { stdout } = await run(isWindows ? 'npm.cmd' : 'npm', ['view', name, field, '--json'], {
    timeout: 30_000,
    shell: isWindows,
  })
  return JSON.parse(stdout.trim())
}

let failed = 0
for (const pkgPath of workspaces) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
  const expected = forcedVersion || pkg.version
  let ok = false
  let lastError = ''

  for (let attempt = 1; attempt <= retries && !ok; attempt++) {
    try {
      const version = await npmView(pkg.name, 'version')
      const latest = await npmView(pkg.name, 'dist-tags.latest')
      if (version === expected && latest === expected) {
        ok = true
      } else {
        lastError = `version=${version} latest=${latest} expected=${expected}`
      }
    } catch (err) {
      lastError = String(err.message || err)
    }
    if (!ok && attempt < retries) await sleep(retryDelayMs)
  }

  if (ok) {
    console.log(`ok  ${pkg.name}@${expected}`)
  } else {
    failed += 1
    console.error(`FAIL ${pkg.name}: ${lastError}`)
  }
}

if (failed > 0) {
  console.error(`verify-release: ${failed}/${workspaces.length} package(s) not verified`)
  process.exit(1)
}
console.log(`verify-release: ${workspaces.length}/${workspaces.length} packages verified`)
