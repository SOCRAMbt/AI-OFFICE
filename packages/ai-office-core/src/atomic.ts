/**
 * Primitivas atómicas sobre disco.
 *
 * ## Por qué existe
 *
 * `writeAtomic` (tmp + rename) garantiza que un lector nunca vea un JSON a
 * medio escribir. No garantiza que **dos escritores no se pisen**. El
 * patron "leo, evaluo, escribo" — un TOCTOU — es la raiz de las carreras
 * que existian:
 *
 * - El lease: dos agentes leian "no hay lease", los dos pasaban el chequeo,
 *   los dos escribian, y el segundo gano. El primero creia que tenia la
 *   card y el trabajo se hacia dos veces.
 * - El `seq` del bus: dos emisores concurrentes calculaban el mismo
 *   `max + 1` y dejaban dos mensajes con el mismo seq.
 * - La idempotencia: el "existe ya?" se hacia antes de escribir, asi que
 *   dos envios concurrentes con la misma clave creaban dos mensajes.
 *
 * ## Las tres primitivas
 *
 * - `writeExclusive`: crea el archivo con `O_EXCL`. Si ya existe, **no**
 *   lo pisa: devuelve el contenido que hay. Es la primitiva de "reclamar".
 * - `withLock`: mutex por directorio. `mkdir` es atomico en POSIX y en
 *   Windows, asi que solo un proceso puede tomar el lock. Tiene un
 *   breaker de locks vencidos, porque un proceso muerto no suelta el lock.
 * - `allocateSeq`: numero de secuencia unico, con la asignacion y la
 *   escritura del mensaje bajo el mismo lock.
 *
 * ## Lo que NO resuelve
 *
 * Nada de esto es un sistema de transacciones. No hay rollback, ni
 * commit en dos fases, ni journal. Es lo que hace falta para que las
 * invariantes que el sistema ya declara (un lease, un seq, una clave de
 * idempotencia) sean verdad en vez de una intencion.
 */

import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {logger} from './log.js'
const log = logger("oficina:atomic")

export interface ExclusiveWriteResult {
  /** true si este proceso creo el archivo. */
  created: boolean
  /** Contenido final del archivo (el propio, o el que ya estaba). */
  contents: string
}

/**
 * Escribe un archivo de forma exclusiva.
 *
 * Con `O_EXCL`, el kernel garantiza que solo un proceso puede crearlo:
 * los demas reciben `EEXIST` en vez de pisar. Es la primitiva atomica de
 * "reclamar un recurso con nombre".
 */
export async function writeExclusive(filePath: string, contents: string): Promise<ExclusiveWriteResult> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(filePath, "wx")
    await handle.writeFile(contents, "utf8")
    return { created: true, contents }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
    const existing = await fs.readFile(filePath, "utf8").catch(() => "")
    return { created: false, contents: existing }
  } finally {
    await handle?.close().catch((err) => log.warn("close handle failed", { error: String(err) }))
  }
}

/** ¿Existe un archivo? */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

export interface LockOptions {
  /** Cuanto esperar por el lock antes de rendirse. */
  timeoutMs?: number
  /** A partir de cuando un lock se considera muerto y se puede romper. */
  staleMs?: number
  /** Identificador del caller para logs. */
  caller?: string
}

/** Espera un poco. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Cuánto puede quedar un lock sin archivo de dueño: es el hueco entre `mkdir` y la escritura. */
const UNOWNED_GRACE_MS = 2_000

/** `owner-<pid>-<token>`, o el `meta.json` de la versión anterior. */
const isOwnerFile = (name: string): boolean => name === "meta.json" || name.startsWith("owner-")

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

async function ownerPid(lockPath: string, name: string): Promise<number> {
  if (name.startsWith("owner-")) return Number(name.split("-")[1])
  const raw = await fs.readFile(name ? path.join(lockPath, name) : lockPath, "utf8").catch(() => "")
  return Number(/"pid":(\d+)/.exec(raw)?.[1] ?? Number.NaN)
}

/**
 * Libera un lock cuyo dueño murió (ya) o dejó de dar señales (`staleMs`).
 *
 * Solo borra el directorio quien logró borrar el archivo del dueño muerto, así
 * que dos rompedores no pueden llevarse puesto el lock del siguiente.
 */
async function breakIfAbandoned(lockPath: string, staleMs: number): Promise<boolean> {
  const stat = await fs.stat(lockPath)
  const abandoned = async (file: string, pid: number, mtimeMs: number): Promise<boolean> =>
    (Number.isInteger(pid) && !isAlive(pid)) || Date.now() - mtimeMs > (file ? staleMs : Math.min(staleMs, UNOWNED_GRACE_MS))

  if (!stat.isDirectory()) {
    // Lock-archivo de una versión anterior. `unlink` no puede borrar un directorio.
    if (!(await abandoned(lockPath, await ownerPid(lockPath, ""), stat.mtimeMs))) return false
    await fs.unlink(lockPath)
    return true
  }

  const owner = (await fs.readdir(lockPath)).find(isOwnerFile)
  if (!owner) {
    if (!(await abandoned("", Number.NaN, stat.mtimeMs))) return false
    // Si entretanto apareció un dueño, `rmdir` falla: el directorio no está vacío.
    await fs.rmdir(lockPath)
    return true
  }
  const file = path.join(lockPath, owner)
  const { mtimeMs } = await fs.stat(file)
  if (!(await abandoned(file, await ownerPid(lockPath, owner), mtimeMs))) return false
  await fs.unlink(file)
  await removeLockDir(lockPath)
  return true
}

/** `rmdir` con reintento: en Windows un antivirus puede retenerlo un instante. */
async function removeLockDir(lockPath: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rmdir(lockPath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT") return
      if (attempt >= 5 || code === "ENOTEMPTY") {
        log.warn("rmdir failed", { error: String(err) })
        return
      }
      await sleep(20 * (attempt + 1))
    }
  }
}

/** Intenta una vez. Devuelve el archivo de dueño si el lock quedó tomado. */
async function tryLock(lockPath: string): Promise<string | undefined> {
  await fs.mkdir(lockPath)
  const name = `owner-${process.pid}-${randomBytes(6).toString("hex")}`
  const file = path.join(lockPath, name)
  await fs.writeFile(file, "", { flag: "wx" })
  // Entre `mkdir` y la escritura otro pudo dar el directorio por huérfano.
  const owners = (await fs.readdir(lockPath)).filter(isOwnerFile)
  if (owners.length === 1 && owners[0] === name) return file
  await fs.rm(file, { force: true })
  return undefined
}

/**
 * Mutex por directorio, entre procesos.
 *
 * `mkdir` es atomico: de miles de procesos, uno solo recibe exito. Los
 * demas ven `EEXIST` y esperan.
 *
 * ## Locks vencidos
 *
 * El dueño se identifica con su pid y renueva la fecha de su archivo mientras
 * trabaja. Un pid muerto se rompe en el acto; un pid vivo, solo si dejó de
 * renovar por `staleMs` (el pid fue reusado o el proceso está colgado). Un
 * dueño vivo que tarda más que `staleMs` conserva el lock.
 */
export async function withLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000
  const staleMs = options.staleMs ?? 30_000
  const deadline = Date.now() + timeoutMs

  // El lock vive como directorio. Su padre puede no existir todavia (el
  // canal del bus se crea con el primer mensaje), y `mkdir` sin `recursive`
  // falla con ENOENT si el padre falta.
  await fs.mkdir(path.dirname(lockPath), { recursive: true })

  let owner: string | undefined
  while (!owner && Date.now() < deadline) {
    try {
      owner = await tryLock(lockPath)
      if (owner) break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      // En Windows, un `mkdir` contra un lock que se está borrando da EPERM en
      // vez de EEXIST. ENOENT: nos sacaron el directorio antes de firmarlo.
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES" && code !== "ENOENT") throw err
      // El lock puede desaparecer mientras se lo mira: se reintenta.
      if (await breakIfAbandoned(lockPath, staleMs).catch(() => false)) continue
    }
    // Espera con jitter: evita que los procesos se alineen en la carrera.
    await sleep(15 + Math.floor(Math.random() * 35))
  }

  if (!owner) {
    throw new Error(
      `[oficina] no se pudo tomar el lock ${lockPath} en ${timeoutMs}ms: otro proceso lo está usando. Reintentá la operación.`,
    )
  }

  const heartbeat = setInterval(() => {
    const now = new Date()
    void fs.utimes(owner, now, now).catch(() => undefined)
  }, Math.max(20, Math.floor(staleMs / 4)))
  try {
    return await fn()
  } finally {
    clearInterval(heartbeat)
    // Si el archivo ya no está, el lock no es nuestro: no se toca.
    const mine = await fs.unlink(owner).then(() => true, (err) => {
      log.warn("release lock failed", { error: String(err) })
      return false
    })
    if (mine) await removeLockDir(lockPath)
  }
}

/** Nombre histórico: es el mismo mutex. Dos mecanismos sobre una misma ruta no se excluyen bien. */
export const withWxLock: typeof withLock = (...args) => withLock(...args)

/**
 * Asigna un numero de secuencia unico dentro de un directorio.
 *
 * La asignacion y la escritura tienen que ocurrir **bajo el mismo lock**.
 * Si el numero se reservara y el lock se soltara antes de escribir, el
 * siguiente emisor no veria el archivo todavia no escrito y calcularia el
 * mismo numero.
 */
export async function allocateSeq(
  channelDir: string,
  write: (seq: number) => Promise<void>,
  options: LockOptions = {},
): Promise<number> {
  const lockPath = path.join(channelDir, ".seq.lock")
  return withWxLock(
    lockPath,
    async () => {
      const entries = await fs.readdir(channelDir).catch(() => [] as string[])
      let max = 0
      for (const entry of entries) {
        const m = /^(\d{4,})-/.exec(entry)
        if (!m) continue
        const n = Number.parseInt(m[1]!, 10)
        if (Number.isFinite(n) && n > max) max = n
      }
      const seq = max + 1
      await write(seq)
      return seq
    },
    options,
  )
}

/** Path del lock de un canal. */
export function seqLockPath(channelDir: string): string {
  return path.join(channelDir, ".seq.lock")
}
