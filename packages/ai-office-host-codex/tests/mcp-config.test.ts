// Seen on Codex CLI 0.180.0: `${PLUGIN_ROOT}` is expanded in hooks.json but NOT in
// .mcp.json, so the server never started. A relative `cwd` is resolved against the
// plugin root.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('.mcp.json', () => {
  it('starts the server the way Codex launches it: no substitution, cwd relative to the plugin', () => {
    const server = JSON.parse(readFileSync(path.join(pkg, '.mcp.json'), 'utf8')).mcpServers['ai-office']
    expect(JSON.stringify(server)).not.toContain('${')
    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    }
    const run = spawnSync(server.command, server.args, {
      cwd: path.resolve(pkg, server.cwd ?? process.cwd()),
      input: `${JSON.stringify(initialize)}\n`,
      encoding: 'utf8',
      timeout: 60_000,
    })
    expect(run.stdout, run.stderr).toContain('"name":"ai-office"')
  }, 90_000)
})
