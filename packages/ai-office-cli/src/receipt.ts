import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

interface GateReceipt {
  version: 1
  runId: string
  startedAt: number
  outcome: 'pending' | 'passed' | 'not_verified'
  exitCode: number | null
}

const MAX_RECEIPT_BYTES = 1024

function parseReceipt(raw: string): GateReceipt | null {
  const value: unknown = JSON.parse(raw)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  if (Object.keys(o).length !== 5 || o.version !== 1 ||
      typeof o.runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(o.runId) ||
      typeof o.startedAt !== 'number' || !Number.isSafeInteger(o.startedAt) || o.startedAt < 0 ||
      (o.outcome !== 'pending' && o.outcome !== 'passed' && o.outcome !== 'not_verified') ||
      (o.exitCode !== null && (typeof o.exitCode !== 'number' || !Number.isSafeInteger(o.exitCode)))) return null
  if ((o.outcome === 'passed' && o.exitCode !== 0) ||
      (o.outcome === 'pending' && o.exitCode !== null) ||
      (o.outcome === 'not_verified' && o.exitCode === 0)) return null
  return { version: 1, runId: o.runId, startedAt: o.startedAt, outcome: o.outcome, exitCode: o.exitCode }
}

async function readReceipt(file: string): Promise<GateReceipt | null | undefined> {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > MAX_RECEIPT_BYTES) return null
  } catch (error) {
    // Older hooks did not write a structured receipt. A legacy log is not proof.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return null
  }
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!(await handle.stat()).isFile()) return null
    const buffer = Buffer.alloc(MAX_RECEIPT_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
      if (bytesRead === 0) break
      size += bytesRead
    }
    return size > MAX_RECEIPT_BYTES ? null : parseReceipt(buffer.subarray(0, size).toString('utf8'))
  } finally {
    await handle.close()
  }
}

/** Latest local structural receipt only; never read gate.log or private project contents. */
export async function latestGateReceipt(projectDir: string): Promise<GateReceipt | null> {
  try {
    const office = path.join(projectDir, '.oficina')
    const artifacts = path.join(office, 'artifacts')
    if (!(await fs.lstat(office)).isDirectory() || !(await fs.lstat(artifacts)).isDirectory()) return null
    let latest: GateReceipt | null = null
    let tied = false
    for (const entry of await fs.readdir(artifacts, { withFileTypes: true })) {
      if (!entry.name.startsWith('cc-')) continue
      // Do not follow an artifact symlink or substitute an older pass for invalid evidence.
      if (!entry.isDirectory()) return null
      const receipt = await readReceipt(path.join(artifacts, entry.name, 'gate-receipt.json'))
      if (receipt === undefined) continue
      if (receipt === null) return null
      if (!latest || receipt.startedAt > latest.startedAt) {
        latest = receipt
        tied = false
      } else if (receipt.startedAt === latest.startedAt) tied = true
    }
    return tied ? null : latest
  } catch {
    // No raw path, error detail or potentially private file contents reach the receipt.
    return null
  }
}

export function formatGateReceipt(receipt: GateReceipt | null): string {
  return [
    'AI-OFFICE receipt — Claude Code test gate',
    'Most recent recorded receipt-enabled run; not whole-run verification.',
    receipt?.outcome === 'passed' ? 'PASSED' : 'NOT VERIFIED',
    `Gate exit: ${receipt?.exitCode ?? 'not recorded'}`,
    'Private details and card/reviewer metadata are not included.',
    'https://github.com/SOCRAMbt/AI-OFFICE',
  ].join('\n')
}
