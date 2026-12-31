/**
 * Resolución de paths de la oficina.
 *
 * El problema que resuelve: los permisos y las rutas relativas de OpenCode
 * resuelven contra el directorio de trabajo de la sesión, que no siempre es el
 * proyecto. Si la oficina asumiera `cwd`, escribiría sus artefactos en el
 * lugar equivocado y los agentes no se encontrarían.
 *
 * La regla: `PROJECT_ROOT` se detecta por marcadores de proyecto y todos los
 * paths de la oficina son absolutos.
 */

import path from "node:path"
import fs from "node:fs/promises"
import { locateOffice } from "./desk/locate.js"
import { exists } from "./fsx.js"
import { safeId } from "./ids.js"
import { isUnsafeRoot, ProjectRootError } from "./projectRoot.js"

export const PROJECT_MARKERS = [
  "package.json",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Makefile",
  "composer.json",
  "Gemfile",
  "deno.json",
  ".git",
]

export interface ResolvedPaths {
  /** Raíz del proyecto. */
  projectRoot: string
  /** Directorio de la oficina: `<projectRoot>/.oficina`. */
  officeDir: string
  /** `<officeDir>/bus`. */
  busDir: string
  /** `<officeDir>/inbox`. */
  inboxDir: string
  /** `<officeDir>/leases`. */
  leasesDir: string
  /** `<officeDir>/artifacts`. */
  artifactsDir: string
  /** `<officeDir>/fichas`. */
  fichasDir: string
  /** `<officeDir>/roster.json`. */
  rosterPath: string
  /** `<officeDir>/state.json`. */
  statePath: string
  /** `<officeDir>/context.md`. */
  contextPath: string
  /** `<officeDir>/board.md`. */
  boardPath: string
  /** `<officeDir>/config.json`. */
  configPath: string
  /** Si se usó el fallback global en vez del project-local. */
  fallback: boolean
}

/** ¿El directorio parece la raíz de un proyecto? */
export async function looksLikeProjectRoot(dir: string): Promise<boolean> {
  for (const marker of PROJECT_MARKERS) {
    if (exists(path.join(dir, marker))) return true
  }
  return false
}

/**
 * Resuelve el project root sin recorrer subdirectorios.
 *
 * La oficina de un ancestro gana (monorepo desde un paquete); si no hay, es
 * `cwd`. El home y la raíz del disco se rechazan: ahí el gate y el tripwire
 * recorrerían todo el usuario.
 */
export async function resolveProjectRoot(cwd: string): Promise<string> {
  const abs = path.resolve(cwd)
  const office = locateOffice(abs)
  if (office) return office
  if (isUnsafeRoot(abs)) {
    throw new ProjectRootError(
      `[OFICINA] ${abs} es el home o la raíz del disco, no un proyecto. ` +
        `Abrí el agente dentro de la carpeta del repo, o pasá root: "<ruta del repo>" a oficina_plan.`,
    )
  }
  return abs
}

/**
 * Resuelve todos los paths de la oficina.
 *
 * Intenta `<projectRoot>/.oficina`. Si no se puede crear (proyecto de solo
 * lectura, sandbox), cae a `~/.oficina/<slug>`.
 */
export async function resolvePaths(cwd: string, runKey?: string): Promise<ResolvedPaths> {
  const projectRoot = await resolveProjectRoot(cwd)
  const localOffice = path.join(projectRoot, ".oficina")

  let officeDir = localOffice
  let fallback = false
  try {
    await fs.mkdir(localOffice, { recursive: true })
    const probe = path.join(localOffice, ".write-probe")
    await fs.writeFile(probe, "ok")
    await fs.rm(probe, { force: true })
  } catch {
    // Usar un hash del path canónico para evitar colisiones entre proyectos
    // con el mismo nombre en directorios distintos.
    const crypto = await import("node:crypto")
    const canonicalPath = path.resolve(projectRoot)
    const hash = crypto.createHash("sha256").update(canonicalPath).digest("hex").slice(0, 12)
    const slug = `${path.basename(projectRoot).replace(/[^a-zA-Z0-9._-]/g, "-") || "proyecto"}-${hash}`
    officeDir = path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".oficina", slug)
    await fs.mkdir(officeDir, { recursive: true })
    fallback = true
  }

  if (runKey) {
    officeDir = path.join(officeDir, "runs", safeId(runKey) || "run")
    await fs.mkdir(officeDir, { recursive: true })
  }

  return {
    projectRoot,
    officeDir,
    busDir: path.join(officeDir, "bus"),
    inboxDir: path.join(officeDir, "inbox"),
    leasesDir: path.join(officeDir, "leases"),
    artifactsDir: path.join(officeDir, "artifacts"),
    fichasDir: path.join(officeDir, "fichas"),
    rosterPath: path.join(officeDir, "roster.json"),
    statePath: path.join(officeDir, "state.json"),
    contextPath: path.join(officeDir, "context.md"),
    boardPath: path.join(officeDir, "board.md"),
    configPath: path.join(officeDir, "config.json"),
    fallback,
  }
}

/**
 * Path de una card.
 *
 * El `cardId` se sanitiza: viene del modelo y se usaba crudo como nombre
 * de directorio. Con `cardId = "../../evil"`, `writeAtomic` (que hace
 * `mkdir -p` del padre) escribia los artefactos fuera de `.oficina/`.
 */
export function cardDir(paths: ResolvedPaths, cardId: string): string {
  const safe = safeId(cardId)
  if (!safe) throw new UnsafeIdError(cardId, "cardId")
  return path.join(paths.artifactsDir, safe)
}

/** Path del inbox de un agente. */
export function inboxDirOf(paths: ResolvedPaths, agentId: string): string {
  const safe = safeId(agentId)
  if (!safe) throw new UnsafeIdError(agentId, "agentId")
  return path.join(paths.inboxDir, safe)
}

/** Path de un lease. */
export function leasePath(paths: ResolvedPaths, taskId: string): string {
  const safe = safeId(taskId)
  if (!safe) throw new UnsafeIdError(taskId, "taskId")
  return path.join(paths.leasesDir, `${safe}.json`)
}

/** Error de un id que no se puede usar como nombre de archivo. */
export class UnsafeIdError extends Error {
  constructor(raw: string, field: string) {
    super(
      `[oficina] ${field} no seguro: "${raw}". No puede contener separadores de ruta, "..", ` +
        `caracteres de control, ni empezar con punto.`,
    )
    this.name = "UnsafeIdError"
  }
}

/** Convierte un path absoluto a relativo al project root, para artefactos. */
export function relToProject(paths: ResolvedPaths, target: string): string {
  const rel = path.relative(paths.projectRoot, target)
  return rel.startsWith("..") ? target : rel
}

/**
 * Resuelve el directorio alternativo de la oficina (fallback global).
 *
 * Usa un hash SHA256 del path canónico del proyecto para evitar colisiones
 * entre proyectos con el mismo nombre en directorios distintos.
 * Esta es la misma lógica que usa resolvePaths internamente para el fallback.
 */
export async function resolveAlternateOficinaDir(projectRoot: string): Promise<string> {
  const crypto = await import("node:crypto")
  const canonicalPath = path.resolve(projectRoot)
  const hash = crypto.createHash("sha256").update(canonicalPath).digest("hex").slice(0, 12)
  const slug = `${path.basename(projectRoot).replace(/[^a-zA-Z0-9._-]/g, "-") || "proyecto"}-${hash}`
  return path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".oficina", slug)
}
