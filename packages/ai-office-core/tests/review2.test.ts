import { describe, it, expect } from "vitest"
import os from "node:os"
import path from "node:path"
import fs from "node:fs/promises"
import { Office } from "../src/office.js"
import { writeJsonAtomic, isSettledEngineWrite } from "../src/fsx.js"

const signatureOf = async (file: string) => {
  const s = await fs.lstat(file)
  return `${s.mtimeMs}:${s.size}`
}

describe("second review", () => {
  it("every save counts as a sign of life for the other sessions", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "r2-"))
    const office = new Office({ cwd: dir })
    const state = await office.loadState("x")
    state.updatedAt = new Date(Date.now() - 7 * 3_600_000).toISOString()
    await office.saveState(state)
    const saved = await office.loadState()
    expect(Date.now() - Date.parse(saved.updatedAt)).toBeLessThan(60_000)
    await fs.rm(dir, { recursive: true, force: true })
  })

  it("an engine write after the photo is still an engine write", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "r2-"))
    const file = path.join(dir, ".oficina", "state.json")
    await writeJsonAtomic(file, { n: 1 })
    const photographed = await signatureOf(file)
    await writeJsonAtomic(file, { n: 22 })
    expect(await isSettledEngineWrite(file, photographed)).toBe(true)
    await fs.writeFile(file, "tampered by a script", "utf8")
    expect(await isSettledEngineWrite(file, await signatureOf(file))).toBe(false)
    await fs.rm(dir, { recursive: true, force: true })
  })
})
