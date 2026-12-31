/** One project, any number of sessions: each gets its own run. */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import path from "node:path"
import os from "node:os"
import fs from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { Office } from "../src/office.js"
import { claimRunKey, findRunKey, isForeignRun } from "../src/desk/runs.js"
import { checkCall, afterCall } from "../src/desk/guard.js"
import { ensureIndependentReviewer } from "../src/desk/reviewer.js"

let tmp: string
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oficina-runs-"))
  await fs.writeFile(path.join(tmp, "package.json"), '{"name":"t"}')
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const card = (title: string, mayTouch = `${title}/**`) => ({
  title,
  type: "implementation" as const,
  scope: { mayTouch: [mayTouch], forbidden: [] },
  acceptance: ["a"],
  gate: "npm test",
  requiredCapabilities: [],
  dependsOn: [],
})

/** What a host does when a session plans. */
async function plan(session: string, titles: string[]) {
  const runKey = (await findRunKey(tmp, session)) ?? (await claimRunKey(tmp, session))
  const office = new Office({ cwd: tmp, runKey })
  await office.init()
  await office.savePlan(await office.loadState(), titles.map((t) => card(t)), { objective: session })
  return { office, runKey }
}

describe("runs per session", () => {
  it("the first session keeps the single-session layout", async () => {
    const a = await plan("A", ["a"])
    expect(a.runKey).toBeUndefined()
    expect(a.office.officeRel).toBe(".oficina")
    expect((await a.office.loadState()).cards["T-00"]!.artifacts).toBe(path.join(".oficina", "artifacts", "T-00"))
  })

  it("a second session plans in its own run and leaves the first untouched", async () => {
    const a = await plan("A", ["a"])
    const b = await plan("B", ["b"])
    expect(b.runKey).toBeDefined()
    expect((await a.office.loadState()).cards["T-00"]!.title).toBe("a")
    const own = (await b.office.loadState()).cards["T-00"]!
    expect(own.title).toBe("b")
    expect(path.join(tmp, own.artifacts)).toBe(path.join(b.office.paths.artifactsDir, "T-00"))
    expect(await findRunKey(tmp, "B")).toBe(b.runKey)
    expect(await findRunKey(tmp, "A")).toBeUndefined()
  })

  it("twenty sessions claiming at once get twenty different runs", async () => {
    const keys = await Promise.all(Array.from({ length: 20 }, (_, i) => claimRunKey(tmp, `s${i}`)))
    expect(keys.filter((k) => k === undefined)).toHaveLength(1)
    expect(new Set(keys).size).toBe(20)
  }, 60_000)

  it("separate processes claiming at once never share the default run", async () => {
    const mod = pathToFileURL(path.resolve("dist/index.js")).href
    const script = `const m = await import(${JSON.stringify(mod)}); const k = await m.claimRunKey(process.argv[1], process.argv[2]); process.stdout.write(k ?? "default")`
    const { execFile } = await import("node:child_process")
    const keys = await Promise.all(
      Array.from(
        { length: 8 },
        (_, i) =>
          new Promise<string>((resolve, reject) =>
            execFile("node", ["--input-type=module", "-e", script, tmp, `p${i}`], (err, out) => (err ? reject(err) : resolve(out))),
          ),
      ),
    )
    expect(keys.filter((k) => k === "default")).toHaveLength(1)
    expect(new Set(keys).size).toBe(8)
  }, 60_000)

  it("a finished run is taken over by the next session", async () => {
    const a = await plan("A", ["a"])
    await a.office.runUnderLock(async (s) => {
      s.status = "delivered"
      await a.office.saveState(s)
    })
    expect((await plan("B", ["b"])).runKey).toBeUndefined()
  })

  it("tells a foreign open run from its own", async () => {
    const a = await plan("A", ["a"])
    const state = await a.office.loadState()
    expect(isForeignRun(state, "A")).toBe(false)
    expect(isForeignRun(state, "B")).toBe(true)
  })

  it("a worker delivers only into its own run", async () => {
    await plan("A", ["a"])
    const b = await plan("B", ["b"])
    await b.office.runUnderLock(async (s) => {
      b.office.bindSession(s, "w", "dev", "T-00")
      await b.office.saveState(s)
    })
    const write = (file: string) =>
      checkCall(b.office, { sessionId: "w", isChild: true, callId: "c", paths: [file] })
    expect((await write(`.oficina/runs/${b.runKey}/artifacts/T-00/evidence.md`)).ok).toBe(true)
    expect((await write(".oficina/artifacts/T-00/evidence.md")).ok).toBe(false)
    expect((await write(`.oficina/runs/${b.runKey}/state.json`)).ok).toBe(false)
  })

  it("another run writing its own state or scope is not this worker's leak", async () => {
    const a = await plan("A", ["a"])
    const b = await plan("B", ["b"])
    for (const [o, s] of [[a.office, "wa"], [b.office, "wb"]] as const) {
      await o.runUnderLock(async (state) => {
        o.bindSession(state, s, "dev", "T-00")
        state.cards["T-00"]!.state = "in_progress"
        await o.saveState(state)
      })
    }
    const call = { sessionId: "wa", isChild: true, callId: "sh", paths: [], command: "node build.js" }
    expect((await checkCall(a.office, call)).ok).toBe(true)
    // The other session works meanwhile, through its engine (cross-process writes: stress.test.ts).
    await b.office.runUnderLock(async (state) => {
      state.iteration += 1
      await b.office.saveState(state)
    })
    await fs.mkdir(path.join(tmp, "b"), { recursive: true })
    await fs.writeFile(path.join(tmp, "b", "x.js"), "1")
    expect(await afterCall(a.office, call)).toEqual([])
  })
})

describe("stale seats and owners", () => {
  it("a re-plan does not bring back the seats of closed cards", async () => {
    const { office } = await plan("A", ["a", "b"])
    await office.runUnderLock(async (s) => {
      for (let i = 0; i < 6; i++) office.bindSession(s, `old${i}`, `dev${i}`, "T-00")
      s.cards["T-00"]!.state = "done"
      await office.saveState(s)
    })
    await office.savePlan(await office.loadState(), [card("c")], {})
    expect(office.countActiveWorkers(await office.loadState())).toBe(0)
  })

  it("a re-plan never gives a card to a reviewer", async () => {
    const { office } = await plan("A", ["a"])
    await ensureIndependentReviewer(office, "T-00")
    await office.savePlan(await office.loadState(), [card("c"), card("d")], {})
    const state = await office.loadState()
    for (const id of state.order) expect(state.cards[id]!.owner ?? "").not.toMatch(/^reviewer-/)
  })
})
