/**
 * Una corrida por sesión. El proyecto tiene la corrida de siempre en
 * `.oficina/`; si otra sesión la tiene abierta, la que llega planifica en
 * `.oficina/runs/<runKey>/`. La clave sale de la sesión principal, así que no
 * hay un índice compartido que mantener: existe la carpeta o no existe.
 */
import { createHash } from "node:crypto"
import path from "node:path"
import { withLock } from "../atomic.js"
import { listFiles, readJson, shortId, writeJsonAtomic } from "../fsx.js"

import { Office } from "../office.js"
import { resolveAlternateOficinaDir, resolveProjectRoot } from "../paths.js"
import { createRun } from "../state.js"
import type { OfficeState } from "../types.js"
import { isRunOpen } from "./identity.js"
import { hasState } from "./locate.js"

export const runKeyFor = (sessionId: string): string =>
  `s-${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}`

/** La corrida abierta es de otra sesión (o la reclamó y todavía no planificó). */
export function isForeignRun(state: OfficeState, sessionId: string): boolean {
  const owner = state.coordinator?.sessionId
  return !!owner && owner !== sessionId && (state.order.length === 0 || isRunOpen(state))
}

/** `.oficina` del proyecto (o su fallback global), sin crear nada. */
async function officeBase(projectDir: string): Promise<string | undefined> {
  const root = await resolveProjectRoot(projectDir).catch(() => undefined)
  if (!root) return undefined
  const local = path.join(root, ".oficina")
  if (hasState(local)) return local
  const alternate = await resolveAlternateOficinaDir(root)
  return hasState(alternate) ? alternate : local
}

/**
 * La corrida de esta sesión: `undefined` es la de siempre (la coordina ella, o
 * no tiene una propia). Los subagentes preguntan con la sesión de su padre.
 */
export async function findRunKey(projectDir: string, sessionId: string): Promise<string | undefined> {
  const base = await officeBase(projectDir)
  if (!base) return undefined
  const key = runKeyFor(sessionId)
  // En cuarentena sigue siendo suya: mandarla a la corrida de otro sería peor.
  if (!hasState(path.join(base, "runs", key))) return undefined
  const main = await readJson<OfficeState>(path.join(base, "state.json"))
  return main.ok && main.value.coordinator?.sessionId === sessionId ? undefined : key
}

/**
 * Para una sesión que va a planificar: toma la corrida de siempre si está
 * libre y, si no, abre la suya. Nunca se niega.
 */
export async function claimRunKey(projectDir: string, sessionId: string): Promise<string | undefined> {
  const office = new Office({ cwd: projectDir })
  await office.init()
  return withLock(path.join(office.paths.officeDir, ".runs.lock"), async () => {
    const own = await findRunKey(projectDir, sessionId)
    if (own) return own
    return office.runUnderLock(async (state) => {
      if (isForeignRun(state, sessionId)) {
        const key = runKeyFor(sessionId)
        const run = createRun("", shortId("run"), office.limits)
        run.coordinator = { sessionId, resumes: 0, notified: [] }
        await writeJsonAtomic(path.join(office.paths.officeDir, "runs", key, "state.json"), run)
        return key
      }
      const previous = state.coordinator?.sessionId
      if (previous !== sessionId) {
        state.coordinator = { sessionId, resumes: 0, notified: [] }
        if (previous) {
          state.decisions.push({
            at: new Date(office.now()).toISOString(),
            cardId: "—",
            decision: "takeover",
            reason: `coordinación tomada por ${sessionId} (antes: ${previous}, corrida terminada)`,
            actor: "usuario",
          })
        }
        await office.saveState(state)
      }
      return undefined
    })
  })
}

/** Las carpetas de todas las corridas del proyecto, la de siempre primero. */
export async function runDirs(office: Office): Promise<string[]> {
  const own = office.paths.officeDir
  const base = office.runKey ? path.dirname(path.dirname(own)) : own
  const runs = path.join(base, "runs")
  return [base, ...(await listFiles(runs)).map((name) => path.join(runs, name))]
}

/** Los `state.json` de las demás corridas del proyecto. */
export async function siblingStates(office: Office): Promise<OfficeState[]> {
  const own = office.paths.officeDir
  const dirs = await runDirs(office)
  const states = await Promise.all(
    dirs.filter((dir) => dir !== own).map((dir) => readJson<OfficeState>(path.join(dir, "state.json"))),
  )
  return states.flatMap((s) => (s.ok && s.value?.cards ? [s.value] : []))
}
