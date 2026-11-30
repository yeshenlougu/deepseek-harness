/** Owner-only management of canonical instruction files in the Host's DSH home. */

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync,
  realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { validateManagedSkillDocument } from './index.ts'

const MAX_DOCUMENT_BYTES = 256 * 1024
const MAX_NAME_LENGTH = 64

/** A visible managed skill; the inventory path is matched but never opened. */
export interface SkillManagementSelection {
  readonly name: string
  readonly inventoryPath: string
}

/** Editable UTF-8 instructions and the opaque revision needed to update or remove them. */
export interface ManagedSkillDocument {
  readonly content: string
  readonly revision: string
}

/** Complete desired contents of a new canonical skill bundle. */
export interface CreateManagedSkill {
  readonly name: string
  readonly content: string
}

/** Compare-and-set target; revisions identify a specific observed file version. */
export interface ManagedSkillRevision extends SkillManagementSelection {
  readonly revision: string
}

/** A replacement of the entire instruction file. */
export interface UpdateManagedSkill extends ManagedSkillRevision {
  readonly content: string
}

interface Config { dshHome?: string }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Owner-only local instruction file management. */
    skillManagement: SkillManagement
  }
  interface Events {
    /**
     * Invalidate filesystem skill catalogs after an owner commit.
     * @mode emit
     * @param path - canonical instruction path after a committed owner write.
     */
    'skill-filesystem/instructions-changed'(path: string): void
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'skillManagement/owner-only': {}
    'skillManagement/invalid': {}
    'skillManagement/not-managed': {}
    'skillManagement/conflict': {}
    'skillManagement/io': {}
  }
}

type Failure = 'owner-only' | 'invalid' | 'not-managed' | 'conflict' | 'io'

function fail(code: Failure, message: string): never {
  throw new RemoteError(`skillManagement/${code}`, message, {})
}

function checkName(name: string): void {
  if (name.length > MAX_NAME_LENGTH || !isSkillName(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) {
    fail('invalid', 'Use a valid lowercase skill name.')
  }
}

function checkContent(name: string, content: string): void {
  if (Buffer.byteLength(content) > MAX_DOCUMENT_BYTES || content.includes('\0')
    || !validateManagedSkillDocument(name, content)) {
    fail('invalid', 'Use valid skill frontmatter and the selected skill name; the file must be at most 256 KiB.')
  }
}

function fileIdentity(info: { dev: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint }): string {
  return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
}

function ownerWritable(info: { uid: bigint; mode: bigint }): boolean {
  const uid = process.getuid?.()
  return uid === undefined || (info.uid === BigInt(uid) && (info.mode & 0o022n) === 0n)
}

function ensureDirectory(path: string, create: boolean): void {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (info === undefined && create) mkdirSync(path, { mode: 0o700 })
  const checked = info ?? lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!checked?.isDirectory() || !ownerWritable(checked) || realpathSync(path) !== path) {
    fail('not-managed', 'The skill directory is missing, linked, or not owned by this installation.')
  }
}

function readDocument(path: string, name: string): ManagedSkillDocument {
  const before = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (before === undefined) fail('conflict', 'The skill file no longer exists.')
  if (!before.isFile() || before.nlink !== 1n || !ownerWritable(before) || realpathSync(path) !== path) {
    fail('not-managed', 'This instruction file is not a regular, unlinked owner file.')
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  const buffer = Buffer.alloc(MAX_DOCUMENT_BYTES + 1)
  let used = 0
  try {
    if (fileIdentity(before) !== fileIdentity(fstatSync(fd, { bigint: true }))) {
      fail('conflict', 'The skill file changed while opening.')
    }
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, used)
      if (count === 0) break
      used += count
    }
    if (fileIdentity(before) !== fileIdentity(fstatSync(fd, { bigint: true }))) {
      fail('conflict', 'The skill file changed while reading.')
    }
  } finally {
    closeSync(fd)
  }
  if (used > MAX_DOCUMENT_BYTES) fail('not-managed', 'This skill is too large for the inventory editor.')
  const bytes = buffer.subarray(0, used)
  const content = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(content)) || !validateManagedSkillDocument(name, content)) {
    fail('not-managed', 'This instruction file does not match its canonical skill name.')
  }
  return { content, revision: createHash('sha256').update(fileIdentity(before)).update(bytes).digest('hex') }
}

/** Mutates only canonical flat or bundle skill instructions directly under the DSH user skill root. */
export default class SkillManagement extends TypertRemoteService {
  static inject = ['typert']
  static Config = z.object({ dshHome: z.string() })

  private readonly home: string

  /**
   * @param ctx - Host invocation context.
   * @param config - Optional DSH home override.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'skillManagement', { namespace: 'skillManagement' })
    this.home = resolveDshHome(config.dshHome)
  }

  /**
   * Read a managed owner skill whose canonical identity matches the inventory row.
   * @param selection - Inventory row identity, not a filesystem target.
   * @returns Raw instructions and an exact revision, or a typed Remote failure.
   */
  @Remote
  open(selection: SkillManagementSelection): ManagedSkillDocument {
    return this.run(() => readDocument(this.pathFor(selection), selection.name))
  }

  /**
   * Exclusively create a canonical bundle; never overwrite an occupied name.
   * @param input - The new name and complete Markdown instruction file.
   */
  @Remote
  create(input: CreateManagedSkill): void {
    this.run(() => {
      checkName(input.name)
      checkContent(input.name, input.content)
      const root = this.root(true)
      const directory = join(root, input.name)
      if (lstatSync(join(root, `${input.name}.md`), { throwIfNoEntry: false }) !== undefined) {
        fail('conflict', 'A skill file already uses this name.')
      }
      mkdirSync(directory, { mode: 0o700 })
      const path = join(directory, 'SKILL.md')
      try {
        this.stage(path, input.content, (staged) => { linkSync(staged, path) })
      } catch (error) {
        this.removeEmptyDirectory(directory)
        throw error
      }
      this.notify(path)
    })
  }

  /**
   * Atomically replace unchanged managed instructions without changing their name.
   * @param input - The exact loaded revision and complete replacement Markdown.
   */
  @Remote
  update(input: UpdateManagedSkill): void {
    this.run(() => {
      const path = this.pathFor(input)
      checkContent(input.name, input.content)
      this.stage(path, input.content, (staged) => {
        this.requireRevision(input)
        renameSync(staged, path)
      })
      this.notify(path)
    })
  }

  /**
   * Remove unchanged instructions. Bundle resources are never deleted.
   * @param input - The exact loaded revision and canonical row identity.
   */
  @Remote('removeSkill')
  remove(input: ManagedSkillRevision): void {
    this.run(() => {
      const path = this.requireRevision(input)
      unlinkSync(path)
      if (basename(path) === 'SKILL.md') this.removeEmptyDirectory(dirname(path))
      this.notify(path)
    })
  }

  private run<T>(operation: () => T): T {
    if (principalOf(this.ctx.invocation) !== undefined) fail('owner-only', 'Only the Host owner can manage skills.')
    this.ctx.invocation?.signal.throwIfAborted()
    try {
      // Checked commits serialize in-process callers. Other software running as
      // the Host's OS user is trusted to control that user's directories.
      return operation()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('conflict', 'A skill file or resource directory already uses this name.')
      this.ctx.logger.error('Cannot access the local skill instruction file', error)
      fail('io', 'Could not access the local skill file. Refresh the inventory before retrying.')
    }
  }

  private root(create: boolean): string {
    const canonicalHome = join(realpathSync(dirname(this.home)), basename(this.home))
    ensureDirectory(canonicalHome, false)
    const root = join(canonicalHome, 'skills')
    ensureDirectory(root, create)
    return root
  }

  private pathFor({ name, inventoryPath }: SkillManagementSelection): string {
    checkName(name)
    const root = this.root(false)
    const flat = join(root, `${name}.md`)
    if (inventoryPath === flat) return flat
    const directory = join(root, name)
    const bundle = join(directory, 'SKILL.md')
    if (inventoryPath !== bundle) fail('not-managed', 'This skill is outside the managed DSH user directory.')
    ensureDirectory(directory, false)
    return bundle
  }

  private requireRevision(input: ManagedSkillRevision): string {
    const path = this.pathFor(input)
    if (readDocument(path, input.name).revision !== input.revision) {
      fail('conflict', 'The skill changed after it was opened. Reopen it before retrying.')
    }
    return path
  }

  private stage(path: string, content: string, commit: (staged: string) => void): void {
    const staged = join(dirname(path), `.skill-${randomUUID()}.tmp`)
    const fd = openSync(staged, 'wx', 0o600)
    try {
      try {
        writeFileSync(fd, content, 'utf8')
      } finally {
        closeSync(fd)
      }
      commit(staged)
    } finally {
      try {
        unlinkSync(staged)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.ctx.logger.warn('Could not clean up staged skill instructions', error)
      }
    }
  }

  private removeEmptyDirectory(path: string): void {
    try {
      rmdirSync(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') {
        this.ctx.logger.warn('Could not remove empty skill directory', error)
      }
    }
  }

  private notify(path: string): void {
    try {
      this.ctx.emit('skill-filesystem/instructions-changed', path)
    } catch (error) {
      this.ctx.logger.error('Skill instructions changed, but inventory invalidation failed', error)
    }
  }
}
