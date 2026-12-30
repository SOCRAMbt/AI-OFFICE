import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

test('tar reads the packed manifest without a drive or directory in its argument', () => {
  // Run the real pack-only loop with local stand-ins for npm and tar.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import childProcess from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    import fs from 'node:fs'
    import path from 'node:path'
    import assert from 'node:assert/strict'
    const packed = new Set()
    process.on('exit', () => assert.equal(packed.size, 0))
    childProcess.spawnSync = (cmd, args, opts) => {
      if (cmd === 'npm') {
        const filename = args[2] + '.tgz'
        packed.add(filename)
        fs.writeFileSync(path.join(args[4], filename), '')
        return { status: 0, stdout: JSON.stringify([{ filename }]) }
      }
      assert.equal(cmd, 'tar')
      assert.equal(opts.shell, false)
      assert.equal(args[1], path.basename(args[1]))
      assert.ok(packed.delete(args[1]))
      assert.ok(fs.existsSync(path.join(opts.cwd, args[1])))
      return { status: 0, stdout: '{}' }
    }
    syncBuiltinESMExports()
    process.argv.push('verify-consumer.mjs', '--pack-only')
    await import('./verify-consumer.mjs')
  `], { cwd: import.meta.dirname, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /verify-consumer: OK/)
})
