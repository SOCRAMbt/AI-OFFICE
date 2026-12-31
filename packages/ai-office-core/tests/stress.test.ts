import { fork, spawnSync, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { withLock, withWxLock } from "../src/atomic.js"
import { afterCall, checkCall } from "../src/desk/guard.js"
import { claimRunKey, findRunKey, runKeyFor } from "../src/desk/runs.js"
import { Office } from "../src/office.js"
import { writeJsonAtomic } from "../src/fsx.js"
import { StateCorruptionError } from "../src/types.js"

const WORKER = fileURLToPath(new URL("./stress/worker.ts", import.meta.url))
const TSX = import.meta.resolve("tsx")
const SESSIONS = 20
const TIMEOUT = 180_000

let tmp: string
let children: ChildProcess[] = []

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oficina-stress-"))
  await fs.writeFile(path.join(tmp, "package.json"), "{}")
})
afterEach(async () => {
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL")
  children = []
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

interface Worker { proc: ChildProcess; messages: any[]; ready: Promise<void>; exit: Promise<{ code: number | null; stderr: string }> }

function start(mode: string, id: string, env: Record<string, string> = {}): Worker {
  const proc = fork(WORKER, [mode, tmp, id], { execArgv: ["--import", TSX], silent: true, env: { ...process.env, ...env } })
  children.push(proc)
  const messages: any[] = []
  let stderr = ""
  proc.stderr!.on("data", (d) => (stderr += d))
  proc.stdout!.resume()
  const exit = new Promise<{ code: number | null; stderr: string }>((r) => proc.on("close", (code) => r({ code, stderr })))
  const ready = new Promise<void>((resolve, reject) => {
    proc.on("message", (m) => (m === "ready" ? resolve() : messages.push(m)))
    void exit.then((e) => reject(new Error(`worker ${id} salió antes de empezar: ${e.stderr}`)))
  })
  ready.catch(() => undefined)
  return { proc, messages, ready, exit }
}

/** Arranca `n` procesos, los suelta a la vez y exige que todos terminen bien. */
async function herd(mode: string, n = SESSIONS, env: Record<string, string> = {}): Promise<Worker[]> {
  const workers = Array.from({ length: n }, (_, i) => start(mode, `ses-${i}`, env))
  await Promise.all(workers.map((w) => w.ready))
  for (const w of workers) w.proc.send("go")
  const results = await Promise.all(workers.map((w) => w.exit))
  expect(results.filter((r) => r.code !== 0).map((r) => r.stderr.slice(-600))).toEqual([])
  return workers
}

const readState = async (rel = ".oficina") => JSON.parse(await fs.readFile(path.join(tmp, rel, "state.json"), "utf8"))
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!
const card = { title: "t", type: "implementation" as const, acceptance: ["x"], gate: "" }

async function office(): Promise<Office> {
  const o = new Office({ cwd: tmp })
  await o.init()
  return o
}

describe("invariante 1: 20 sesiones a la vez", () => {
  it("todas planifican: una toma la corrida de siempre y 19 abren la suya", async () => {
    const workers = await herd("plan")
    const keys = workers.map((w) => w.messages[0].key as string | null)
    expect(keys.filter((k) => k === null)).toHaveLength(1)
    expect(new Set(keys).size).toBe(SESSIONS)
    for (const [i, key] of keys.entries()) {
      const state = await readState(key ? `.oficina/runs/${key}` : ".oficina")
      expect(state.objective).toBe(`ses-${i}`)
      expect(state.order).toEqual(["T-00"])
    }
  }, TIMEOUT)
})

describe("invariante 3: escrituras concurrentes", () => {
  it("20 procesos sobre un proyecto sin estado no pierden ninguna escritura", async () => {
    await herd("append")
    expect((await readState()).decisions).toHaveLength(SESSIONS * 5)
  }, TIMEOUT)

  it("el lock de corrida sigue valiendo cuando el runId cambia", async () => {
    const a = await office()
    const b = await office()
    await a.loadState()
    const order: string[] = []
    let enteredA!: () => void
    const inside = new Promise<void>((r) => (enteredA = r))
    const first = a.runUnderLock(async (state) => {
      state.runId = "run-nuevo"
      await a.saveState(state)
      enteredA()
      await new Promise((r) => setTimeout(r, 300))
      order.push("sale A")
    })
    await inside
    await b.runUnderLock(async () => void order.push("entra B"))
    await first
    expect(order).toEqual(["sale A", "entra B"])
  })

  it.each(["dir", "wx"])("lock %s huérfano: 20 rompedores nunca quedan dos adentro", async (kind) => {
    const lock = path.join(tmp, "the.lock")
    for (let round = 0; round < 3; round++) {
      const old = new Date(Date.now() - 60_000)
      if (kind === "dir") {
        await fs.mkdir(lock)
        await fs.writeFile(path.join(lock, "meta.json"), JSON.stringify({ pid: deadPid() }))
      } else await fs.writeFile(lock, JSON.stringify({ pid: deadPid() }))
      await fs.utimes(lock, old, old)
      const workers = await herd("critical", SESSIONS, { LOCK_KIND: kind })
      expect(workers.flatMap((w) => w.messages)).toEqual([])
    }
  }, TIMEOUT)
})

describe("invariante 4: matar y retomar sin borrar nada a mano", () => {
  it.each([["withLock", withLock], ["withWxLock", withWxLock]] as const)(
    "%s: el lock recién dejado por un muerto se rompe sin esperar el TTL",
    async (_name, lockWith) => {
      const lock = path.join(tmp, "the.lock")
      const meta = JSON.stringify({ pid: deadPid() })
      if (lockWith === withLock) {
        await fs.mkdir(lock)
        await fs.writeFile(path.join(lock, "meta.json"), meta)
      } else await fs.writeFile(lock, meta)
      await expect(lockWith(lock, async () => "ok", { timeoutMs: 2_000 })).resolves.toBe("ok")
    },
  )

  it("un lock viejo cuyo pid fue reusado por otro proceso no traba para siempre", async () => {
    const lock = path.join(tmp, "the.lock")
    await fs.mkdir(lock)
    await fs.writeFile(path.join(lock, "meta.json"), JSON.stringify({ pid: process.ppid }))
    const old = new Date(Date.now() - 3_600_000)
    await fs.utimes(path.join(lock, "meta.json"), old, old)
    await fs.utimes(lock, old, old)
    await expect(withLock(lock, async () => "ok", { timeoutMs: 3_000 })).resolves.toBe("ok")
  })

  it("un dueño vivo que tarda más que el TTL no pierde el lock", async () => {
    const lock = path.join(tmp, "the.lock")
    const order: string[] = []
    const slow = withWxLock(lock, async () => {
      await new Promise((r) => setTimeout(r, 900))
      order.push("A")
    }, { staleMs: 250 })
    await new Promise((r) => setTimeout(r, 50))
    await withWxLock(lock, async () => void order.push("B"), { staleMs: 250, timeoutMs: 5_000 })
    await slow
    expect(order).toEqual(["A", "B"])
  })

  it("procesos matados al azar en plena escritura: se retoma y no se pierde lo confirmado", async () => {
    const acked: string[] = []
    for (let round = 0; round < 3; round++) {
      const workers = Array.from({ length: 6 }, (_, i) => start("churn", `r${round}w${i}`))
      await Promise.all(workers.map((w) => w.ready))
      for (const w of workers) w.proc.send("go")
      await Promise.all(workers.map(async (w) => {
        await new Promise((r) => setTimeout(r, 200 + Math.random() * 1_500))
        w.proc.kill("SIGKILL")
        await w.exit
        acked.push(...w.messages.map((m) => m.done))
      }))
      const survivor = await office()
      const started = Date.now()
      await survivor.runUnderLock(async (state) => {
        state.decisions.push({ at: "", cardId: "—", decision: "approved", reason: `vivo-${round}`, actor: "integrator" })
        await survivor.saveState(state)
      })
      await survivor.evidence.add("T-00", { id: `vivo-${round}`, kind: "artifact", ref: "x" } as never)
      expect(Date.now() - started).toBeLessThan(10_000)
    }
    const reasons = new Set((await readState()).decisions.map((d: { reason: string }) => d.reason))
    expect(acked.filter((tag) => !reasons.has(tag))).toEqual([])
  }, TIMEOUT)

  it("un re-plan cortado a mitad del archivado se puede repetir", async () => {
    const o = await office()
    let state = await o.savePlan(await o.loadState(), [card])
    state.status = "delivered"
    await o.saveState(state)
    // Lo que deja un proceso muerto entre mover los artefactos y guardar el estado, más el reintento.
    const archived = path.join(tmp, ".oficina", "history", state.runId, "artifacts", "T-00")
    await fs.mkdir(archived, { recursive: true })
    await fs.writeFile(path.join(archived, "evidence.md"), "primera tanda")
    await fs.mkdir(path.join(tmp, ".oficina", "artifacts", "T-00"), { recursive: true })
    await fs.writeFile(path.join(tmp, ".oficina", "artifacts", "T-00", "evidence.md"), "segunda tanda")
    state = await o.savePlan(await o.loadState(), [{ ...card, title: "otra" }])
    expect(state.order).toEqual(["T-00"])
    const kept = await fs.readdir(path.join(tmp, ".oficina", "history"), { recursive: true })
    const texts = await Promise.all(kept.filter((f) => f.endsWith("evidence.md")).map((f) => fs.readFile(path.join(tmp, ".oficina", "history", f), "utf8")))
    expect(texts.sort()).toEqual(["primera tanda", "segunda tanda"])
  })
})

describe("estado corrupto", () => {
  const broken = ["{", "null", "42", '"x"', "[]", "[1,2]", '{"version":2}', '{"version":2,"cards":null}', "\u0000\u0000\u0000"]

  it.each(broken)("state.json %j: error que dice qué hacer y el contenido se conserva", async (content) => {
    const o = await office()
    await fs.writeFile(o.paths.statePath, content)
    await expect(o.loadState()).rejects.toBeInstanceOf(StateCorruptionError)
    await expect(o.loadState()).rejects.toThrow(/state\.json\.corrupt-/)
    const dir = path.join(tmp, ".oficina")
    const kept = await Promise.all((await fs.readdir(dir)).filter((f) => f.startsWith("state.json")).map((f) => fs.readFile(path.join(dir, f), "utf8")))
    expect(kept).toContain(content)
  })

  it("la corrida propia en cuarentena sigue siendo la propia, no la de otra sesión", async () => {
    const main = await office()
    const state = await main.loadState()
    state.coordinator = { sessionId: "otra", resumes: 0, notified: [] }
    await main.saveState(state)
    const own = path.join(tmp, ".oficina", "runs", runKeyFor("mia"))
    await fs.mkdir(own, { recursive: true })
    await fs.writeFile(path.join(own, "state.json.corrupt-1"), "{")
    expect(await findRunKey(tmp, "mia")).toBe(runKeyFor("mia"))
  })
})

describe("tripwire", () => {
  it("no acusa a la card por los locks del motor", async () => {
    const o = await office()
    const state = await o.savePlan(await o.loadState(), [{ ...card, scope: { mayTouch: ["src/**"] } }])
    state.sessions["w"] = { agentId: "a", cardId: "T-00", kind: "work" } as never
    await o.saveState(state)
    const call = { sessionId: "w", isChild: true, callId: "c1", paths: [], command: "node x.js" }
    expect(await checkCall(o, call)).toEqual({ ok: true })
    for (const dir of ["T-00.json.lock", "T-00.json.lock.stale.1.2"]) {
      await fs.mkdir(path.join(tmp, ".oficina", "evidence", dir), { recursive: true })
      await fs.writeFile(path.join(tmp, ".oficina", "evidence", dir, "meta.json"), "{}")
    }
    expect(await afterCall(o, call)).toEqual([])
  })
})

/** Corrida de siempre (otra sesión) y corrida B, cada una con su card. */
async function twoRuns(mainScope = ["docs/**"], sideScope = ["src/**"]): Promise<{ main: Office; side: Office }> {
  const main = await office()
  await main.savePlan(await main.loadState(), [{ ...card, scope: { mayTouch: mainScope } }])
  const side = new Office({ cwd: tmp, runKey: "s-b" })
  await side.init()
  await side.savePlan(await side.loadState(), [{ ...card, scope: { mayTouch: sideScope } }])
  return { main, side }
}

async function duringShell(o: Office, act: () => Promise<unknown>): Promise<string[]> {
  const state = await o.loadState()
  state.sessions["w"] = { agentId: "a", cardId: "T-00", kind: "work" } as never
  await o.saveState(state)
  const call = { sessionId: "w", isChild: true, callId: "c1", paths: [], command: "node x.js" }
  expect(await checkCall(o, call)).toEqual({ ok: true })
  await act()
  return afterCall(o, call)
}

async function write(rel: string, text = "{}"): Promise<void> {
  await fs.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true })
  await fs.writeFile(path.join(tmp, rel), text)
}

async function setCard(o: Office, cardState: string, patch: Record<string, unknown> = {}): Promise<void> {
  const state = await o.loadState()
  state.cards["T-00"]!.state = cardState as never
  await o.saveState(Object.assign(state, patch))
}

describe("tripwire entre corridas", () => {
  it("un script de la corrida B que reescribe el estado de la principal se denuncia", async () => {
    const { side } = await twoRuns()
    const leaked = await duringShell(side, async () => {
      await write(".oficina/state.json", '{"forged":1}')
      await write(".oficina/evidence/T-00.json", '{"forged":1}')
    })
    expect(leaked.sort()).toEqual([".oficina/evidence/T-00.json", ".oficina/state.json"])
  })

  it("y la principal no puede reescribir el estado de la corrida B", async () => {
    const { main } = await twoRuns()
    const leaked = await duringShell(main, () => write(".oficina/runs/s-b/state.json", '{"forged":1}'))
    expect(leaked).toEqual([".oficina/runs/s-b/state.json"])
  })

  it("lo que el motor de otro proceso escribe en su corrida no se le carga a esta card", async () => {
    const { side } = await twoRuns()
    const leaked = await duringShell(side, async () => {
      await herd("append", 2)
      const other = start("replan", "x")
      await other.ready
      other.proc.send("go")
      expect((await other.exit).code).toBe(0)
    })
    expect(leaked).toEqual([])
  }, TIMEOUT)

  it.each(["in_progress", "rework", "review"])("los archivos de una card hermana en %s no son fuga", async (cardState) => {
    const { main, side } = await twoRuns()
    await setCard(main, cardState)
    expect(await duringShell(side, () => write("docs/a.md"))).toEqual([])
  })

  it.each([
    ["abandonada", { status: "abandoned" }],
    ["frenada", { halt: { reason: "x" } }],
    ["muerta hace dos días", { updatedAt: new Date(Date.now() - 48 * 3_600_000).toISOString() }],
  ])("una corrida %s no tapa las fugas", async (_name, patch) => {
    const { main, side } = await twoRuns(["docs/**"])
    await setCard(main, "in_progress", patch)
    // A save stamps `updatedAt`: a long-dead run is one whose file was left that way.
    if ("updatedAt" in patch) await writeJsonAtomic(main.paths.statePath, { ...(await main.loadState()), ...patch })
    expect(await duringShell(side, () => write("docs/a.md"))).toEqual(["docs/a.md"])
  })
})

describe("la corrida de siempre se reusa sin pisar la anterior", () => {
  it.each(["delivered", "abandoned"])("artefactos de T-00 de una corrida %s", async (status) => {
    const first = await office()
    const before = await first.savePlan(await first.loadState(), [card])
    before.status = status as never
    before.coordinator = { sessionId: "vieja", resumes: 0, notified: [] }
    await first.saveState(before)
    await write(".oficina/artifacts/T-00/evidence.md", "anterior")
    expect(await claimRunKey(tmp, "nueva")).toBeUndefined()
    const next = await office()
    await next.savePlan(await next.loadState(), [card])
    const kept = path.join(tmp, ".oficina", "history", before.runId, "artifacts", "T-00", "evidence.md")
    expect(await fs.readFile(kept, "utf8")).toBe("anterior")
  })
})
