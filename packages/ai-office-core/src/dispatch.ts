/**
 * Dispatch: el momento en que el Commander crea el equipo.
 *
 * ## Qué resuelve
 *
 * El flujo "doy un objetivo → el jefe lo divide → crea los subagentes →
 * arrancan a trabajar juntos" necesita tres cosas que antes no existían:
 *
 * 1. **Cuántos subagentes hacen falta.** Uno por card, más los complementos
 *    que cubren capabilities que el primario no cubre. El presupuesto y el
 *    hard cap se respetan acá, no después.
 *
 * 2. **De dónde sale cada uno.** Primero el catálogo de agency-agents: si el
 *    rol existe, se materializa con su prompt original (verbatim). Si no
 *    existe, la factory lo fabrica con la card y el objetivo como contexto.
 *
 * 3. **Cómo arrancan.** Cada agente recibe su briefing completo como prompt
 *    de arranque, y queda registrado en el roster y en el board.
 *
 * ## El agente OpenCode que ejecuta
 *
 * El agente se materializa como markdown en `.opencode/agents/` del proyecto:
 * queda versionado con el repo y disponible la próxima sesión.
 *
 * El *spawn* usa `agent: "general"` con el prompt completo embebido. La razón
 * es práctica: OpenCode resuelve la lista de agentes al arrancar la sesión,
 * así que un archivo recién creado puede no estar registrable todavía. Con el
 * prompt embebido, el agente funciona **siempre**; y si el archivo ya está
 * registrado, el LLM puede invocarlo directo con `@oficina-<slug>`.
 */

import path from "node:path"
import fs from "node:fs/promises"
import type { Card, CatalogAgent, Ficha, OfficeState, Roster, RosterEntry } from "./types.js"
import { buildPanel, type RolePanel } from "./catalog.js"
import { renderBriefingPrompt, type Briefing } from "./briefing.js"
import { createFicha, createPersistentAgent } from "./factory.js"
import { memorySummary } from "./memory.js"
import { auditRepo, loadTraits, selectTraitsForCard } from "./traits.js"
import { ensureDir, nowIso, stableHash, writeAtomic } from "./fsx.js"
import { renderEnvironmentSheet } from "./environment.js"
import { pendingDependencies, type Office } from "./office.js"

export interface DispatchOptions {
  /** Raíz del proyecto (donde va `.opencode/agents/`). */
  projectRoot: string
  /** Catálogo de agency-agents. */
  catalog: CatalogAgent[]
  /** Objetivo de la corrida, para los prompts de factory. */
  objective: string
  /** Máximo de agentes a materializar en este despacho (límite de concurrencia). */
  maxAgents: number
  /** Tope de complementos por card. */
  maxComplements: number
  /** Cobertura mínima para aceptar un match del catálogo. */
  minCoverage: number
  /** Agentes ya registrados (para no duplicar roles). */
  existing: RosterEntry[]
}

export interface DispatchedAgent {
  /** Id lógico del agente (ficha). */
  agentId: string
  /** Nombre del agente OpenCode. */
  agentName: string
  /** Card que lleva. `null` si es un par disponible. */
  cardId: string | null
  role: string
  displayName: string
  source: "agency-agents" | "factory"
  coverage: number
  /** Capabilities que este agente aporta y el primario no cubría. */
  contributes: string[]
  /** El prompt con el que arranca. */
  prompt: string
  /** Archivo de agente materializado. */
  agentFile: string | null
  /** Nombres de los 4 artefactos del briefing. */
  artifacts: string[]
  /** ¿Es un par libre (sin card) o un owner? */
  isPeer: boolean
  /** true si esta entrada ya existía en el roster (owner pre-asignado) y se
   *  reutilizó con el mismo id, ficha original y ámbito de la card actual.
   */
  reused?: boolean
}

export interface DispatchResult {
  dispatched: DispatchedAgent[]
  /** Cards que quedaron sin owner. */
  unassigned: string[]
  /** Capabilities que ningún agente del equipo cubre. */
  uncovered: string[]
  /** Por qué no se pudo despachar algo. */
  notes: string[]
}

/** Nombre del agente OpenCode derivado del rol. */
export function agentNameFor(role: string): string {
  const slug = role
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `oficina-${slug}`.slice(0, 48)
}

import type { TraitInfo } from "./traits.js"

/**
 * Construye el prompt de arranque de un agente.
 *
 * Es la suma de tres cosas:
 * 1. El prompt de origen del catálogo (verbatim) — de ahí viene la especialidad.
 * 2. La ficha — el contrato del rol: scope, peers, límites.
 * 3. El briefing — la misión de esta card en concreto.
 * El peso de cada uno y el modo cell se pesan aquí: la `memory` y los
 * `traits` del stack detectado del repo.
 */
export function buildAgentPrompt(
  ficha: Ficha,
  briefing: Briefing,
  isPeer = false,
  memory?: string,
  traits?: TraitInfo[],
): string {
  const sections: string[] = []

  // La hoja de entorno va PRIMERO: antes de que el agente toque shell o
  // execute, tiene que saber qué runtime tiene enfrente. Va primero para
  // que el modelo lo lea antes que cualquier instrucción de trabajo.
  sections.push(renderEnvironmentSheet())

  if (ficha.source.sourcePrompt) {
    sections.push(
      [
        "# Tu especialidad (prompt de origen)",
        "",
        "> Este texto define quién sos y cómo pensás. No lo resumas ni lo contradigas.",
        "",
        ficha.source.sourcePrompt,
      ].join("\n"),
    )
  }

  if (ficha.source.vibe) {
    sections.push(`**Tu vibe:** ${ficha.source.vibe}`)
  }

  sections.push(
    [
      "# Tu rol en esta oficina",
      "",
      `- **id:** \`${ficha.id}\``,
      `- **rol:** \`${ficha.role}\``,
      `- **capacidades:** ${ficha.capabilities.slice(0, 12).join(", ")}`,
      `- **podés tocar:** ${ficha.scope.mayTouch.join(", ")}`,
      `- **no podés tocar:** ${ficha.scope.forbidden.join(", ")}`,
      `- **tus pares (para pedir ayuda):** ${ficha.peers.join(", ") || "(ninguno declarado)"}`,
      "",
      "**Límites duros:**",
      ...ficha.mustNot.map((m) => `- ${m}`),
    ].join("\n"),
  )

  sections.push(
    [
      "# Tu briefing",
      "",
      "Leelo entero antes de tocar nada. Tiene el orden justo: lo que sos, lo que hacés, lo que ya sabés, lo que NO sabés, tu territorio, cómo trabajás, tu canal, qué se espera de vos, lo que no podés hacer y cómo se mide que terminaste.",
      "",
      renderBriefingPrompt(briefing),
    ].join("\n"),
  )

  sections.push(
    [
      "# Cómo trabajás en la mesa",
      "",
      "Estás en una mesa con otros agentes. Cada uno tiene lo suyo, pero se hablan:",
      "",
      "- **Si te trabás o te falta contexto:** pedí ayuda por el bus (`oficina_bus` action=`help`). No te tragues el trabajo de otro.",
      "- **Si te sobra tiempo:** ofrecé ayuda o reclamá una card sin owner (`oficina_mesa` action=`claim`).",
      "- **Si alguien te pregunta:** contestá por el bus. No te quedes mudo.",
      "- **Si tu scope no alcanza:** pedí ampliación por el bus. No te lo expies por tu cuenta.",
      "- **Si encontrás algo que otro está haciendo:** avisá por el bus antes de tocarlo.",
      "",
      "Al terminar tu card: dejá `handoff.md` y `evidence.md` en la carpeta de entregables de tu card (la indica tu briefing), registrá cada criterio de aceptación con `oficina_evidence` (action=add), entregá con `oficina_submit`, y **ofrecé ayuda** para lo que sigue.",
    ].join("\n"),
  )

  // Los pares libres (sin card propia) tienen un trabajo distinto: recibir
  // del bus y responder. Sin esta sección, el par se spawnea, lee su
  // especialidad, no encuentra ninguna instrucción de triage, y los
  // HELP_REQUEST dirigidos a él se mueren en el canal. Era un hueco real:
  // el bus funcionaba, el pool estaba lleno, y nadie contestaba.
  if (isPeer) {
    sections.push(
      [
        "# Sos un par libre (sin card propia): tu trabajo es responder al equipo",
        "",
        "No tenés card asignada. Tu valor es la ayuda puntual con tu especialidad. El protocolo:",
        "",
        "1. **Tu primer acto es `oficina_next`** con tu `agentId`: te muestra tu inbox (los pedidos de ayuda dirigidos a vos) y el estado de la mesa.",
        "2. Si tenés un `HELP_REQUEST` dirigido a vos, respondé YA con `oficina_next` action=`HELP_RESPOND`:",
        "   - `HELP_ACCEPT` si podés dar la respuesta completa,",
        "   - `HELP_PARTIAL` si aportás parte (decí qué parte falta),",
        "   - `HELP_QUESTION` si necesitás contexto antes de comprometerte,",
        "   - `HELP_DECLINE` con motivo concreto si no es tu dominio.",
        "3. La respuesta lleva **sustancia real**: criterios, números, riesgos, referencias. Un \"te aviso\" no es una respuesta.",
        "4. Si no tenés pedidos pendientes: quedás a disposición (`STAY_IDLE` con justificación) o reclamá una card sin owner (`oficina_assign`).",
        "5. Respondé en el `messageId` del pedido — una respuesta sin correlación es ruido en el bus.",
      ].join("\n"),
    )
  }

  // Memoria episódica del proyecto (memory.md). Determinística, rotada a
  // 150 líneas. Evita que el agente repita errores que la oficina ya pagó.
  // Traits activos del stack detectado en el repo. Únicamente los relevantes.
  if (traits && traits.length > 0) {
    sections.push(
      [
        "## Active Environment & Stack Traits",
        "",
        "Estos traits fueron auditados automáticamente en este repo; aplicá los que correspondan a tu card:",
        "",
        ...traits.flatMap((t) => [`### ${t.title}`, "", t.body, ""]),
      ].join("\n"),
    )
  }

  if (memory) {
    sections.push(
      [
        "## Lo que ya sabés (memory.md del proyecto)",
        "",
        memory,
        "",
        "Usá este resumen: no repitas gates que ya fallaron por lo mismo, ni enfoques ya aplicados.",
      ].join("\n"),
    )
  }

  return sections.join("\n\n---\n\n")
}

/**
 * Materializa un agente como archivo markdown de OpenCode.
 *
 * Se escribe en `.opencode/agents/` del proyecto: queda versionado con el
 * repo, es reproducible, y la próxima sesión el agente ya está registrado.
 *
 * Los agentes fabricados persisten además con metadatos de origen:
 * `generated_by: factory`, `created_for_task`, `stack_tags` — para que el
 * catálogo vivo sepa quién los generó, para qué tarea y con qué stack.
 */
/** Busca el root del repo (directorio con .git). */
async function findGitRoot(start: string): Promise<string | null> {
  let current = path.resolve(start)
  for (;;) {
    try {
      const stat = await fs.stat(path.join(current, ".git"))
      if (stat) return current
    } catch {
      // no .git here
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/** ¿El directorio se ve como raíz de proyecto (tiene package.json o .git)? */
async function isProjectRoot(dir: string): Promise<boolean> {
  for (const marker of ["package.json", ".git"]) {
    try {
      const stat = await fs.stat(path.join(dir, marker))
      if (stat) return true
    } catch {
      // marker ausente
    }
  }
  return false
}

export async function materializeAgent(
  projectRoot: string,
  ficha: Ficha,
  briefing: Briefing,
  factoryMeta?: { createdForTask?: string; stackTags?: string[] },
  agentsDir = path.join(".opencode", "agents"),
): Promise<string> {
  // Si projectRoot ya es un proyecto (tiene package.json o .git), ESCRIBIR AHÍ.
  // Solo subir a un git root ANCESTOR cuando projectRoot es un subdirectorio
  // pelado (sin package.json ni .git) de un monorepo. Esto evita que un tmp dir
  // bajo un home que es repo git (C:\Users\<user>\.git) escape a la raíz del home.
  const resolvedRoot = path.resolve(projectRoot)
  const looksLikeProject = await isProjectRoot(resolvedRoot)
  const targetRoot = looksLikeProject
    ? resolvedRoot
    : (await findGitRoot(resolvedRoot)) ?? resolvedRoot

  const dir = path.join(targetRoot, agentsDir)
  await ensureDir(dir)

  const name = agentNameFor(ficha.role)
  const file = path.join(dir, `${name}.md`)

  const isFactory = ficha.source?.kind === "factory"
  const frontmatter = [
    "---",
    `description: ${ficha.displayName} — ${ficha.capabilities.slice(0, 5).join(", ") || "especialista de la oficina"}`,
    "mode: subagent",
    "hidden: true",
    ...(isFactory
      ? [
          "generated_by: factory",
          `created_for_task: ${(factoryMeta?.createdForTask ?? "").replace(/\n/g, " ").trim()}`,
          `stack_tags: ${(factoryMeta?.stackTags ?? []).join(", ")}`,
        ]
      : []),
    "permission:",
    "  edit: allow",
    "  shell: allow",
    "  task: allow",
    "---",
    "",
  ].join("\n")

  const body = [
    `# ${ficha.displayName}`,
    "",
    "> Agente generado por la OFICINA. Su especialidad viene del catálogo de agency-agents.",
    "",
    "## Tu entorno de ejecución",
    "",
    "```markdown",
    renderEnvironmentSheet(),
    "```",
    "",
    "## Tu especialidad (prompt de origen)",
    "",
    "```markdown",
    ficha.source.sourcePrompt ?? "(sin prompt de origen)",
    "```",
    "",
    "## Tu briefing",
    "",
    "> El briefing va completo acá para que el agente tenga el contexto aunque",
    "> se lo inyecto en el prompt de arranque. Mismo contenido, dos vías.",
    "",
    ...briefing.sections
      .filter((s) => s.id !== "identidad")
      .map((s) => `### ${s.title}\n\n${s.content}\n`),
    "## Cómo trabajás",
    "",
    "- Leé tu briefing completo antes de tocar nada.",
    "- Pedí ayuda por el bus si el trabajo se sale de tu scope.",
    "- No revises tu propio trabajo: otro lo hace.",
    "- Dejá `handoff.md` y `evidence.md` con la entrega.",
  ].join("\n")

  await writeAtomic(file, `${frontmatter}${body}\n`)
  return file
}

/**
 * Despacha el equipo de una corrida.
 *
 * Para cada card sin owner:
 * - Resuelve el panel (primario + complementos).
 * - Materializa el agente primario con su briefing.
 * - Materializa los complementos como pares disponibles.
 *
 * Respeta el presupuesto de agentes y reutiliza roles ya desplegados.
 */
export async function dispatchOffice(
  office: Office,
  state: OfficeState,
  options: DispatchOptions,
): Promise<DispatchResult> {
  const result: DispatchResult = {
    dispatched: [],
    unassigned: [],
    uncovered: [],
    notes: [],
  }

  const roster = await office.loadRoster(state.runId)
  const alreadyDeployed = new Map(options.existing.map((e) => [e.role, e]))

  let agentsDispatched = 0
  const liteMode = state.mode === "lite"
  const maxAgents = options.maxAgents

  for (const cardId of state.order) {
    const card = state.cards[cardId]
    if (!card) continue
    if (card.owner) continue
    // Un dependiente se despacha cuando lo que espera está DONE (C05).
    if (pendingDependencies(state, card).length > 0) continue
    // Modo Célula: 1 Ejecutor. Una card por corrida.
    if (liteMode && result.dispatched.length >= 1) break

    // M1: un rol pedido en el plan no se discute con el catálogo.
    if (card.role) {
      const primary =
        agentsDispatched < maxAgents
          ? await instantiate(
              office, roster, explicitAgent(card, options.catalog), card, options,
              card.requiredCapabilities, [], false, undefined, state,
            )
          : undefined
      if (!primary) {
        result.unassigned.push(cardId)
        continue
      }
      agentsDispatched += 1
      result.dispatched.push(primary)
      card.owner = primary.agentId
      card.reviewer = null
      continue
    }

    const panel: RolePanel = buildPanel(options.catalog, card.requiredCapabilities, {
      maxComplements: liteMode ? 0 : options.maxComplements,
      minCoverage: options.minCoverage,
    })

    if (agentsDispatched >= maxAgents) {
      result.unassigned.push(cardId)
      result.notes.push(`Límite de agentes alcanzado (${maxAgents}): ${cardId} quedó sin owner.`)
      continue
    }

    // ── Sin match suficiente: se FABRICA el rol ──
    //
    // El protocolo es explicito: "factory si la cobertura es < 60%. Nunca
    // fuerces un mal match." Antes esta rama dejaba la card sin owner, y
    // el matcher tomaba el primero de la lista cuando todos empataban en
    // 3% — un mentor de ServiceNow para "sumar dos numeros".
    //
    // Un rol fabricado con el contexto de la card es infinitamente mas
    // util que un rol del catalogo que no tiene nada que ver.
    if (!panel.primary) {
      const fabricando = await instantiateFactory(office, roster, card, options, state)
      if (!fabricando) {
        result.unassigned.push(cardId)
        result.notes.push(
          `La card ${cardId} no tiene match en el catálogo con cobertura ≥ ${options.minCoverage}.`,
        )
        continue
      }
      agentsDispatched += 1
      result.dispatched.push(fabricando)
      card.owner = fabricando.agentId
      card.reviewer = null
      result.notes.push(
        `La card ${cardId} no tiene match en el catálogo con cobertura ≥ ${options.minCoverage}: ` +
          `se fabricó un rol especifico para sus capabilities.`,
      )
      continue
    }

    for (const missing of panel.primary.missing) {
      if (!result.uncovered.includes(missing)) result.uncovered.push(missing)
    }

    if (panel.fallback) {
      result.notes.push(
        `La card ${cardId} no tiene match solido en el catálogo (minimo ${options.minCoverage}); ` +
          `se usa ${panel.primary.agent.slug} por ser el mejor disponible.`,
      )
    }

    const primary = await instantiate(
      office,
      roster,
      panel.primary.agent,
      card,
      options,
      panel.primary.agent.capabilities,
      [],
      false,
      undefined, // No reutilizar primarios entre tarjetas: cada card tiene su owner único
      state,
    )
    if (!primary) {
      result.unassigned.push(cardId)
      continue
    }
    agentsDispatched += 1
    result.dispatched.push(primary)
    card.owner = primary.agentId
    card.reviewer = null // el Integrador lo asigna después

    // Las capabilities que el primario no cubre se cubren con los
    // complementos. El hueco real se calcula al final, cuando ya sabemos
    // quién cubre qué.
    for (const complement of panel.complements) {
      if (agentsDispatched >= maxAgents) {
        result.notes.push(
          `Límite de agentes alcanzado (${maxAgents}): no se pudo materializar complemento ${complement.agent.slug} de ${cardId}.`,
        )
        break
      }
      const contributes = complement.matched.filter((m) => !panel.primary!.matched.includes(m))
      const peer = await instantiate(
        office,
        roster,
        complement.agent,
        card,
        options,
        complement.agent.capabilities,
        contributes,
        true,
        alreadyDeployed.get(complement.agent.slug),
        state,
      )
      if (!peer) continue
      agentsDispatched += 1
      result.dispatched.push(peer)
      // Actualizar alreadyDeployed para que las siguientes tarjetas reutilicen este peer
      const peerEntry = roster.agents[peer.agentId]
      if (peerEntry) alreadyDeployed.set(complement.agent.slug, peerEntry)
      // Lo que aporta el complemento ya no es un hueco.
      for (const cap of contributes) {
        const idx = result.uncovered.indexOf(cap)
        if (idx !== -1) result.uncovered.splice(idx, 1)
      }
    }
  }

  await office.saveRoster(roster)
  await office.saveState(state)
  return result
}

/**
 * Fabrica el rol de una card que el catálogo no cubre.
 *
 * ## Por qué un rol fabricado y no "el menos malo"
 *
 * Cuando el mejor match del catálogo da 3% de cobertura, TODOS dan 3%: no
 * hay un match, hay ruido. Tomar el primero de la lista produce un agente
 * competente en otra cosa — un mentor de ServiceNow para "sumar dos
 * números" — que además **cree** que su especialidad aplica.
 *
 * Un rol fabricado con el contexto de la card es peor en充电 y mejor en
 * todo lo demás: conoce el objetivo, el scope y los modos de fallo, y su
 * briefing tiene las mismas 10 secciones que el de un agente del catálogo.
 *
 * AHORA: el agente se crea como archivo persistente en `.opencode/agents/`
 * y se añade al catálogo dinámico para que futuras cards lo puedan usar.
 */
async function instantiateFactory(
  office: Office,
  roster: Roster,
  card: Card,
  options: DispatchOptions,
  state?: OfficeState,
): Promise<DispatchedAgent | undefined> {
  const capabilities = card.requiredCapabilities.length > 0 ? card.requiredCapabilities : ["implementacion"]
  const role = `implementador-${capabilities.slice(0, 2).join("-")}`.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()

  // Crear agente persistente (archivo .md en .opencode/agents/)
  const persistent = await createPersistentAgent(options.projectRoot, {
    role,
    displayName: `Implementador (${capabilities.slice(0, 3).join(", ")})`,
    capabilities,
    scope: { mayTouch: card.scope.mayTouch, forbidden: card.scope.forbidden },
    canDelegate: true,
    objective: options.objective,
    createdForTask: card.title,
    stackTags: capabilities,
    mission: `Entregar ${card.title} cumpliendo exactamente: ${card.acceptance.join("; ")}.`,
    failureModes: [
      "El entregable no compila o el gate falla",
      "Se escribio fuera del scope de la card",
      "La evidencia no demuestra los criterios de aceptacion",
    ],
  }, office.agentsDir)

  // Añadir al catálogo dinámico para que futuras cards lo matchen
  const dynamicAgent: CatalogAgent = {
    slug: persistent.slug,
    displayName: `Implementador (${capabilities.slice(0, 3).join(", ")})`,
    description: `Especialista fabricado para ${capabilities.join(", ")}`,
    vibe: `Rol fabricado para esta corrida: ${capabilities.slice(0, 3).join(", ")}.`,
    division: "factory",
    path: path.join(office.agentsDir, `${persistent.slug}.md`),
    capabilities,
    missions: [`Entregar ${card.title} cumpliendo exactamente: ${card.acceptance.join("; ")}.`],
    deliverables: ["handoff.md", "evidence.md"],
    advanced: capabilities,
    rules: [
      "Scope is a hard boundary, not a suggestion.",
      "No evidence, no work.",
      "Never review your own work.",
      "Ask before guessing via oficina_bus.",
      "Acknowledge gaps explicitly.",
    ],
    sections: {},
    sourcePrompt: "",
    searchText: `${persistent.slug} ${capabilities.join(" ")} ${card.title} ${card.acceptance.join(" ")}`,
  }
  options.catalog.push(dynamicAgent)

  const ficha = createFicha({
    role,
    displayName: `Implementador (${capabilities.slice(0, 3).join(", ")})`,
    capabilities,
    scope: { mayTouch: card.scope.mayTouch, forbidden: card.scope.forbidden },
    canDelegate: true,
    delegateBudget: 2,
    objective: options.objective,
    mission: `Entregar ${card.title} cumpliendo exactamente: ${card.acceptance.join("; ")}.`,
    failureModes: [
      "El entregable no compila o el gate falla",
      "Se escribio fuera del scope de la card",
      "La evidencia no demuestra los criterios de aceptacion",
    ],
  })

  const briefing = office.buildBriefing(ficha, card, roster, state)
  const memory = await memorySummary(office.paths.officeDir, 6)
  const stackTags = await auditRepo(options.projectRoot)
  const traitIds = selectTraitsForCard(stackTags, card.requiredCapabilities)
  const traits = await loadTraits(options.projectRoot, traitIds)
  const agentFile = await materializeAgent(options.projectRoot, ficha, briefing, {
    createdForTask: card.title,
    stackTags: card.requiredCapabilities,
  }, office.agentsDir)
  const prompt = buildAgentPrompt(ficha, briefing, false, memory, traits)

  roster.agents[ficha.id] = {
    id: ficha.id,
    role: ficha.role,
    displayName: ficha.displayName,
    state: "working",
    capabilities: ficha.capabilities,
    fichaPath: agentFile,
    currentCard: card.id,
    lease: null,
    idleSince: null,
    canAccept: false,
    helpGiven: 0,
    helpReceived: 0,
    helpedPeers: [],
    peers: ficha.peers ? [...ficha.peers] : [],
    canDelegate: false,
    lastHeartbeat: nowIso(),
    source: ficha.source,
  }

  return {
    agentId: ficha.id,
    agentName: agentNameFor(ficha.role),
    cardId: card.id,
    role: ficha.role,
    displayName: ficha.displayName,
    source: "factory",
    coverage: 0,
    contributes: [],
    prompt,
    agentFile,
    artifacts: briefing.artifacts.map((a) => a.filename),
    isPeer: false,
  }
}

/** El agente del catálogo con ese slug o nombre; si no hay, uno con ese rol y nada más. */
function explicitAgent(card: Card, catalog: CatalogAgent[]): CatalogAgent {
  const role = card.role!
  const known = catalog.find((a) => a.slug === role || agentNameFor(a.displayName) === agentNameFor(role))
  if (known) return { ...known, slug: role }
  return {
    slug: role,
    displayName: role,
    description: card.title,
    vibe: "",
    division: "factory",
    path: "",
    capabilities: card.requiredCapabilities,
    missions: [`Entregar ${card.title} cumpliendo exactamente: ${card.acceptance.join("; ")}.`],
    deliverables: ["handoff.md", "evidence.md"],
    advanced: [],
    rules: [],
    sections: {},
    sourcePrompt: "",
    searchText: role,
  }
}

/** Crea (o reutiliza) un agente y devuelve el payload de despacho. */
async function instantiate(
  office: Office,
  roster: Roster,
  catalogAgent: CatalogAgent,
  card: Card,
  options: DispatchOptions,
  capabilities: string[],
  contributes: string[],
  isPeer: boolean,
  reused: RosterEntry | undefined,
  state?: OfficeState,
): Promise<DispatchedAgent | undefined> {
  const role = catalogAgent.slug
  // Usar cardId en el ID para evitar colisiones cuando el mismo rol sirve a múltiples cards.
  // Usamos un hash corto del card.id (8 chars) y nos aseguramos de que no se pierda por truncamiento.
  // El formato es: e-${role}-${hash} (máx 40 chars). Si el role es muy largo, lo truncamos
  // dejando espacio para el prefijo "e-", el separador "-" y el hash de 8 chars.
  const MAX_ID_LEN = 40
  const CARD_SUFFIX_LEN = 12
  const PREFIX_LEN = 2 // "e-"
  const SEPARATOR_LEN = 1 // "-"
  const MAX_ROLE_LEN = MAX_ID_LEN - PREFIX_LEN - SEPARATOR_LEN - CARD_SUFFIX_LEN // 25
  
  const baseRole = reused?.id?.replace(/^e-/, '').split('-')[0] ?? role
  const truncatedRole = baseRole.length > MAX_ROLE_LEN ? baseRole.slice(0, MAX_ROLE_LEN) : baseRole
  const cardSuffix = stableHash(card.id).slice(0, CARD_SUFFIX_LEN)
  const agentId = isPeer 
    ? `e-${truncatedRole}`.slice(0, MAX_ID_LEN)
    : `e-${truncatedRole}-${cardSuffix}`

  const ficha: Ficha = {
    id: agentId,
    role,
    displayName: catalogAgent.displayName,
    source: {
      kind: "agency-agents",
      division: catalogAgent.division,
      path: catalogAgent.path,
      sourcePrompt: catalogAgent.sourcePrompt,
      vibe: catalogAgent.vibe,
      missions: catalogAgent.missions,
      deliverables: catalogAgent.deliverables,
      rules: catalogAgent.rules,
    },
    capabilities,
    tools: ["read", "glob", "grep", "edit", "write", "bash", "task"],
    scope: {
      mayTouch: card.scope.mayTouch,
      forbidden: card.scope.forbidden,
    },
    canDelegate: true,
    delegateBudget: 2,
    peers: [],
    mustNot: [
      "no editar archivos fuera de may_touch",
      "no tocar archivos de forbidden",
      "no aprobar tu propio trabajo",
      "no declarar DONE sin handoff.md y evidence.md",
    ],
    onFinish: "idle-join",
    escalateTo: "integrator",
  }

  const briefing = office.buildBriefing(ficha, card, roster, state)
  const memory = await memorySummary(office.paths.officeDir, 6)
  const stackTags = await auditRepo(options.projectRoot)
  const traitIds = selectTraitsForCard(stackTags, card.requiredCapabilities)
  const traits = await loadTraits(options.projectRoot, traitIds)
  const agentFile = await materializeAgent(options.projectRoot, ficha, briefing, undefined, office.agentsDir)
  const prompt = buildAgentPrompt(ficha, briefing, isPeer, memory, traits)

  roster.agents[ficha.id] = {
    id: ficha.id,
    role: ficha.role,
    displayName: ficha.displayName,
    state: isPeer ? "idle_available" : "working",
    capabilities: ficha.capabilities,
    fichaPath: agentFile,
    currentCard: isPeer ? null : card.id,
    lease: null,
    idleSince: isPeer ? nowIso() : null,
    canAccept: isPeer,
    helpGiven: 0,
    helpReceived: 0,
    helpedPeers: [],
    peers: ficha.peers ? [...ficha.peers] : [],
    canDelegate: false,
    lastHeartbeat: nowIso(),
    source: ficha.source,
  }

  return {
    agentId: ficha.id,
    agentName: agentNameFor(ficha.role),
    cardId: isPeer ? null : card.id,
    role: ficha.role,
    displayName: ficha.displayName,
    source: "agency-agents",
    coverage: 0,
    contributes,
    prompt,
    agentFile,
    artifacts: briefing.artifacts.map((a) => a.filename),
    isPeer,
  }
}

/**
 * Reutiliza un owner pre-asignado (plan-time) sin roster suficiente para un despacho nuevo.
 *
 * ## Por qué existe
 *
 * `dispatchOffice` materializa owners nuevos para cards SIN owner. Pero
 * `savePlan` ya enruta las cards contra el roster disponible; con un roster
 * viejo (corridas anteriores) las cards salen con owner asignado y ninguna
 * se despacha: el equipo queda formado en disco pero sin sesiones.
 *
 * `reviveOwner` toma esa entrada del roster, le reconstruye la ficha con el
 * scope de la card actual, calca el briefing y devuelve el payload de
 * despacho reutilizado. El agente arranca con su especialidad original
 * intacta y con el contexto de ESTA card.
 */
export async function reviveOwner(
  office: Office,
  roster: Roster,
  entry: RosterEntry,
  card: Card,
  options: DispatchOptions,
  state?: OfficeState,
): Promise<DispatchedAgent | undefined> {
  const role = entry.role
  const source = entry.source as Ficha["source"]
  const ficha: Ficha = {
    id: entry.id,
    role,
    displayName: entry.displayName,
    source: source?.kind
      ? source
      : { kind: "agency-agents", division: "", path: "", sourcePrompt: "", vibe: "", missions: [card.title], deliverables: ["handoff.md"], rules: [] },
    capabilities: entry.capabilities,
    tools: ["read", "glob", "grep", "edit", "write", "bash", "task"],
    scope: {
      mayTouch: card.scope.mayTouch,
      forbidden: card.scope.forbidden,
    },
    canDelegate: false,
    delegateBudget: 0,
    peers: entry.peers ? [...entry.peers] : [],
    mustNot: [
      "no editar archivos fuera de may_touch",
      "no tocar archivos de forbidden",
      "no aprobar tu propio trabajo",
      "no declarar DONE sin handoff.md y evidence.md",
    ],
    onFinish: "idle-join",
    escalateTo: "integrator",
  }

  const briefing = office.buildBriefing(ficha, card, roster, state)
  const memory = await memorySummary(office.paths.officeDir, 6)
  const stackTags = await auditRepo(options.projectRoot)
  const traitIds = selectTraitsForCard(stackTags, card.requiredCapabilities)
  const traits = await loadTraits(options.projectRoot, traitIds)
  const agentFile = await materializeAgent(options.projectRoot, ficha, briefing, {
    createdForTask: card.title,
    stackTags: card.requiredCapabilities,
  }, office.agentsDir)
  const prompt = buildAgentPrompt(ficha, briefing, false, memory, traits)

  // La entrada se refresca: sigue el agente, cambia la card que lleva.
  roster.agents[entry.id] = {
    ...entry,
    state: "working",
    currentCard: card.id,
    lease: null,
    idleSince: null,
    canAccept: false,
    helpGiven: 0,
    helpReceived: 0,
    helpedPeers: [],
    lastHeartbeat: nowIso(),
  }

  return {
    agentId: entry.id,
    agentName: agentNameFor(role),
    cardId: card.id,
    role,
    displayName: entry.displayName,
    source: source?.kind === "factory" ? "factory" : "agency-agents",
    coverage: 1,
    contributes: [],
    prompt,
    agentFile,
    artifacts: briefing.artifacts.map((a) => a.filename),
    isPeer: false,
    reused: true,
  }
}
