/**
 * Office: la fachada que amarra los módulos.
 *
 * Es el único objeto que las tools y los hooks tocan. Encapsula paths, bus,
 * roster, leases, state, catálogo y límites. Si algo necesita tocar dos
 * módulos a la vez, pasa por acá.
 */

import fs from "node:fs/promises"
import path from "node:path"
import type {
  AgentState,
  Card,
  CardType,
  CatalogAgent,
  CatalogMatch,
  Ficha,
  GatePhaseResult,
  GateResult,
  Limits,
  OfficeState,
  Roster,
  RosterEntry,
  SeatKind,
} from "./types.js"
import { DEFAULT_MAX_PARALLEL_AGENTS, DEFAULT_LIMITS, StateCorruptionError } from "./types.js"
import { Bus, CHANNELS } from "./bus.js"
import { RosterStore } from "./roster.js"
import { LeaseStore } from "./leases.js"
import { createRun, transitionCard, transitionRun, assertInvariants, selectNextCard, migrateState, isRunComplete } from "./state.js"
import { createFicha, CandidateRegistry } from "./factory.js"
import { scanCatalog, loadDynamicAgents, resolveRole, rankCandidates, type RolePanel } from "./catalog.js"
import {
  buildBriefing as buildBriefingContext,
  renderBriefing,
  type Briefing,
} from "./briefing.js"
import { routeCard, routeHelp, ownerStreak } from "./router.js"
import { decideRetry, recordRejection, recordApproval } from "./retry.js"
import { recordGateOutcome, recordFailureFingerprint, recordClose } from "./memory.js"
import { shouldUseLite, normalizeModeArg } from "./triage.js"
import { recordFailure, blockReason } from "./circuitBreaker.js"
import { detectTooling, runTechnicalGates, runSecurityGate, consolidate, type CommandRunner } from "./gates.js"
import { ensureDir, exists, listFiles, nowIso, markRemoved, readJson, readText, shortId, writeJsonAtomic, writeAtomic } from "./fsx.js"
import { cardDir, resolveAlternateOficinaDir, resolvePaths, resolveProjectRoot, type ResolvedPaths } from "./paths.js"
import type { EvidenceStore } from "./stores.js";
import { createStores } from "./stores.js"
import { logger } from "./log.js"
import { ActiveWorkersError } from "./desk/identity.js"
import { isExpiredLaunch } from "./desk/tickets.js"
import { pendingViolations } from "./desk/guard.js"
import { installedSkills } from "./skills.js"
import { withLock } from "./atomic.js"
import { safeId } from "./ids.js"
import type {
  HostAdapter,
  SubagentConfig,
  AdapterCapabilities,
  SessionConfig,
  Session,
  PromptOptions,
  SessionResult,
  Subagent,
  ModelConfig,
} from "./host/HostAdapter.js"
import { hasCapability, assertCapability, NotImplementedError } from "./host/HostAdapter.js"

const log = logger("oficina")

/**
 * `reservationId` usado por llamadas legacy que no pasan identificador.
 *
 * `reserveWorkerSlots(n)` sin id reserva bajo esta clave; `commitReservations()`
 * sin id libera todo (compat). El dispatch real siempre pasa un id propio.
 */
const LEGACY_RESERVATION_ID = "__legacy__"

/**
 * Suma las reservas de slots en vuelo.
 *
 * Usa el ledger identificado (`reservationLedger`) si existe; si no, cae al
 * contador global legacy (`reservations`) para no romper el tope en estados
 * viejos migrados.
 */
function totalReservations(state: OfficeState, now: number): number {
  const ledger = state.reservationLedger
  if (ledger && typeof ledger === "object") {
    let sum = 0
    // Un lanzamiento que nunca se sentó deja de ocupar el slot al vencer.
    for (const [key, v] of Object.entries(ledger)) if (!isExpiredLaunch(state, key, now)) sum += v
    return sum
  }
  return state.reservations ?? 0
}

/** ¿El JSON tiene lo mínimo para tratarlo como estado (v1 o v2)? */
function isStateShape(value: unknown): boolean {
  const isObject = (v: unknown): boolean => !!v && typeof v === "object" && !Array.isArray(v)
  if (!isObject(value)) return false
  const state = value as { version?: unknown; cards?: unknown }
  if (state.version === 2) return isObject(state.cards)
  return state.cards === undefined || isObject(state.cards)
}

export interface OfficeOptions {
  cwd: string
  /** Ver `desk/runs.ts`. */
  runKey?: string
  limits?: Limits
  /** Raíz del repo agency-agents para el catálogo. */
  agencyRoot?: string
  /**
   * Catálogo de roles ya escaneado.
   *
   * Punto de inyección: en producción se autodetecta; en los tests se pasa
   * un catálogo controlado para no depender del repo externo.
   */
  catalog?: CatalogAgent[]
  /** Runner de comandos para los gates. Inyectable para tests. */
  runner?: CommandRunner
  clock?: () => number
  /**
   * Host adapter for platform-specific operations.
   *
   * This is the NEW way to integrate with platforms. It replaces the
   * legacy `spawner` and `client` options. The HostAdapter provides
   * a unified interface for session management, subagent spawning,
   * model management, and filesystem operations.
   */
  host?: HostAdapter
  /** Dónde materializar agentes. Default `.opencode/agents`. */
  agentsDir?: string
  /**
   * @deprecated Use `host` instead. Legacy spawner function for backward compatibility.
   */
  spawner?: (input: {
    sessionID: string
    agentName: string
    prompt: string
    description: string
    agentId?: string
    cardId?: string | null
  }) => Promise<boolean | string | { id: string }>
  /**
   * @deprecated Use `host` instead. Legacy OpenCode v1 client for backward compatibility.
   */
  client?: {
    session: {
      prompt: (input: {
        path: { id: string }
        body: {
          parts: Array<{
            type: "subtask"
            prompt: string
            description: string
            agent: string
          }>
        }
      }) => Promise<unknown>
    }
  }
}

export class Office {
  /** Carpeta (relativa al proyecto) donde se materializan los agentes. */
  readonly agentsDir: string
  /** Corrida propia de una sesión; sin clave, la de `.oficina/`. */
  readonly runKey: string | undefined
  /** Carpeta de la oficina relativa al proyecto, con `/`. */
  readonly officeRel: string
  readonly paths: ResolvedPaths
  readonly limits: Limits
  readonly bus: Bus
  readonly rosterStore: RosterStore
  readonly leases: LeaseStore
  readonly candidates = new CandidateRegistry()
  /** Cadena de promesas que serializa las reservas de slots in-process. */
  private reservationTail: Promise<unknown> = Promise.resolve()

  /**
   * Host adapter for platform-specific operations.
   * Used for spawning subagents, model management, and filesystem ops.
   */
  readonly host?: HostAdapter

  /**
   * Grafo de requisitos a evidencia.
   *
   * Vive aparte del estado: es un documento que crece con cada aporte y no
   * tiene sentido reescribirlo entero cada vez que cambia una card.
   */
  evidence!: EvidenceStore

  private catalogCache: CatalogAgent[] | null = null
  private ready = false

  constructor(private readonly options: OfficeOptions) {
    this.limits = options.limits ?? DEFAULT_LIMITS
    this.host = options.host
    this.agentsDir = options.agentsDir ?? path.join(".opencode", "agents")
    // `resolvePaths` es async; se resuelve en `init()`.
    this.runKey = options.runKey
    this.officeRel = options.runKey ? `.oficina/runs/${options.runKey}` : ".oficina"
    const root = path.resolve(options.cwd)
    const officeDir = path.join(root, this.officeRel)
    this.paths = {
      projectRoot: root,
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
      fallback: false,
    }
    this.bus = new Bus(this.paths, { ttlSec: this.limits.msgTtlSec, clock: options.clock })
    this.rosterStore = new RosterStore(this.paths.rosterPath, options.clock)
    this.leases = new LeaseStore(this.paths.leasesDir, this.limits, options.clock)
    this.evidence = createStores(this.paths.officeDir, { runId: "pending" } as OfficeState).evidence
  }

  /** Hora de la oficina (inyectable en tests). */
  now(): number {
    return this.options.clock?.() ?? Date.now()
  }

  /** `init()` solo la primera vez. */
  async ensureReady(): Promise<void> {
    if (!this.ready) await this.init()
  }

  /**
   * Abre la oficina solo si ya existe en disco. Lo usan los hooks: en un
   * proyecto que nunca usó la oficina no deben crear `.oficina/`.
   */
  async openExisting(): Promise<boolean> {
    if (!this.ready) {
      // Home o raíz de disco no son un proyecto: no hay oficina que abrir.
      const root = await resolveProjectRoot(this.options.cwd).catch(() => null)
      if (root === null) return false
      const run = this.runKey ? path.join("runs", this.runKey) : ""
      const dirs = [path.join(root, ".oficina", run), path.join(await resolveAlternateOficinaDir(root), run)]
      const found = await Promise.all(dirs.map(async (d) => (await listFiles(d)).some((f) => f === "state.json" || f.startsWith("state.json.corrupt-"))))
      if (!found.some(Boolean)) return false
      await this.init()
    }
    return exists(this.paths.statePath) || (await this.corruptStateFiles()).length > 0
  }

  /** Copias en cuarentena de un `state.json` corrupto. */
  private async corruptStateFiles(): Promise<string[]> {
    const prefix = `${path.basename(this.paths.statePath)}.corrupt-`
    return (await listFiles(path.dirname(this.paths.statePath))).filter((f) => f.startsWith(prefix))
  }

  /** Descarta la cuarentena: el usuario pidió explícitamente una corrida nueva. */
  async discardCorruptState(): Promise<void> {
    const dir = path.dirname(this.paths.statePath)
    for (const file of await this.corruptStateFiles()) {
      await fs.rename(path.join(dir, file), path.join(dir, `discarded-${file}`))
    }
  }

  /**
   * Sets the host adapter after construction.
   * Useful when the adapter is created asynchronously.
   */
  setHost(host: HostAdapter): void {
    ;(this as { host?: HostAdapter }).host = host
  }

  // ============================================================================
  // Host Adapter Safe Call Helpers (v2 capability-based)
  // ============================================================================

  /**
   * Checks if host adapter is available and supports a capability.
   */
  private hostHas(capability: keyof AdapterCapabilities): boolean {
    return !!this.host && hasCapability(this.host, capability)
  }

  /**
   * Asserts host adapter supports a capability, throws NotImplementedError if not.
   */
  private hostAssert(capability: keyof AdapterCapabilities, method: string): void {
    if (!this.host) {
      throw new NotImplementedError(method, capability)
    }
    assertCapability(this.host, capability, method)
  }

  /**
   * Safely calls host.createSession if capability available.
   */
  async hostCreateSession(config: SessionConfig): Promise<Session> {
    this.hostAssert('canCreateSession', 'createSession')
    return this.host!.createSession!(config)
  }

  /**
   * Safely calls host.promptSession if capability available.
   */
  async hostPromptSession(sessionId: string, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    this.hostAssert('canPromptSession', 'promptSession')
    return this.host!.promptSession!(sessionId, prompt, options)
  }

  /**
   * Safely calls host.spawnSubagent if capability available.
   */
  async hostSpawnSubagent(config: SubagentConfig): Promise<Subagent> {
    this.hostAssert('canSpawnSubagents', 'spawnSubagent')
    return this.host!.spawnSubagent!(config)
  }

  /**
   * Safely calls host.getModel if capability available.
   */
  async hostGetModel(): Promise<ModelConfig> {
    this.hostAssert('canGetModel', 'getModel')
    return this.host!.getModel!()
  }

  /** Resuelve paths reales y crea la estructura. */
  async init(): Promise<void> {
    const resolved = await resolvePaths(this.options.cwd, this.runKey)
    Object.assign(this.paths, resolved)
    // Re-armar bus y stores con los paths definitivos.
    ;(this as { bus: Bus }).bus = new Bus(this.paths, {
      ttlSec: this.limits.msgTtlSec,
      clock: this.options.clock,
    })
    ;(this as { rosterStore: RosterStore }).rosterStore = new RosterStore(
      this.paths.rosterPath,
      this.options.clock,
    )
    ;(this as { leases: LeaseStore }).leases = new LeaseStore(
      this.paths.leasesDir,
      this.limits,
      this.options.clock,
    )

    await ensureDir(this.paths.officeDir)
    await ensureDir(this.paths.busDir)
    await ensureDir(this.paths.inboxDir)
    await ensureDir(this.paths.leasesDir)
    await ensureDir(this.paths.artifactsDir)
    await ensureDir(this.paths.fichasDir)

    // Los stores se arman despues de resolver los paths definitivos.
    const stores = createStores(this.paths.officeDir, { runId: "pending" } as OfficeState)
    this.evidence = stores.evidence
    this.ready = true
  }

  // ───────────────────────────────────────────────────────────────────────────
  // State
  // ───────────────────────────────────────────────────────────────────────────

  /** Carga o crea el estado de la corrida. Migra v1 → v2 si hace falta. */
  async loadState(objective?: string): Promise<OfficeState> {
    let result = await readJson<unknown>(this.paths.statePath)
    if (result.ok && !isStateShape(result.value)) {
      // JSON válido que no es un estado: cuarentena igual que uno roto, nunca se pisa.
      await fs.rename(this.paths.statePath, `${this.paths.statePath}.corrupt-${Date.now()}`).catch(() => undefined)
      result = { ok: false, kind: "corrupt", error: new Error("no tiene la forma de un estado de oficina") }
    }
    if (result.ok) {
      const migrated = migrateState(result.value, this.limits)
      if (migrated) {
        // Si venía de v1, se persiste en v2 para no migrar cada vez.
        if (migrated.version !== 2 || (result.value as { version?: number }).version !== 2) {
          await this.saveState(migrated)
        }
        return migrated
      }
    }
    if (!result.ok && result.kind === "corrupt") {
      // Estado corrupto: NO crear uno nuevo silenciosamente.
      // El archivo corrupto ya fue puesto en cuarentena por readJson.
      // Lanzamos un error tipado para que el llamador decida qué hacer.
      throw new StateCorruptionError(
        `Estado corrupto en ${this.paths.statePath}: ${result.error.message}. ` +
        `El archivo original fue movido a cuarentena. Use --force-new-run para crear uno nuevo.`,
        this.paths.statePath,
        result.error
      )
    }
    if (!result.ok && result.kind === "error") {
      throw result.error
    }
    // Cuarentena pendiente: la corrida anterior no se perdió, hay que decidir.
    const corrupt = await this.corruptStateFiles()
    if (corrupt.length > 0) {
      throw new StateCorruptionError(
        `Estado corrupto pendiente en ${path.dirname(this.paths.statePath)}: ${corrupt.join(", ")}. ` +
        `Restaurá state.json desde ese archivo (o borralo) para continuar; "oficina init --force-new-run" crea una corrida nueva.`,
        this.paths.statePath,
        new Error("state.json en cuarentena")
      )
    }
    // No existe: crear estado nuevo. Bajo lock propio y releyendo, para que
    // dos procesos no creen dos corridas y uno pise lo que el otro ya escribió.
    return withLock(path.join(this.paths.officeDir, ".state-create.lock"), async () => {
      if (exists(this.paths.statePath)) {
        const current = await readJson<unknown>(this.paths.statePath)
        if (current.ok) return migrateState(current.value, this.limits)!
      }
      const state = createRun(objective ?? "", shortId("run"), this.limits)
      await this.saveState(state)
      return state
    })
  }

  async saveState(state: OfficeState): Promise<void> {
    // Las otras sesiones deciden si esta corrida sigue viva por esta fecha.
    state.updatedAt = nowIso(this.options.clock)
    await writeJsonAtomic(this.paths.statePath, state)
  }

  async loadRoster(runId: string): Promise<Roster> {
    return this.rosterStore.load(runId)
  }

  /** Carga el runId más reciente desde el archivo de estado, si existe. */
  async loadLatestRunId(): Promise<string | null> {
    const result = await readJson<{ runId?: string }>(this.paths.statePath)
    if (result.ok && result.value?.runId) {
      return result.value.runId
    }
    return null
  }

  async saveRoster(roster: Roster): Promise<void> {
    await this.rosterStore.save(roster)
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Catálogo y fichas
  // ───────────────────────────────────────────────────────────────────────────

  /** Catálogo de agency-agents (cacheado) + agentes dinámicos de factory. */
  async catalog(): Promise<CatalogAgent[]> {
    if (this.catalogCache) return this.catalogCache
    if (this.options.catalog) {
      this.catalogCache = this.options.catalog
      return this.catalogCache
    }
    const root = this.options.agencyRoot ?? this.defaultAgencyRoot()
    let baseCatalog: CatalogAgent[] = []
    if (root) {
      try {
        baseCatalog = await scanCatalog({ root })
      } catch (err) {
        log.warn("no se pudo escanear el catálogo", { root, error: String(err) })
      }
    }
    // Cargar agentes dinámicos creados por la factory
    const dynamicAgents = await loadDynamicAgents(this.paths.projectRoot, this.agentsDir)
    this.catalogCache = [...baseCatalog, ...dynamicAgents]
    return this.catalogCache
  }

  private defaultAgencyRoot(): string | undefined {
    const candidates = [
      path.join(this.paths.projectRoot, "agency-agents"),
      path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", "agency-agents"),
    ]
    return candidates.find((c) => exists(c))
  }

  /**
   * Resuelve un rol a una ficha.
   *
   * Catálogo primero; si la cobertura es baja, factory. El resultado queda
   * registrado en el roster como agente desplegado.
   */
  async resolveFicha(input: {
    role: string
    capabilities: string[]
    scope?: { mayTouch?: string[]; forbidden?: string[] }
    canDelegate?: boolean
    delegateBudget?: number
    peers?: string[]
    objective?: string
    mission?: string
  }): Promise<{
    ficha: Ficha
    source: "agency-agents" | "factory"
    coverage: number
    /** Por qué se eligió este agente y qué le falta cubrir. */
    match?: CatalogMatch
    /** Alternativas válidas, por si elCommander quiere repartir carga. */
    alternatives: CatalogMatch[]
    /** El panel completo: primario + complementos + huecos. */
    panel?: RolePanel
  }> {
    const catalog = await this.catalog()
    const { match, needsFactory, panel } = resolveRole(
      catalog,
      input.capabilities,
      this.limits.minCatalogCoverage,
    )
    const alternatives = rankCandidates(catalog, input.capabilities, 5).filter(
      (m) => m.agent.slug !== match?.agent.slug,
    )

    if (match && !needsFactory) {
      const ficha: Ficha = {
        id: shortId("e"),
        role: match.agent.slug,
        displayName: match.agent.displayName,
        source: {
          kind: "agency-agents",
          division: match.agent.division,
          path: match.agent.path,
          sourcePrompt: match.agent.sourcePrompt,
          vibe: match.agent.vibe,
          missions: match.agent.missions,
          deliverables: match.agent.deliverables,
          rules: match.agent.rules,
        },
        // Las capabilities vienen del cuerpo del agente, no del nombre: son
        // su especialidad real (Core Mission + Advanced + Deliverables).
        capabilities: match.agent.capabilities.slice(0, 24),
        tools: ["read", "glob", "grep", "edit", "write", "bash"],
        scope: {
          mayTouch: input.scope?.mayTouch ?? ["**"],
          forbidden: input.scope?.forbidden ?? ["**/*.env", "**/*.env.*"],
        },
        canDelegate: input.canDelegate ?? false,
        delegateBudget: input.delegateBudget ?? 0,
        peers: input.peers ?? [],
        mustNot: [
          "no editar archivos fuera de may_touch",
          "no tocar archivos de forbidden",
          "no aprobar tu propio trabajo",
        ],
        onFinish: "idle-join",
        escalateTo: "integrator",
      }
      return { ficha, source: "agency-agents", coverage: match.coverage, match, alternatives, panel }
    }

    const ficha = createFicha({
      role: input.role,
      displayName: input.role,
      capabilities: input.capabilities,
      scope: input.scope,
      canDelegate: input.canDelegate,
      delegateBudget: input.delegateBudget,
      peers: input.peers,
      objective: input.objective,
      mission: input.mission,
    })
    this.candidates.record(ficha.role, nowIso(this.options.clock))
    return { ficha, source: "factory", coverage: match?.coverage ?? 0, match, alternatives, panel }
  }

  /**
   * Arranca un subagente.
   *
   * Uses the HostAdapter to spawn a subagent on the platform.
   * Falls back to legacy spawner/client for backward compatibility.
   */
  async spawnAgent(
    sessionID: string,
    agentName: string,
    prompt: string,
    description: string,
    req?: { agentId?: string; cardId?: string | null },
  ): Promise<boolean | string> {
    // NEW: Use HostAdapter v2 if available
    if (this.hostHas('canSpawnSubagents') && this.hostHas('canPromptSession') && this.hostHas('canGetModel')) {
      try {
        // Get model config for inheritance
        const modelConfig = await this.hostGetModel()

        const subagentConfig: SubagentConfig = {
          name: agentName,
          description,
          systemPrompt: prompt, // The prompt contains the full briefing
          prompt: '', // Will be sent via promptSession after creation
          cwd: this.paths.projectRoot,
          model: modelConfig,
          parentSessionId: sessionID,
          cardId: req?.cardId ?? undefined,
          metadata: { oficina: { agent: agentName, description } },
        }

        const subagent = await this.hostSpawnSubagent(subagentConfig)

        // Bindear ANTES del prompt: el worker corre dentro de esa llamada y sin
        // binding no lo cubre el guard de scope.
        const { agentId, cardId } = req ?? {}
        let leased = false
        if (agentId) {
          await this.runUnderLock(async (fresh) => {
            this.bindSession(fresh, subagent.sessionId, agentId, cardId ?? null)
            await this.saveState(fresh)
          })
          if (cardId && (await this.leases.holder(cardId)) !== agentId) {
            leased = !!(await this.leases.acquire(cardId, agentId))
          }
        }

        if (agentId && cardId) await this.claimSeatedCard(agentId, cardId, subagent.sessionId)

        try {
          const result = await this.hostPromptSession(subagent.sessionId, prompt)
          if (result?.status === "failed") {
            throw new Error(result.error ?? "la sesión del subagente terminó en failed")
          }
        } catch (err) {
          if (agentId) {
            await this.runUnderLock(async (fresh) => {
              this.endSession(fresh, subagent.sessionId)
              await this.saveState(fresh)
            })
            if (cardId && leased) await this.leases.release(cardId, agentId)
          }
          throw err
        }
        return subagent.sessionId
      } catch (err) {
        log.warn("host adapter spawn fallo, probando legacy", { agent: agentName, error: String(err) })
        // Fall through to legacy
      }
    }

    // LEGACY: Use spawner if available (OpenCode v2 entry point)
    if (this.options.spawner) {
      try {
        const res = await this.options.spawner({
          sessionID,
          agentName,
          prompt,
          description,
          agentId: req?.agentId,
          cardId: req?.cardId,
        })
        if (!res) return false

        const childSessionId =
          typeof res === "string"
            ? res
            : typeof res === "object" && res !== null && "id" in (res as Record<string, unknown>)
              ? String((res as Record<string, unknown>).id)
              : undefined

        if (childSessionId && req?.agentId) {
          await this.runUnderLock(async (fresh) => {
            this.bindSession(fresh, childSessionId, req.agentId!, req.cardId ?? null)
            await this.saveState(fresh)
          })
          if (req.cardId) {
            // Sentar un worker reclama su card. Un ticket todavía no sentó a nadie:
            // ahí la reclama `join`.
            if (!childSessionId.startsWith("ticket:")) await this.claimSeatedCard(req.agentId, req.cardId, childSessionId)
            await this.leases.acquire(req.cardId, req.agentId)
          }
        }
        return childSessionId ?? Boolean(res)
      } catch (err) {
        log.warn("el spawner del host fallo", { agent: agentName, error: String(err) })
        return false
      }
    }

    // LEGACY: OpenCode v1 client
    const client = this.options.client
    if (!client) return false

    const state = await this.loadState()
    if (state.halt) {
      log.warn("spawn rechazado: la corrida esta detenida", { reason: state.halt.reason })
      return false
    }

    try {
      await client.session.prompt({
        path: { id: sessionID },
        body: {
          parts: [
            {
              type: "subtask",
              prompt,
              description: description || `Oficina: ${agentName}`,
              agent: "general",
            },
          ],
        },
      })
      if (req?.agentId && req?.cardId) {
        await this.leases.acquire(req.cardId, req.agentId)
      }
      return true
    } catch (err) {
      log.warn("no se pudo arrancar el subagente", { agent: agentName, error: String(err) })
      return false
    }
  }

  /** Deja `in_progress` la card pendiente de un worker recién sentado (C05). */
  private async claimSeatedCard(agentId: string, cardId: string, sessionId: string): Promise<void> {
    const state = await this.loadState()
    const card = state.cards[cardId]
    if (!card || (card.state !== "todo" && card.state !== "rework")) return
    const claimed = await this.claimCard(state, agentId, cardId, sessionId)
    if (!claimed.ok) log.warn("la card quedó sin reclamar", { card: cardId, agent: agentId, reason: claimed.reason })
  }

  /* ────────────────────────────────────────────────────────────────────────────
   * Freno de emergencia
   * ──────────────────────────────────────────────────────────────────────────── */

  /**
   * Detiene la corrida.
   *
   * El freno tiene que existir por una razon concreta: una malla de agentes
   * que se auto-continua puede quedarse quemando tokens y tokens hasta
   * que se agota el presupuesto, sin que nadie lo note. Un freno explicito
   * convierte eso en una decision de una persona.
   *
   * Con el freno puesto: el hook de auto-continuacion no reanuda, el
   * dispatcher no despacha, y la compilacion automatica del motor se
   * desactiva.
   */
  async halt(state: OfficeState, reason: string, by = "usuario"): Promise<OfficeState> {
    return this.withRunLock(state, async (freshState) => {
      freshState.halt = { reason, at: nowIso(this.options.clock), by }
      freshState.status = "paused"
      await this.saveState(freshState)
      Object.assign(state, freshState)
      log.warn("corrida detenida", { reason, by })
      return state
    })
  }

  /** Reanuda una corrida detenida. */
  async resume(state: OfficeState): Promise<OfficeState> {
    return this.withRunLock(state, async (freshState) => {
      if (!freshState.halt) {
        Object.assign(state, freshState)
        return state
      }
      freshState.halt = null
      if (freshState.status === "paused") transitionRun(freshState, "running")
      await this.saveState(freshState)
      Object.assign(state, freshState)
      log.info("corrida reanudada")
      return state
    })
  }

  /** ¿La corrida esta detenida? */
  isHalted(state: OfficeState): boolean {
    return state.halt !== null
  }

  /**
   * Construye el briefing de un agente para una card.
   *
   * El briefing es el contrato de información: qué sabe, qué no, qué tiene
   * que entregar y a quién escalar. Se valida antes de usarlo — si le falta
   * una sección requerida, el agente no arranca.
   *
   * El contexto sale del ledger de la corrida (`.oficina/context.md`), que
   * es lo que evita que un agente repita lo que ya se decidió.
   */
  buildBriefing(ficha: Ficha, card: Card, roster?: Roster, state?: OfficeState): Briefing {
    const peers = roster
      ? Object.values(roster.agents).filter((a) => a.id !== ficha.id && a.state !== "retired")
      : []
    const context = state?.context
    return buildBriefingContext({
      skills: installedSkills(this.paths.projectRoot),
      ficha,
      card,
      objective: state?.objective || card.title,
      knownDecisions: context?.decisions,
      knownConstraints: context?.constraints,
      builtPieces: context?.pieces,
      knownTraps: context?.traps,
      openQuestions: context?.open,
      peers,
      coordinatorId: ficha.escalateTo,
    })
  }

  /**
   * Despliega un agente: lo registra en el roster y escribe su briefing.
   *
   * El briefing se materializa en 4 archivos: `ficha.md`, `misiones.md`,
   * `protocolo.md` y `bus.md`. El agente **no arranca sin `misiones.md`**.
   */
  async deploy(ficha: Ficha, card?: Card, roster?: Roster, state?: OfficeState): Promise<RosterEntry> {
    const runId = state?.runId ?? (await this.loadLatestRunId()) ?? shortId("run")
    const currentRoster = roster ?? (await this.loadRoster(runId))
    const entry = await this.rosterStore.upsert(currentRoster, ficha, "deployed")
    await this.saveRoster(currentRoster)

    const dir = path.join(this.paths.fichasDir, ficha.id)
    await ensureDir(dir)

    const target = card ?? PLACEHOLDER_CARD(ficha.id)
    const briefing = this.buildBriefing(ficha, target, currentRoster, state)
    for (const artifact of briefing.artifacts) {
      await writeAtomic(path.join(dir, artifact.filename), artifact.content)
    }
    await writeAtomic(path.join(dir, "briefing.md"), renderBriefing(briefing))

    entry.fichaPath = path.join(dir, "ficha.md")
    await this.saveRoster(currentRoster)
    return entry
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Cards
  // ───────────────────────────────────────────────────────────────────────────

  /** Valida y persiste un plan propuesto por el modelo. */
  async savePlan(
    state: OfficeState,
    cards: Array<{
      id?: string
      title: string
      type: CardType
      role?: string
      requiredCapabilities?: string[]
      scope?: { mayTouch?: string[]; forbidden?: string[] }
      acceptance: string[]
      gate: string
      dependsOn?: string[]
    }>,
    options?: { mode?: "full" | "lite" | "auto"; maxParallelAgents?: number; maxAgents?: number; objective?: string; root?: string },
  ): Promise<OfficeState> {
    return this.withRunLock(state, async (freshState) => {
      const assigned: Card[] = []

      // Un plan nuevo sobre una corrida terminada o detenida empieza de cero:
      // cards, evidencia, asientos y leases anteriores no satisfacen al nuevo.
      const finished =
        Object.keys(freshState.cards).length > 0 &&
        (freshState.status === "delivered" || freshState.status === "abandoned" || isRunComplete(freshState))
      if (finished || freshState.halt) {
        await this.startCleanRun(freshState)
      } else {
        const active = this.countActiveWorkers(freshState)
        if (active > 0) throw new ActiveWorkersError(active)
        // Nadie ocupa cupo, pero un id de card reutilizado volvería a dárselo
        // a los asientos de las cards cerradas.
        for (const id of Object.keys(freshState.sessions)) this.releaseSession(freshState, id)
        freshState.reservationLedger = undefined
        freshState.reservations = undefined
        freshState.tickets = undefined
      }
      if (options?.objective) freshState.objective = options.objective
      if (options?.root) freshState.gateRoot = options.root

      for (const [index, raw] of cards.entries()) {
        const id = raw.id ?? `T-${String(index).padStart(2, "0")}`
        const card: Card = {
          id,
          title: raw.title,
          type: raw.type,
          ...(raw.role ? { role: roleSlug(raw.role) } : {}),
          state: "todo",
          owner: null,
          reviewer: null,
          requiredCapabilities: raw.requiredCapabilities ?? [],
          scope: {
            mayTouch: raw.scope?.mayTouch ?? ["**"],
            forbidden: raw.scope?.forbidden ?? ["**/*.env", "**/*.env.*"],
          },
          acceptance: raw.acceptance,
          gate: raw.gate,
          dependsOn: raw.dependsOn ?? [],
          attempts: 0,
          rejections: 0,
          artifacts: path.join(this.officeRel, "artifacts", id),
          result: null,
          helpRequests: [],
          helpHops: 0,
        }
        // Un id reutilizado para otro trabajo (o con restos en disco) no
        // hereda la evidencia anterior. La misma card re-planificada, sí.
        const previous = freshState.cards[id]
        const sameWork =
          previous && previous.title === card.title && JSON.stringify(previous.acceptance) === JSON.stringify(card.acceptance)
        if (!sameWork) await this.archiveCard(id)
        freshState.cards[id] = card
        if (!freshState.order.includes(id)) {
          freshState.order.push(id)
        }
        assigned.push(card)
      }

      // Modo de ejecución: auto-triage determinístico, o explícito vía mode.
      {
        const requested = normalizeModeArg(options?.mode)
        const triage =
          requested === "auto"
            ? shouldUseLite({ objective: freshState.objective, cards: cards.map((c) => ({ acceptance: c.acceptance, scope: c.scope })) })
            : { useLite: requested === "lite", reason: `explícito (--${requested})` }
        freshState.mode = requested === "lite" || (requested === "auto" && triage.useLite) ? "lite" : "full"
        freshState.decisions.push({
          at: nowIso(this.options.clock),
          cardId: "—",
          decision: freshState.mode === "lite" ? "replan" : "approved",
          reason: `modo ${freshState.mode}: ${triage.reason}`,
          actor: "integrator",
        })
        if (freshState.mode === "lite") {
          await this.bus.send(CHANNELS.flow, {
            from: "integrator",
            to: ["integrator"],
            kind: "NOTICE",
            subject: "modo-lite",
            body: { mode: "lite", reason: triage.reason, objective: freshState.objective.slice(0, 160) },
          })
        }
      }

      // Tope de sesiones worker activas simultáneas. El flag
      // `--max-parallel-agents` del usuario manda (alias deprecado
      // `--maxagents` alimenta el mismo campo). Sin flag, default 2. El
      // coordinador/principal NO cuenta. `oficina_dispatch` y toda ruta de
      // spawn/revive clampan contra este valor.
      {
        const raw = options?.maxParallelAgents ?? options?.maxAgents
        const explicit =
          typeof raw === "number" && Number.isFinite(raw)
            ? Math.max(1, Math.min(14, Math.floor(raw)))
            : undefined
        const cap = explicit ?? DEFAULT_MAX_PARALLEL_AGENTS
        freshState.maxParallelAgents = cap
        freshState.maxAgents = cap // alias: mismo valor persistido
        const origin =
          explicit !== undefined
            ? options?.maxParallelAgents != null
              ? "explícito (--max-parallel-agents)"
              : "explícito (--maxagents deprecado)"
            : "default 2 (sin flag)"
        freshState.decisions.push({
          at: nowIso(this.options.clock),
          cardId: "—",
          decision: "approved",
          reason: `max-parallel-agents ${String(cap)}: ${origin}`,
          actor: "integrator",
        })
        if (explicit === undefined) {
          await this.bus.send(CHANNELS.flow, {
            from: "integrator",
            to: ["integrator"],
            kind: "NOTICE",
            subject: "max-parallel-agents-default",
            body: {
              maxParallelAgents: cap,
              note: "sin flag --max-parallel-agents: default 2 aplicado (coordinador excluido)",
              objective: freshState.objective.slice(0, 160),
            },
          })
        }
      }

      // Routing determinista de owner y reviewer.
      const roster = await this.loadRoster(freshState.runId)
      const catalog = await this.catalog()

      for (const card of assigned) {
        const streak = ownerStreak(freshState.cards, freshState.order, "", card.type)
        const route = routeCard(card, roster, catalog, { ownerStreak: streak })
        card.owner = route.owner?.id ?? null
        card.reviewer = route.reviewer?.id ?? null
        if (route.reason) {
          freshState.decisions.push({
            at: nowIso(this.options.clock),
            cardId: card.id,
            decision: "approved",
            reason: `routing: ${route.reason}`,
            actor: "integrator",
          })
        }
      }

      // El status de corrida pasa por la tabla de transiciones, no por
      // mutación directa: `planning -> running` es una transición válida, pero
      // saltarse la tabla hace que el invariante no sirva para nada.
      if (freshState.status === "planning") {
        transitionRun(freshState, "running")
      }
      await this.saveState(freshState)
      await this.saveRoster(roster)
      Object.assign(state, freshState)
      return state
    })
  }

  /**
   * Deja `state` como corrida nueva (runId nuevo, sin asientos, reservas,
   * tickets ni freno) y archiva lo de la anterior en `history/<runId>/`.
   * El coordinador se conserva: es la misma sesión planificando.
   */
  private async startCleanRun(state: OfficeState): Promise<void> {
    let target = path.join(this.paths.officeDir, "history", safeId(state.runId) || shortId("run"))
    // Un re-plan cortado a la mitad ya dejó cosas ahí: el reintento no las pisa.
    if (exists(target)) target = `${target}-${shortId("retry")}`
    // El bus también: un pedido sin ack retendría al mismo agentId en la corrida nueva.
    const sources = [
      this.paths.artifactsDir,
      path.join(this.paths.officeDir, "evidence"),
      this.paths.fichasDir,
      this.paths.leasesDir,
      ...Object.values(CHANNELS).map((channel) => path.join(this.paths.busDir, channel)),
      this.paths.inboxDir,
    ]
    for (const source of sources) {
      // Las entradas, no la carpeta: el lock de corrida vive en `leases/`.
      for (const name of await fs.readdir(source).catch(() => [] as string[])) {
        if (name.startsWith(".")) continue
        const into = path.join(target, path.relative(this.paths.officeDir, source))
        await ensureDir(into)
        await fs.rename(path.join(source, name), path.join(into, name))
        await markRemoved(path.join(source, name))
      }
    }
    const coordinator = state.coordinator && { ...state.coordinator, resumes: 0, notified: [] }
    // Los relevos de coordinación se conservan: son el registro de quién manda.
    const takeovers = state.decisions.filter((d) => d.decision === "takeover")
    // `undefined` en vez de borrar: quien llamó copia este objeto sobre el suyo.
    Object.assign(state, createRun(state.objective, shortId("run"), this.limits), {
      coordinator,
      decisions: takeovers,
      reservationLedger: undefined,
      gateRoot: undefined,
      reservations: undefined,
      tickets: undefined,
    })
  }

  /** Mueve evidencia, artefactos y lease de una card a `history/`. */
  private async archiveCard(cardId: string): Promise<void> {
    const safe = safeId(cardId)
    if (!safe) return
    const target = path.join(this.paths.officeDir, "history", shortId(safe))
    const sources: Array<[string, string]> = [
      [path.join(this.paths.artifactsDir, safe), "artifacts"],
      [path.join(this.paths.officeDir, "evidence", `${safe}.json`), "evidence.json"],
      [path.join(this.paths.leasesDir, `${safe}.json`), "lease.json"],
    ]
    for (const [source, name] of sources) {
      if (!exists(source)) continue
      await ensureDir(target)
      await fs.rename(source, path.join(target, name))
      if (name !== "artifacts") await markRemoved(source)
    }
  }

  /** Elige y reclama la próxima card para un agente dado. */
  async claimNext(
    state: OfficeState,
    agentId: string,
    sessionId?: string,
  ): Promise<{ card: Card | null; reason: string; state: OfficeState }> {
    if (state.halt) {
      return { card: null, reason: `la corrida está detenida: ${state.halt.reason}`, state }
    }

    return this.withRunLock(state, async (freshState): Promise<{ card: Card | null; reason: string; state: OfficeState }> => {
      if (freshState.halt) {
        Object.assign(state, freshState)
        return { card: null, reason: `la corrida está detenida: ${freshState.halt.reason}`, state: freshState }
      }

      // Validar agente en roster
      const roster = await this.loadRoster(freshState.runId)
      const agentCheck = this.assertAgentInRoster(roster, agentId)
      if (!agentCheck.ok) {
        Object.assign(state, freshState)
        return { card: null, reason: (agentCheck.reason ?? "agente no válido"), state: freshState }
      }

      const next = selectNextCard(freshState, agentId)
      if (!next.card) {
        Object.assign(state, freshState)
        return { card: null, reason: next.reason, state: freshState }
      }

      const card = next.card

      // Revalidar que la card sigue elegible (estado, dependencias, owner)
      if (card.state !== "todo" && card.state !== "rework" && card.state !== "in_progress") {
        Object.assign(state, freshState)
        return { card: null, reason: `la card ${card.id} ya no es elegible (estado: ${card.state})`, state: freshState }
      }
      if (card.dependsOn.some((dep) => freshState.cards[dep]?.state !== "done")) {
        Object.assign(state, freshState)
        return { card: null, reason: `la card ${card.id} tiene dependencias no satisfechas`, state: freshState }
      }

      const lease = await this.leases.acquire(card.id, agentId)
      if (!lease) {
        Object.assign(state, freshState)
        return { card: null, reason: `la card ${card.id} ya está tomada por otro agente`, state: freshState }
      }

      this.rosterStore.assign(roster, agentId, card.id)
      await this.saveRoster(roster)

      let activeCard = card
      if (card.state !== "in_progress") {
        activeCard = transitionCard(freshState, card.id, "in_progress", { owner: agentId })
      } else {
        card.owner = agentId
        card.updatedAt = new Date().toISOString()
        activeCard = card
      }
      if (sessionId) this.bindSession(freshState, sessionId, agentId, card.id)
      await this.saveState(freshState)

      // Validar binding de sesión
      if (sessionId) {
        const bindingCheck = this.assertSessionBinding(freshState, sessionId, agentId, card.id)
        if (!bindingCheck.ok) {
          Object.assign(state, freshState)
          return { card: null, reason: bindingCheck.reason, state: freshState }
        }
      }

      await this.bus.send(CHANNELS.flow, {
        from: agentId,
        to: ["integrator"],
        kind: "CLAIM",
        subject: card.id,
        body: { card: card.id, title: card.title },
        idempotencyKey: `claim:${card.id}:${agentId}:${card.attempts}`,
      })

      Object.assign(state, freshState)
      return { card: activeCard, reason: next.reason, state: freshState }
    })
  }

  /** Asocia una sesión con un agente y una card. Lo usa el guard de scope. */
  bindSession(
    state: OfficeState,
    sessionId: string,
    agentId: string,
    cardId: string | null,
    kind: SeatKind = "work",
  ): void {
    const existing = state.sessions[sessionId]
    state.sessions[sessionId] = {
      ...existing,
      kind,
      agentId,
      cardId,
      released: undefined,
      // Otra card es otra entrega.
      ...(existing && existing.cardId !== cardId ? { assistOrdered: undefined } : {}),
      updatedAt: nowIso(this.options.clock),
      autoResumes: existing?.autoResumes ?? 0,
    }
  }

  /** Libera el binding de una sesión (cardId = null). Usado para liberar el scope del agente director. */
  releaseSession(state: OfficeState, sessionId: string): void {
    const existing = state.sessions[sessionId]
    if (existing) {
      state.sessions[sessionId] = {
        ...existing,
        cardId: null,
        released: true,
        updatedAt: nowIso(this.options.clock),
      }
    }
  }

  /**
   * Cuenta los workers ACTIVOS de la corrida: toda sesión worker viva (con o
   * sin cardId) MÁS las reservas en vuelo. El coordinador/principal NO está
   * en `sessions` (nunca se le hace bind), así que no cuenta.
   */
  countActiveWorkers(state: OfficeState): number {
    // Un binding sobre una card cerrada o escalada ya no ocupa slot (se
    // conserva: el guard de scope sigue aplicando a esa sesión).
    const busy = Object.values(state.sessions).filter((binding) => {
      // Liberado con `releaseSession`: ya no ocupa cupo.
      if (binding.released) return false
      const cardState = binding.cardId ? state.cards[binding.cardId]?.state : undefined
      return cardState !== "done" && cardState !== "escalated" && cardState !== "blocked_escalated"
    })
    return busy.length + totalReservations(state, this.now())
  }

  /**
   * Reserva atómica de slots de worker bajo lock de corrida.
   *
   * Une conteo + reserva en una sola operación transaccional: cuenta workers
   * activos (bindings + reservas en vuelo) contra el tope persistido
   * (`maxParallelAgents`, alias `maxAgents`, default 2) y devuelve cuántos
   * slots concede (0..requested).
   *
   * Cada llamada es dueña de una reserva identificada por `reservationId`: la
   * reserva se anota en `state.reservationLedger[reservationId]` y sólo
   * `commitReservations(reservationId)` la libera. Dos dispatches solapados
   * tienen ids distintos, así que el commit de uno nunca pisa la reserva del
   * otro (a diferencia del contador global anterior, que `commit` ponía a 0).
   *
   * @param requested slots pedidos.
   * @param reservationId id de la reserva (el dispatch genera uno por corrida).
   * @returns número de slots concedidos (el caller debe spawnear tantos).
   */
  async reserveWorkerSlots(requested: number, reservationId?: string): Promise<number> {
    const rid = reservationId ?? LEGACY_RESERVATION_ID
    // Serializa in-process (withLock no garantiza orden en el mismo proceso
    // porque el mkdir-lock se crea y borra muy rápido). El file-lock sigue
    // cubriendo el caso multi-proceso.
    const run = this.reservationTail.then(() => this.#reserveWorkerSlotsLocked(requested, rid))
    this.reservationTail = run.catch(() => undefined)
    return run
  }

  async #reserveWorkerSlotsLocked(requested: number, rid: string): Promise<number> {
    const state = await this.loadState()
    return this.withRunLock(state, async (fresh) => {
      const cap = fresh.maxParallelAgents ?? fresh.maxAgents ?? DEFAULT_MAX_PARALLEL_AGENTS
      const active = this.countActiveWorkers(fresh)
      const available = Math.max(0, cap - active)
      const grant = Math.max(0, Math.min(Math.floor(requested), available))
      if (grant > 0) {
        // Migrar el contador global legacy (número) al ledger la primera vez,
        // para no perder reservas viejas al empezar a usar el ledger.
        const ledger: Record<string, number> = { ...(fresh.reservationLedger ?? {}) }
        if (!fresh.reservationLedger && typeof fresh.reservations === "number" && fresh.reservations > 0) {
          ledger[LEGACY_RESERVATION_ID] = fresh.reservations
        }
        ledger[rid] = (ledger[rid] ?? 0) + grant
        fresh.reservationLedger = ledger
        delete fresh.reservations
        await this.saveState(fresh)
      }
      return grant
    })
  }

  /**
   * Confirma (libera) las reservas de un dispatch.
   *
   * Con `reservationId`: libera SOLO esa entrada del ledger — las reservas de
   * otros dispatches solapados quedan intactas. Sin id (legacy): libera todo,
   * para compatibilidad con corridas viejas.
   *
   * Las sesiones reales ya materializadas quedan en `sessions` (cuentan como
   * activas); las que fallaron no dejan binding y su reserva se libera acá.
   */
  async commitReservations(reservationId?: string): Promise<void> {
    const state = await this.loadState()
    await this.withRunLock(state, async (fresh) => {
      if (reservationId) {
        const ledger = fresh.reservationLedger
        if (ledger && Object.prototype.hasOwnProperty.call(ledger, reservationId)) {
          delete ledger[reservationId]
          if (Object.keys(ledger).length === 0) delete fresh.reservationLedger
          await this.saveState(fresh)
        }
        return
      }
      // Legacy: sin id libera todo.
      if (fresh.reservationLedger) {
        delete fresh.reservationLedger
        await this.saveState(fresh)
      } else if (typeof fresh.reservations === "number" && fresh.reservations !== 0) {
        fresh.reservations = 0
        await this.saveState(fresh)
      }
    })
  }

  /**
   * Ejecuta `fn` bajo el lock de corrida con estado FRESCO recién cargado.
   *
   * Lo usa `oficina_dispatch` para que la secuencia reserve → dispatch/save
   * ocurra bajo el MISMO lock: el guardado del dispatch nunca pisa reservas ni
   * estado escrito por otro dispatch intercalado (recarga fresco antes de
   * persistir).
   */
  async runUnderLock<T>(fn: (freshState: OfficeState) => Promise<T>): Promise<T> {
    const state = await this.loadState()
    return this.withRunLock(state, fn)
  }

  /**
   * Termina un worker: borra su binding del todo (libera el slot). Se usa
   * cuando la sesión del worker terminó/falló/canceló.
   */
  endSession(state: OfficeState, sessionId: string): void {
    delete state.sessions[sessionId]
  }

  /**
   * Retira el asiento de una sesión que terminó. Un worker que entregó conserva
   * identidad, bus y mesa como ayudante (C13): sin cupo y sin escritura.
   * Cualquier otro asiento se borra.
   */
  retireSeat(state: OfficeState, sessionId: string): Promise<void> {
    const seat = state.sessions[sessionId]
    if (!seat) return Promise.resolve()
    const cardState = seat.cardId ? state.cards[seat.cardId]?.state : undefined
    const delivered = (seat.kind ?? "work") === "work" && (cardState === "review" || cardState === "done")
    if (delivered) {
      state.sessions[sessionId] = { ...seat, kind: "help", released: true, updatedAt: nowIso(this.options.clock) }
    } else {
      this.endSession(state, sessionId)
    }
    if ((seat.kind ?? "work") !== "work" || !seat.cardId) return Promise.resolve()
    // El asiento ya cambió arriba: quien no espera la promesa solo pierde el aviso.
    return this.leases.release(seat.cardId, seat.agentId).then(
      () => undefined,
      (error: unknown) => log.warn("no se pudo liberar el lease", { card: seat.cardId, error: String(error) }),
    )
  }

  /** Card en curso de una sesión. */
  sessionCard(state: OfficeState, sessionId: string): Card | undefined {
    const binding = state.sessions[sessionId]
    if (!binding?.cardId) return undefined
    return state.cards[binding.cardId]
  }

  /** Wrapper para ejecutar mutaciones bajo el lock de corrida. */
  private async withRunLock<T>(_state: OfficeState, fn: (freshState: OfficeState) => Promise<T>): Promise<T> {
    // Un nombre fijo: un re-plan cambia el `runId` con escritores esperando.
    const runLockPath = path.join(this.paths.leasesDir, ".run.lock")
    return withLock(runLockPath, async () => {
      const freshState = await this.loadState()
      return fn(freshState)
    })
  }

  /** Valida que la sesión esté bindeada al agente y card correctos. */
  private assertSessionBinding(
    state: OfficeState,
    sessionId: string,
    agentId: string,
    cardId: string
  ): { ok: boolean; reason: string } {
    const binding = state.sessions[sessionId]
    if (!binding) {
      return { ok: false, reason: `sesión ${sessionId} no tiene binding` }
    }
    if (binding.agentId !== agentId) return { ok: false, reason: `sesión ${sessionId} bindeada a ${binding.agentId}, no a ${agentId}` }
    if (binding.cardId !== cardId) return { ok: false, reason: `sesión ${sessionId} bindeada a card ${binding.cardId}, no a ${cardId}` }
    return { ok: true, reason: "" }
  }

  /** Escribe el artefacto de bloqueo con el historial de intentos. */
  private async writeBlockedArtifact(
    cardId: string,
    reason: string,
    history: Array<{ at: string; fingerprint: string; message: string }>,
  ): Promise<void> {
    const dir = cardDir(this.paths, cardId)
    await ensureDir(dir)
    const lines = [
      `# ${cardId} — BLOCKED_ESCALATED`,
      "",
      `**Causa raíz:** ${reason}`,
      `**Fecha:** ${nowIso(this.options.clock)}`,
      "",
      "## Historial de intentos",
      "",
      "| # | Fingerprint | Error (200c) | At |",
      "|---|-------------|--------------|----|",
      ...history.map(
        (h, i) => `| ${i + 1} | ${h.fingerprint} | ${h.message.replace(/\|/g, "\\|")} | ${h.at} |`,
      ),
      "",
      "## Qué hacer",
      "",
      "- El resto del DAG sigue avanzando: esta card es terminal y no es elegible en `selectNextCard`.",
      "- Para rearmar: revisar `review.md`/`gates.md`, corregir la causa raíz y reasignar con `oficina_assign` tras un replan.",
      "- No reintentar con el mismo error: el fingerprint demuestra que ya se intentó `n` veces.",
    ]
    await writeAtomic(path.join(dir, "blocked.md"), lines.join("\n"))
  }

  /** Valida que el agente exista en el roster. */
  private assertAgentInRoster(roster: Roster, agentId: string): { ok: boolean; reason: string } {
    if (!roster.agents[agentId]) return { ok: false, reason: `agente ${agentId} no está desplegado en esta corrida` }
    return { ok: true, reason: "" }
  }

  /**
   * Asigna reviewer a las cards que tienen owner pero reviewer=null.
   *
   * ## Por qué existe
   *
   * El routing de savePlan corre cuando el roster está VACÍO (los agentes
   * todavía no existen): deja reviewer=null en todas las cards. El dispatch
   * después materializa los agentes pero no vuelve a rutear, así que el
   * review quedaba estructuralmente imposible: submitReview exigía
   * `card.reviewer === reviewerId` y ese campo era null para siempre.
   *
   * Este método es la segunda mitad del routing: corre DESPUÉS del dispatch,
   * con el roster completo, y cierra el hueco.
   */
  async assignReviewers(state: OfficeState): Promise<string[]> {
    return this.withRunLock(state, async (freshState) => {
      const roster = await this.loadRoster(freshState.runId)
      if (Object.keys(roster.agents).length === 0) {
        Object.assign(state, freshState)
        return []
      }

      const catalog = await this.catalog()
      const assigned: string[] = []

      for (const id of freshState.order) {
        const card = freshState.cards[id]
        if (!card || !card.owner || card.reviewer) continue

        const streak = ownerStreak(freshState.cards, freshState.order, "", card.type)
        const route = routeCard(card, roster, catalog, { ownerStreak: streak })
        // El router garantiza reviewer !== su propio owner, pero el owner que
        // él eligió puede diferir del owner actual de la card: se revalida.
        if (route.reviewer && route.reviewer.id !== card.owner) {
          card.reviewer = route.reviewer.id
          assigned.push(`${id} → ${route.reviewer.id}`)
        }
      }

      if (assigned.length > 0) await this.saveState(freshState)
      Object.assign(state, freshState)
      return assigned
    })
  }


  /** Reclama una card específica (claim proactivo del pool idle). */
  async claimCard(
    state: OfficeState,
    agentId: string,
    cardId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; reason: string }> {
    return this.withRunLock(state, async (freshState) => {
      if (freshState.halt) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la corrida está detenida: ${freshState.halt.reason}` }
      }
      const card = freshState.cards[cardId]
      if (!card) {
        Object.assign(state, freshState)
        return { ok: false, reason: `no existe la card ${cardId}` }
      }

      // Validar agente en roster
      const roster = await this.loadRoster(freshState.runId)
      const agentCheck = this.assertAgentInRoster(roster, agentId)
      if (!agentCheck.ok) {
        Object.assign(state, freshState)
        return { ...agentCheck, reason: agentCheck.reason ?? "agente no válido" }
      }

      // Si la card ya tiene owner, solo ÉSE puede reclamarla (reclaim tras rework)
      if (card.owner && card.owner !== agentId) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la card ${cardId} pertenece a ${card.owner}, no a ${agentId}` }
      }

      // Validar elegibilidad ANTES de acquire (evita lease innecesario)
      if (card.state !== "todo" && card.state !== "rework" && card.state !== "in_progress") {
        Object.assign(state, freshState)
        return { ok: false, reason: `la card ${cardId} está en estado ${card.state}, no se puede reclamar` }
      }

      // C05: un dependiente no se empieza antes (lo ya empezado se puede retomar).
      const pending = card.state === "in_progress" ? [] : pendingDependencies(freshState, card)
      if (pending.length > 0) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la card ${cardId} tiene dependencias sin terminar: ${pending.join(", ")}` }
      }

      // El lease se verifica: un doble claim es el diagnóstico más específico
      const lease = await this.leases.acquire(cardId, agentId)
      if (!lease) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la card ${cardId} ya está tomada por otro agente` }
      }

      this.rosterStore.assign(roster, agentId, cardId)
      await this.saveRoster(roster)

      if (card.state !== "in_progress") {
        transitionCard(freshState, cardId, "in_progress", { owner: agentId })
      } else {
        card.owner = agentId
        card.updatedAt = new Date().toISOString()
      }
      if (sessionId) this.bindSession(freshState, sessionId, agentId, cardId)
      await this.saveState(freshState)

      // Validar binding de sesión si se proveyó
      if (sessionId) {
        const bindingCheck = this.assertSessionBinding(freshState, sessionId, agentId, cardId)
        if (!bindingCheck.ok) {
          Object.assign(state, freshState)
          return { ...bindingCheck, reason: bindingCheck.reason ?? "binding inválido" }
        }
      }

      Object.assign(state, freshState)
      return { ok: true, reason: `card ${cardId} reclamada` }
    })
  }

  /** Envía el trabajo de una card a review. */
  async submitWork(
    state: OfficeState,
    cardId: string,
    agentId: string,
    payload: { handoff: string; evidence?: string },
    sessionId?: string,
  ): Promise<{ ok: boolean; reason: string }> {
    return this.withRunLock(state, async (freshState) => {
      if (freshState.halt) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la corrida está detenida: ${freshState.halt.reason}` }
      }
      const card = freshState.cards[cardId]
      if (!card) {
        Object.assign(state, freshState)
        return { ok: false, reason: `no existe la card ${cardId}` }
      }
      if (card.owner !== agentId) {
        Object.assign(state, freshState)
        return { ok: false, reason: `la card ${cardId} no la tiene ${agentId} (owner: ${card.owner})` }
      }

      // Validar agente en roster
      const roster = await this.loadRoster(freshState.runId)
      const agentCheck = this.assertAgentInRoster(roster, agentId)
      if (!agentCheck.ok) {
        Object.assign(state, freshState)
        return agentCheck
      }

      // Validar binding de sesión
      if (sessionId) {
        const bindingCheck = this.assertSessionBinding(freshState, sessionId, agentId, cardId)
        if (!bindingCheck.ok) {
          Object.assign(state, freshState)
          return bindingCheck
        }
      }

      const dir = cardDir(this.paths, cardId)
      await ensureDir(dir)
      await writeAtomic(path.join(dir, "handoff.md"), payload.handoff)
      if (payload.evidence) {
        await writeAtomic(path.join(dir, "evidence.md"), payload.evidence)
      } else {
        const hasEvidence = await readText(path.join(dir, "evidence.md"))
        if (!hasEvidence) {
          await writeAtomic(
            path.join(dir, "evidence.md"),
            `# Evidencia — ${cardId}\n\n(pendiente: el owner no adjuntó evidencia)\n`,
          )
        }
      }

      delete card.approval // una entrega nueva necesita un review nuevo
      // Reentregar una card que ya está en review solo actualiza la entrega.
      if (card.state !== "review") transitionCard(freshState, cardId, "review")
      await this.saveState(freshState)
      await this.saveRoster(roster)
      Object.assign(state, freshState)
      return { ok: true, reason: `card ${cardId} entregada a revisión` }
    })
  }

  /** Registra el veredicto del reviewer. */
  async submitReview(
    state: OfficeState,
    cardId: string,
    reviewerId: string,
    verdict: "approved" | "rejected",
    payload: { review: string; reason?: string },
    sessionId?: string,
  ): Promise<{ ok: boolean; reason: string; action: string }> {
    return this.withRunLock(state, async (freshState) => {
      if (freshState.halt) {
        return { ok: false, reason: `la corrida está detenida: ${freshState.halt.reason}`, action: "none" }
      }
      const card = freshState.cards[cardId]
      if (!card) return { ok: false, reason: `no existe la card ${cardId}`, action: "none" }

      // Validar agente en roster
      const roster = await this.loadRoster(freshState.runId)
      const agentCheck = this.assertAgentInRoster(roster, reviewerId)
      if (!agentCheck.ok) return { ...agentCheck, reason: agentCheck.reason ?? "agente no válido", action: "none" }

      // Validar que es EL reviewer asignado (no cualquiera del roster)
      // Sin reviewer asignado (plan sin despacho), lo asume quien no sea owner.
      if (card.reviewer !== reviewerId && card.reviewer) {
        return { ok: false, reason: `la card ${cardId} está asignada a ${card.reviewer}, no a ${reviewerId}`, action: "none" }
      }

      // Check self-review
      if (card.owner === reviewerId) {
        return {
          ok: false,
          reason: "el revisor no puede ser el owner de la card",
          action: "none",
        }
      }

      if (card.state !== "review") {
        return {
          ok: false,
          reason: `la card ${cardId} está en estado ${card.state}; solo se revisa una entrega. El owner (${card.owner ?? "sin owner"}) debe llamar oficina_submit primero`,
          action: "none",
        }
      }

      // El veredicto sale de un agente independiente: ni el coordinador ni un
      // asiento que edita o ayuda.
      const binding = sessionId ? freshState.sessions[sessionId] : undefined
      if (sessionId && freshState.coordinator?.sessionId === sessionId) {
        return { ok: false, reason: "el coordinador no puede revisar: llamá a un reviewer independiente", action: "none" }
      }
      if (binding && binding.agentId === reviewerId && (binding.kind ?? "work") !== "review") {
        return {
          ok: false,
          reason: `el binding de la sesión ${sessionId} es un asiento ${binding.kind ?? "work"}; solo un asiento review aprueba`,
          action: "none",
        }
      }
      if (binding && binding.agentId !== reviewerId) {
        return {
          ok: false,
          reason:
            `el binding de la sesión ${sessionId} es de ${binding.agentId}, no de ${reviewerId}. ` +
            `Llamá oficina_review desde otra sesión: la del reviewer o la del coordinador.`,
          action: "none",
        }
      }
      card.reviewer = reviewerId

      const dir = cardDir(this.paths, cardId)
      await ensureDir(dir)
      await writeAtomic(path.join(dir, "review.md"), payload.review)
      const owner = card.owner

      if (verdict === "approved") {
        recordApproval(card, payload.reason ?? "sin observaciones")
        card.approval = { by: reviewerId, at: nowIso(this.options.clock) }
        await this.saveState(freshState)
        Object.assign(state, freshState)
        return { ok: true, reason: "review APROBADO — falta el gate", action: "run_gates" }
      }

      delete card.approval
      recordRejection(card, payload.reason ?? "sin motivo declarado")
      // M2: cada rechazo queda en disco y le llega a quien tiene que corregirlo.
      const findings = path.join(dir, `findings-${card.rejections}.md`)
      await writeAtomic(findings, `# ${payload.reason ?? "sin motivo declarado"}\n\n${payload.review}\n`)
      if (owner) {
        await this.bus.send(CHANNELS.peer, {
          from: reviewerId,
          to: [owner],
          kind: "NOTICE",
          subject: cardId,
          body: {
            rejected: true,
            reason: payload.reason ?? "sin motivo declarado",
            findings: payload.review,
            file: path.relative(this.paths.projectRoot, findings).replace(/\\/g, "/"),
          },
        })
      }
      // Circuit breaker primero: 3 fallos idénticos o 5 intentos totales hacen la
      // card terminal BLOCKED_ESCALATED — no otra vuelta de rework.
      const failure = recordFailure(card, payload.reason ?? "rechazado por el reviewer")
      try {
        await recordFailureFingerprint(
          this.paths.officeDir,
          cardId,
          failure.verdict.fingerprint,
          payload.reason ?? "rechazado por el reviewer",
        )
      } catch {
        // best-effort
      }

      const decision = decideRetry(failure.card, this.limits)

      if (failure.verdict.blocked) {
        const reason = blockReason(failure.verdict.consecutive, failure.verdict.total)
        freshState.cards[cardId] = failure.card
        transitionCard(freshState, cardId, "blocked_escalated", {
          result: `${reason} — último fallo: ${(payload.reason ?? "").slice(0, 200)}`,
        })
        freshState.decisions.push({
          at: nowIso(this.options.clock),
          cardId,
          decision: "escalated",
          reason,
          actor: reviewerId,
        })
        await this.writeBlockedArtifact(cardId, reason, failure.card.failureHistory ?? [])
        await this.leases.remove(cardId, freshState.cards[cardId]!.owner ?? reviewerId)
        await this.bus.send(CHANNELS.flow, {
          from: reviewerId,
          to: ["integrator"],
          kind: "NOTICE",
          subject: cardId,
          body: { blocked_escalated: true, reason, fingerprint: failure.verdict.fingerprint },
        })
        await this.saveState(freshState)
        Object.assign(state, freshState)
        return { ok: true, reason, action: "blocked_escalated" }
      }

      if (decision.action === "escalate") {
        const prevOwner = failure.card.owner
        freshState.cards[cardId] = { ...failure.card, owner: null }
        transitionCard(freshState, cardId, "escalated", { result: failure.card.result, owner: null })
        freshState.escalations.push({
          id: shortId("esc"),
          cardId,
          at: nowIso(this.options.clock),
          cause: decision.reason,
          reason: "max-review-rejections",
          agentId: prevOwner,
          detail: decision.reason,
          createdAt: nowIso(this.options.clock),
          resolved: false,
          attempts: [{ iteration: failure.card.attempts, summary: `${failure.card.rejections} rejections` }],
          options: [
            { id: "o1", label: "Replanificar card", tradeoff: "Requiere rediseñar objetivos" },
            { id: "o2", label: "Reasignar a otro agente", tradeoff: "Pierde contexto previo" },
          ],
          recommendation: decision.instruction || decision.reason,
          status: "open",
        })
        if (prevOwner) {
          await this.leases.release(cardId, prevOwner)
        }
      } else {
        const nextOwner = decision.rotateOwner ? null : failure.card.owner
        if (decision.rotateOwner && failure.card.owner) {
          await this.leases.release(cardId, failure.card.owner)
        }
        freshState.cards[cardId] = failure.card
        transitionCard(freshState, cardId, "rework", { result: failure.card.result, owner: nextOwner })
      }
      freshState.decisions.push({
        at: nowIso(this.options.clock),
        cardId,
        decision: decision.action === "escalate" ? "escalated" : decision.action === "replan" ? "replan" : "rework",
        reason: decision.reason,
        actor: reviewerId,
      })
      await this.saveState(freshState)
      Object.assign(state, freshState)
      return { ok: true, reason: decision.instruction || decision.reason, action: decision.action }
    })
  }

  /**
   * Corre los gates de una card.
   *
   * ## Tres dimensiones, no una
   *
   * - **Tecnicas** (build, typecheck, lint, test, diff): el codigo esta sano.
   * - **Seguridad** (secretos): no hay credenciales en el arbol.
   * - **Requisitos** (verify): el objetivo del usuario esta cumplido, con
   *   evidencia enlazada a cada criterio de aceptacion.
   *
   * La tercera es la que falta en casi todos los sistemas de CI: un
   * proyecto puede pasar las dos primeras y tener la autenticacion mal
   * porque ningun test contemplaba ese escenario.
   */
  async runGates(state: OfficeState, cardId: string): Promise<GateResult> {
    const card = state.cards[cardId]
    if (!card) throw new Error(`no existe la card ${cardId}`)

    // Se detecta en cada corrida: la card pudo agregar scripts o tests.
    const codeRoot = path.resolve(this.paths.projectRoot, state.gateRoot ?? ".")
    // El diff es del repo entero; los scripts, del subproyecto.
    const tooling = {
      ...(await detectTooling(codeRoot)),
      hasGit: (await detectTooling(this.paths.projectRoot)).hasGit,
    }
    const hasGlobal = card.scope.mayTouch.some((s) => s.trim() === "**")
    let scope = hasGlobal
      ? ["."]
      : card.scope.mayTouch
          .map((s) => s.replace(/\/?\*\*.*$/, "").replace(/\/?\*.*$/, "").trim())
          .filter(Boolean)
    if (scope.length === 0 && card.scope.mayTouch.length > 0) {
      scope = ["."]
    }
    const runner = this.options.runner

    const technical = await runTechnicalGates(this.paths.projectRoot, tooling, runner, scope, card, codeRoot)
    // El guard anti-gate-verde-vacío vive en `runTechnicalGates` (fase test):
    // la oficina lo hereda por acá a propósito. No se reimplementa ni se
    // re-clasifica el resultado en este nivel, o habría dos verdades.
    const security = await runSecurityGate(this.paths.projectRoot, scope, runner)
    const requirements = await this.runRequirementGate(card)
    const result = consolidate(cardId, technical, security, requirements)

    const dir = cardDir(this.paths, cardId)
    await ensureDir(dir)
    const { renderGate } = await import("./gates.js")
    await writeAtomic(path.join(dir, "gates.md"), renderGate(result))
    // Memoria episódica: registrar los fallos de gate (los gates OK no se guardan).
    try {
      await recordGateOutcome(
        this.paths.officeDir,
        cardId,
        technical.map((t) => ({ phase: t.phase, outcome: t.outcome, exitCode: t.exitCode ?? null, output: t.output })),
      )
    } catch {
      // La memoria es best-effort: no bloquea el gate.
    }

    // Circuit breaker: un gate que falla por lo mismo 3 veces seguidas (o
    // la card acumula 5 intentos) deja de reintentarse — BLOCKED_ESCALATED,
    // lease liberado, resto del DAG sigue. Bajo el run-lock para no pisar
    // un fallo concurrente de otra card.
    if (!result.passed) {
      const fail = technical.find((t) => t.outcome === "fail" || t.outcome === "not_run")
      const source = fail?.output ?? requirements[0]?.reason ?? `gate no aprobado (${result.technicalOutcome},${result.securityOutcome},${result.requirementsOutcome})`
      await this.withRunLock(state, async (freshState) => {
        const freshCard = freshState.cards[cardId]
        if (!freshCard) return
        const applied = recordFailure(freshCard, (source ?? "").slice(0, 2000), fail?.exitCode)
        freshState.cards[cardId] = applied.card
        if (applied.verdict.blocked) {
          const reason = blockReason(applied.verdict.consecutive, applied.verdict.total)
          transitionCard(freshState, cardId, "blocked_escalated", { result: reason })
          freshState.decisions.push({
            at: nowIso(this.options.clock),
            cardId,
            decision: "escalated",
            reason,
            actor: "integrator",
          })
          await this.writeBlockedArtifact(cardId, reason, applied.card.failureHistory ?? [])
          await this.leases.remove(cardId, freshState.cards[cardId]!.owner ?? "")
          await this.bus.send(CHANNELS.flow, {
            from: "integrator",
            to: ["integrator"],
            kind: "NOTICE",
            subject: cardId,
            body: { blocked_escalated: true, reason, fingerprint: applied.verdict.fingerprint },
          })
        }
        await this.saveState(freshState)
      })
    }

    return result
  }

  /**
   * Gate de requisitos: cada criterio de aceptacion con su evidencia.
   *
   * Devuelve UNA fase (la peor de todas) con el detalle de lo que falta.
   */
  private async runRequirementGate(card: Card): Promise<GatePhaseResult[]> {
    const graph = await this.evidence.graph(card)
    const veredicto = await this.evidence.canClose(card)

    const detail = graph.missingMandatory.length > 0
      ? `Falta evidencia de ${graph.missingMandatory.length} requisito(s) obligatorio(s):\n` +
        graph.missingMandatory.map((r) => `  - ${r}`).join("\n")
      : graph.complete
        ? `${graph.requirements.length} requisito(s) con evidencia suficiente (nivel ${graph.minLevel}).`
        : "La card no tiene criterios de aceptación: no hay nada que verificar."

    return [
      {
        phase: "verify",
        command: null,
        outcome: veredicto.ok ? "pass" : "fail",
        exitCode: veredicto.ok ? 0 : 1,
        output: veredicto.reason,
        detail,
        reason: veredicto.ok ? undefined : veredicto.reason,
      },
    ]
  }

  /** Cierra una card si los gates pasaron. Aplica los invariantes. */
  async closeCard(state: OfficeState, cardId: string, gates: GateResult): Promise<{ ok: boolean; reason: string }> {
    return this.withRunLock(state, async (freshState) => {
      const card = freshState.cards[cardId]
      if (!card) {
        Object.assign(state, freshState)
        return { ok: false, reason: `no existe la card ${cardId}` }
      }

      if (card.state !== "review") {
        Object.assign(state, freshState)
        return {
          ok: false,
          reason: `la card ${cardId} está en estado ${card.state}; solo se cierra desde review. El owner debe entregar con oficina_submit`,
        }
      }

      // Escrituras fuera de scope sin revertir bloquean el cierre (C10).
      const leaked = await pendingViolations(this.paths.projectRoot, card)
      if (leaked.length > 0) {
        Object.assign(state, freshState)
        return {
          ok: false,
          reason: `la card ${cardId} escribió fuera de su scope; revertí antes de cerrar: ${leaked.join(", ")}`,
        }
      }

      // La evidencia se evalua aparte de los gates: los gates dicen que el
      // codigo esta sano, la evidencia dice que el objetivo esta cumplido.
      const evidencia = await this.evidence.canClose(card)

      if (!gates.passed) {
        const failureReason = `gate no aprobado (técnico: ${gates.technicalOutcome}, seguridad: ${gates.securityOutcome}, requisitos: ${gates.requirementsOutcome})`
        if (card.state === "review") {
          transitionCard(freshState, cardId, "rework", { result: failureReason })
        }
        await this.saveState(freshState)
        Object.assign(state, freshState)
        return { ok: false, reason: failureReason }
      }

      if (!evidencia.ok) {
        const failureReason = `evidencia incompleta: ${evidencia.reason} Registrala con oficina_evidence (action=add) y volvé a entregar con oficina_submit.`
        if (card.state === "review") {
          transitionCard(freshState, cardId, "rework", { result: failureReason })
        }
        await this.saveState(freshState)
        Object.assign(state, freshState)
        return { ok: false, reason: failureReason }
      }

      // Sin review aprobado no hay DONE. La card queda en review.
      if (!card.approval || card.approval.by !== card.reviewer) {
        Object.assign(state, freshState)
        return {
          ok: false,
          reason: `falta un review aprobado de ${card.reviewer ?? "un agente distinto del owner"}: llamá oficina_review y volvé a correr oficina_gate`,
        }
      }

      try {
        // Los invariantes se evalúan contra la card **como quedaría** si el
        // cierre tuviera exito, no como está ahora.
        //
        // Esto no es un detalle: `gate-required-before-done` y
        // `evidence-required-before-done` solo tienen sentido si la card está
        // en `done`. Validarlas contra el estado previo (`review`) las
        // Hacía vacuas: la card se cerraba y el invariante nunca había
        // Saltado nunca.
        assertInvariants({
          card: { ...card, state: "done" },
          state: freshState,
          limits: this.limits,
          gatesPassed: gates.passed,
          evidenceComplete: evidencia.ok,
        })
      } catch (err) {
        if (card.state === "review") {
          transitionCard(freshState, cardId, "rework", { result: (err as Error).message })
        }
        await this.saveState(freshState)
        Object.assign(state, freshState)
        return { ok: false, reason: String((err as Error).message) }
      }

      if (card.owner) {
        await this.leases.release(cardId, card.owner)
      }
      const roster = await this.loadRoster(freshState.runId)
      this.rosterStore.release(roster, card.owner ?? "")
      await this.saveRoster(roster)

      transitionCard(freshState, cardId, "done")
      try {
        await recordClose(this.paths.officeDir, cardId, card.owner ?? "")
      } catch {
        // best-effort
      }

      if (isRunComplete(freshState) && freshState.status === "running") {
        transitionRun(freshState, "delivered")
      } else if (card.owner && freshState.status === "running") {
        // Rescate automático: si la corrida sigue activa, el agente pasa a ayudar o a otra card
        const previousOwner = card.owner
        setTimeout(() => {
          void this.autoCoordinateAgent(freshState, previousOwner).catch(() => {})
        }, 100)
      }

      await this.saveState(freshState)
      Object.assign(state, freshState)

      return { ok: true, reason: `card ${cardId} cerrada` }
    })
  }

  /** Registra una escalación al usuario, bajo el lock de corrida. */
  async escalate(
    cardId: string,
    input: { agentId: string; cause: string; options: Array<{ label: string; tradeoff: string }>; recommendation: string },
  ): Promise<void> {
    await this.runUnderLock(async (state) => {
      const card = state.cards[cardId]
      const at = nowIso(this.options.clock)
      state.escalations.push({
        id: `esc-${state.escalations.length + 1}`,
        cardId,
        at,
        cause: input.cause,
        attempts: card ? [{ iteration: card.attempts, summary: card.result ?? "sin detalle" }] : [],
        options: input.options.map((o, i) => ({ id: `o${i + 1}`, label: o.label, tradeoff: o.tradeoff })),
        recommendation: input.recommendation,
        status: "open",
      })
      state.decisions.push({ at, cardId, decision: "escalated", reason: input.cause, actor: input.agentId })
      if (card) card.state = "escalated"
      await this.saveState(state)
    })
  }

  /** Desvincula la sesión de un agente de su card. Devuelve la sesión, si había. */
  async releaseAgent(agentId: string): Promise<string | null> {
    return this.runUnderLock(async (state) => {
      const sessionId = Object.entries(state.sessions).find(([, s]) => s.agentId === agentId)?.[0]
      if (!sessionId) return null
      this.releaseSession(state, sessionId)
      await this.saveState(state)
      return sessionId
    })
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Ayuda
  // ───────────────────────────────────────────────────────────────────────────

  /** Enruta un pedido de ayuda a los peers disponibles. */
  async routeHelpRequest(
    state: OfficeState,
    requesterId: string,
    cardId: string,
  ): Promise<{ targets: string[]; reason: string }> {
    return this.withRunLock(state, async (freshState) => {
      const roster = await this.loadRoster(freshState.runId)
      const requester = roster.agents[requesterId]
      const peers = requester?.peers && requester.peers.length > 0
        ? requester.peers
        : (requester?.capabilities ?? [])
      const route = routeHelp(requesterId, roster, peers)

      const card = freshState.cards[cardId]
      if (card) {
        card.helpRequests.push(requesterId)
        card.helpHops += 1
        assertInvariants({ card, state: freshState, limits: this.limits })
        await this.saveState(freshState)
      }
      Object.assign(state, freshState)
      return route
    })
  }

  /** Snapshot del estado para el prompt. */
  async snapshot(): Promise<{
    state: OfficeState
    roster: Roster
    idle: RosterEntry[]
    working: RosterEntry[]
    dead: RosterEntry[]
  }> {
    const state = await this.loadState()
    const roster = await this.loadRoster(state.runId)
    return {
      state,
      roster,
      idle: this.rosterStore.idlePool(roster),
      working: this.rosterStore.workingAgents(roster),
      dead: this.rosterStore.deadAgents(roster, this.limits.heartbeatSec * 3),
    }
  }

  /** Cambia el estado de un agente directamente. */
  async setAgentState(state: OfficeState, agentId: string, newState: AgentState): Promise<void> {
    const freshState = await this.loadState()
    const roster = await this.loadRoster(freshState.runId)
    this.rosterStore.setState(roster, agentId, newState)
    await this.saveRoster(roster)
    Object.assign(state, freshState)
  }

  /** Limpia mensajes expirados del bus. */
  async cleanupBus(): Promise<number> {
    return this.bus.cleanupExpired()
  }

  /**
   * Rescate y reasignación automática de subagentes:
   * Cuando un subagente termina su card o queda libre, no se destruye ni desaparece.
   * La oficina evalúa la mesa y el bus, y si hay trabajo pendiente o un par pidiendo ayuda,
   * lo reasigna inmediatamente.
   */
  async autoCoordinateAgent(state: OfficeState, agentId: string): Promise<{ action: string; target?: string } | null> {
    if (!this.hostHas('canPromptSession')) return null
    const roster = await this.loadRoster(state.runId)
    const agent = roster.agents[agentId]
    if (!agent || agent.state === "retired") return null

    // Buscar la sesión activa del agente
    const sessionEntry = Object.entries(state.sessions).find(([_, s]) => s.agentId === agentId)
    const sessionId = sessionEntry?.[0]
    if (!sessionId) return null

    // 1. Revisar si hay pedidos de ayuda pendientes en el bus
    try {
      const messages = await this.bus.receive(agentId, [CHANNELS.peer, CHANNELS.command])
      const helpMsg = messages.find(m => m.kind === "HELP_REQUEST")
      if (helpMsg) {
        const prompt = `[AI-OFFICE MESA] Tu compañero ${helpMsg.from} necesita ayuda en su card:\n"${JSON.stringify(helpMsg.body)}"\nAcudí a colaborar respondiendo con oficina_bus o asistiendo en el archivo necesario.`
        await this.hostPromptSession(sessionId, prompt)
        return { action: "HELP_RESPOND", target: helpMsg.id }
      }
    } catch {
      // bus check best-effort
    }

    // 2. Revisar si hay cards pendientes en todo o rework
    const pendingCards = Object.values(state.cards).filter(c => c.state === "todo" || c.state === "rework")
    if (pendingCards.length > 0) {
      const nextCard = pendingCards.find(c => !c.owner) || pendingCards[0]
      if (nextCard) {
        const claimResult = await this.claimCard(state, agentId, nextCard.id, sessionId)
        if (claimResult.ok) {
          const prompt = `[AI-OFFICE MESA] Has terminado tu tarea anterior. Pasás directamente a tomar la card ${nextCard.id}: "${nextCard.title}".\nDescripción: ${nextCard.title}\nAlcance permitido: ${JSON.stringify(nextCard.scope.mayTouch)}`
          await this.hostPromptSession(sessionId, prompt)
          return { action: "CLAIM_CARD", target: nextCard.id }
        }
      }
    }

    return null
  }
}

/** Card vacía para un agente recién desplegado, antes de que le asignen una. */
/** Ids de `dependsOn` que todavía no están DONE. */
export function pendingDependencies(state: OfficeState, card: Card): string[] {
  return (card.dependsOn ?? []).filter((dep) => state.cards[dep]?.state !== "done")
}

/** "Multi-Agent Systems Architect" → "multi-agent-systems-architect". */
function roleSlug(role: string): string {
  return role.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
}

function PLACEHOLDER_CARD(agentId: string): Card {
  return {
    id: "sin-card",
    title: "Sin card asignada",
    type: "exploration",
    state: "todo",
    owner: agentId,
    reviewer: null,
    requiredCapabilities: [],
    scope: { mayTouch: ["**"], forbidden: ["**/*.env"] },
    acceptance: ["Esperar la asignación de una card"],
    gate: "sin gate hasta que se le asigne una card",
    dependsOn: [],
    attempts: 0,
    rejections: 0,
    artifacts: "",
    result: null,
    helpRequests: [],
    helpHops: 0,
  }
}

/** Renderiza una ficha como markdown. */
export function renderFicha(ficha: Ficha): string {
  return [
    `# ${ficha.displayName}`,
    "",
    `**id:** \`${ficha.id}\`  `,
    `**rol:** \`${ficha.role}\`  `,
    `**origen:** ${ficha.source.kind}${ficha.source.division ? ` (${ficha.source.division})` : ""}`,
    "",
    "## Capacidades",
    "",
    ...ficha.capabilities.map((c) => `- ${c}`),
    "",
    "## Scope",
    "",
    `- **may_touch:** ${ficha.scope.mayTouch.join(", ")}`,
    `- **forbidden:** ${ficha.scope.forbidden.join(", ")}`,
    "",
    "## Delegación",
    "",
    `- **can_delegate:** ${ficha.canDelegate}`,
    `- **delegate_budget:** ${ficha.delegateBudget}`,
    `- **peers:** ${ficha.peers.join(", ") || "(ninguno)"}`,
    `- **escalate_to:** ${ficha.escalateTo}`,
    "",
    "## Límites duros",
    "",
    ...ficha.mustNot.map((m) => `- ${m}`),
    "",
    "## Prompt de origen",
    "",
    "```markdown",
    ficha.source.sourcePrompt ?? "(sin prompt de origen)",
    "```",
    "",
  ].join("\n")
}


