/** Proceso hijo de las pruebas de estrés: `node --import tsx worker.ts <modo> <dir> <id>`. */
import fs from "node:fs/promises"
import path from "node:path"
import { withLock, withWxLock } from "../../src/atomic.js"
import { claimRunKey } from "../../src/desk/runs.js"
import { Office } from "../../src/office.js"

const [mode, dir, id] = process.argv.slice(2) as [string, string, string]
const note = (decision: string) => ({ at: new Date().toISOString(), cardId: "—", decision: "approved" as const, reason: decision, actor: "integrator" })

/** Espera la señal para que todos arranquen juntos. */
async function barrier(): Promise<void> {
  process.send?.("ready")
  await new Promise<void>((resolve) => process.once("message", () => resolve()))
}

async function mutate(office: Office, tag: string): Promise<void> {
  await office.runUnderLock(async (state) => {
    state.decisions.push(note(tag))
    await office.saveState(state)
  })
  process.send?.({ done: tag })
}

async function main(): Promise<void> {
  const office = new Office({ cwd: dir })
  if (mode === "plan") {
    await barrier()
    const key = await claimRunKey(dir, id)
    const own = new Office({ cwd: dir, runKey: key })
    await own.init()
    await own.savePlan(await own.loadState(), [{ title: `card ${id}`, type: "implementation", acceptance: ["x"], gate: "" }], { objective: id })
    process.send?.({ key: key ?? null })
  } else if (mode === "append") {
    await office.init()
    await barrier()
    for (let i = 0; i < 5; i++) await mutate(office, `${id}-${i}`)
  } else if (mode === "replan") {
    await office.init()
    await barrier()
    const state = await office.loadState()
    state.status = "delivered"
    await office.saveState(state)
    await office.evidence.add("T-00", { id: "n", kind: "artifact", ref: "x" } as never)
    await office.savePlan(await office.loadState(), [{ title: "nueva", type: "implementation", acceptance: ["y"], gate: "" }])
  } else if (mode === "churn") {
    await office.init()
    await barrier()
    for (let i = 0; ; i++) {
      await mutate(office, `${id}-${i}`)
      await office.evidence.add("T-00", { id: `${id}-${i}`, kind: "artifact", ref: "x" } as never)
    }
  } else if (mode === "critical") {
    // Sección crítica que delata dos dueños a la vez.
    const lock = path.join(dir, "the.lock")
    const flag = path.join(dir, "inside")
    await barrier()
    await (process.env.LOCK_KIND === "wx" ? withWxLock : withLock)(lock, async () => {
      try {
        await fs.writeFile(flag, id, { flag: "wx" })
      } catch {
        process.send?.({ overlap: true })
        return
      }
      await new Promise((r) => setTimeout(r, 30))
      await fs.rm(flag, { force: true })
    }, { timeoutMs: 60_000, staleMs: 1_000 })
  }
}

await main()
process.disconnect?.()
