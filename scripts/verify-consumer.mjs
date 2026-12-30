#!/usr/bin/env node
/**
 * verify-consumer.mjs — Prueba de consumidor real para los 9 workspaces públicos.
 *
 * Qué hace, en orden y sin red asumiendo que `npm ci` + `npm run build` ya corrieron:
 *   1. Empaqueta los 9 workspaces con `npm pack -w <pkg>` a un dir temporal.
 *   2. Crea un dir de consumidor VACÍO y hace `npm install` de TODOS los tarballs
 *      juntos (valida que las deps internas resuelvan entre sí y que no haya
 *      fugas de `workspace:*` ni versiones desalineadas).
 *   3. Corre el bin instalado: `ai-office --version`.
 *   4. Corre `ai-office install --platform antigravity --target <consumerDir>`.
 *   5. Verifica que los programas del plugin (hooks/desk.mjs, mcp/server.mjs), plugin.json y los
 *      componentes (skills/rules/agents/hooks.json) existan en el destino.
 *
 * Uso:
 *   node scripts/verify-consumer.mjs            # todo el flujo
 *   node scripts/verify-consumer.mjs --keep      # no borra el dir temporal
 *   node scripts/verify-consumer.mjs --pack-only # solo empaqueta y valida tarballs
 *
 * Exit 0 = consumidor verificado. Exit != 0 = fallo (con detalle en stderr).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// Enumeración EXHAUSTIVA de los workspaces públicos (la raíz es private).
const PUBLIC_PACKAGES = [
  'ai-office-cli',
  'ai-office-core',
  'ai-office-host-antigravity',
  'ai-office-host-claudecode',
  'ai-office-host-codex',
  'ai-office-host-opencode',
]

const PLATFORM = 'antigravity'
const PLUGIN_ITEMS = ['plugin.json', 'skills', 'rules', 'agents', 'hooks.json', 'mcp_config.json']
// Scripts que DEBEN existir tras el install de consumidor (lo que engancha el host).
const REQUIRED_PLUGIN_SCRIPTS = ['hooks/desk.mjs', 'mcp/server.mjs']

const args = new Set(process.argv.slice(2))
const KEEP = args.has('--keep')
const PACK_ONLY = args.has('--pack-only')

let failures = 0
function ok(msg) { console.log(`  ✅ ${msg}`) }
function fail(msg) { failures++; console.error(`  ❌ ${msg}`) }
function step(msg) { console.log(`\n▶ ${msg}`) }

/** Corre un comando y devuelve {status, stdout, stderr}; nunca lanza.
 *  En Windows, `npm` necesita shell (es npm.cmd); `node`/`tar` son .exe y
 *  deben correr SIN shell para que las rutas con espacios (p.ej. el path de
 *  node.exe) no se partan. opts.shell permite elegir por llamada. */
function run(cmd, cmdArgs, opts = {}) {
  const useShell = opts.shell ?? (process.platform === 'win32')
  const res = spawnSync(cmd, cmdArgs, {
    cwd: opts.cwd ?? ROOT,
    encoding: 'utf8',
    shell: useShell,
    env: { ...process.env, ...(opts.env ?? {}) },
  })
  return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

function cleanup(dir) {
  if (KEEP || !dir) return
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-verify-consumer-'))
  console.log(`Directorio temporal: ${tmp}${KEEP ? ' (se conserva)' : ''}`)

  try {
    // ── 1. Empaquetar los 9 workspaces ──────────────────────────────────────
    step(`Empaquetando ${PUBLIC_PACKAGES.length} workspaces públicos`)
    const tarballs = []
    for (const pkg of PUBLIC_PACKAGES) {
      const res = run('npm', ['pack', '-w', pkg, '--pack-destination', tmp, '--json'])
      if (res.status !== 0) {
        fail(`npm pack ${pkg} falló (exit ${res.status})\n${res.stderr}`)
        continue
      }
      let parsed
      try { parsed = JSON.parse(res.stdout) } catch {
        fail(`npm pack ${pkg} no devolvió JSON válido`)
        continue
      }
      const filename = parsed?.[0]?.filename
      if (!filename) { fail(`npm pack ${pkg} no reportó filename`); continue }
      const tarPath = path.join(tmp, filename)
      if (!fs.existsSync(tarPath)) { fail(`tarball ausente: ${tarPath}`); continue }
      tarballs.push(tarPath)
      ok(`${pkg} -> ${filename}`)
    }

    if (tarballs.length !== PUBLIC_PACKAGES.length) {
      fail(`se empaquetaron ${tarballs.length}/${PUBLIC_PACKAGES.length} workspaces`)
    }

    // Ningún tarball debe arrastrar `workspace:` en su manifest empaquetado.
    // `tar -xOf <tgz> package/package.json` imprime el package.json REAL del tarball.
    step('Verificando que ningún tarball arrastre workspace:*')
    for (const tarPath of tarballs) {
      // GNU tar interpreta la letra de unidad de Windows como un host remoto.
      const manifest = run('tar', ['-xOf', path.basename(tarPath), 'package/package.json'], {
        cwd: path.dirname(tarPath),
        shell: false,
      })
      if (manifest.status !== 0) {
        fail(`no se pudo leer package.json de ${path.basename(tarPath)}`)
        continue
      }
      if (/["']?workspace:\*/.test(manifest.stdout) || manifest.stdout.includes('workspace:')) {
        fail(`${path.basename(tarPath)} arrastra workspace:* en su package.json empaquetado`)
      }
    }
    ok('escaneo workspace:* completado')

    if (PACK_ONLY) {
      step('--pack-only: terminando tras empaquetado')
      return
    }

    // ── 2. Instalar los tarballs en un dir de consumidor VACÍO ───────────────
    step('Instalando tarballs en un consumidor vacío (Node ' + process.versions.node + ')')
    const consumer = path.join(tmp, 'consumer')
    fs.mkdirSync(consumer, { recursive: true })
    fs.writeFileSync(
      path.join(consumer, 'package.json'),
      JSON.stringify({ name: 'ai-office-consumer-verify', version: '0.0.0', private: true }, null, 2),
    )

    const install = run('npm', ['install', '--no-audit', '--no-fund', ...tarballs], { cwd: consumer })
    if (install.status !== 0) {
      fail(`npm install de tarballs falló (exit ${install.status})\n${install.stderr}`)
      // Sin install no podemos seguir con --version / install de plugin.
      return
    }
    ok(`consumidor instalado (${tarballs.length} tarballs)`)

    // ── 3. Resolver el bin instalado y correr --version ─────────────────────
    step('Corriendo ai-office --version desde el bin instalado')
    const cliPkgPath = path.join(consumer, 'node_modules', 'ai-office-cli', 'package.json')
    if (!fs.existsSync(cliPkgPath)) {
      fail('ai-office-cli no quedó instalado en node_modules')
      return
    }
    const cliPkg = JSON.parse(fs.readFileSync(cliPkgPath, 'utf8'))
    const binRel = typeof cliPkg.bin === 'string' ? cliPkg.bin : cliPkg.bin?.['ai-office']
    if (!binRel) { fail('ai-office-cli no declara bin "ai-office"'); return }
    const binAbs = path.join(consumer, 'node_modules', 'ai-office-cli', binRel)
    if (!fs.existsSync(binAbs)) { fail(`bin ausente en el tarball: ${binRel}`); return }
    ok(`bin presente: ${binRel}`)

    const version = run(process.execPath, [binAbs, '--version'], { cwd: consumer, shell: false })
    if (version.status !== 0) {
      fail(`ai-office --version salió ${version.status}\n${version.stderr}`)
    } else if (!version.stdout.trim()) {
      fail('ai-office --version no imprimió versión')
    } else {
      ok(`ai-office --version -> ${version.stdout.trim()} (esperado ${cliPkg.version})`)
      if (!version.stdout.includes(cliPkg.version)) {
        fail(`versión impresa no coincide con package.json (${cliPkg.version})`)
      }
    }

    // ── 4. ai-office install --platform antigravity ─────────────────────────
    step(`Corriendo ai-office install --platform ${PLATFORM}`)
    const installRes = run(process.execPath, [binAbs, 'install', '--platform', PLATFORM, '--target', consumer, '--json'], { cwd: consumer, shell: false })
    if (installRes.status !== 0) {
      fail(`ai-office install ${PLATFORM} salió ${installRes.status}\n${installRes.stderr || installRes.stdout}`)
    } else {
      ok(`ai-office install ${PLATFORM} exit 0`)
    }

    // ── 5. Verificar artefactos del plugin en el destino ────────────────────
    step('Verificando artefactos del plugin instalado')
    const dest = path.join(consumer, '.agents', 'plugins', 'ai-office')
    if (!fs.existsSync(dest)) {
      fail(`destino del plugin ausente: ${dest}`)
      return
    }
    for (const item of PLUGIN_ITEMS) {
      const p = path.join(dest, item)
      if (fs.existsSync(p)) ok(`plugin/${item}`)
      else fail(`falta plugin/${item}`)
    }
    for (const rel of REQUIRED_PLUGIN_SCRIPTS) {
      const p = path.join(dest, ...rel.split('/'))
      if (fs.existsSync(p)) ok(`plugin/${rel}`)
      else fail(`falta plugin/${rel} (script del plugin no viajó en el tarball)`)
    }
  } finally {
    if (!KEEP) cleanup(tmp)
  }
}

main()
  .then(() => {
    console.log(`\n═══ verify-consumer: ${failures === 0 ? 'OK' : failures + ' FALLO(S)'} ═══`)
    process.exit(failures === 0 ? 0 : 1)
  })
  .catch((err) => {
    console.error('verify-consumer: error inesperado:', err)
    process.exit(1)
  })