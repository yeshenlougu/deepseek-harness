import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const run = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/composition.mjs', import.meta.url))

it('persists requirement settings and dispatches eligible milestones by priority with human audit review', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-pipeline-e2e-'))
  try {
    const { stdout } = await run(process.execPath, [fixture, await realpath(workspace)], { timeout: 100_000, killSignal: 'SIGKILL' })
    expect(stdout).toContain('Requirements pipeline revisions survive Loader restart.')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
