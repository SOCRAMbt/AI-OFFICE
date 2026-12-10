/**
 * OFICINA â€” schema Ãºnico del sistema.
 *
 * Todo lo que cruza el sistema (bus, roster, cards, fichas, gates) usa estas
 * formas. Un rol venga de agency-agents o de la factory se materializa en la
 * misma `Ficha`; una card, sin importar quÃ© coordinÃ³ el Commander, usa la
 * misma `Card`. Esa unificaciÃ³n es lo que permite que el matching de
 * capacidades, la rotaciÃ³n, la auditorÃ­a y el bus no necesiten saber el
 * origen de nada.
 */

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// LÃ­mites e invariantes
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Invariantes globales.
 *
 * Los marcados `hard` son los que el sistema NUNCA puede violar: los
 * implementa `assertInvariants` en cÃ³digo, no la disciplina del agente. Un
 * prompt puede pedirle al modelo que no toque archivos fuera de scope; el
 * guard de scope lo impide aunque el modelo se lo salte.
 */
export interface Limits {
  /** Especialistas simultÃ¡neos. 10 base, 14 hard cap. */
  maxConcurrentAgents: number
  /** Niveles de spawn bajo un coordinador. */
  maxSpawnDepth: number
  /** Saltos mÃ¡ximos en una cadena de ayuda (anti-deadlock). */
  maxHelpChainHops: number
  /** Mensajes por agente (anti-spam). */
  maxMessagesPerAgent: number
  /** TTL de un mensaje, en segundos. */
  msgTtlSec: number
  /** TTL de un lease, en segundos. */
  leaseTtlSec: number
  /** Intervalo de heartbeat, en segundos. */
  heartbeatSec: number
  /** Rechazos de review antes de escalar. */
  maxReviewRejections: number
  /** Cobertura mÃ­nima (0..1) para aceptar un match del catÃ¡logo. */
  minCatalogCoverage: number
  /** Invariante duro: sin gates en PASS no hay DONE. */
  gateRequiredBeforeDone: boolean
  /**
   * Invariante duro: sin evidencia de los requisitos obligatorios no hay
   * DONE.
   *
   * Los gates verifican que el codigo este sano. Esto verifica que el
   * objetivo este cumplido. Son preguntas distintas y hacen falta las dos.
   */
  evidenceRequiredBeforeDone: boolean
  /** Invariante duro: el revisor nunca es el owner. */
  reviewerNeqOwner: boolean
}

export const DEFAULT_LIMITS: Limits = {
  maxConcurrentAgents: 10,  maxSpawnDepth: 2,
  maxHelpChainHops: 2,
  maxMessagesPerAgent: 150,
  msgTtlSec: 900,
  leaseTtlSec: 1800,
  heartbeatSec: 60,
  maxReviewRejections: 3,
  minCatalogCoverage: 0.7,
  gateRequiredBeforeDone: true,
  evidenceRequiredBeforeDone: true,
  reviewerNeqOwner: true,
}

/**
 * Tope conservador de agentes materializables cuando la corrida se arranca
 * SIN `--maxagents`. El usuario, no el modelo, manda en el presupuesto: sin
 * flag explÃ­cito la oficina tira siempre para abajo (3, no 10).
 */
export const CONSERVATIVE_MAX_AGENTS = 3

/**
 * Default canÃ³nico de sesiones worker activas simultÃ¡neas (coordinador
 * excluido). `--max-parallel-agents N` lo pisa; sin flag, rige este 2.
 */
export const DEFAULT_MAX_PARALLEL_AGENTS = 2

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Estados
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** Ciclo de vida de un agente desplegado. */
export type AgentState =
  | "deployed"
  | "working"
  | "idle_available"
  | "blocked"
  | "retired"

/** Estados de una card. Las transiciones vÃ¡lidas viven en `state.ts`. */
export type CardState =
  | "todo"
  | "in_progress"
  | "review"
  | "rework"
  | "done"
  | "blocked"
  | "escalated"
  /** Terminal bloqueada por el circuit breaker (3 fallos idÃ©nticos o 5 intentos totales). */
  | "blocked_escalated"

/** Dominios particionados de los tres coordinadores. */
export type CoordinatorDomain = "command" | "arch" | "flow"

export type CoordinatorId = "commander" | "architect" | "integrator"

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Ficha: el schema normalizado de un rol
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type FichaSourceKind = "agency-agents" | "factory"

export interface FichaSource {
  kind: FichaSourceKind
  /** DivisiÃ³n de origen en agency-agents, si aplica. */
  division?: string
  /** Path relativo al repo de origen. */
  path?: string
  /** El system prompt original, verbatim. */
  sourcePrompt?: string
  /** El "vibe" del agente: la personality hook de una lÃ­nea. */
  vibe?: string
  /** Las misiones declaradas del agente (de "Core Mission"). */
  missions?: string[]
  /** Los entregables declarados (de "Technical Deliverables"). */
  deliverables?: string[]
  /** Las reglas crÃ­ticas declaradas (de "Critical Rules"). */
  rules?: string[]
}

/**
 * La ficha es lo que un agente recibe al desplegarse. Todo lo que el bus, los
 * coordinadores y el matching de ayuda necesitan saber de un rol cabe acÃ¡.
 */
export interface Ficha {
  /** Id de despliegue, Ãºnico por corrida. */
  id: string
  /** Rol canÃ³nico. */
  role: string
  displayName: string
  source: FichaSource
  capabilities: string[]
  tools: string[]
  scope: {
    mayTouch: string[]
    forbidden: string[]
  }
  /** Si este rol puede desplegar subagentes. */
  canDelegate: boolean
  delegateBudget: number
  /** Con quÃ© roles tiene relaciÃ³n de pares (para pedir ayuda). */
  peers: string[]
  /** LÃ­mites duros, leÃ­dos por los coordinadores. */
  mustNot: string[]
  /** QuÃ© hace al terminar su objetivo. */
  onFinish: "idle-join" | "retire"
  /** A quÃ© coordinador escala. */
  escalateTo: CoordinatorId
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Card: unidad de trabajo
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type CardType =
  | "exploration"
  | "design"
  | "implementation"
  | "bugfix"
  | "refactor"
  | "testing"
  | "docs"
  | "security"
  | "infra"

export interface Card {
  id: string
  title: string
  type: CardType
  state: CardState
  /** Id del agente owner (ficha `id`). */
  owner: string | null
  /** Id del agente revisor. Distinto del owner por invariante. */
  reviewer: string | null
  /** Capabilities que la card requiere. */
  requiredCapabilities: string[]
  scope: {
    mayTouch: string[]
    forbidden: string[]
  }
  /** Criterios de aceptaciÃ³n verificables. */
  acceptance: string[]
  /** CondiciÃ³n que debe cumplirse para pasar a DONE. */
  gate: string
  dependsOn: string[]
  /** Intentos de ejecuciÃ³n. */
  attempts: number
  /** Rechazos acumulados del revisor. */
  rejections: number
  /** Artefactos de esta card, relativos a la office dir. */
  artifacts: string
  /** Resultado final. */
  result: string | null
  /** Ids de cards donde este agente pidiÃ³ ayuda. */
  helpRequests: string[]
  /** CuÃ¡ntos saltos lleva la cadena de ayuda de esta card. */
  helpHops: number
  /** Historial de fallos del circuit breaker (aditivo, opcional). */
  failureHistory?: Array<{ fingerprint: string; message: string; at: string }>
  /** Timestamp de Ãºltima actualizaciÃ³n. */
  updatedAt?: string
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Bus de mensajes
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type MessageKind =
  | "HELP_REQUEST"
  | "HELP_ACCEPT"
  | "HELP_DECLINE"
  | "HELP_PARTIAL"
  | "HELP_QUESTION"
  | "QUESTION"
  | "ANSWER"
  | "SPAWN_REQUEST"
  | "SPAWN_APPROVED"
  | "SPAWN_REJECTED"
  | "CLAIM"
  | "RELEASE"
  | "STATUS"
  | "NOTICE"

export type MessagePriority = "low" | "normal" | "high" | "critical"

/** Envelope de mensaje del bus. Append-only, con seq monÃ³tono por canal. */
export interface BusMessage {
  id: string
  /** Secuencia monÃ³tona dentro del canal. */
  seq: number
  from: string
  /** Destinatarios. `["*"]` es broadcast al pool. */
  to: string[]
  kind: MessageKind
  /** Card o subject al que se refiere. */
  subject: string
  body: Record<string, unknown>
  replyTo: string | null
  inReplyTo: string | null
  ttlSec: number
  createdAt: string
  priority: MessagePriority
  /** Clave de idempotencia: evita storms de "me ayudÃ¡s?". */
  idempotencyKey: string | null
  /** CuÃ¡ntos saltos lleva esta cadena de ayuda. */
  hops: number
}

export interface BusAck {
  messageId: string
  agentId: string
  ackedAt: string
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Roster
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface RosterEntry {
  id: string
  role: string
  displayName: string
  state: AgentState
  capabilities: string[]
  fichaPath: string
  /** Card en la que estÃ¡ trabajando. */
  currentCard: string | null
  /** Lease tomado, si hay. */
  lease: string | null
  idleSince: string | null
  canAccept: boolean
  /** CuÃ¡ntas veces pidiÃ³ ayuda / ayudÃ³ a otro (anti-monotonÃ­a). */
  helpGiven: number
  helpReceived: number
  /** Pares con los que ya colaboraron, para rotar. */
  helpedPeers: string[]
  /** Pares declarados en la ficha. */
  peers?: string[]
  /** Puede despachar el equipo (oficina_dispatch): viene de la ficha. */
  canDelegate: boolean
  lastHeartbeat: string
  source: FichaSource
}

export interface Roster {
  version: number
  runId: string
  agents: Record<string, RosterEntry>
  updatedAt: string
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Gates
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type GatePhase =
  | "build"
  | "typecheck"
  | "lint"
  | "test"
  | "secrecy"
  | "diff"
  /**
   * Verificacion por requisitos.
   *
   * Los otros cinco fases dicen "el codigo esta sano". Esta dice "el
   * objetivo del usuario esta cumplido". Son cosas distintas: un proyecto
   * puede compilar, pasar todos sus tests y tener la autenticacion mal
   * porque ningun test contemplaba ese escenario.
   */
  | "verify"

export type GateOutcome = "pass" | "fail" | "na" | "not_run"

export interface GatePhaseResult {
  phase: GatePhase
  command: string | null
  outcome: GateOutcome
  exitCode: number | null
  /** Salida real, recortada. */
  output: string
  detail: string
  /** Si fallÃ³, el motivo por el que la card no puede pasar. */
  reason?: string
}

export interface GateResult {
  cardId: string
  technical: GatePhaseResult[]
  security: GatePhaseResult[]
  /** Verificacion por requisitos: cada criterio de aceptaciÃ³n con evidencia. */
  requirements: GatePhaseResult[]
  technicalOutcome: GateOutcome
  securityOutcome: GateOutcome
  requirementsOutcome: GateOutcome
  passed: boolean
  ranAt: string
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Estado de la oficina
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type RunStatus =
  | "planning"
  | "running"
  | "paused"
  | "delivered"
  | "blocked"
  | "escalated"
  | "abandoned"

export interface OfficeState {
  version: number
  runId: string
  objective: string
  createdAt: string
  updatedAt: string
  status: RunStatus
  /**
   * Freno de emergencia.
   *
   * Cuando se activa, la oficina deja de avanzar: el hook de auto-continuacion
   * no reanuda, el dispatcher no despacha y las tools de trabajo se niegan.
   * Es el freno que impide que una corrida se queme sola en tokens.
   */
  halt: {
    reason: string
    at: string
    by: string
  } | null
  /** Cards del plan, indexadas por id. */
  cards: Record<string, Card>
  /** Orden de ejecuciÃ³n. */
  order: string[]
  /** BitÃ¡cora de decisiones. */
  decisions: DecisionRecord[]
  /** Escalaciones al usuario. */
  escalations: Escalation[]
  /** Contexto acumulado (evita repeticiÃ³n). */
  context: ContextLedger
  /** IteraciÃ³n del loop principal. */
  iteration: number
  /** Ids de cards pendientes de gate. */
  pendingGates: string[]
  /**
   * QuÃ© sesiÃ³n estÃ¡ haciendo quÃ©.
   *
   * Lo usa el guard de scope: cuando una sesiÃ³n intenta editar un archivo,
   * el motor necesita saber contra quÃ© card estÃ¡ trabajando esa sesiÃ³n.
   */
  sessions: Record<string, SessionBinding>
  /**
   * Reservas de slots en vuelo (spawns en curso no materializados todavÃ­a).
   *
   * DEPRECATED â€” se mantiene para corridas viejas que persistÃ­an un contador
   * global. Las corridas nuevas usan `reservationLedger` (una entrada por
   * dispatch). `totalReservations` lee el ledger si existe; si no, cae a este
   * nÃºmero para no romper el tope de workers activos en estados migrados.
   */
  reservations?: number
  /**
   * Ledger de reservas IDENTIFICADAS: una entrada por dispatch en vuelo.
   *
   * Cada `oficina_dispatch` genera un `reservationId` propio y reserva acÃ¡ sus
   * slots pendientes de spawnear. La secuencia reserve â†’ dispatch/save â†’
   * spawn â†’ commit ocurre bajo el mismo lock de corrida, recargando estado
   * FRESCO antes de persistir (nunca se pisan reservas reciÃ©n escritas con un
   * snapshot viejo). `commitReservations(reservationId)` libera SOLO la
   * entrada propia â€” jamÃ¡s pone todo a cero â€” asÃ­ dos dispatches solapados no
   * se pisan entre sÃ­. El tope de workers activos suma todas las entradas.
   */
  reservationLedger?: Record<string, number>
  /** Modo de ejecuciÃ³n: `full` arquitectura de 4 capas, `lite` Modo CÃ©lula (1 ejecutor +1 revisor). */
  mode?: "full" | "lite"
  /**
   * Tope de sesiones worker ACTIVAS simultÃ¡neas en la corrida.
   *
   * SemÃ¡ntica Ãºnica: N = mÃ¡ximo de subagentes workers vivos a la vez; el
   * coordinador/principal NO cuenta. Lo fija `--max-parallel-agents N`
   * (persistido por `oficina_plan`); default 2. El dispatch y toda ruta de
   * spawn/revive clampan contra este valor â€” el usuario, no el modelo, manda.
   */
  maxParallelAgents?: number
  /**
   * DEPRECATED â€” alias de `maxParallelAgents`. Se mantiene para corridas
   * viejas; ambos alimentan la misma restricciÃ³n.
   */
  maxAgents?: number
}

export interface SessionBinding {
  /** Id de agente. */
  agentId: string
  /** Card en curso de esa sesiÃ³n. */
  cardId: string | null
  updatedAt: string
  /** CuÃ¡ntas veces el motor auto-reanudÃ³ esta sesiÃ³n. */
  autoResumes: number
}

export interface DecisionRecord {
  at: string
  cardId: string
  decision: "approved" | "rework" | "replan" | "escalated" | "spawn_approved" | "spawn_rejected"
  reason: string
  actor: string
}

export interface Escalation {
  id: string
  cardId: string
  at: string
  cause: string
  attempts: { iteration: number; summary: string }[]
  options: EscalationOption[]
  recommendation: string
  status: "open" | "resolved"
  reason?: string
  agentId?: string | null
  detail?: string
  createdAt?: string
  resolved?: boolean
}

export interface EscalationOption {
  id: string
  label: string
  tradeoff: string
}

export interface ContextLedger {
  decisions: string[]
  constraints: string[]
  pieces: string[]
  traps: string[]
  open: string[]
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Capacidades y matching
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface CatalogAgent {
  /** Slug del archivo, sin extensiÃ³n. */
  slug: string
  displayName: string
  description: string
  /** La personality hook de una lÃ­nea que trae el frontmatter. */
  vibe: string
  division: string
  path: string
  /**
   * Capabilities inferidas del **cuerpo**, no del nombre.
   *
   * Es la diferencia entre "de quÃ© se ocupa" (description) y "en quÃ© es
   * exactamente bueno" (Core Mission + Advanced Capabilities + Deliverables).
   */
  capabilities: string[]
  /** SubtÃ­tulos de "Core Mission": la especialidad declarada. */
  missions: string[]
  /** SubtÃ­tulos de "Technical Deliverables": lo que sabe producir. */
  deliverables: string[]
  /** SubtÃ­tulos de "Advanced Capabilities". */
  advanced: string[]
  /** Items de "Critical Rules". */
  rules: string[]
  /** Secciones H2 parseadas del cuerpo. */
  sections: Record<string, string>
  /** Prompt original completo. */
  sourcePrompt: string
  /** Texto indexable para matching. */
  searchText: string
}

export interface CatalogMatch {
  agent: CatalogAgent
  /** 0..1. */
  coverage: number
  matched: string[]
  missing: string[]
}

/** Error lanzado cuando el estado de la oficina estÃ¡ corrupto y no se puede recuperar automÃ¡ticamente. */
export class StateCorruptionError extends Error {
  constructor(
    message: string,
    public readonly path: string,
    public readonly originalError?: Error
  ) {
    super(message)
    this.name = "StateCorruptionError"
  }
}
