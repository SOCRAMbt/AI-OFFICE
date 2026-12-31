/**
 * Tools de la OFICINA.
 *
 * La superficie que ve el modelo. Diez tools, no treinta: cada tool que se
 * suma es ruido en el contexto de todos los agentes.
 *
 * Lo que el modelo decide: el plan, el contenido, los veredictos, el triage.
 * Lo que el código decide: los gates, los invariantes, el routing, los
 * contadores, los leases. Esa división es la que hace que el sistema sea
 * determinista donde tiene que serlo y creativo donde tiene que serlo.
 */

import {z} from 'zod'
import type { Card, MessageKind, MessagePriority } from "../types.js"
import {CHANNELS} from '../bus.js'
import {Office, renderFicha, pendingDependencies} from '../office.js'
import {renderBriefing} from '../briefing.js'
import {dispatchOffice, reviveOwner} from '../dispatch.js'
import {bootstrapIntegratorIfNeeded} from '../bootstrap.js'
import {snapshotMesa, renderMesa} from '../mesa.js'
import path from 'node:path'
import {shortId, readText, exists} from '../fsx.js'
import {cardDir} from '../paths.js'
import {ActiveWorkersError, isRunOpen, resolveCaller, type Caller} from '../desk/identity.js'
import {authorizeTool} from '../desk/policy.js'
import {pickAssist, sendToAssist} from '../desk/assist.js'

/**
 * La forma neutra de una tool.
 *
 * ## Por qué el motor no depende de ninguna API de plugins
 *
 * OpenCode v1 y v2 tienen APIs de plugins **incompatibles**: v1 usa
 * `{ description, args: zodSchema, execute }` y v2 usa
 * `{ name, description, input: JSONSchema, execute }`. Si el motor usara
 * cualquiera de las dos, la otra version se rompia.
 *
 * Asi que el motor define la forma intermedia y cada entry la traduce:
 * `v1.ts` la envuelve con el helper del plugin v1, `v2.ts` la convierte a
 * JSON Schema con `z.toJSONSchema`.
 *
 * El parametro de tipo `TArgs` no es decorativo: es lo que hace que
 * `args.objective` siga siendo `string` dentro del `execute` en vez de
 * `unknown`. Sin el, el motor entero pierde el tipado de sus argumentos.
 */
export interface OficinaTool<TArgs extends z.ZodTypeAny = z.ZodTypeAny> {
  description: string
  /** Schema zod de los argumentos. */
  args?: TArgs
  execute(args: z.infer<TArgs>, ctx: ToolContext): Promise<OficinaToolResult>
}

/** Lo que recibe la tool: dónde corre y en qué sesión. */
export interface ToolContext {
  /** Directorio del proyecto. */
  directory: string
  /** Sesión que invocó la tool. */
  sessionID: string
  /** Agente que invocó la tool, si el host lo informa. */
  agent?: string
  /** Id del mensaje, si el host lo informa. */
  messageID?: string
}

/** Lo que devuelve la tool. */
export interface OficinaToolResult {
  title: string
  output: string
  metadata?: Record<string, unknown>
}

/**
 * Helper local: construye una tool en la forma neutra.
 *
 * Es la identidad a proposito. Antes usaba el `tool()` del plugin v1, que
 * ataba el motor a esa API.
 *
 * ## Por que construye el `z.object`
 *
 * El helper de v1 recibia los argumentos como **forma plana**
 * (`{ objective: z.string() }`) y armaba el `z.object` por dentro. El motor
 * esta escrito asi, y es la forma mas comoda de declarar una tool. Este
 * helper mantiene esa ergonomia y guarda el objeto construido, que es lo que
 * despues traduce cada entry (v1 lo pasa tal cual, v2 lo convierte a JSON
 * Schema).
 */
function tool<TShape extends z.ZodRawShape>(input: {
  description: string
  args: TShape
  execute(args: z.infer<z.ZodObject<TShape>>, ctx: ToolContext): Promise<OficinaToolResult>
}): OficinaTool<z.ZodObject<TShape>> {
  return {
    description: input.description,
    args: z.object(input.args),
    execute: input.execute,
  }
}

const cardTypeSchema = z.enum([
  "exploration",
  "design",
  "implementation",
  "bugfix",
  "refactor",
  "testing",
  "docs",
  "security",
  "infra",
])

/**
 * Construye el set de tools dado una instancia de Office.
 *
 * El tipo de retorno es explícito a propósito: sin la anotación, TypeScript
 * no puede nombrar el tipo de los schemas (que viene del zod anidado del
 * plugin) y el build falla con TS2742.
 */
/** Hooks que el entry point puede inyectar en el ciclo de la corrida. */
export interface ToolHooks {
  /** El host ordena la ayuda (C13) desde su propio hook: `oficina_submit` no la repite. */
  hostAssists?: boolean
  /** ¿La sesión tiene padre? Sin esto, toda sesión sin asiento se trata como raíz. */
  isChildSession?: (sessionId: string) => boolean | Promise<boolean>
  /** ¿La sesión sigue existiendo? Solo un `false` habilita la toma de control. */
  sessionExists?: (sessionId: string) => boolean | Promise<boolean>
  /**
   * Resuelve el office para un directorio de sesión (ventana/hueco en una
   * sesión de otro proyecto). Sin esto, cada tool usa el `Office` base del
   * plugin — una oficina única para todas las ventanas.
   */
  getOffice?: (dir: string) => Office
}

export function buildTools(office: Office, hooks: ToolHooks = {}): Record<string, OficinaTool> {
  const officeOf = (ctx: { directory: string }) => {
    // El directorio del contexto tiene prioridad sobre el cwd del plugin:
    // es el proyecto real en el que se está trabajando.
    const dir = ctx.directory?.trim()
    if (dir) {
      if (dir === office.paths.projectRoot) return office
      // Fábrica per-dir si hay; si no, oficina liviana (sin spawner/client del host).
      if (hooks.getOffice) return hooks.getOffice(dir)
      return new Office({ cwd: dir, limits: office.limits })
    }
    return office
  }

  const defs: Record<string, OficinaTool> = {
    /**
     * Guarda el plan de cards. El modelo propone; el código valida y rutea.
     */
    oficina_plan: tool({
      description:
        "Guarda el plan de trabajo de la oficina: descompone el objetivo en cards con acceptance criteria verificables, scope y gate. " +
        "El motor valida el plan, rutea owner y reviewer automáticamente, y persiste el estado. " +
        "Usá esto UNA vez, al inicio de la corrida. Un card = un entregable coherente; si tiene más de 5 criterios de aceptación, partila.",
      args: {
        objective: z.string().describe("El objetivo de la corrida, textual."),
        root: z
          .string()
          .optional()
          .describe("Subcarpeta del proyecto (relativa) donde corren build y test. Los scopes siguen siendo desde la raíz."),
        cards: z
          .array(
            z.object({
              title: z.string().describe("Verbo + objeto. Específico."),
              type: cardTypeSchema.describe("Tipo de trabajo."),
              role: z
                .string()
                .optional()
                .describe("Rol explícito para la card (slug o nombre del catálogo, o uno propio). Manda sobre el match."),
              requiredCapabilities: z
                .array(z.string())
                .describe(
                  "Capabilities que el agente necesita. CRÍTICO: usá palabras literales de las descripciones del catálogo " +
                    "(consultalas con oficina_brief o el skill oficina) — el matcher compara contra esas descripciones. " +
                    "Sinónimos inventados (ej. 'conversion' en vez de 'CRO', 'planeamiento financiero' en vez de 'FP&A') " +
                    "producen matches falsos o cobertura 0. Preferí sustantivos técnicos concretos: 'react', 'fp&a', 'penetration testing', 'vo2max'.",
                ),
              scope: z
                .object({
                  mayTouch: z.array(z.string()).describe("Globs que el agente puede tocar."),
                  forbidden: z.array(z.string()).describe("Globs prohibidos."),
                })
                .describe("Scope del agente."),
              acceptance: z
                .array(z.string())
                .describe("Criterios verificables. Nada de 'hecho' genérico."),
              gate: z.string().describe("Condición concreta para pasar a DONE."),
              dependsOn: z.array(z.string()).describe("Ids de cards que deben estar DONE."),
            }),
          )
          .describe("Las cards del plan, en orden de ejecución."),
        mode: z
          .enum(["full", "lite", "auto"])
          .optional()
          .describe("Modo de ejecución: auto = heurística de auto-triage (default) · lite = Modo Célula (1 Ejecutor + 1 Revisor Cruzado) · full = Modo Completo."),
        maxParallelAgents: z
          .number()
          .int()
          .min(1)
          .max(14)
          .optional()
          .describe(
            "Máximo de sesiones worker ACTIVAS simultáneas (flag `--max-parallel-agents N`). " +
              "El coordinador/principal NO cuenta. Default 2. Es una reserva central de la corrida: " +
              "ningún dispatch, retry, complemento ni delegación puede superarlo.",
          ),
        maxAgents: z
          .number()
          .int()
          .min(1)
          .max(14)
          .optional()
          .describe(
            "DEPRECATED — alias de `maxParallelAgents`. Mismo campo persistido. " +
              "Preferí `--max-parallel-agents`.",
          ),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        await off.init()
        if (args.root) {
          const target = path.resolve(off.paths.projectRoot, args.root)
          const inside = path.relative(off.paths.projectRoot, target)
          if (inside.startsWith("..") || path.isAbsolute(inside) || !exists(path.join(target, "."))) {
            return { title: "Plan rechazado", output: `root debe ser una carpeta existente dentro del proyecto: ${args.root}` }
          }
        }
        const state = await off.loadState(args.objective)
        let updated
        try {
          updated = await off.savePlan(state, args.cards as never, {
            mode: args.mode,
            maxParallelAgents: args.maxParallelAgents ?? args.maxAgents,
            objective: args.objective,
            root: args.root,
          })
        } catch (error) {
          if (error instanceof ActiveWorkersError) return { title: "Plan rechazado", output: error.message }
          throw error
        }
        // Una corrida nueva arranca con roster vacío: el coordinador vuelve a sentarse.
        try {
          await bootstrapIntegratorIfNeeded(off, ctx.agent)
        } catch { /* best-effort */ }
        const roster = await off.loadRoster(updated.runId)
        const coordinator = ctx.agent && roster.agents[ctx.agent]?.canDelegate
          ? ctx.agent
          : Object.values(roster.agents).find((a) => a.canDelegate)?.id
        const active = off.countActiveWorkers(updated)
        const cap = updated.maxParallelAgents ?? 2
        const lines = [
          `Plan guardado. ${updated.order.length} cards en la corrida.`,
          "",
          ...updated.order.map((id) => {
            const c = updated.cards[id]!
            return `- **${id}** ${c.title} [${c.type}] owner=${c.owner ?? "(sin owner)"} reviewer=${c.reviewer ?? "(sin reviewer)"} — gate: ${c.gate}`
          }),
          "",
          `**Subagentes activos:** ${active}/${cap}; coordinador excluido` +
            (args.maxParallelAgents != null
              ? " (flag --max-parallel-agents)"
              : args.maxAgents != null
                ? " (flag --maxagents deprecado → max-parallel-agents)"
                : " (default 2 — pasá --max-parallel-agents para cambiarlo)"),
          "",
          ...(coordinator
            ? [`**agentId del coordinador: \`${coordinator}\`** (usalo en \`oficina_dispatch\` y demás tools de coordinación).`]
            : []),
          `Siguiente paso: llamá \`oficina_dispatch\` para armar el equipo.`,
        ]
        return {
          title: `Plan guardado: ${updated.order.length} cards`,
          output: lines.join("\n"),
          metadata: { runId: updated.runId, cards: updated.order.length, maxParallelAgents: cap },
        }
      },
    }),

    /**
     * Lee el estado de la corrida.
     */
    oficina_board: tool({
      description:
        "Muestra el estado de la oficina: cards, sus owners, revisiones pendientes, agentes libres, agentes muertos y presupuesto. " +
        "Usá esto para saber en qué punto estás antes de actuar.",
      args: {
        filter: z.enum(["all", "todo", "in_progress", "review", "done", "blocked", "escalated", "blocked_escalated"]).default("all"),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        const snap = await off.snapshot()
        const { state, roster, idle, working, dead } = snap

        const cards = Object.values(state.cards).filter(
          (c) => args.filter === "all" || c.state === args.filter,
        )

        const lines: string[] = [
          `# OFICINA — ${state.objective}`,
          "",
          `**Estado:** ${state.status} · **iteración:** ${state.iteration} · **cards:** ${Object.keys(state.cards).length}`,
          "",
          "## Cards",
          "",
          cards.length === 0 ? "(ninguna)" : "",
          ...cards.map(
            (c) =>
              `- **${c.id}** [${c.state}] ${c.title} · owner=${c.owner ?? "—"} reviewer=${c.reviewer ?? "—"} · rechazos=${c.rejections} · ${c.result ?? ""}`,
          ),
          "",
          `## Agentes (${Object.keys(roster.agents).length})`,
          "",
          `**Trabajando:** ${working.map((a) => `${a.id}(${a.role})`).join(", ") || "—"}`,
          `**Libres:** ${idle.map((a) => `${a.id}(${a.role})`).join(", ") || "—"}`,
          `**Sin heartbeat:** ${dead.map((a) => `${a.id}(${a.role})`).join(", ") || "—"}`,
        ]

        return {
          title: `Oficina: ${state.status} · ${Object.keys(state.cards).length} cards`,
          output: lines.join("\n"),
          metadata: {
            status: state.status,
            cards: Object.keys(state.cards).length,
            idle: idle.length,
            dead: dead.length,
          },
        }
      },
    }),

    /**
     * Toma trabajo: claim de la próxima card o de una card puntual.
     */
    oficina_assign: tool({
      description:
        "Tomá trabajo en la oficina. Sin cardId, toma la próxima card lista (dependencias satisfechas, o retomando una en curso). " +
        "Con cardId, reclama una card puntual — es el claim proactivo del pool libre. Si la card ya está tomada por otro agente, el motor lo rechaza.",
      args: {
        agentId: z.string().describe("Tu id de agente (el de tu ficha)."),
        cardId: z.string().optional().describe("Card puntual a reclamar. Opcional."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        const state = await off.loadState()

        let card: Card | null = null
        let reason = ""

        if (args.cardId) {
          const claimed = await off.claimCard(state, args.agentId, args.cardId, ctx.sessionID)
          if (!claimed.ok) {
            return { title: "No se pudo reclamar", output: claimed.reason }
          }
          card = state.cards[args.cardId] ?? null
          reason = claimed.reason
        } else {
          const next = await off.claimNext(state, args.agentId, ctx.sessionID)
          card = next.card
          reason = next.reason
        }

        if (!card) {
          return { title: "Sin trabajo disponible", output: reason }
        }

        const roster = await off.loadRoster(state.runId)
        const entry = roster.agents[args.agentId]
        const findings = card.rejections > 0
          ? await readText(path.join(cardDir(off.paths, card.id), `findings-${card.rejections}.md`))
          : null

        return {
          title: `${card.id}: ${card.title}`,
          output: [
            `**Card ${card.id}: ${card.title}** (${card.type})`,
            "",
            `**Por qué esta:** ${reason}`,
            ...(findings ? ["", "**Hallazgos del último rechazo (corregí exactamente esto):**", findings] : []),
            "",
            "**Acceptance criteria:**",
            ...card.acceptance.map((a: string) => `- ${a}`),
            "",
            `**Gate:** ${card.gate}`,
            "",
            "**Scope (may_touch):**",
            ...card.scope.mayTouch.map((s: string) => `- ${s}`),
            "",
            "**Scope (forbidden):**",
            ...card.scope.forbidden.map((s: string) => `- ${s}`),
            "",
            `**Tus peers:** ${entry?.capabilities.join(", ") ?? "—"}`,
            `**Revisor:** ${card.reviewer ?? "—"} (no sos vos)`,
            "",
            "Escribí tu trabajo, y cuando termines registrá cada criterio de aceptación con `oficina_evidence` (action=add, requirementIndex, kind, ref) y después llamá `oficina_submit` con el handoff y la evidencia real.",
          ].join("\n"),
          metadata: { cardId: card.id, type: card.type },
        }
      },
    }),

    /**
     * Entrega el trabajo de una card.
     */
    oficina_submit: tool({
      description:
        "Entrega el trabajo de una card: escribís el handoff (qué hiciste, qué archivos tocaste, qué decidiste, qué quedó afuera) y la evidencia real (salida literal de los comandos que corriste). " +
        "Sin evidencia pegada, la card no se puede aprobar. Después de esto, la card pasa a REVIEW.",
      args: {
        agentId: z.string().describe("Tu id de agente."),
        cardId: z.string().describe("La card que entregás."),
        handoff: z.string().describe("Qué hiciste. Con paths de archivo concretos."),
        evidence: z.string().optional().describe("Salida real de los comandos, pegada literal."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        const state = await off.loadState()
        const result = await off.submitWork(state, args.cardId, args.agentId, {
          handoff: args.handoff,
          evidence: args.evidence,
        }, ctx.sessionID)
        if (!result.ok) return { title: "No se pudo entregar", output: result.reason }

        const card = state.cards[args.cardId]!
        const assist = await orderAssist(off, ctx.sessionID)
        return {
          title: `${args.cardId} entregada`,
          output: [
            result.reason,
            "",
            `**Revisor asignado:** ${card.reviewer ?? "(sin asignar)"}`,
            "",
            "El revisor corre ahora. Si te rechaza, vas a recibir el motivo y una instrucción concreta de qué corregir.",
            ...(assist ? ["", assist] : []),
          ].join("\n"),
          metadata: { cardId: args.cardId },
        }
      },
    }),

    /**
     * Registra el veredicto de revisión.
     */
    oficina_review: tool({
      description:
        "Registrá el veredicto de una revisión. NUNCA revises una card que vos implementaste: el motor te lo rechaza. " +
        "El review necesita un ledger de lectura (qué leíste completo, qué callers leíste) y findings con confianza 0-100. " +
        "Solo se reportan findings con confianza ≥ 80.",
      args: {
        agentId: z.string().describe("Tu id de agente (el revisor)."),
        cardId: z.string().describe("La card revisada."),
        verdict: z.enum(["approved", "rejected"]).describe("Veredicto."),
        reason: z.string().describe("Por qué. Si aprobaste, qué te quedó claro; si rechazaste, qué falla exactamente."),
        review: z.string().describe("El review completo en markdown: ledger de lectura, findings con path:línea, escenario de reproducción, fix y test de regresión."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        const state = await off.loadState()
        const result = await off.submitReview(state, args.cardId, args.agentId, args.verdict, {
          review: args.review,
          reason: args.reason,
        }, ctx.sessionID)
        if (!result.ok) return { title: "Review inválido", output: result.reason }
        return {
          title: `${args.cardId}: ${args.verdict}`,
          output: [
            `**Veredicto: ${args.verdict.toUpperCase()}**`,
            "",
            result.reason,
            "",
            result.action === "run_gates"
              ? "Ahora corré los gates: `oficina_gate`."
              : result.action === "escalate"
                ? "La card agotó los reintentos. Se escala al usuario con opciones concretas."
                : "La card vuelve a trabajo. Corregí exactamente lo que el review marcó.",
          ].join("\n"),
          metadata: { cardId: args.cardId, verdict: args.verdict, action: result.action },
        }
      },
    }),

    /**
     * Corre los gates de calidad.
     */
    oficina_gate: tool({
      description:
        "Corre los gates de calidad de una card: build, type check, lint, tests, security grep y diff review. " +
        "Son comandos reales — el motor interpretan exit codes, no tu opinión. Si pasan, la card se cierra. " +
        "Si fallan, la salida real queda en el artefacto y la card vuelve a trabajo con el motivo.",
      args: {
        cardId: z.string().describe("La card a verificar."),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        const state = await off.loadState()
        const gates = await off.runGates(state, args.cardId)

        const table = (rows: typeof gates.technical) =>
          rows.map((r) => `| ${r.phase} | \`${r.command ?? "—"}\` | ${r.outcome.toUpperCase()} | ${r.detail} |`).join("\n")

        const closed = await off.closeCard(state, args.cardId, gates)

        return {
          title: `${args.cardId}: gates ${gates.passed ? "PASS" : "FAIL"}`,
          output: [
            `## Gate técnico: ${gates.technicalOutcome.toUpperCase()}`,
            "",
            "| Fase | Comando | Resultado | Detalle |",
            "|------|---------|-----------|---------|",
            table(gates.technical),
            "",
            `## Gate seguridad: ${gates.securityOutcome.toUpperCase()}`,
            "",
            "| Fase | Comando | Resultado | Detalle |",
            "|------|---------|-----------|---------|",
            table(gates.security),
            "",
            closed.ok
              ? `✅ **${closed.reason}**`
              : `❌ **${closed.reason}**`,
            "",
            "La salida completa de cada comando quedó en `" + off.officeRel + "/artifacts/<card>/gates.md`.",
          ].join("\n"),
          metadata: {
            cardId: args.cardId,
            passed: gates.passed,
            technical: gates.technicalOutcome,
            security: gates.securityOutcome,
          },
        }
      },
    }),

    /**
     * Bus de mensajes: pedir ayuda, recibir, acusar recibo.
     */
    oficina_bus: tool({
      description:
        "Bus de mensajes de la oficina. Acciones: 'send' (mandar un mensaje), 'receive' (leer lo que te llegó), 'ack' (acusar recibo), 'help' (pedir ayuda a un peer o al pool). " +
        "Pedir ayuda es un verbo de primera clase: si la tarea es de otro dominio, pedila en vez de Stretcharla.",
      args: {
        action: z.enum(["send", "receive", "ack", "help"]),
        agentId: z.string().describe("Tu id de agente."),
        to: z.array(z.string()).default(["*"]).describe("Destinatarios. ['*'] es broadcast al pool."),
        kind: z
          .enum([
            "HELP_REQUEST",
            "HELP_ACCEPT",
            "HELP_DECLINE",
            "HELP_PARTIAL",
            "HELP_QUESTION",
            "QUESTION",
            "ANSWER",
            "SPAWN_REQUEST",
            "SPAWN_APPROVED",
            "SPAWN_REJECTED",
            "CLAIM",
            "RELEASE",
            "STATUS",
            "NOTICE",
          ])
          .optional()
          .describe("Tipo de mensaje. Requerido para send/help."),
        subject: z.string().optional().describe("Card o tema del mensaje."),
        body: z.string().optional().describe("Cuerpo del mensaje en texto o JSON."),
        messageId: z.string().optional().describe("Id del mensaje (para ack)."),
        need: z.string().optional().describe("Para help: qué necesitás."),
        whyMe: z.string().optional().describe("Para help: por qué no lo resolvés vos."),
        priority: z.enum(["low", "normal", "high", "critical"]).default("normal"),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()

        if (args.action === "receive") {
          const messages = await off.bus.receive(args.agentId, [CHANNELS.peer, CHANNELS.flow, CHANNELS.command, CHANNELS.arch])
          if (messages.length === 0) {
            return { title: "Sin mensajes", output: "No hay mensajes nuevos en tu inbox." }
          }
          return {
            title: `${messages.length} mensajes`,
            output: messages
              .map(
                (m) =>
                  `### [${m.kind}] de ${m.from} — ${m.subject}\n${JSON.stringify(m.body, null, 2)}\n_(id: ${m.id})_`,
              )
              .join("\n\n"),
            metadata: { count: messages.length },
          }
        }

        if (args.action === "ack") {
          if (!args.messageId) return { title: "Falta messageId", output: "Indicá el messageId a acusar." }
          await off.bus.ack(args.agentId, args.messageId)
          return { title: "Acusado", output: `Mensaje ${args.messageId} acusado.` }
        }

        if (args.action === "help") {
          if (!args.need) return { title: "Falta need", output: "Indicá qué necesitás." }
          const state = await off.loadState()
          const cardId = args.subject ?? ""
          const route = await off.routeHelpRequest(state, args.agentId, cardId)
          const targets = route.targets.length > 0 ? route.targets : args.to
          if (targets.length === 0) {
            return { title: "Sin destinatario", output: `No hay a quién pedirle: ${route.reason}` }
          }
          const msg = await off.bus.requestHelp({
            from: args.agentId,
            to: targets,
            cardId,
            need: args.need,
            whyMe: args.whyMe ?? "",
          })
          return {
            title: `Ayuda pedida a ${targets.join(", ")}`,
            output: `Pedido de ayuda publicado (${msg.id}). Destinatarios: ${targets.join(", ")}. Razón del routing: ${route.reason}.`,
            metadata: { messageId: msg.id, targets },
          }
        }

        // send
        if (!args.kind) return { title: "Falta kind", output: "Indicá el tipo de mensaje." }
        const msg = await off.bus.send(CHANNELS.peer, {
          from: args.agentId,
          to: args.to,
          kind: args.kind as MessageKind,
          subject: args.subject ?? "",
          body: args.body ? safeJson(args.body) : {},
          priority: args.priority as MessagePriority,
        })
        return { title: `Mensaje ${msg.id}`, output: `Publicado en el canal peer (seq ${msg.seq}).` }
      },
    }),

    /**
     * Solicita desplegar un agente nuevo.
     */
    oficina_spawn: tool({
      description:
        "Pedí desplegar un agente nuevo cuando el rol que te falta NO está en el roster. " +
        "El Integrador aprueba o rechaza: si la capacidad ya la cubre un peer desplegado, te dice a quién preguntar. " +
        "No clones agentes por tu cuenta: el motor mantiene el registro y el presupuesto de spawns.",
      args: {
        agentId: z.string().describe("Tu id de agente."),
        requestedRole: z.string().describe("El rol que necesitás."),
        capabilities: z.array(z.string()).describe("Capabilities del rol nuevo."),
        reason: z.string().describe("Por qué lo necesitás y por qué ningún peeractual lo cubre."),
        cardId: z.string().optional().describe("Card donde lo vas a usar."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        const state = await off.loadState()
        const roster = await off.loadRoster(state.runId)

        // ¿Ya existe un agente con ese rol?
        const existing = Object.values(roster.agents).find((a) => a.role === args.requestedRole)
        if (existing) {
          return {
            title: "El rol ya existe",
            output: `El rol \`${args.requestedRole}\` ya está desplegado como \`${existing.id}\` (${existing.state}). Pedile ayuda a él en vez de spawnear.`,
          }
        }

        // ¿Algún peer ya cubre la capacidad?
        const covered = Object.values(roster.agents).filter((a) =>
          args.capabilities.some((c) => a.capabilities.includes(c)),
        )
        if (covered.length > 0) {
          return {
            title: "La capacidad ya está cubierta",
            output: [
              `Estos agentes ya cubren alguna de las capabilities que pediste:`,
              ...covered.map((a) => `- ${a.id} (${a.role}) — ${a.capabilities.join(", ")}`),
              "",
              "Pediles ayuda por el bus antes de spawnear. Spawnear duplicaría capacidad.",
            ].join("\n"),
          }
        }

        const msg = await off.bus.send(CHANNELS.flow, {
          from: args.agentId,
          to: ["integrator"],
          kind: "SPAWN_REQUEST",
          subject: args.cardId ?? "",
          body: {
            requested_role: args.requestedRole,
            capabilities: args.capabilities,
            reason: args.reason,
          },
          idempotencyKey: `spawn:${args.requestedRole}:${args.agentId}`,
        })

        return {
          title: `Spawn solicitado: ${args.requestedRole}`,
          output: `Spawn request publicado (${msg.id}). El Integrador lo aprueba o lo rechaza. Te llega la respuesta por el bus.`,
          metadata: { messageId: msg.id, role: args.requestedRole },
        }
      },
    }),

    /**
     * Escala al usuario.
     */
    oficina_escalate: tool({
      description:
        "Escalá al usuario cuando hay un bloqueo real: dependencia externa, conflicto que ningún coordinador resuelve, " +
        "o presupuesto agotado. NUNCA con un monólogo: siempre 2-3 opciones concretas con trade-off y tu recomendación. " +
        "Lo que un coordinador puede resolver NO se escala.",
      args: {
        agentId: z.string().describe("Tu id de agente."),
        cardId: z.string().describe("La card bloqueada."),
        cause: z.string().describe("Causa raíz. Qué impide avanzar."),
        options: z
          .array(
            z.object({
              label: z.string().describe("Qué hacer."),
              tradeoff: z.string().describe("Qué cuesta o qué se pierde."),
            }),
          )
          .min(2)
          .describe("Entre 2 y 3 opciones concretas."),
        recommendation: z.string().describe("Cuál recomendás y por qué."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.escalate(args.cardId, args)

        return {
          title: `Escalado: ${args.cardId}`,
          output: [
            `**Causa raíz:** ${args.cause}`,
            "",
            "**Opciones:**",
            ...args.options.map((o, i) => `${i + 1}. ${o.label} — ${o.tradeoff}`),
            "",
            `**Recomendación:** ${args.recommendation}`,
          ].join("\n"),
          metadata: { cardId: args.cardId, options: args.options.length },
        }
      },
    }),

    /**
     * Genera el briefing de un agente para una card.
     */
    oficina_brief: tool({
      description:
        "Generá el briefing de un agente: el contrato de información completo con 10 secciones en orden fijo " +
        "(quién sos · tu misión · lo que ya sabés · lo que NO sabés · tu territorio · cómo trabajás · tu canal · " +
        "qué se espera de vos · lo que no podés hacer · cómo se mide que terminaste). " +
        "Las secciones requeridas son el mínimo: si falta alguna, el briefing se marca INCOMPLETO y el agente no arranca. " +
        "Devuelve también las alternativas de rol que servían, para que elCommander pueda repartir carga.",
      args: {
        role: z.string().describe("El rol que querés. Se resuelve contra el catálogo de agency-agents."),
        capabilities: z.array(z.string()).describe("Capabilities que el rol necesita."),
        cardId: z.string().optional().describe("Card a la que se asignará. Si se omite, se usa una card de ejemplo."),
        objective: z.string().optional().describe("Objetivo de la corrida, para que el briefing no sea genérico."),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        await off.init()

        const resolved = await off.resolveFicha({
          role: args.role,
          capabilities: args.capabilities,
          objective: args.objective,
        })

        const state = await off.loadState()
        const card =
          (args.cardId ? state.cards[args.cardId] : undefined) ??
          state.order.map((id) => state.cards[id]).find((c) => c && c.state === "todo")

        if (!card) {
          return {
            title: "Sin card para el briefing",
            output:
              "No hay ninguna card en la corrida. Pasá `cardId` de una card existente, o armá el plan primero con `oficina_plan`.",
          }
        }

        const roster = await off.loadRoster(state.runId)
        const briefing = off.buildBriefing(resolved.ficha, card, roster, state)

        const alternatives = resolved.alternatives
          .slice(0, 4)
          .map(
            (alt) =>
              `- \`${alt.agent.slug}\` (${alt.agent.division}) — cobertura ${(alt.coverage * 100).toFixed(0)}%`,
          )

        // El panel: primario + complementos + huecos. Los complementos son
        // los agentes que cubren lo que el primario NO cubre.
        const panel = resolved.panel
        const panelLines: string[] = []
        if (panel?.primary) {
          panelLines.push(
            `**Primario:** \`${panel.primary.agent.slug}\` (${panel.primary.agent.division}) — ${(panel.primary.coverage * 100).toFixed(0)}% · cubre ${panel.primary.matched.join(", ") || "—"}`,
          )
          for (const c of panel.complements) {
            const aporta = c.matched.filter((m) => !panel.primary!.matched.includes(m))
            panelLines.push(
              `**Complemento:** \`${c.agent.slug}\` (${c.agent.division}) — ${(c.coverage * 100).toFixed(0)}% · aporta ${aporta.join(", ") || "—"}`,
            )
          }
          if (panel.uncovered.length > 0) {
            panelLines.push(
              `**Sin cubrir por nadie del panel:** ${panel.uncovered.join(", ")} — considerá partir la card o fabricar un rol.`,
            )
          }
        }

        return {
          title: `Briefing de ${resolved.ficha.displayName} — ${card.id}`,
          output: [
            `**Rol:** \`${resolved.ficha.role}\` · **origen:** ${resolved.source} · **cobertura:** ${(resolved.coverage * 100).toFixed(0)}%`,
            `**Card:** ${card.id} — ${card.title}`,
            `**Briefing:** ${briefing.complete ? "COMPLETO" : `INCOMPLETO — faltan: ${briefing.missing.join(", ")}`}`,
            "",
            ...(panelLines.length > 0 ? ["### Panel de roles", "", ...panelLines, ""] : []),
            "---",
            "",
            renderBriefing(briefing),
            "---",
            "",
            "**Alternativas de rol** (por si querés repartir carga):",
            ...alternatives,
            "",
            `Los 4 artefactos (\`ficha.md\`, \`misiones.md\`, \`protocolo.md\`, \`bus.md\`) se escriben en \`.oficina/fichas/${resolved.ficha.id}/\` al desplegar.`,
          ].join("\n"),
          metadata: {
            agentId: resolved.ficha.id,
            source: resolved.source,
            coverage: resolved.coverage,
            complete: briefing.complete,
            missing: briefing.missing,
            complements: resolved.panel?.complements.length ?? 0,
            uncovered: resolved.panel?.uncovered ?? [],
          },
        }
      },
    }),

    /**
     * Resuelve un rol a una ficha.
     */
    oficina_ficha: tool({
      description:
        "Resolvé un rol a una ficha de agente. El motor busca en el catálogo de agency-agents el agente que mejor matchea las capabilities; " +
        "si la cobertura es menor al 60%, lo fabrica desde un template con el contexto de la corrida. " +
        "Devuelve la ficha completa: scope, peers, límites y prompt de origen.",
      args: {
        role: z.string().describe("El rol que querés."),
        capabilities: z.array(z.string()).describe("Capabilities necesarias."),
        scope: z
          .object({
            mayTouch: z.array(z.string()).describe("Globs que el agente puede tocar."),
            forbidden: z.array(z.string()).describe("Globs prohibidos."),
          })
          .describe("Scope del agente.")
          .optional(),
        canDelegate: z.boolean().default(false),
        delegateBudget: z.number().int().min(0).max(5).default(0),
        peers: z.array(z.string()).default([]),
        objective: z.string().optional().describe("Objetivo de la corrida, para que el prompt no sea genérico."),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        await off.init()
        const result = await off.resolveFicha({
          role: args.role,
          capabilities: args.capabilities,
          scope: args.scope,
          canDelegate: args.canDelegate,
          delegateBudget: args.delegateBudget,
          peers: args.peers,
          objective: args.objective,
        })
        const entry = await off.deploy(result.ficha)

        return {
          title: `${result.ficha.displayName} (${result.source})`,
          output: [
            renderFicha(result.ficha),
            `**Agente desplegado:** \`${entry.id}\` — usá este id en todas las llamadas.`,
            `**Origen:** ${result.source} · **cobertura:** ${(result.coverage * 100).toFixed(0)}%`,
          ].join("\n"),
          metadata: { agentId: entry.id, source: result.source, coverage: result.coverage },
        }
      },
    }),

    /**
     * Despacha el equipo: crea los subagentes y les da el briefing.
     */
    oficina_dispatch: tool({
      description:
        "Despacha el equipo de la corrida. Para cada card sin owner: resuelve el rol desde el catálogo de agency-agents " +
        "(o lo fabrica si no hay match), materializa el agente con su briefing de 10 secciones, y devuelve el prompt " +
        "de arranque de cada uno. Los complementos del panel quedan disponibles como pares para pedir ayuda. " +
        "Usá esto UNA vez, después de `oficina_plan`: es el momento en que el equipo se forma.",
      args: {
        agentId: z.string().describe("Tu id de agente: el 'agentId del coordinador' que imprime oficina_plan (con canDelegate)."),
        maxAgents: z
          .number()
          .int()
          .min(1)
          .max(14)
          .default(10)
          .describe(
            "Máximo de agentes a materializar en esta llamada. Efectivo: el menor entre esto, el tope persistido por " +
              "`oficina_plan` (`--max-parallel-agents N`; default 2, coordinador excluido) y los límites del sistema. " +
              "Ningún valor supera el tope de la corrida.",
          ),
        maxComplements: z.number().int().min(0).max(3).default(2).describe("Complementos por card."),
        spawn: z
          .boolean()
          .default(true)
          .describe("Si es true, arranca los subagentes en paralelo automáticamente."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()
        const preState = await off.loadState()
        const cap = preState.maxParallelAgents ?? preState.maxAgents ?? 2
        // Reserva IDENTIFICADA: este dispatch es dueño de su propia reserva.
        // La secuencia reserve → dispatch/save → spawn → commit ocurre bajo el
        // mismo lock de corrida; el commit libera SOLO esta reserva, así dos
        // dispatches solapados no se pisan (el contador global anterior se
        // ponía a 0 en cada commit y pisaba las reservas de otro dispatch).
        const reservationId = shortId("rsv")
        // Reserva atómica bajo lock: cuenta workers activos (bindings + reservas
        // en vuelo del ledger) contra el tope. Ningún dispatch concurrente supera
        // el cap.
        const granted = await off.reserveWorkerSlots(
          Math.min(args.maxAgents, off.limits.maxConcurrentAgents),
          reservationId,
        )
        // Estado FRESCO tras la reserva: incluye la reserva recién escrita (un
        // snapshot viejo acá la pisaría al guardar el dispatch).
        const state = await off.loadState()
        const activeWorkers = off.countActiveWorkers(state)
        const effectiveMaxAgents = granted
        const capNote =
          granted < args.maxAgents
            ? `Tope --max-parallel-agents aplicado: ${String(granted)} ` +
              `(pediste ${String(args.maxAgents)}; activos ${activeWorkers}/${cap}, coordinador excluido)`
            : null
        const catalog = await off.catalog()
        const roster = await off.loadRoster(state.runId)
        const caller = roster.agents[args.agentId]
        // Autoridad de despacho: la ficha declara canDelegate (integrator/
        // commander). Fallback a la lista de roles para rosters creados antes
        // de que el campo existiera (backward compat).
        const callerCanDelegate = caller?.canDelegate ?? ["integrator", "commander", "architect"].includes(caller?.role ?? "")
        if (!caller || !callerCanDelegate) {
          await off.commitReservations(reservationId)
          return { title: "No autorizado", output: "Solo agentes con canDelegate (integrator/commander) pueden despachar el equipo." }
        }

        // Dispatch bajo el MISMO lock que la reserva: `runUnderLock` recarga
        // estado fresco y `dispatchOffice` guarda sobre ese fresco, sin pisar
        // reservas ni owners escritos por otro dispatch intercalado.
        const result = await off.runUnderLock((fresh) =>
          dispatchOffice(off, fresh, {
            projectRoot: off.paths.projectRoot,
            catalog,
            objective: state.objective,
            maxAgents: effectiveMaxAgents,
            maxComplements: args.maxComplements,
            minCoverage: off.limits.minCatalogCoverage,
            existing: Object.values(roster.agents),
          }),
        )

        // Revive owners pre-asignados en plan-time para cards accionables
        // cuyo owner existe en el roster pero ninguna sesión lo enlaza todavía.
        // Sin este pase, las corridas enrutadas con un roster viejo terminan
        // con 0 agentes despachados y 0 sesiones arrancadas.
        const revived: string[] = []
        const reviveFailed: string[] = []
        if (args.spawn) {
          const postDispatch = await off.loadState()
          const postRoster = await off.loadRoster(postDispatch.runId)
          const dispatchedKeys = new Set(result.dispatched.map((a) => `${a.agentId}:${a.cardId}`))
          // Slots comprometidos por OTROS: bindings pre-existentes + reservas
          // ajenas. La reserva de ESTE dispatch (`granted`) es nuestra y este
          // pase la usa: no se descuenta contra sí misma (si no, el revive
          // queda bloqueado siempre que la reserva alcanza el tope — el conteo
          // la sumaba dos veces y las corridas con roster viejo no arrancaban
          // a nadie).
          const othersUsed = Math.max(0, off.countActiveWorkers(postDispatch) - granted)
          // Presupuesto propio: la reserva cubre los revividos MÁS los
          // `result.dispatched` que se spawnearán después de este pase.
          const ownBudget = Math.max(0, granted - result.dispatched.length)
          let revivedCount = 0
          for (const cardId of postDispatch.order) {
            if (othersUsed + revivedCount >= cap || revivedCount >= ownBudget) {
              reviveFailed.push(`${cardId} (sin slot: ${othersUsed + revivedCount}/${cap})`)
              continue
            }
            const card = postDispatch.cards[cardId]
            if (!card || !card.owner) continue
            if (card.state !== "in_progress" && pendingDependencies(postDispatch, card).length > 0) continue
            if (card.state !== "todo" && card.state !== "in_progress" && card.state !== "rework") continue
            if (dispatchedKeys.has(`${card.owner}:${cardId}`)) continue
            // Owner ya enlazado con una sesión para ESTA card: no duplicar.
            const bindingFound = Object.values(postDispatch.sessions).some(
              (s) => s.agentId === card.owner && s.cardId === cardId,
            )
            if (bindingFound) continue
            const entry = postRoster.agents[card.owner]
            if (!entry) continue
            const reused = await reviveOwner(off, postRoster, entry, card, {
              projectRoot: off.paths.projectRoot,
              catalog,
              objective: postDispatch.objective,
              maxAgents: 1,
              maxComplements: 0,
              minCoverage: 0.3,
              existing: [],
            }, postDispatch)
            if (!reused) {
              reviveFailed.push(cardId)
              continue
            }
            const ok = await off.spawnAgent(
              ctx.sessionID,
              reused.agentName,
              reused.prompt,
              cardId,
              { agentId: reused.agentId, cardId: reused.cardId },
            )
            if (ok) {
              revived.push(`${reused.agentName} (${reused.role})`)
              dispatchedKeys.add(`${reused.agentId}:${cardId}`)
              revivedCount += 1
            } else {
              reviveFailed.push(cardId)
            }
          }
          if (revived.length > 0) await off.saveRoster(postRoster)
        }

        // Segunda mitad del routing: savePlan corrió con el roster vacío y
        // dejó reviewer=null en todas las cards. Ahora el roster existe y se
        // puede asignar. Sin esto, submitReview es estructuralmente imposible
        // (exige card.reviewer === reviewerId y el campo era null para siempre).
        const reviewersAssigned = await off.assignReviewers(state)

        // Arranque de los agentes. LOS PARES TAMBIÉN: un par materializado
        // pero sin sesión no puede recibir del bus, y los HELP_REQUEST
        // dirigidos a él se mueren en el canal. Materializar no es arrancar.
        const spawned: string[] = []
        const spawnFailed: string[] = []
        if (args.spawn) {
          for (const agent of result.dispatched) {
            const ok = await off.spawnAgent(
              ctx.sessionID,
              agent.agentName,
              agent.prompt,
              agent.cardId ?? "",
              { agentId: agent.agentId, cardId: agent.cardId },
            )
            if (ok) spawned.push(`${agent.agentName} (${agent.role})`)
            else spawnFailed.push(agent.agentName)
          }
        }
        // Confirma las reservas: libera SOLO la reserva de ESTE dispatch (no el
        // cero global). Las sesiones reales quedan en `sessions`; las que
        // fallaron liberan su slot. A partir de acá sólo los bindings cuentan.
        await off.commitReservations(reservationId)

        const lines: string[] = [
          `**Equipo despachado:** ${result.dispatched.length} agentes (${result.dispatched.filter((a) => !a.isPeer).length} con card, ${result.dispatched.filter((a) => a.isPeer).length} como pares libres)`,
          ...(capNote ? [capNote] : []),
          "",
          "| Agente | Rol | Card | Origen | Aporta |",
          "|--------|-----|------|--------|---------|",
          ...result.dispatched.map(
            (a) =>
              `| \`${a.agentName}\` | ${a.displayName} | ${a.cardId ?? "— (par libre)"} | ${a.source} | ${a.contributes.join(", ") || "—"} |`,
          ),
        ]

        if (spawned.length > 0 || revived.length > 0) {
          const parts = [...spawned]
          if (revived.length > 0) parts.push(...revived.map((r) => `${r} (reutilizado)`))
          lines.push("", `**Arrancados (con sesión viva):** ${parts.join(", ")}`)
        }
        if (reviveFailed.length > 0) {
          lines.push(
            "",
            `**⚠ Owners sin arrancar:** ${reviveFailed.join(", ")} — existían en el roster pero no se pudo materializar/arrancar. Re-corré el despacho.`,
          )
        }
        if (spawnFailed.length > 0) {
          lines.push(
            "",
            `**⚠️ Spawn falló para:** ${spawnFailed.join(", ")} — materializados pero SIN sesión. Un agente sin sesión no puede recibir del bus: arrancalo manual con su prompt de arranque antes de seguir.`,
          )
        }
        if (!args.spawn) {
          lines.push(
            "",
            "**⚠️ spawn=false: ningún agente tiene sesión viva.** Materializar en `.opencode/agents/` NO es arrancar: sin sesión, los HELP_REQUEST a los pares se mueren en el canal y las cards quedan sin nadie trabajándolas. Spawneá cada agente con su prompt de arranque (re-corré `oficina_dispatch` con spawn=true, o usá los prompts de `oficina_brief`).",
          )
        }
        if (reviewersAssigned.length > 0) {
          lines.push("", `**Reviewers asignados:** ${reviewersAssigned.join(", ")}`)
        } else if (result.dispatched.some((a) => !a.isPeer)) {
          lines.push("", "**Reviewers:** sin cambios (o ya asignados, o el roster no dio candidato distinto del owner).")
        }
        if (result.uncovered.length > 0) {
          lines.push(
            "",
            `**Capabilities que nadie cubre:** ${result.uncovered.join(", ")}`,
            "",
            "Opciones: partir la card en dos (una por dominio), fabricar el rol con `oficina_spawn`, o aceptar la deuda.",
          )
        }
        if (result.unassigned.length > 0) {
          lines.push("", `**Cards sin owner:** ${result.unassigned.join(", ")}`)
        }
        for (const note of result.notes) lines.push(`- ${note}`)

        lines.push(
          "",
          "**Agentes materializados en** `.opencode/agents/` — versionados con el repo y disponibles la próxima sesión.",
        )

        return {
          title: `Equipo despachado: ${result.dispatched.length} agentes`,
          output: lines.join("\n"),
          metadata: {
            dispatched: result.dispatched.length,
            spawned: spawned.length,
            uncovered: result.uncovered,
            unassigned: result.unassigned,
          },
        }
      },
    }),

    /**
     * La mesa: la vista compartida del equipo.
     */
    oficina_mesa: tool({
      description:
        "La mesa de la oficina: quién está trabajando en qué, quién está libre para ayudar, qué cards no tienen owner, " +
        "qué pedidos de ayuda siguen sin responder y qué preguntas están abiertas. " +
        "Usala antes de reclamar trabajo, antes de pedir ayuda (para saber a quién) y cuando te digan que te asignaron una card.",
      args: {
        action: z
          .enum(["view", "read", "respond", "offer", "claim"])
          .default("view")
          .describe("view = foto de la mesa · read = mis mensajes · respond = contestar un pedido · offer = ofrecer ayuda · claim = reclamar una card"),
        agentId: z.string().describe("Tu id de agente."),
        messageId: z.string().optional().describe("Mensaje al que respondés (para respond)."),
        kind: z
          .enum([
            "HELP_ACCEPT",
            "HELP_DECLINE",
            "HELP_PARTIAL",
            "HELP_QUESTION",
            "CLAIM",
            "NOTICE",
          ])
          .optional()
          .describe("Tipo de respuesta (para respond/offer)."),
        cardId: z.string().optional().describe("Card (para respond/claim)."),
        body: z.string().optional().describe("Tu respuesta o anuncio."),
        to: z.array(z.string()).optional().describe("Destinatarios (para offer)."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()

        if (args.action === "view") {
          const snapshot = await snapshotMesa(off)
          return {
            title: `Mesa: ${snapshot.trabajando.length} trabajando · ${snapshot.libres.length} libres`,
            output: renderMesa(snapshot),
            metadata: {
              working: snapshot.trabajando.length,
              free: snapshot.libres.length,
              unowned: snapshot.sinOwner.length,
              helpOpen: snapshot.ayudaAbierta.length,
            },
          }
        }

        if (args.action === "read") {
          const messages = await off.bus.receive(args.agentId, [CHANNELS.peer, CHANNELS.flow, CHANNELS.command, CHANNELS.arch])
          if (messages.length === 0) {
            return { title: "Sin mensajes", output: "No hay mensajes nuevos en tu inbox." }
          }
          return {
            title: `${messages.length} mensajes`,
            output: messages
              .map(
                (m) =>
                  `### [${m.kind}] de ${m.from} — ${m.subject}\n${JSON.stringify(m.body, null, 2)}\n_(id: ${m.id})_`,
              )
              .join("\n\n"),
            metadata: { count: messages.length },
          }
        }

        if (args.action === "respond" || args.action === "offer") {
          if (!args.messageId && args.action === "respond") {
            return { title: "Falta messageId", output: "Indicá el messageId del pedido al que respondés." }
          }
          const msg = await off.bus.send(CHANNELS.peer, {
            from: args.agentId,
            to: args.to ?? (await askerOf(off, args.messageId)),
            kind: (args.kind ?? "HELP_ACCEPT") as never,
            subject: args.cardId ?? "",
            body: args.body ? safeJson(args.body) : {},
            inReplyTo: args.messageId ?? null,
          })
          await off.bus.ack(args.agentId, args.messageId ?? msg.id)
          return {
            title: `Mensaje publicado: ${msg.kind}`,
            output: `Publicado en el canal peer (seq ${msg.seq}).`,
            metadata: { messageId: msg.id },
          }
        }

        // claim
        if (!args.cardId) {
          return { title: "Falta cardId", output: "Indicá la card que reclamás." }
        }
        const state = await off.loadState()
        const claimed = await off.claimCard(state, args.agentId, args.cardId, ctx.sessionID)
        if (!claimed.ok) {
          return { title: "No se pudo reclamar", output: claimed.reason }
        }
        await off.bus.send(CHANNELS.peer, {
          from: args.agentId,
          to: ["*"],
          kind: "CLAIM",
          subject: args.cardId,
          body: { claimed: args.cardId },
        })
        return {
          title: `Card ${args.cardId} reclamada`,
          output: `Reclamaste \`${args.cardId}\`. Avisado en el canal peer.`,
          metadata: { cardId: args.cardId },
        }
      },
    }),

    /**
     * El grafo de requisitos a evidencia.
     */
    oficina_evidence: tool({
      description:
        "La evidencia de una card: cada criterio de aceptación enlazado a lo que lo respalda. " +
        "Usá `view` para ver qué falta y `add` para registrar evidencia (un artefacto, un test, " +
        "un gate o una inspección). Una card NO se puede cerrar sin evidencia de todos sus " +
        "requisitos obligatorios: los gates dicen que el código está sano, la evidencia dice que " +
        "el objetivo está cumplido.",
      args: {
        action: z.enum(["view", "add"]).default("view").describe("view = grafo · add = registrar evidencia"),
        cardId: z.string().describe("Card."),
        agentId: z.string().describe("Tu id de agente."),
        requirement: z.string().optional().describe("Criterio de aceptación (texto exacto). Si falta, se usa el índice."),
        requirementIndex: z.number().int().min(0).optional().describe("Índice del criterio de aceptación."),
        kind: z
          .enum(["artifact", "test", "gate", "inspection", "external"])
          .default("artifact")
          .describe("Tipo de evidencia."),
        ref: z.string().optional().describe("Ruta del artefacto, nombre del test, id del gate o referencia."),
        note: z.string().optional().describe("Qué demuestra esta evidencia."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()
        const state = await off.loadState()
        const card = state.cards[args.cardId]
        if (!card) return { title: "Card inexistente", output: `No existe la card ${args.cardId}.` }

        if (args.action === "view") {
          const graph = await off.evidence.graph(card)
          const { renderEvidenceGraph } = await import("../evidence.js")
          return {
            title: `Evidencia: ${graph.requirements.length} requisitos, ${graph.missingMandatory.length} sin cubrir`,
            output: renderEvidenceGraph(graph),
            metadata: {
              complete: graph.complete,
              missing: graph.missingMandatory.length,
              minLevel: graph.minLevel,
            },
          }
        }

        if (!args.ref) {
          return { title: "Falta ref", output: "Indicá el `ref`: la ruta del artefacto, el test o el gate." }
        }

        const { evidenceFromArtifact, evidenceFromInspection, evidenceFromExternal, evidenceFromTest, evidenceFromGate, validateEvidence } =
          await import("../evidence.js")

        const checked = await validateEvidence({
          kind: args.kind,
          ref: args.ref,
          cardId: card.id,
          projectRoot: off.paths.projectRoot,
          officeDir: off.paths.officeDir,
          recordedBy: args.agentId,
          owner: card.owner,
          reviewer: card.reviewer,
        })
        if (!checked.ok) return { title: "Evidencia rechazada", output: checked.reason }
        const ref = checked.ref

        const requirementText =
          args.requirement ?? card.acceptance[args.requirementIndex ?? 0] ?? ""
        const options = {
          recordedBy: args.agentId,
          requirementIndex: args.requirementIndex ?? card.acceptance.indexOf(requirementText),
          note: args.note,
          owner: card.owner ?? undefined,
          reviewer: card.reviewer ?? undefined,
        }

        const node =
          args.kind === "gate"
            ? evidenceFromGate({ phase: ref.slice("gate:".length), outcome: "pass" } as never, card.id, requirementText, options)
            : args.kind === "test"
              ? evidenceFromTest(ref, card.id, requirementText, options)
              : args.kind === "inspection"
                ? evidenceFromInspection(ref, card.id, requirementText, options)
                : args.kind === "external"
                  ? evidenceFromExternal(ref, card.id, requirementText, options)
                  : evidenceFromArtifact(ref, card.id, requirementText, options)

        await off.evidence.add(card.id, node)
        const graph = await off.evidence.graph(card)
        const { renderEvidenceGraph } = await import("../evidence.js")
        return {
          title: `Evidencia registrada (${graph.complete ? "card completa" : "faltan requisitos"})`,
          output: renderEvidenceGraph(graph),
          metadata: { complete: graph.complete, missing: graph.missingMandatory.length },
        }
      },
    }),

    

    /**
     * El freno de emergencia.
     */
    oficina_stop: tool({
      description:
        "Frena la corrida. Con `halt` la oficina deja de avanzar: no se reanuda sola, no se " +
        "despacha y no se gastan mas tokens. Con `resume` vuelve. Usalo si la corrida se esta " +
        "descontrolando, si el costo se dispara o si querés revisar antes de seguir.",
      args: {
        action: z.enum(["halt", "resume", "release", "takeover"]).default("halt"),
        reason: z.string().optional().describe("Por que frenas (para halt)."),
        agentId: z.string().describe("Tu id de agente (obligatorio para auditoría)."),
        targetAgentId: z.string().optional().describe("Agente a liberar (para release)."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()
        const state = await off.loadState()

        if (args.action === "takeover") {
          const taken = await off.runUnderLock(async (fresh) => {
            const current = fresh.coordinator?.sessionId
            const gone = !current || (await hooks.sessionExists?.(current)) === false
            if (!fresh.halt && !gone) return false
            fresh.coordinator = { sessionId: ctx.sessionID, resumes: 0, notified: [] }
            fresh.decisions.push({
              at: new Date(off.now()).toISOString(),
              cardId: "—",
              decision: "takeover",
              reason: `coordinación tomada por ${ctx.sessionID} (antes: ${current ?? "nadie"})`,
              actor: "usuario",
            })
            await off.saveState(fresh)
            return true
          })
          return taken
            ? { title: "Coordinación tomada", output: "Esta sesión coordina la corrida." }
            : denied("[OFICINA] el coordinador sigue activo: primero oficina_stop action=halt.")
        }

        if (args.action === "resume") {
          await off.resume(state)
          return {
            title: "Corrida reanudada",
            output: "La corrida vuelve a avanzar. El freno de emergencia quedó desactivado.",
            metadata: { halted: false },
          }
        }

        if (args.action === "release") {
          const target = args.targetAgentId ?? args.agentId
          const targetSession = await off.releaseAgent(target)
          if (!targetSession) {
            return { title: "No se encontró sesión", output: `No hay sesión activa para el agente ${target}` }
          }
          return {
            title: "Binding liberado",
            output: `Sesión ${targetSession} desvinculada de su card. El agente ${target} ya no tiene card.`,
            metadata: { released: true, sessionId: targetSession },
          }
        }

        const reason = args.reason ?? "freno manual"
        await off.halt(state, reason, args.agentId ?? "usuario")
        return {
          title: "Corrida detenida",
          output:
            `**La oficina está detenida.**\n\nMotivo: ${reason}\n\n` +
            `No se van a despachar agentes ni a reanudar sesiones. ` +
            `Cuando quieras seguir: \`oficina_stop\` con action="resume".`,
          metadata: { halted: true, reason },
        }
      },
    }),

    /**
     * Limpia mensajes expirados del bus.
     */
    oficina_bus_cleanup: tool({
      description:
        "Limpia mensajes expirados del bus (HELP_REQUEST, QUESTION, etc. que vencieron su TTL). " +
        "Devuelve el número de mensajes eliminados. Útil para mantener el bus limpio.",
      args: {},
      async execute(_args, ctx) {
        const off = officeOf(ctx)
        await off.init()
        const deleted = await off.cleanupBus()
        return {
          title: `Bus limpiado: ${deleted} mensaje(s) expirado(s) eliminado(s)`,
          output: `Se eliminaron ${deleted} mensaje(s) expirado(s) del bus.`,
          metadata: { deleted },
        }
      },
    }),

    /**
     * Estado de coordinación: quién trabaja, ayuda abierta, spawns pendientes.
     */
    oficina_status: tool({
      description:
        "Estado de coordinación de la oficina: agentes trabajando, libres, ayuda abierta, preguntas abiertas, " +
        "spawns pendientes, cards sin owner, y salud de la corrida. Útil para el jefe/coordinador y para debugging.",
      args: {
        filter: z
          .enum(["all", "working", "free", "help", "spawns", "unowned", "health"])
          .default("all")
          .describe("Qué sección mostrar."),
      },
      async execute(args, ctx) {
        const off = officeOf(ctx)
        await off.init()
        const state = await off.loadState()
        const roster = await off.loadRoster(state.runId)
        const mesa = await snapshotMesa(off)
        const agents = Object.values(roster.agents)

        const sections: string[] = ["# Estado de coordinación", ""]

        const showAll = args.filter === "all"

        if (showAll || args.filter === "working") {
          const working = agents.filter((a) => a.state === "working")
          sections.push(
            `## Trabajando (${working.length})`,
            "",
            working.length === 0
              ? "(nadie)"
              : working
                  .map(
                    (a) =>
                      `- **${a.displayName}** (\`${a.id}\`, ${a.role}) → card ${a.currentCard ?? "—"} · idle desde ${a.idleSince ?? "—"}`,
                  )
                  .join("\n"),
            "")
        }

        if (showAll || args.filter === "free") {
          const free = agents.filter((a) => a.state === "idle_available" && a.canAccept)
          sections.push(
            `## Libres para ayudar (${free.length})`,
            "",
            free.length === 0
              ? "(nadie)"
              : free
                  .map(
                    (a) =>
                      `- **${a.displayName}** (\`${a.id}\`, ${a.role}) · capabilities: ${a.capabilities.slice(0, 5).join(", ") || "—"} · idle desde ${a.idleSince}`,
                  )
                  .join("\n"),
            "")
        }

        if (showAll || args.filter === "help") {
          sections.push(
            `## Ayuda abierta (${mesa.ayudaAbierta.length})`,
            "",
            mesa.ayudaAbierta.length === 0
              ? "(ninguna)"
              : mesa.ayudaAbierta
                  .map(
                    (h) =>
                      `- **${h.from}** en \`${h.card}\`: ${h.need} (id: ${h.messageId}) · respondé con \`oficina_mesa\` action=respond messageId=\`${h.messageId}\``,
                  )
                  .join("\n"),
            "")
        }

        if (showAll || args.filter === "spawns") {
          const peerMessages = await off.bus.readChannel(CHANNELS.flow)
          const spawns = peerMessages
            .filter((m) => m.kind === "SPAWN_REQUEST")
            .filter((m) => {
              const answered = peerMessages.some(
                (r) =>
                  (r.kind === "SPAWN_APPROVED" || r.kind === "SPAWN_REJECTED") &&
                  r.inReplyTo === m.id,
              )
              return !answered
            })
          sections.push(
            `## Spawns pendientes (${spawns.length})`,
            "",
            spawns.length === 0
              ? "(ninguno)"
              : spawns
                  .map(
                    (s) =>
                      `- **${s.from}** pide \`${(s.body as Record<string, unknown>)?.requested_role ?? "desconocido"}\` en ${s.subject ?? "general"} (id: ${s.id}) · ${s.body ? `need: ${(s.body as Record<string, unknown>).need}` : ""}`,
                  )
                  .join("\n"),
            "")
        }

        if (showAll || args.filter === "unowned") {
          sections.push(
            `## Cards sin owner (${mesa.sinOwner.length})`,
            "",
            mesa.sinOwner.length === 0
              ? "(ninguna)"
              : mesa.sinOwner
                  .map(
                    (c) =>
                      `- **${c.cardId}** ${c.title} — necesita: ${c.requiredCapabilities.join(", ") || "—"}`,
                  )
                  .join("\n"),
            "")
        }

        if (showAll || args.filter === "health") {
          const state = await off.loadState()
          const deadAgents = agents.filter(
            (a) => a.state !== "retired" && a.state !== "idle_available" && Date.parse(a.lastHeartbeat) < Date.now() - 180_000,
          )
          const pendingCards = Object.values(state.cards).filter((c) => c.state !== "done").length
          const blockedCards = Object.values(state.cards).filter((c) => c.state === "blocked" || c.state === "escalated" || c.state === "blocked_escalated").length
          sections.push(
            `## Salud de la corrida`,
            "",
            `- **Estado:** ${state.status}`,
            `- **Iteración:** ${state.iteration}`,
            `- **Cards pendientes:** ${pendingCards}`,
            `- **Cards bloqueadas/escaladas:** ${blockedCards}`,
            `- **Agentes sin heartbeat:** ${deadAgents.length}`,
            `- **Freno de emergencia:** ${state.halt ? `ACTIVO (${state.halt.reason})` : "inactivo"}`,
            `- **Presupuesto:** ${state.order.length}/${off.limits.maxConcurrentAgents ?? "—"} agents concurrentes, ${Object.values(state.cards).reduce((s, c) => s + c.attempts, 0)}/${off.limits.maxMessagesPerAgent ?? "—"} msgs/agente`,
          )
        }

        return {
          title: `Estado de coordinación (${args.filter})`,
          output: sections.join("\n"),
          metadata: {
            filter: args.filter,
            working: mesa.trabajando.length,
            free: mesa.libres.length,
            helpOpen: mesa.ayudaAbierta.length,
            unowned: mesa.sinOwner.length,
          },
        }
      },
    }),

    /**
     * Cuando un agente termina su card, queda idle o necesita decidir qué hacer:
     * esta tool OBLIGA a pasar por el protocolo de reasignación:
     * 1. Lee la mesa (quién trabaja, libres, ayuda abierta, cards sin owner)
     * 2. Lee el inbox (mensajes del bus)
     * 3. Obliga a decidir: CLAIM, HELP_RESPOND, ASK_COORDINATOR, STAY_IDLE
     *
     * No declarar "terminé" sin pasar por acá.
     */
    oficina_next: tool({
      description:
        "Protocolo obligatorio de siguiente acción. Cuando terminás una card, quedás idle o no sabés qué hacer: " +
        "esta tool te obliga a leer la mesa, leer el inbox y decidir tu próximo movimiento. " +
        "Opciones: CLAIM (reclamar card), HELP_RESPOND (contestar ayuda), ASK_COORDINATOR (preguntar al jefe), STAY_IDLE (justificar). " +
        "NO declarar 'terminé' sin pasar por acá.",
      args: {
        agentId: z.string().describe("Tu id de agente."),
        action: z
          .enum(["CLAIM", "HELP_RESPOND", "ASK_COORDINATOR", "STAY_IDLE"])
          .describe("Qué decidiste hacer."),
        cardId: z.string().optional().describe("Card a reclamar (para CLAIM)."),
        messageId: z.string().optional().describe("Mensaje al que respondés (para HELP_RESPOND)."),
        kind: z
          .enum(["HELP_ACCEPT", "HELP_DECLINE", "HELP_PARTIAL", "HELP_QUESTION"])
          .optional()
          .describe("Tipo de respuesta a ayuda (para HELP_RESPOND)."),
        body: z.string().optional().describe("Cuerpo de la respuesta (para HELP_RESPOND/ASK_COORDINATOR)."),
        justification: z.string().optional().describe("Justificación si te quedás idle (para STAY_IDLE)."),
        to: z.array(z.string()).optional().describe("Destinatarios (para HELP_RESPOND)."),
      },
      async execute(args, ctx) {

        const off = officeOf(ctx)
        await off.init()

        const state = await off.loadState()
        const roster = await off.loadRoster(state.runId)
        const agent = roster.agents[args.agentId]

        if (!agent) {
          return { title: "Agente no encontrado", output: `No existe el agente ${args.agentId} en el roster.` }
        }

        // 1. Leer mesa
        const mesa = await snapshotMesa(off)
        const mesaRender = renderMesa(mesa)

        // 2. Leer inbox
        const messages = await off.bus.receive(args.agentId, [CHANNELS.peer, CHANNELS.flow, CHANNELS.command, CHANNELS.arch])
        const inboxRender = messages.length === 0
          ? "(inbox vacío)"
          : messages
              .map(
                (m) =>
                  `### [${m.kind}] de ${m.from} — ${m.subject}\n${JSON.stringify(m.body, null, 2)}\n_(id: ${m.id})_`,
              )
              .join("\n\n")

        // 3. Ejecutar la acción decidida
        let resultOutput = ""
        let metadata: Record<string, unknown> = {}

        switch (args.action) {
          case "CLAIM": {
            if (!args.cardId) {
              return { title: "Falta cardId", output: "Para CLAIM debes indicar cardId." }
            }
            const claimed = await off.claimCard(state, args.agentId, args.cardId, ctx.sessionID)
            if (!claimed.ok) {
              return { title: "No se pudo reclamar", output: claimed.reason }
            }
            await off.bus.send(CHANNELS.peer, {
              from: args.agentId,
              to: ["*"],
              kind: "CLAIM",
              subject: args.cardId,
              body: { claimed: args.cardId },
            })
            resultOutput = `✅ **Card ${args.cardId} reclamada.**\n\n${claimed.reason}`
            metadata = { action: "CLAIM", cardId: args.cardId }
            break
          }

          case "HELP_RESPOND": {
            if (!args.messageId) {
              return { title: "Falta messageId", output: "Para HELP_RESPOND debes indicar messageId." }
            }
            if (!args.kind) {
              return { title: "Falta kind", output: "Para HELP_RESPOND debes indicar kind (HELP_ACCEPT/HELP_DECLINE/HELP_PARTIAL/HELP_QUESTION)." }
            }
            const msg = await off.bus.send(CHANNELS.peer, {
              from: args.agentId,
              to: args.to ?? (await askerOf(off, args.messageId)),
              kind: args.kind as never,
              subject: args.cardId ?? "",
              body: args.body ? safeJson(args.body) : {},
              inReplyTo: args.messageId,
            })
            await off.bus.ack(args.agentId, args.messageId)
            resultOutput = `✅ **Respuesta de ayuda enviada (${args.kind}).**\n\nPublicado en el canal peer (seq ${msg.seq}).`
            metadata = { action: "HELP_RESPOND", messageId: args.messageId, kind: args.kind }
            break
          }

          case "ASK_COORDINATOR": {
            if (!args.body) {
              return { title: "Falta body", output: "Para ASK_COORDINATOR debes indicar body (la pregunta)." }
            }
            const msg = await off.bus.send(CHANNELS.command, {
              from: args.agentId,
              to: ["commander", "architect", "integrator"],
              kind: "QUESTION",
              subject: args.cardId ?? "general",
              body: { question: args.body },
              priority: "normal",
            })
            resultOutput = `✅ **Pregunta enviada a coordinadores.**\n\nPublicado en canal command (seq ${msg.seq}).`
            metadata = { action: "ASK_COORDINATOR", messageId: msg.id }
            break
          }

          case "STAY_IDLE": {
            if (!args.justification) {
              return { title: "Falta justification", output: "Para STAY_IDLE debes justificar por qué te quedás idle (p. ej. 'esperando respuesta de ayuda en T-03', 'no hay cards que matchen mis capabilities')." }
            }
            // Update agent state to idle_available if it was working and has no current card
            const agentEntry = roster.agents[args.agentId]
            if (agentEntry && agentEntry.state === "working" && !agentEntry.currentCard) {
              await off.setAgentState(state, args.agentId, "idle_available")
            }
            resultOutput = `⏸ **Idle justificado.**\n\nJustificación: ${args.justification}\n\nSeguí atento al inbox y la mesa.`
            metadata = { action: "STAY_IDLE", justification: args.justification }
            break
          }

          default:
            return { title: "Acción inválida", output: `Acción ${args.action} no reconocida.` }
        }

        // Build the full output with mesa and inbox
        const fullOutput = [
          "## Protocolo de siguiente acción (oficina_next)",
          "",
          `**Acción ejecutada:** ${args.action}`,
          resultOutput,
          "",
          "---",
          "",
          "## Mesa (snapshot actual)",
          "",
          mesaRender,
          "",
          "---",
          "",
          "## Inbox",
          "",
          inboxRender,
          "",
          "---",
          "",
          "**Recordá:** No declares la corrida terminada mientras queden cards sin DONE. Si estás trabado, pedí ayuda por el bus o escalá.",
        ].join("\n")

        return {
          title: `Próxima acción: ${args.action}`,
          output: fullOutput,
          metadata,
        }
      },
    }),
  } as Record<string, OficinaTool>

  // Identidad y rol salen de la sesión, nunca de lo que escribió el modelo
  // (C01, C02). El wrapper es la única puerta de todas las tools.
  const wrapped: Record<string, OficinaTool> = {}
  for (const [name, t] of Object.entries(defs)) {
    wrapped[name] = {
      ...t,
      execute: (async (args: unknown, ctx: ToolContext) => {
        const off = officeOf(ctx)
        await off.ensureReady()
        const input = (args ?? {}) as Record<string, unknown>
        const caller = await callerOf(off, name, input, ctx)
        if (name === "oficina_plan" && caller.kind === "root" && (await off.loadState()).coordinator) {
          return denied("[OFICINA] oficina_plan: solo coordinador mientras la corrida esté abierta.")
        }
        const auth = authorizeTool(caller, name, input)
        if (!auth.ok) return denied(auth.reason)
        return t.execute(auth.args as never, ctx)
      }) as never,
    }
  }
  return wrapped

  /** C13 sin depender de ningún hook: quien entrega se lleva la orden de ayuda. */
  async function orderAssist(off: Office, sessionId: string): Promise<string | undefined> {
    if (hooks.hostAssists) return undefined
    const state = await off.loadState()
    const seat = state.sessions[sessionId]
    const target = seat && (await pickAssist(off, state, seat))
    if (!seat || !target) return undefined
    await off.runUnderLock(async (fresh) => {
      const binding = fresh.sessions[sessionId]
      if (binding) Object.assign(binding, { assisted: [...(binding.assisted ?? []), target.card.id], assistOrdered: true })
      await off.saveState(fresh)
    })
    return sendToAssist(off, seat, target)
  }

  /**
   * Quién llama. La primera raíz que coordina queda registrada; el arranque en
   * frío despliega su ficha si el roster todavía no tiene a nadie que delegue.
   */
  async function callerOf(off: Office, name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Caller> {
    const isChild = (await hooks.isChildSession?.(ctx.sessionID)) ?? false
    const state = await off.loadState()
    let caller = resolveCaller(state, ctx.sessionID, isChild)

    // Mirar el tablero no toma el mando; frenar o tomar el control tampoco.
    const passive =
      name === "oficina_board" ||
      name === "oficina_status" ||
      (name === "oficina_stop" && args.action !== "resume" && args.action !== "release")
    if (caller.kind === "root" && !passive && (!state.coordinator || (name === "oficina_plan" && !isRunOpen(state)))) {
      await off.runUnderLock(async (fresh) => {
        fresh.coordinator = { sessionId: ctx.sessionID, resumes: 0, notified: [] }
        await off.saveState(fresh)
      })
      caller = { kind: "coordinator", agentId: null, cardId: null }
    }

    if (caller.kind === "root") return { ...caller, agentId: "usuario" }
    if (caller.kind !== "coordinator") return caller
    try {
      await bootstrapIntegratorIfNeeded(off, ctx.agent)
    } catch { /* best-effort */ }
    const roster = await off.loadRoster((await off.loadState()).runId)
    const own = ctx.agent && roster.agents[ctx.agent]?.canDelegate ? ctx.agent : undefined
    const delegator = Object.values(roster.agents).find((a) => a.canDelegate)?.id
    return { ...caller, agentId: own ?? delegator ?? ctx.agent ?? "integrator" }
  }
}

/** Quién mandó el mensaje que se contesta: sin `to`, la respuesta vuelve a él. */
async function askerOf(off: Office, messageId: string | undefined): Promise<string[]> {
  if (!messageId) return []
  for (const channel of Object.values(CHANNELS)) {
    const found = (await off.bus.readChannel(channel)).find((m) => m.id === messageId)
    if (found) return [found.from]
  }
  return []
}

const denied = (reason: string): OficinaToolResult => ({ title: "No autorizado", output: reason })

function safeJson(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null ? parsed : { text }
  } catch {
    return { text }
  }
}
