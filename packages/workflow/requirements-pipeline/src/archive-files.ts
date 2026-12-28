/** Private Markdown files addressed by requirement, run, and node. */
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { Context } from '@deepseek-ai/cordis'
import type { DocumentRevision, RequirementId, RevisionId, Run, RunId, WorkflowDocument } from './types.ts'
import { isWorkflowDocumentName } from './workflow-files.ts'
import { workflowDocumentLimit } from './workflow-documents.ts'
import { PipelineError, requireCondition } from './workflow.ts'

/** Read the application launcher's resolved data location, shared by workspaces and archives.
 * @param ctx - Profile owner supplied by the DSH launcher.
 * @returns The absolute Harness home.
 */
export function pipelineHome(ctx: Context): string {
  const home: unknown = ctx.get('dshHomePath')
  requireCondition(typeof home === 'function', 'storage', 'Start this profile through the DSH launcher.')
  const root: unknown = (home as () => unknown)()
  requireCondition(typeof root === 'string' && isAbsolute(root), 'storage', 'The launcher must supply an absolute Harness home.')
  return root
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code
}

async function archivePath(home: string, item: RequirementId, run: RunId, doc: WorkflowDocument, create: boolean): Promise<string> {
  requireCondition([item, run, doc.nodeId].every(id => /^[\w-]{1,100}$/u.test(id)) && isWorkflowDocumentName(doc.fileName),
    'invalid', 'The archive coordinates are invalid.')
  let path = home
  for (const segment of ['data', 'requirements-pipeline', 'documents', item, run, doc.nodeId]) {
    path = join(path, segment)
    if (create) {
      try { await mkdir(path, { mode: 0o700 }) }
      catch (cause) { if (!hasCode(cause, 'EEXIST')) throw cause }
    }
    const entry = await lstat(path)
    const uid = process.getuid?.()
    requireCondition(entry.isDirectory() && (uid === undefined || (entry.uid === uid && (entry.mode & 0o022) === 0)),
      'storage', 'The archive directory must be controlled by the Host owner.')
  }
  return join(path, doc.fileName)
}

/** Read one bounded UTF-8 archive without following a symlink at the file path.
 * @param home - Absolute Harness home supplied by the launcher.
 * @param item - Requirement owning the archive.
 * @param run - Invocation owning this version of the archive.
 * @param doc - Validated node coordinates and configured filename.
 * @returns File contents or null if the archive has not been created.
 */
export async function readArchivedFile(home: string, item: RequirementId, run: RunId, doc: WorkflowDocument): Promise<string | null> {
  try {
    const path = await archivePath(home, item, run, doc, false)
    const entry = await lstat(path)
    requireCondition(entry.isFile(), 'storage', 'The archive must be a regular file.')
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
    await using file = await open(path, flags)
    const actual = await file.stat()
    const bytes = Buffer.alloc(workflowDocumentLimit * 3 + 1)
    requireCondition(actual.isFile() && actual.size < bytes.length, 'storage', 'The archive is not a supported Markdown file.')
    const { bytesRead } = await file.read({ buffer: bytes, length: actual.size + 1 })
    requireCondition(bytesRead === actual.size, 'documentChanged', 'The file changed while it was being read.')
    const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, bytesRead))
    requireCondition(markdown.trim() && markdown.length <= workflowDocumentLimit, 'storage', 'The archive exceeds the document length limit.')
    return markdown
  } catch (cause) {
    if (hasCode(cause, 'ENOENT')) return null
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('storage', 'The Markdown archive could not be read.', { cause })
  }
}

/** Atomically save one node's Markdown in the private archive directory.
 * @param home - Absolute Harness home supplied by the launcher.
 * @param item - Requirement owning the archive.
 * @param run - Invocation owning this version of the archive.
 * @param doc - Validated node coordinates and configured filename.
 * @param markdown - Exact Markdown to store.
 */
export async function writeArchivedFile(
  home: string, item: RequirementId, run: RunId, doc: WorkflowDocument, markdown: string,
): Promise<void> {
  requireCondition(markdown.trim() && markdown.length <= workflowDocumentLimit && markdown.isWellFormed(), 'invalid', 'Enter valid Markdown within the length limit.')
  try {
    const path = await archivePath(home, item, run, doc, true)
    await writeFileAtomic(path, markdown, { mode: 0o600 })
  } catch (cause) {
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('storage', 'The Markdown archive could not be saved.', { cause })
  }
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Capture the original Markdown before approval. An edit never overwrites this file.
 * @param run - Settled invocation.
 * @param document - Node metadata from dispatch.
 * @param markdown - Exact file body.
 * @param author - Owner for manually finalized drafts.
 * @returns Immutable coordinates and content fingerprint.
 */
export function recordOriginal(
  run: Run, document: WorkflowDocument, markdown: string, author: DocumentRevision['author'],
): DocumentRevision {
  const revision = { id: randomUUID() as RevisionId, nodeId: document.nodeId, digest: digest(markdown),
    author, original: true, at: Date.now() }
  ;(run.revisions ??= []).push(revision)
  return revision
}

function coordinates(document: WorkflowDocument, revision: DocumentRevision): WorkflowDocument {
  return revision.original ? document : { ...document, nodeId: revision.id }
}

/** Read a selected version or the latest committed revision, verifying its contents.
 * @param home - Absolute Harness home supplied by the launcher.
 * @param run - Owning invocation.
 * @param document - File metadata from the invocation.
 * @param id - Optional pinned version for history or downstream input.
 * @returns The complete document, or null for a missing legacy file.
 */
export async function readRevision(home: string, run: Run, document: WorkflowDocument, id?: RevisionId): Promise<string | null> {
  const revision = run.revisions?.findLast(entry => entry.nodeId === document.nodeId && (id === undefined || entry.id === id))
  requireCondition(id === undefined || revision, 'documentChanged', 'Refresh the list of document revisions.')
  const target = revision ? coordinates(document, revision) : document
  const legacy = run.documentEdits?.find(entry => entry.nodeId === document.nodeId)?.markdown
  const body = await readArchivedFile(home, run.item, run.id, target) ?? (revision && !revision.original ? null : legacy ?? null)
  requireCondition(!revision || (body !== null && digest(body) === revision.digest), 'documentChanged', 'Restore the archived revision before continuing.')
  return body
}

/** Append a committed edit after verifying the exact text the editor saw.
 * @param home - Absolute Harness home supplied by the launcher.
 * @param run - Owning invocation.
 * @param document - Current archive target.
 * @param expected - Initial contents of the editor.
 * @param markdown - Nonempty new document body.
 */
export async function appendRevision(
  home: string, run: Run, document: WorkflowDocument, expected: string | null, markdown: string,
): Promise<void> {
  const current = await readRevision(home, run, document)
  requireCondition(current === expected, 'documentChanged', 'The file changed after editing began.')
  if (current && !run.revisions?.some(entry => entry.nodeId === document.nodeId)) recordOriginal(run, document, current, 'agent')
  const revision: DocumentRevision = { id: randomUUID() as RevisionId, nodeId: document.nodeId, at: Date.now(),
    author: 'owner', digest: digest(markdown), original: false }
  await writeArchivedFile(home, run.item, run.id, coordinates(document, revision), markdown)
  ;(run.revisions ??= []).push(revision)
}
