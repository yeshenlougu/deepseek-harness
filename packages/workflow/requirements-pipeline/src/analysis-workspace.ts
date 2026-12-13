/** Resolves analysis working directories and prepares requirement-owned link directories on the Host. */
import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, mkdir, open, readdir, readlink, realpath, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep, toNamespacedPath } from 'node:path'
import { checkoutRoot } from './git.ts'
import type { AnalysisWorkspacePlan, AnalysisWorkspacePreview, Repository, RequirementId } from './types.ts'
import { PipelineError, requireCondition } from './workflow.ts'

type Roots = { defaultWorkspace: string; analysisRoot: string }
type Directory = { path: string; identity: BigIntStats }
type ResolvedPreview = AnalysisWorkspacePreview & { repositories: string[] }
type LinkPlan = Extract<AnalysisWorkspacePlan, { kind: 'symlink' }>

const ownerFile = '.dsh-requirement-workspace.json'
const reservedDevice = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/iu

/** Check a portable, literal directory component before passing it to the Host filesystem.
 * @param name - Unmodified directory component.
 * @param limit - Maximum Unicode code points.
 * @returns Whether the name satisfies the length and path rules.
 */
export function isSafePathSegment(name: string, limit: number): boolean {
  const stem = name.split('.', 1)[0]?.trimEnd() ?? ''
  return name.length > 0 && Array.from(name).length <= limit && Buffer.byteLength(name) <= 255 && name.isWellFormed()
    && name.trim() === name && !name.endsWith('.') && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !reservedDevice.test(stem)
}

function nameKey(name: string): string {
  // Reservations and link names must also be safe on case-insensitive and normalization-insensitive volumes.
  return name.normalize('NFC').toUpperCase()
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code
}

function sameEntry(a: BigIntStats, b: BigIntStats): boolean {
  return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev
}

async function presentEntry(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (cause) {
    if (hasCode(cause, 'ENOENT')) return undefined
    throw cause
  }
}

async function workspaceOperation<T>(path: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  try {
    const result = await operation()
    signal.throwIfAborted()
    return result
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('workspace', `The analysis workspace path ${path} is inaccessible. Check that it exists and that the Host has the required permissions.`, { cause })
  }
}

async function directory(path: string, signal: AbortSignal, writable = false): Promise<Directory> {
  return workspaceOperation(path, signal, async () => {
    requireCondition(isAbsolute(path), 'workspace', `Configure an absolute analysis workspace path instead of ${path}.`)
    const canonical = await realpath(path)
    const identity = await stat(canonical, { bigint: true })
    requireCondition(identity.isDirectory(), 'workspace', `The analysis workspace path ${path} must be a directory.`)
    await access(canonical, constants.R_OK | constants.X_OK | (writable ? constants.W_OK : 0))
    if (writable && process.platform !== 'win32') {
      requireCondition((identity.mode & 0o022n) === 0n, 'workspace', `Restrict write access to the analysis root ${path} before preparing workspaces.`)
    }
    return { path: canonical, identity }
  })
}

async function registeredCheckouts(paths: readonly string[], signal: AbortSignal): Promise<Directory[]> {
  const checked: Directory[] = []
  const identities = new Set<string>()
  for (const path of paths) {
    const root = await workspaceOperation(path, signal, async () => {
      try {
        return await checkoutRoot(path, signal)
      } catch (cause) {
        signal.throwIfAborted()
        throw new PipelineError('checkout', `The registered checkout ${path} is unavailable. Restore the checkout at its registered path.`, { cause })
      }
    })
    requireCondition(root === path, 'checkout', `The registered checkout ${path} now resolves to ${root}. Restore its original path or register the checkout again.`)
    const entry = await directory(root, signal)
    requireCondition(entry.path === root, 'checkout', `The registered checkout ${root} changed during validation. Restore its original path.`)
    const key = entry.identity.ino === 0n ? root : `${entry.identity.dev}:${entry.identity.ino}`
    requireCondition(!identities.has(key), 'invalid', `The checkout ${root} is selected more than once. Select each checkout once.`)
    identities.add(key)
    checked.push(entry)
  }
  return checked
}

async function legacyDirectWorkspace(checkouts: Directory[], signal: AbortSignal):
Promise<{ kind: 'repository' | 'common-parent'; path: string } | undefined> {
  const [first, ...remaining] = checkouts
  if (first === undefined) return undefined
  if (!remaining.length) return { kind: 'repository', path: first.path }
  const parent = await directory(dirname(first.path), signal)
  for (const checkout of remaining) {
    const candidate = await directory(dirname(checkout.path), signal)
    if (candidate.path !== parent.path && !sameEntry(candidate.identity, parent.identity)) return undefined
  }
  return { kind: 'common-parent', path: parent.path }
}

function checkLinkWorkspacePath(path: string, root: string, checkouts: readonly string[]): void {
  const name = basename(path)
  requireCondition(path === join(root, name) && isSafePathSegment(name, 80), 'workspace', `Use a valid workspace directory directly under ${root}.`)
  for (const checkout of checkouts) {
    const fromCheckout = relative(checkout, path)
    const outside = fromCheckout === '..' || fromCheckout.startsWith(`..${sep}`) || isAbsolute(fromCheckout)
    requireCondition(outside, 'workspace', `Choose an analysis workspace outside the checkout ${checkout} to avoid a link cycle.`)
  }
}

async function resolvePreview(
  config: Roots, repos: readonly Repository[], name: string | undefined, reservedPaths: readonly string[], signal: AbortSignal,
): Promise<ResolvedPreview> {
  signal.throwIfAborted()
  const checkouts = await registeredCheckouts(repos.map(repo => repo.path), signal)
  const repositories = checkouts.map(checkout => checkout.path)
  if (!checkouts.length) {
    return { kind: 'default', path: (await directory(config.defaultWorkspace, signal)).path, repositories }
  }
  const [first] = checkouts
  if (checkouts.length === 1 && first) return { kind: 'repository', path: first.path, repositories }

  const { path: analysisRoot } = await directory(config.analysisRoot, signal, true)
  const used = new Set([nameKey(ownerFile)])
  const links = repositories.map((target) => {
    const linkName = basename(target)
    const key = nameKey(linkName)
    requireCondition(isSafePathSegment(linkName, 255) && !used.has(key), 'invalid', `The registered checkout ${target} has an unsafe or duplicate link name. Select checkouts with distinct valid names.`)
    used.add(key)
    return { name: linkName, target }
  })
  if (name === undefined || name === '') return { kind: 'symlink', path: null, analysisRoot, links, repositories }
  requireCondition(isSafePathSegment(name, 80), 'invalid', 'Enter a valid analysis workspace directory name with 1–80 characters.')
  const path = join(analysisRoot, name)
  checkLinkWorkspacePath(path, analysisRoot, repositories)
  return workspaceOperation(path, signal, async () => {
    const reserved = reservedPaths.some(candidate => relative(analysisRoot, dirname(candidate)) === '' && nameKey(basename(candidate)) === nameKey(name))
    requireCondition(!reserved && (await presentEntry(path)) === undefined, 'workspace', `The analysis workspace path ${path} is already reserved or occupied. Choose another directory name.`)
    return { kind: 'symlink', path, analysisRoot, links, repositories }
  })
}

/** Inspect the working directory and planned links without creating anything.
 * @param config - Host-provided directories. Only the root used by this selection is inspected.
 * @param repos - Registered checkouts selected for analysis.
 * @param name - Proposed link directory name. If absent or empty, a link preview has a null path.
 * @param reservedPaths - Other recorded link workspace paths. If omitted, only existing filesystem entries block the path.
 * @param signal - Cancellation. If omitted, inspection runs to completion.
 * @returns A preview with a canonical directory or the root and links for an unnamed directory.
 */
export async function previewAnalysisWorkspace(
  config: Roots, repos: readonly Repository[], name: string | undefined, reservedPaths: readonly string[] = [],
  signal = new AbortController().signal,
): Promise<AnalysisWorkspacePreview> {
  const { repositories: _repositories, ...preview } = await resolvePreview(config, repos, name, reservedPaths, signal)
  return preview
}

/** Resolve a plan before committing the requirement and reserving its link directory in Host state.
 * @param config - Host-provided directories. Only the root used by this selection is inspected.
 * @param repos - Registered checkouts selected for analysis.
 * @param name - Link directory name. Required when more than one checkout is selected.
 * @param reservedPaths - Other recorded link workspace paths. The Host must serialize this check with its reservation or commit.
 * @param signal - Cancellation. If omitted, planning runs to completion.
 * @returns A plan with canonical paths. Planning does not create or reserve filesystem entries.
 */
export async function planAnalysisWorkspace(
  config: Roots, repos: readonly Repository[], name: string | undefined, reservedPaths: readonly string[] = [],
  signal = new AbortController().signal,
): Promise<AnalysisWorkspacePlan> {
  const preview = await resolvePreview(config, repos, name, reservedPaths, signal)
  if (preview.kind !== 'symlink') return preview
  requireCondition(preview.path !== null, 'invalid', 'Enter an analysis workspace directory name.')
  return { ...preview, path: preview.path }
}

/** Prepare a stable requirement workspace when no initial analysis reserved a compatible one.
 * @param config - Host-provided workspace roots.
 * @param repos - Registered checkouts available to the role.
 * @param id - Requirement that owns a multi-repository link directory.
 * @param signal - Invocation cancellation.
 * @returns The canonical working directory.
 */
export async function prepareRoleWorkspace(
  config: Roots, repos: readonly Repository[], id: RequirementId, signal: AbortSignal,
): Promise<string> {
  const preview = await resolvePreview(config, repos, undefined, [], signal)
  if (preview.kind !== 'symlink') return preview.path
  const path = join(preview.analysisRoot, `requirement-${id}`)
  return prepareLinks({ ...preview, path }, id, signal)
}

async function confirmDirectory(expected: Directory): Promise<void> {
  const current = await lstat(expected.path, { bigint: true })
  // The literal child name may be normalized by the filesystem. Its directory entry must still be the same inode.
  requireCondition(current.isDirectory() && sameEntry(current, expected.identity),
    'workspace', `The analysis workspace path ${expected.path} changed during preparation. Inspect the path before retrying.`)
}

async function inspectOwnership(path: string, marker: Buffer): Promise<void> {
  const current = await presentEntry(path)
  const message = `The workspace ${dirname(path)} has no matching ownership marker. Inspect or move the existing entry before retrying.`
  requireCondition(current !== undefined && current.isFile() && current.nlink === 1n && current.size === BigInt(marker.length), 'workspace', message)
  const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(path, flags)
  try {
    requireCondition(sameEntry(current, await file.stat({ bigint: true })), 'workspace', message)
    const actual = Buffer.alloc(marker.length + 1)
    const { bytesRead } = await file.read(actual, 0, actual.length, 0)
    requireCondition(bytesRead === marker.length && marker.equals(actual.subarray(0, bytesRead)), 'workspace', message)
  } finally {
    await file.close()
  }
}

async function inspectLinks(plan: LinkPlan): Promise<Set<string>> {
  const byName = new Map(plan.links.map(link => [link.name, link.target]))
  const existing = new Set<string>()
  for (const entry of await readdir(plan.path, { withFileTypes: true })) {
    if (entry.name === ownerFile) continue
    const path = join(plan.path, entry.name)
    const target = byName.get(entry.name)
    const message = `The analysis workspace contains an unexpected entry at ${path}. Inspect or move it before retrying.`
    requireCondition(target !== undefined && entry.isSymbolicLink(), 'workspace', message)
    const linked = await readlink(path)
    requireCondition(isAbsolute(linked) && relative(toNamespacedPath(target), toNamespacedPath(linked)) === ''
      && await realpath(path) === target, 'workspace', message)
    existing.add(entry.name)
  }
  return existing
}

async function prepareLinks(plan: LinkPlan, requirementId: RequirementId, signal: AbortSignal): Promise<string> {
  const root = await directory(plan.analysisRoot, signal, true)
  requireCondition(root.path === plan.analysisRoot, 'workspace', `The configured analysis root ${plan.analysisRoot} changed. Restore its original location before retrying.`)
  checkLinkWorkspacePath(plan.path, root.path, plan.repositories)
  const used = new Set([nameKey(ownerFile)])
  const targets = new Set(plan.repositories)
  for (const link of plan.links) {
    const key = nameKey(link.name)
    requireCondition(isSafePathSegment(link.name, 255) && !used.has(key) && targets.delete(link.target),
      'workspace', `The saved link plan for ${plan.path} has an invalid name or checkout target.`)
    used.add(key)
  }
  requireCondition(targets.size === 0, 'workspace', `The saved link plan for ${plan.path} does not cover all selected checkouts.`)

  return workspaceOperation(plan.path, signal, async () => {
    const marker = Buffer.from(`${JSON.stringify({ version: 1, requirementId, path: plan.path, links: plan.links })}\n`)
    const markerPath = join(plan.path, ownerFile)
    await confirmDirectory(root)
    signal.throwIfAborted()
    let created = false
    try {
      await mkdir(plan.path, { mode: 0o700 })
      created = true
    } catch (cause) {
      if (!hasCode(cause, 'EEXIST')) throw cause
    }
    const identity = await lstat(plan.path, { bigint: true })
    const workspace = { path: plan.path, identity }
    const uid = process.getuid?.()
    requireCondition(identity.isDirectory() && (uid === undefined || (identity.uid === BigInt(uid) && (identity.mode & 0o022n) === 0n)),
      'workspace', `The workspace ${plan.path} is not a directory controlled by the Host. Inspect the occupied path before retrying.`)
    await confirmDirectory(root)
    await confirmDirectory(workspace)
    // Finish recording ownership even if cancelled after exclusive mkdir, so a later attempt can verify the directory.
    if (created) await writeFile(markerPath, marker, { flag: 'wx', mode: 0o600 })
    await inspectOwnership(markerPath, marker)
    const existing = await inspectLinks(plan)
    for (const { name, target } of plan.links) {
      if (existing.has(name)) continue
      signal.throwIfAborted()
      await confirmDirectory(root)
      await confirmDirectory(workspace)
      await symlink(target, join(plan.path, name), process.platform === 'win32' ? 'junction' : 'dir')
    }
    await confirmDirectory(root)
    await confirmDirectory(workspace)
    await inspectOwnership(markerPath, marker)
    const verified = await inspectLinks(plan)
    requireCondition(verified.size === plan.links.length, 'workspace', `The analysis workspace links at ${plan.path} changed during preparation. Inspect the path before retrying.`)
    await confirmDirectory(workspace)
    await confirmDirectory(root)
    return plan.path
  })
}

/** Verify a saved plan and return the working directory only after any planned links are usable.
 * @param plan - Committed analysis plan whose link path is reserved by the Host, if applicable.
 * @param requirementId - Owner recorded in a link workspace marker.
 * @param signal - Cancellation. A known, partially prepared directory can be retried by its owner.
 * @returns Verified working directory. An unknown or changed entry blocks preparation and is left untouched.
 */
export async function prepareAnalysisWorkspace(
  plan: AnalysisWorkspacePlan, requirementId: RequirementId, signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const checkouts = await registeredCheckouts(plan.repositories, signal)
  if (plan.kind === 'symlink') {
    requireCondition(checkouts.length > 1, 'workspace',
      `The checkout layout for ${plan.path} has changed. Restore the registered checkouts before retrying.`)
    return prepareLinks(plan, requirementId, signal)
  }
  if (plan.kind === 'default' && !checkouts.length) {
    const verified = await directory(plan.path, signal)
    requireCondition(verified.path === plan.path, 'workspace', `The default workspace ${plan.path} changed. Restore its original location before retrying.`)
    return verified.path
  }
  const direct = await legacyDirectWorkspace(checkouts, signal)
  requireCondition(direct?.kind === plan.kind && direct.path === plan.path, 'workspace', `The analysis workspace ${plan.path} changed. Restore its original location before retrying.`)
  return direct.path
}
