/**
 * Reserva atómica global de slots de worker (C3).
 *
 * Demuestra: tope persistido (maxParallelAgents, default 2, coordinador
 * excluido), reserva transaccional bajo lock, conteo de TODA sesión worker
 * viva (con o sin cardId), y que ninguna invocación supera el tope.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import path from "node:path"
import os from "node:os"
import fs from "node:fs/promises"
import { Office } from "../src/office.js"
import { DEFAULT_MAX_PARALLEL_AGENTS, DEFAULT_LIMITS } from "../src/types.js"

describe("Reserva atómica de workers (cap global)", () => {
  let tmp: string
  let office: Office

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oficina-reserva-"))
    await fs.writeFile(path.join(tmp, "package.json"), JSON.stringify({ name: "cold" }))
    office = new Office({ cwd: tmp, limits: DEFAULT_LIMITS, spawner: async () => "child" })
    await office.init()
  })
  afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

  it("sin flag: default 2 workers", async () => {
    const s = await office.loadState()
    const cap = s.maxParallelAgents ?? s.maxAgents ?? DEFAULT_MAX_PARALLEL_AGENTS
    expect(cap).toBe(2)
  })

  it("reserveWorkerSlots concede hasta el tope y no más", async () => {
    const g1 = await office.reserveWorkerSlots(5)
    expect(g1).toBe(2) // cap 2, 0 activos
    // Reserva en vuelo cuenta: un segundo pedido no obtiene slots.
    const g2 = await office.reserveWorkerSlots(5)
    expect(g2).toBe(0)
    await office.commitReservations()
    // Tras commit, sin bindings reales, quedan 2 libres otra vez.
    const g3 = await office.reserveWorkerSlots(5)
    expect(g3).toBe(2)
  })

  it("un par libre sin cardId cuenta en el tope", async () => {
    const s = await office.loadState()
    office.bindSession(s, "ses-free", "agent-free", null) // par libre, sin card
    await office.saveState(s)
    expect(office.countActiveWorkers(s)).toBe(1)
    const g = await office.reserveWorkerSlots(5)
    expect(g).toBe(1) // 1 activo (par libre), cap 2 → 1 disponible
  })

  it("dos reservas concurrentes no superan el tope", async () => {
    const [a, b] = await Promise.all([
      office.reserveWorkerSlots(2),
      office.reserveWorkerSlots(2),
    ])
    expect(a + b).toBeLessThanOrEqual(2)
  })

  it("el coordinador no cuenta (no está en sessions)", async () => {
    const s = await office.loadState()
    expect(office.countActiveWorkers(s)).toBe(0)
    const g = await office.reserveWorkerSlots(2)
    expect(g).toBe(2)
  })

  it("endSession libera el slot", async () => {
    const s = await office.loadState()
    office.bindSession(s, "ses-w", "agent-w", "T-01")
    await office.saveState(s)
    expect(office.countActiveWorkers(s)).toBe(1)
    office.endSession(s, "ses-w")
    expect(office.countActiveWorkers(s)).toBe(0)
  })
})