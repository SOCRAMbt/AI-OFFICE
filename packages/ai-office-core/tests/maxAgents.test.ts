/**
 * /oficina --max-parallel-agents N (alias deprecado --maxagents): el usuario,
 * no el modelo, manda en el tope de sesiones worker ACTIVAS simultáneas (el
 * coordinador NO cuenta). Sin flag: default 2. Con flag: exactamente el tope
 * pedido (hasta 14). El dispatch clampa contra el tope persistido en el estado
 * aunque el modelo intente despachar más.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import path from "node:path"
import os from "node:os"
import fs from "node:fs/promises"
import { Office } from "../src/office.js"
import { buildTools, type OficinaTool } from "../src/tools/index.js"
import { DEFAULT_MAX_PARALLEL_AGENTS, DEFAULT_LIMITS } from "../src/types.js"

describe("/oficina --max-parallel-agents: tope persistido y respetado por dispatch", () => {
  let tmp: string
  let office: Office
  let tools: Record<string, OficinaTool>
  let spawnCalls: Array<Record<string, unknown>> = []
  let childSeq = 0

  const ctx = (agent: string, sessionID = "ses-cmd") => ({
    directory: tmp,
    sessionID,
    agent,
    messageID: "m1",
  })

  const mkCard = (i: number) => ({
    title: `Feature componente ${i}`,
    type: "implementation" as const,
    requiredCapabilities: ["react"],
    scope: { mayTouch: ["**"], forbidden: [] },
    acceptance: [`hecho ${i}`],
    gate: "npm test",
  })

  beforeEach(async () => {
    spawnCalls = []
    childSeq = 0
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oficina-maxag-"))
    await fs.writeFile(
      path.join(tmp, "package.json"),
      JSON.stringify({ name: "cold", scripts: { test: "true" } }),
    )
    const dir = path.join(tmp, "agency", "engineering")
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, "frontend-developer.md"),
      [
        "---",
        "name: Frontend Developer",
        "description: React and CSS specialist",
        "vibe: Performance obsessed.",
        "---",
        "",
        "## Critical Rules You Must Follow",
        "1. No ship without tests.",
        "",
      ].join("\n"),
    )
    const sc = await import("../src/catalog.js")
    office = new Office({
      cwd: tmp,
      limits: DEFAULT_LIMITS,
      catalog: await sc.scanCatalog({ root: path.join(tmp, "agency") }),
      spawner: async (input) => {
        spawnCalls.push(input as unknown as Record<string, unknown>)
        childSeq += 1
        return `child-${childSeq}`
      },
    })
    await office.init()
    tools = buildTools(office)
  })
  afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

  it("sin flag: default 2, despacha <= 2 aunque el modelo pida 10", async () => {
    const plan = await tools.oficina_plan!.execute(
      {
        objective: "seis componentes React",
        mode: "full",
        cards: [1, 2, 3, 4, 5, 6].map(mkCard),
      },
      ctx("build"),
    )
    expect(plan.output).toContain("default 2")
    const state = await office.loadState()
    expect(state.maxParallelAgents).toBe(DEFAULT_MAX_PARALLEL_AGENTS)
    expect(state.maxParallelAgents).toBe(2)
    // alias: maxAgents espeja el mismo valor
    expect(state.maxAgents).toBe(2)
    expect(state.decisions.some((d) => d.reason.includes("max-parallel-agents 2"))).toBe(true)

    const dispatch = await tools.oficina_dispatch!.execute(
      { agentId: "build", maxAgents: 10, maxComplements: 0, spawn: true } as never,
      ctx("build"),
    )
    expect(dispatch.output).toContain("Tope --max-parallel-agents aplicado: 2 (pediste 10")
    expect(spawnCalls.length).toBeLessThanOrEqual(2)
  })

  it("con flag --max-parallel-agents 5: el dispatch alcanza 5, no 2 ni 10", async () => {
    const plan = await tools.oficina_plan!.execute(
      {
        objective: "seis componentes React",
        mode: "full",
        maxParallelAgents: 5,
        cards: [1, 2, 3, 4, 5, 6].map(mkCard),
      },
      ctx("build"),
    )
    expect(plan.output).toContain("(flag --max-parallel-agents)")
    const state = await office.loadState()
    expect(state.maxParallelAgents).toBe(5)
    expect(state.maxAgents).toBe(5)

    const dispatch = await tools.oficina_dispatch!.execute(
      { agentId: "build", maxAgents: 10, maxComplements: 0, spawn: true } as never,
      ctx("build"),
    )
    expect(dispatch.output).toContain("Tope --max-parallel-agents aplicado: 5 (pediste 10")
    expect(spawnCalls.length).toBeLessThanOrEqual(5)
  })

  it("alias --maxagents 1 alimenta el mismo campo (maxParallelAgents=1)", async () => {
    const plan = await tools.oficina_plan!.execute(
      {
        objective: "tema chico",
        mode: "full",
        maxAgents: 1,
        cards: [mkCard(1)],
      },
      ctx("build"),
    )
    expect(plan.output).toContain("Subagentes activos:** 0/1")
    const state = await office.loadState()
    expect(state.maxParallelAgents).toBe(1)
    expect(state.maxAgents).toBe(1)

    const dispatch = await tools.oficina_dispatch!.execute(
      { agentId: "build", maxAgents: 14, maxComplements: 0, spawn: true } as never,
      ctx("build"),
    )
    expect(dispatch.output).toContain("Tope --max-parallel-agents aplicado: 1")
    expect(spawnCalls.length).toBeLessThanOrEqual(1)
  })

  it("valor inválido (0) se normaliza a 1, no al default 10", async () => {
    const plan = await tools.oficina_plan!.execute(
      {
        objective: "tema chico",
        mode: "full",
        maxParallelAgents: 0,
        cards: [mkCard(1)],
      },
      ctx("build"),
    )
    const state = await office.loadState()
    expect(state.maxParallelAgents).toBe(1)
  })
})