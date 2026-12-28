/** Local checkout discovery and explicitly requested Git operations. */
import { execFile } from 'node:child_process'
import { readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'
import type { CheckoutIdentity, DeliveryEvidence, Repository, RepositoryStatus } from './types.ts'
import { PipelineError, requireCondition } from './workflow.ts'

const execute = promisify(execFile)

async function git(cwd: string, args: string[], signal: AbortSignal): Promise<string> {
  try {
    const { stdout } = await execute('git', [
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', ...args,
    ], { cwd, signal, timeout: 45_000, maxBuffer: 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' } })
    return stdout.trimEnd()
  } catch (cause) {
    signal.throwIfAborted()
    throw new PipelineError('checkout', `Git ${args[0]} failed. Inspect the checkout and refresh its status.`, { cause })
  }
}

/** Resolve a registered working tree without accepting a directory inside another checkout.
 * @param path - Absolute checkout path.
 * @param signal - Operation cancellation.
 * @returns Canonical working tree root.
 */
export async function checkoutRoot(path: string, signal: AbortSignal): Promise<string> {
  requireCondition(isAbsolute(path), 'invalid', 'Enter an absolute directory path.')
  try {
    const root = await realpath(path)
    requireCondition(relative(root, await git(root, ['rev-parse', '--show-toplevel'], signal)) === '', 'checkout', 'Select a Git working tree root.')
    return root
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('checkout', 'The checkout is inaccessible.', { cause })
  }
}

/** Discover working trees below a directory without following directory symlinks.
 * Continue under candidates that Git rejects. If Git rejects every candidate, report the first rejection.
 * @param path - Absolute directory to search.
 * @param signal - Operation cancellation.
 * @returns Canonical checkout paths.
 */
export async function scan(path: string, signal: AbortSignal): Promise<string[]> {
  requireCondition(isAbsolute(path), 'invalid', 'Enter an absolute directory path.')
  try {
    const pending = [await realpath(path)]
    const roots: string[] = []
    let firstRejection: PipelineError | undefined
    for (let count = 0; pending.length; count++) {
      signal.throwIfAborted()
      requireCondition(count < 15_000, 'scan', 'Select a narrower directory to scan.')
      const dir = pending.pop()
      if (dir === undefined) break
      const entries = await readdir(dir, { withFileTypes: true })
      if (entries.some(entry => entry.name === '.git' && (entry.isFile() || entry.isDirectory()))) {
        try {
          roots.push(await checkoutRoot(dir, signal))
          continue
        } catch (error) {
          if (!(error instanceof PipelineError && error.reason === 'checkout' && error.cause instanceof Error
            && 'code' in error.cause && error.cause.code === 128)) throw error
          firstRejection ??= error
        }
      }
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') pending.push(join(dir, entry.name))
      }
    }
    if (!roots.length && firstRejection) throw firstRejection
    return roots.sort()
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('scan', 'The selected directory could not be scanned.', { cause })
  }
}

/** Read branch, worktree changes, and upstream divergence.
 * @param path - Registered checkout.
 * @param signal - Operation cancellation.
 * @returns Current Git status based on local refs.
 */
export async function status(path: string, signal: AbortSignal): Promise<RepositoryStatus> {
  const root = await checkoutRoot(path, signal)
  const porcelain = await git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], signal)
  const lines = porcelain.split('\n')
  const branch = lines.find(line => line.startsWith('# branch.head '))?.slice(14) ?? ''
  const commit = /^# branch\.oid ([a-f0-9]{40}|[a-f0-9]{64})$/mu.exec(porcelain)?.[1]
  const upstream = lines.find(line => line.startsWith('# branch.upstream '))?.slice(18) ?? ''
  const divergence = /^# branch\.ab \+(\d+) -(\d+)$/mu.exec(porcelain)
  const branches = await git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], signal)
  return {
    ...(commit ? { commit } : {}), branch: branch === '(detached)' ? '' : branch, branches: branches.split(/\r?\n/u).filter(Boolean), upstream,
    changes: lines.filter(line => !line.startsWith('# ') && line !== ''), ahead: Number(divergence?.[1] ?? 0), behind: Number(divergence?.[2] ?? 0),
  }
}

/** Refresh remote-tracking refs without merging.
 * @param path - Registered checkout.
 * @param signal - Operation cancellation.
 */
export async function fetchUpstream(path: string, signal: AbortSignal): Promise<void> {
  await git(await checkoutRoot(path, signal), ['fetch', '--no-recurse-submodules'], signal)
}

/** Update a clean checkout by fast-forward only, or switch to an existing local branch.
 * @param path - Registered checkout.
 * @param branch - Local branch to switch to, or null to update the current branch.
 * @param signal - Operation cancellation.
 */
export async function changeCheckout(path: string, branch: string | null, signal: AbortSignal): Promise<void> {
  const current = await status(path, signal)
  requireCondition(!current.changes.length, 'dirty', 'Commit or stash checkout changes before switching or updating.')
  if (branch === null) {
    requireCondition(current.branch && current.upstream, 'upstream', 'The current branch needs an upstream.')
    await git(path, ['pull', '--ff-only', '--no-recurse-submodules'], signal)
  } else {
    requireCondition(current.branches.includes(branch), 'invalid', 'Select an existing local branch.')
    await git(path, ['switch', '--no-guess', '--', branch], signal)
  }
}

/** Read the checked-out commit, or null for an unborn branch.
 * @param path - Path within the checkout.
 * @param signal - Cancels the Git subprocess.
 * @returns The checked-out commit hash, or null on an unborn branch.
 */
export async function checkoutCommit(path: string, signal: AbortSignal): Promise<string | null> {
  const root = await checkoutRoot(path, signal)
  const result = await git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=no'], signal)
  const commit = /^# branch\.oid ([a-f0-9]{40}|[a-f0-9]{64})$/mu.exec(result)?.[1]
  return commit ?? null
}

/** Read one coherent branch and commit for every checkout, including detached and unborn heads.
 * @param repositories - Canonical registered working trees in claim order.
 * @param signal - Host or invocation cancellation.
 * @returns Snapshot to verify before restoring a conversation.
 */
export async function checkoutIdentities(repositories: Repository[], signal: AbortSignal): Promise<CheckoutIdentity[]> {
  return Promise.all(repositories.map(async (repository) => {
    const root = await checkoutRoot(repository.path, signal)
    requireCondition(relative(repository.path, root) === '', 'checkout', 'The registered checkout now points to a different location.')
    const result = await git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=no'], signal)
    const head = /^# branch\.oid ([a-f0-9]{40}|[a-f0-9]{64}|\(initial\))$/mu.exec(result)?.[1]
    const branch = /^# branch\.head (.+)$/mu.exec(result)?.[1]
    requireCondition(head && branch, 'checkout', 'Git did not report the current branch and commit.')
    return { repo: repository.id, branch, commit: head === '(initial)' ? null : head }
  }))
}

/** Create a local recovery branch without moving HEAD, the index or any checkout files.
 * @param path - Path within the checkout.
 * @param branch - Validated recovery branch name.
 * @param commit - Full hash of a recorded checkpoint.
 * @param signal - Cancels the Git subprocess.
 */
export async function createRecoveryBranch(path: string, branch: string, commit: string, signal: AbortSignal): Promise<void> {
  const root = await checkoutRoot(path, signal)
  requireCondition(/^dsh-recovery\/[a-f0-9-]+-\d+$/u.test(branch) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit),
    'invalid', 'The recovery branch or Git checkpoint is invalid.')
  const ref = `refs/heads/${branch}`
  const revisions = await git(root, ['for-each-ref', '--format=%(refname) %(objectname)', ref], signal)
  const existing = revisions.split('\n').find(line => line.startsWith(`${ref} `))
  if (existing !== undefined) {
    requireCondition(existing === `${ref} ${commit}`, 'checkout', 'The recovery branch already points to a different commit.')
    return
  }
  await git(root, ['branch', '--no-track', '--', branch, commit], signal)
}

/** Capture tracked changes since the reserved commit plus working tree changes, without updating refs.
 * @param repository - Claimed working tree.
 * @param before - Identity recorded before Agent activity.
 * @param after - Current branch and commit.
 * @param signal - Host or invocation cancellation.
 * @returns Bounded change summary and both head commits.
 */
export async function collectGitEvidence(
  repository: Repository, before: CheckoutIdentity, after: CheckoutIdentity, signal: AbortSignal,
): Promise<DeliveryEvidence> {
  const prior = before.commit ? [before.commit] : []
  const changed = await git(repository.path, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', ...prior, '--'], signal)
  const status = await git(repository.path, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], signal)
  const changes = status.split('\0').filter(Boolean)
  const files = [...new Set([...changed.split('\0').filter(Boolean), ...changes.map(line => line.slice(3))])]
  return { repo: repository.id, at: Date.now(), before: before.commit, after: after.commit, branch: after.branch,
    files: files.slice(0, 500), changes: changes.slice(0, 500), truncated: files.length > 500 || changes.length > 500,
    stale: before.branch !== after.branch }
}

/** Resolve the fetch URL for Forge identity matching. The caller never persists the URL.
 * @param path - Registered working tree.
 * @param signal - Evidence request cancellation.
 * @returns The current checkout's origin URL, or null for a local-only repository.
 */
export async function checkoutRemote(path: string, signal: AbortSignal): Promise<string | null> {
  const remotes = await git(path, ['remote'], signal)
  if (!remotes.split(/\r?\n/u).includes('origin')) return null
  return git(path, ['remote', 'get-url', 'origin'], signal)
}
