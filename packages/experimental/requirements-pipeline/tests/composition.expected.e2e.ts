import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const run = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/composition.mjs', import.meta.url))

it('streams committed pipeline revisions to the owner and restores them after Loader restart', async () => {
  const { stdout } = await run(process.execPath, [fixture], { timeout: 25_000 })
  expect(stdout).toContain('Requirements pipeline revisions survive Loader restart.')
}, 30_000)
