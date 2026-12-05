/**
 * Roster: la single source of truth de quién existe y qué está haciendo.
 *
 * Todos lo leen, nadie lo re-declara. El Integrador lo mantiene; los
 * especialistas se auto-registran y reportan estado.
 */

import type { AgentState, Roster, RosterEntry, Ficha, FichaSource } from "./types.js"
import { nowIso, readJson, writeJsonAtomic } from "./fsx.js"

// ─────────────────────────────────────────────────────────────────────────────
// Hierarchical Role System (T-09)
// ─────────────────────────────────────────────────────────────────────────────

/** Jerarquía de roles en el equipo de proyecto. */
export type ProjectRole =
  | "ceo"
  | "pm"
  | "techlead"
  | "teamlead"
  | "worker"
  | "qa"
  | "security"
  | "integrator"

/** Nivel en la jerarquía (para validar delegaciones). Mayor = más autoridad. */
export const PROJECT_ROLE_LEVEL: Record<ProjectRole, number> = {
  ceo: 8,
  pm: 7,
  techlead: 6,
  teamlead: 5,
  worker: 4,
  qa: 3,
  security: 2,
  integrator: 1,
}

/** Roles que pueden delegar a qué otros roles (top-down flow). */
export const DELEGATION_RULES: Record<ProjectRole, ProjectRole[]> = {
  ceo: ["pm", "techlead", "teamlead", "worker", "qa", "security", "integrator"],
  pm: ["techlead", "teamlead", "worker", "qa", "security"],
  techlead: ["teamlead", "worker", "qa", "security"],
  teamlead: ["worker", "qa", "security"],
  worker: [],
  qa: [],
  security: [],
  integrator: [],
}

/** Capabilities por rol de proyecto. */
export const ROLE_CAPABILITIES: Record<ProjectRole, string[]> = {
  ceo: [
    "strategic-planning",
    "budget-approval",
    "governance",
    "stakeholder-management",
    "risk-acceptance",
    "organizational-design",
  ],
  pm: [
    "project-planning",
    "scope-management",
    "timeline-management",
    "resource-allocation",
    "stakeholder-communication",
    "risk-management",
    "delivery-tracking",
    "change-control",
  ],
  techlead: [
    "architecture-decision",
    "technical-standards",
    "code-review-authority",
    "tech-debt-management",
    "tool-selection",
    "performance-optimization",
    "security-architecture",
    "scalability-planning",
  ],
  teamlead: [
    "team-coordination",
    "task-decomposition",
    "sprint-planning",
    "code-review",
    "mentoring",
    "blocker-resolution",
    "quality-enforcement",
    "knowledge-sharing",
  ],
  worker: [
    "implementation",
    "debugging",
    "testing",
    "documentation",
    "refactoring",
    "feature-development",
    "bug-fixing",
  ],
  qa: [
    "test-planning",
    "test-execution",
    "automation",
    "quality-gates",
    "release-validation",
    "defect-tracking",
    "acceptance-testing",
    "performance-testing",
  ],
  security: [
    "threat-modeling",
    "vulnerability-assessment",
    "security-review",
    "compliance-check",
    "penetration-testing",
    "incident-response",
    "secure-code-review",
    "dependency-audit",
  ],
  integrator: [
    "merge-gate-management",
    "quality-gates",
    "release-coordination",
    "integration-testing",
    "deployment-orchestration",
    "rollback-management",
    "artifact-validation",
    "final-approval",
  ],
}

/** Approval authorities por rol de proyecto. */
export const ROLE_APPROVAL_AUTHORITIES: Record<ProjectRole, string[]> = {
  ceo: ["budget", "strategy", "governance", "risk-acceptance", "organizational-changes"],
  pm: ["scope-changes", "timeline-changes", "resource-allocation", "delivery-acceptance"],
  techlead: ["architecture", "technical-standards", "tooling", "tech-debt", "security-architecture"],
  teamlead: ["task-approach", "code-quality", "sprint-commitment", "team-process"],
  worker: ["own-implementation", "unit-tests", "documentation-updates"],
  qa: ["test-results", "quality-gate-pass", "release-readiness", "acceptance-criteria"],
  security: ["security-findings", "compliance-status", "vulnerability-remediation", "penetration-test-results"],
  integrator: ["merge-approval", "gate-pass", "deployment-approval", "rollback-decision", "final-delivery"],
}

/** Qué roles reportan a qué (bottom-up flow). */
export const REPORTING_LINE: Record<ProjectRole, ProjectRole | null> = {
  ceo: null,
  pm: "ceo",
  techlead: "pm",
  teamlead: "techlead",
  worker: "teamlead",
  qa: "techlead",
  security: "techlead",
  integrator: "pm",
}

/** Mapea rol de ficha (string) a ProjectRole canónico. */
export function mapToProjectRole(role: string): ProjectRole | null {
  const normalized = role.toLowerCase().replace(/[^a-z]/g, "")
  const directMap: Record<string, ProjectRole> = {
    ceo: "ceo",
    pm: "pm",
    projectmanager: "pm",
    techlead: "techlead",
    technicallead: "techlead",
    teamlead: "teamlead",
    worker: "worker",
    developer: "worker",
    engineer: "worker",
    qa: "qa",
    qaengineer: "qa",
    testengineer: "qa",
    security: "security",
    securityauditor: "security",
    securityengineer: "security",
    integrator: "integrator",
  }
  return directMap[normalized] ?? null
}

/** Valida si un rol puede delegar a otro según la jerarquía. */
export function canDelegate(fromRole: string, toRole: string): boolean {
  const from = mapToProjectRole(fromRole)
  const to = mapToProjectRole(toRole)
  if (!from || !to) return false
  return DELEGATION_RULES[from].includes(to)
}

/** Obtiene la línea de reporte (hacia arriba) para un rol. */
export function getReportingLine(role: string): ProjectRole[] {
  const projectRole = mapToProjectRole(role)
  if (!projectRole) return []
  const line: ProjectRole[] = []
  let current: ProjectRole | null = REPORTING_LINE[projectRole]
  while (current) {
    line.push(current)
    current = REPORTING_LINE[current]
  }
  return line
}

/** Obtiene los subordinados directos (hacia abajo) para un rol. */
export function getDirectReports(role: string): ProjectRole[] {
  const projectRole = mapToProjectRole(role)
  if (!projectRole) return []
  return Object.entries(REPORTING_LINE)
    .filter(([, manager]) => manager === projectRole)
    .map(([subordinate]) => subordinate as ProjectRole)
}

export class RosterStore {
  constructor(
    private readonly rosterPath: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Lee el roster. Si no existe, uno vacío. Si existe pero es de otro runId, devuelve uno vacío. */
  async load(runId: string): Promise<Roster> {
    const result = await readJson<Roster>(this.rosterPath)
    const empty = (): Roster => ({ version: 2, runId, agents: {}, updatedAt: nowIso(this.clock) })
    if (!result.ok) return empty()

    // Tolerante: "default" normaliza al runId vigente
    if (result.value.runId === "default" || runId === "default") {
      result.value.runId = runId
      return result.value
    }
    // Corrida distinta: roster vacío en vez de arrastrar agentes obsoletos
    if (result.value.runId !== runId) return empty()
    return result.value
  }

  /** Escribe el roster. */
  async save(roster: Roster): Promise<void> {
    roster.updatedAt = nowIso(this.clock)
    await writeJsonAtomic(this.rosterPath, roster)
  }

  /** Registra o actualiza un agente a partir de su ficha. */
  async upsert(roster: Roster, ficha: Ficha, state: AgentState = "deployed"): Promise<RosterEntry> {
    const existing = roster.agents[ficha.id]
    const entry: RosterEntry = existing ?? {
      id: ficha.id,
      role: ficha.role,
      displayName: ficha.displayName,
      state,
      capabilities: [...ficha.capabilities],
      fichaPath: "",
      currentCard: null,
      lease: null,
      idleSince: null,
      canAccept: true,
      helpGiven: 0,
      helpReceived: 0,
      helpedPeers: [],
      peers: ficha.peers ? [...ficha.peers] : [],
      canDelegate: ficha.canDelegate,
      lastHeartbeat: nowIso(this.clock),
      source: ficha.source,
    }
    entry.role = ficha.role
    entry.displayName = ficha.displayName
    entry.capabilities = [...ficha.capabilities]
    entry.source = ficha.source
    entry.canDelegate = ficha.canDelegate
    entry.peers = ficha.peers ? [...ficha.peers] : []
    entry.lastHeartbeat = nowIso(this.clock)
    roster.agents[ficha.id] = entry
    return entry
  }

  /** Cambia el estado de un agente. */
  setState(roster: Roster, agentId: string, state: AgentState): RosterEntry | undefined {
    const entry = roster.agents[agentId]
    if (!entry) return undefined
    entry.state = state
    entry.idleSince = state === "idle_available" ? nowIso(this.clock) : null
    entry.canAccept = state === "idle_available"
    entry.lastHeartbeat = nowIso(this.clock)
    return entry
  }

  /** Marca heartbeat. Un agente sin heartbeat está muerto. */
  heartbeat(roster: Roster, agentId: string): void {
    const entry = roster.agents[agentId]
    if (entry) entry.lastHeartbeat = nowIso(this.clock)
  }

  /** Asigna una card a un agente. */
  assign(roster: Roster, agentId: string, cardId: string): void {
    const entry = roster.agents[agentId]
    if (!entry) return
    entry.currentCard = cardId
    entry.state = "working"
    entry.canAccept = false
    entry.idleSince = null
  }

  /** Libera al agente. Vuelve al pool si corresponde. */
  release(roster: Roster, agentId: string): void {
    const entry = roster.agents[agentId]
    if (!entry) return
    entry.currentCard = null
    entry.lease = null
    if (entry.state !== "retired" && entry.state !== "blocked") {
      this.setState(roster, agentId, "idle_available")
    }
  }

  /** Agentes disponibles para aceptar trabajo. */
  idlePool(roster: Roster): RosterEntry[] {
    return Object.values(roster.agents)
      .filter((a) => a.state === "idle_available" && a.canAccept && a.lease === null)
      .sort((a, b) => (a.idleSince ?? "").localeCompare(b.idleSince ?? ""))
  }

  /** Agentes trabajando. */
  workingAgents(roster: Roster): RosterEntry[] {
    return Object.values(roster.agents).filter((a) => a.state === "working")
  }

  /**
   * Agentes cuyo heartbeat venció.
   *
   * Un agente que no da señales está muerto: su card se reasigna y su lease
   * expira. Sin esto, una corrida queda trabada por un subagente que murió
   * en silencio.
   */
  deadAgents(roster: Roster, timeoutSec: number): RosterEntry[] {
    const cutoff = this.clock() - timeoutSec * 1000
    return Object.values(roster.agents).filter(
      (a) =>
        a.state !== "retired" &&
        a.state !== "idle_available" &&
        Date.parse(a.lastHeartbeat) < cutoff,
    )
  }

  /** Registra que un agente ayudó a otro (anti-monotonía). */
  recordHelp(roster: Roster, helperId: string, helpedId: string): void {
    const helper = roster.agents[helperId]
    const helped = roster.agents[helpedId]
    if (helper) {
      helper.helpGiven += 1
      if (!helper.helpedPeers.includes(helpedId)) helper.helpedPeers.push(helpedId)
    }
    if (helped) helped.helpReceived += 1
  }

  /** Ubica un agente por rol. */
  findByRole(roster: Roster, role: string): RosterEntry | undefined {
    return Object.values(roster.agents).find((a) => a.role === role)
  }

  /** Agentes que tienen una capability dada. */
  findByCapability(roster: Roster, capability: string): RosterEntry[] {
    return Object.values(roster.agents).filter((a) => a.capabilities.includes(capability))
  }
}

/** Construye la fuente de una ficha desde el roster. */
export function sourceOf(entry: RosterEntry): FichaSource {
  return entry.source
}
