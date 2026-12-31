/**
 * Guard de scope neutral de host (C10, C11, C15).
 *
 * Cada host traduce su evento a un `GuardCall`: antes de la tool llama a
 * `checkCall`, después a `afterCall`. `closeCard` usa `pendingViolations`.
 *
 * Previene lo que se puede leer en la llamada. Lo que un intérprete escriba
 * sin mostrarlo se **detecta** con el tripwire, no se previene.
 */
import { execFile } from "node:child_process"
import { rm } from "node:fs/promises"
import { statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { exists, isEngineWrite, isSettledEngineWrite, readJson, writeJsonAtomic } from "../fsx.js"
import type { Office } from "../office.js"
import { ProjectRootError } from "../projectRoot.js"
import {
  analyzeShellCommand,
  checkScope,
  matchesScope,
  resolveTarget,
  toPosix,
} from "../sandbox.js"
import { diffSnapshots, snapshotTree, type TripwireSnapshot } from "../tripwire.js"
import type { Card, OfficeState } from "../types.js"
import { runDirs, siblingStates } from "./runs.js"

export interface GuardCall {
  sessionId: string
  /** La sesión tiene sesión padre. */
  isChild: boolean
  callId: string
  /** Rutas que la tool declara escribir. */
  paths: string[]
  command?: string
  /** Directorio contra el que la tool resuelve rutas relativas. */
  cwd?: string
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string }

/** Campos que agrega la identidad de sesión y el cierre de card. */
type Seat = { agentId: string; cardId: string | null; kind?: "work" | "review" | "help" }
type GuardedCard = Card & { violations?: string[] }

const HOST_CONFIG = [
  ".opencode/**",
  ".claude/**",
  ".codex/**",
  ".agents/**",
  ".gemini/**",
  "opencode.json",
  "opencode.jsonc",
  ".mcp.json",
]
/** Estado del motor que un shell podría falsificar; el resto de `.oficina/` cambia solo. */
const engineTruth = (rel: string): string[] =>
  [`${rel}/state.json`, `${rel}/roster.json`, `${rel}/config.json`, `${rel}/evidence/**`]
/** Locks del motor (y los rotos que se están borrando): no son estado. */
const ENGINE_LOCK = /\.lock(\.stale\.[\d.]+)?(\/|$)/
/** Una corrida sin escrituras por este tiempo está muerta: sus cards no excusan fugas. */
const SIBLING_STALE_MS = 6 * 3_600_000

/** `.oficina` de cada corrida, relativa al proyecto: se vigilan todas, no solo la propia. */
async function officeRels(office: Office): Promise<string[]> {
  const [base, ...rest] = await runDirs(office)
  return [".oficina", ...rest.map((dir) => `.oficina/${toPosix(path.relative(base!, dir))}`)]
}
/** Artefactos que escribe el motor: ni el owner los edita. */
const ENGINE_ARTIFACTS = ["gates.md", "review.md"]
const CLOSED = new Set(["done", "escalated", "blocked_escalated"])
const UNRESOLVED = /^(\$|%[^%]+%|`)/

const deny = (reason: string): GuardVerdict => ({ ok: false, reason: `[OFICINA] ${reason}` })

const hasOpenRun = (state: OfficeState): boolean => Object.values(state.cards).some((c) => !CLOSED.has(c.state))

/** Abre la oficina sin crearla. `false` = este directorio no tiene corrida. */
async function opened(office: Office): Promise<boolean> {
  try {
    return await office.openExisting()
  } catch (err) {
    if (err instanceof ProjectRootError) return false
    throw err
  }
}

export async function checkCall(office: Office, call: GuardCall): Promise<GuardVerdict> {
  try {
    if (!(await opened(office))) return { ok: true }
    let state: OfficeState
    try {
      state = await office.loadState()
    } catch (err) {
      // Sin estado no se sabe quién tiene asiento: nadie escribe y no corre shell.
      if (call.paths.length === 0 && !call.command) return { ok: true }
      return deny(
        `no puedo leer state.json, así que no sé quién puede escribir. Restauralo desde la copia en cuarentena ` +
          `o empezá una corrida nueva. (${(err as Error).message})`,
      )
    }
    const verdict = await judge(office, state, call)
    if (verdict.ok) await arm(office, state, call)
    return verdict
  } catch (err) {
    return deny(`el guard falló y la llamada no se permite: ${(err as Error).message}`)
  }
}

async function judge(office: Office, state: OfficeState, call: GuardCall): Promise<GuardVerdict> {
  const root = office.paths.projectRoot
  const seat = state.sessions[call.sessionId] as Seat | undefined
  const writes = analyzeShellCommand(call.command ?? "")
  const targets = [...call.paths, ...writes.filter((c) => !c.uncertain && c.target).map((c) => c.target)]

  const card = seat?.cardId ? state.cards[seat.cardId] : undefined
  // Reviewer, help, worker sin card e hija sin asiento: tampoco un intérprete incierto.
  // Sin corrida abierta una hija es un subagente cualquiera del usuario.
  const readOnly = seat ? (seat.kind ?? "work") !== "work" || !card : call.isChild && hasOpenRun(state)
  if (readOnly && (call.paths.length > 0 || writes.length > 0)) {
    return deny(
      "esta sesión es de solo lectura (review, help, sin card o hija sin asiento): " +
        "informá lo que encontraste o reclamá una card antes de escribir.",
    )
  }

  for (const raw of targets) {
    if (UNRESOLVED.test(raw)) {
      return deny(`no puedo saber a dónde apunta \`${raw}\`. Escribí la ruta literal en el comando.`)
    }
    const target = /^~(?=$|[/\\])/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : raw
    const absolute = path.resolve(call.cwd ?? root, target)
    const resolved = await resolveTarget(root, absolute)
    // En minúsculas: en NTFS y APFS `.OFICINA/` es el mismo directorio.
    const names = [resolved.relative, resolved.lexicalRelative].map((r) => r.toLowerCase())
    const inOffice = names.some((r) => r === ".oficina" || r.startsWith(".oficina/"))
    if (inOffice && !(card && isDelivery(names, office.officeRel, card.id))) {
      return deny(`${resolved.relative} es estado de la oficina. Usá las tools oficina_*.`)
    }
    if (names.some((r) => matchesScope(r, HOST_CONFIG) || matchesScope(`${r}/`, HOST_CONFIG))) {
      if (seat || hasOpenRun(state)) return deny(`${resolved.relative} es configuración del host y está protegida.`)
    }
    if (card) {
      const verdict = await checkScope(root, absolute, card.scope, {
        officeWritable: [`${office.officeRel}/artifacts/${card.id}/**`],
      })
      if (!verdict.allowed) {
        return deny(`${verdict.reason} Card ${card.id}: pedí ayuda al dueño de esa zona con oficina_bus.`)
      }
    }
  }
  return { ok: true }
}

function isDelivery(names: string[], rel: string, cardId: string): boolean {
  const own = `${rel}/artifacts/${cardId}/`.toLowerCase()
  return names.every((r) => r.startsWith(own) && !ENGINE_ARTIFACTS.includes(r.slice(own.length)))
}

/* ── Tripwire ─────────────────────────────────────────────────────────────── */

interface Armed {
  before: TripwireSnapshot
  scope: string[]
  cardId: string
  /** El motor vive en este proceso: sus escrituras se reconocen con exactitud. */
  inProcess: boolean
}

/** En memoria para hosts de proceso único; en disco para los de hooks. */
const armed = new Map<string, Armed>()

const keyOf = (office: Office, callId: string) => `${office.paths.projectRoot}\0${callId}`
const fileOf = (office: Office, callId: string) =>
  path.join(office.paths.officeDir, "guard", `${callId.replace(/[^\w-]/g, "_")}.json`)

function engineWrote(file: string): boolean {
  try {
    const stat = statSync(file)
    return isEngineWrite(file, `${stat.mtimeMs}:${stat.size}`)
  } catch {
    return false
  }
}

/** Directorios y archivos que se fotografían aunque estén en el scope. */
const WATCHED_DIRS = [".opencode", ".claude", ".codex", ".agents", ".gemini"]
const WATCHED_FILES = ["opencode.json", "opencode.jsonc", ".mcp.json"]

/** `snapshotTree` omite lo que está en scope: lo protegido se agrega aparte. */
async function photograph(root: string, rels: string[], scope: string[]): Promise<TripwireSnapshot> {
  const snapshot = await snapshotTree(root, scope)
  for (const dir of [...WATCHED_DIRS, ...rels.map((rel) => `${rel}/evidence`)]) {
    if (!exists(path.join(root, dir))) continue
    const sub = await snapshotTree(path.join(root, dir), [])
    for (const [file, signature] of sub.files) snapshot.files.set(`${dir}/${file}`, signature)
  }
  for (const file of [...WATCHED_FILES, ...rels.flatMap(engineTruth).filter((f) => !f.includes("*"))]) {
    const full = path.join(root, file)
    if (!exists(full)) continue
    const stat = statSync(full)
    snapshot.files.set(file, `${stat.mtimeMs}:${stat.size}`)
  }
  return snapshot
}

/** Foto previa de todo shell de una sesión con asiento o hija. */
async function arm(office: Office, state: OfficeState, call: GuardCall): Promise<void> {
  if (!call.command) return
  const seat = state.sessions[call.sessionId] as Seat | undefined
  if (!seat && !call.isChild) return
  const card = seat?.cardId ? state.cards[seat.cardId] : undefined
  const scope = (seat?.kind ?? "work") === "work" && card ? card.scope.mayTouch : []
  const entry: Armed = {
    before: await photograph(office.paths.projectRoot, await officeRels(office), scope),
    scope,
    cardId: card?.id ?? "",
    inProcess: engineWrote(office.paths.statePath),
  }
  armed.set(keyOf(office, call.callId), entry)
  await writeJsonAtomic(fileOf(office, call.callId), {
    ...entry,
    before: { ...entry.before, files: [...entry.before.files] },
  })
}

async function disarm(office: Office, callId: string): Promise<Armed | undefined> {
  const key = keyOf(office, callId)
  const file = fileOf(office, callId)
  let entry = armed.get(key)
  armed.delete(key)
  if (!entry) {
    const saved = await readJson<Armed & { before: { files: [string, string][] } }>(file)
    if (saved.ok) {
      const { before } = saved.value
      entry = { ...saved.value, inProcess: false, before: { ...before, files: new Map(before.files) } }
    }
  }
  await rm(file, { force: true })
  return entry
}

/** Un intérprete ejecutando un archivo: lo que escribe no se ve en el comando. */
const INTERPRETED_FILE =
  /(?:^|[\s;&|(/\\])(?:node|nodejs|python\d?|py|bun|deno|ruby|perl)(?:\.exe)?["']?(?:\s+-[\w=:.-]+)*(?:\s+run)?\s+["']?(?!-)[^\s"'|&;]+\.[a-z]+\b/i

/**
 * Compara con la foto previa. Devuelve las rutas escritas fuera de scope y las
 * anota en la card, que no puede cerrarse hasta revertirlas.
 */
export async function afterCall(office: Office, call: GuardCall): Promise<string[]> {
  if (!call.command || !(await opened(office))) return []
  const entry = await disarm(office, call.callId)
  if (!entry) return []
  const root = office.paths.projectRoot
  const rels = await officeRels(office)
  const after = await photograph(root, rels, entry.scope)
  const truth = rels.flatMap(engineTruth)
  const { changes, incomplete } = diffSnapshots(entry.before, after, entry.scope)
  // Una foto cortada no permite afirmar que no haya más escrituras: se dice.
  const notice = incomplete ? ["(foto truncada: puede haber escrituras fuera de scope sin detectar)"] : []

  const state = await office.loadState().catch(() => undefined)
  // Los agentes en paralelo escriben en su card: no es una fuga de este.
  const others = Object.values(state?.cards ?? {})
    .filter((c) => c.id !== entry.cardId && !CLOSED.has(c.state))
    .flatMap((c) => c.scope.mayTouch)
  // Lo mismo con las otras sesiones del proyecto, en sus propias corridas.
  // Una corrida cerrada, frenada o sin señales no tiene a nadie escribiendo.
  for (const sibling of await siblingStates(office)) {
    if (sibling.halt || sibling.status === "abandoned" || sibling.status === "delivered") continue
    if (office.now() - Date.parse(sibling.updatedAt) > SIBLING_STALE_MS) continue
    const busy = Object.values(sibling.cards).filter((c) => ["in_progress", "rework", "review"].includes(c.state))
    others.push(...busy.flatMap((c) => c.scope.mayTouch))
  }
  // Con el motor en otro proceso, un cambio de estado solo se atribuye al
  // comando si el comando puede escribir (`npm test` no puede acusarse).
  const suspicious =
    analyzeShellCommand(call.command).length > 0 || /oficina/i.test(call.command) || INTERPRETED_FILE.test(call.command)

  const flags = await Promise.all(changes.map(async ({ path: file }) => {
    const name = toPosix(file).toLowerCase()
    if (name.startsWith(".oficina/")) {
      if (!matchesScope(name, truth) || name.endsWith(".tmp") || ENGINE_LOCK.test(name)) return false
      if (/\/\.[^/]+\.sig$/.test(name)) return false
      if (await isSettledEngineWrite(path.join(root, file), after.files.get(file))) return false
      return entry.inProcess || suspicious
    }
    // La config del host es violación aunque el scope de la card la cubra.
    if (matchesScope(name, HOST_CONFIG)) return true
    return !matchesScope(file, entry.scope) && !matchesScope(file, others)
  }))
  const leaked = changes.filter((_, i) => flags[i])
  if (leaked.length === 0) return notice
  await record(office, entry.cardId, leaked.map((c) => `${c.kind} ${c.path}`))
  return [...leaked.map((c) => c.path), ...notice]
}

async function record(office: Office, cardId: string, violations: string[]): Promise<void> {
  if (!cardId) return
  await office.runUnderLock(async (state) => {
    const card = state.cards[cardId] as GuardedCard | undefined
    if (!card) return
    card.violations = [...new Set([...(card.violations ?? []), ...violations])]
    await office.saveState(state)
  })
}

/** ¿`file` quedó igual que en HEAD? Sin git no se puede probar: sigue pendiente. */
async function matchesHead(root: string, file: string): Promise<boolean> {
  const git = promisify(execFile)
  try {
    await git("git", ["ls-files", "--error-unmatch", "--", file], { cwd: root })
    await git("git", ["diff", "--quiet", "HEAD", "--", file], { cwd: root })
    return true
  } catch {
    return false
  }
}

/** Rutas anotadas que todavía no se revirtieron. `closeCard` falla si hay alguna. */
export async function pendingViolations(root: string, card: Card): Promise<string[]> {
  const pending: string[] = []
  for (const violation of (card as GuardedCard).violations ?? []) {
    const space = violation.indexOf(" ")
    const kind = violation.slice(0, space)
    const file = violation.slice(space + 1)
    const reverted = kind === "created" ? !exists(path.join(root, file)) : await matchesHead(root, file)
    if (!reverted) pending.push(file)
  }
  return pending
}
