/** Crash-durable task and asset storage for a single Host executor. */
import { randomUUID } from 'node:crypto'
import { mkdirSync, closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { MediaError } from './errors.ts'
import { recordSchema } from './schema.ts'
import type { MediaAsset, MediaAssetId, MediaBytes, MediaScope, MediaTask, MediaTaskId } from './types.ts'

const SCHEMA_VERSION = 1
const taskRowSchema = z.object({ id: z.string(), workspace: z.string(), actor: z.string(), body: z.string(), updated_at: z.number() })
const assetRowSchema = z.object({ id: z.string(), mime: z.string(), size: z.number() })

/** Validated task payload stored independently of query indexes. */
export type TaskRecord = z.infer<typeof recordSchema>

/** A task with its owner and committed payload. */
export interface StoredTask {
  readonly id: MediaTaskId
  readonly scope: MediaScope
  readonly record: TaskRecord
  readonly updatedAt: number
}

function taskFromRow(row: object): StoredTask {
  const { id, workspace, actor, body, updated_at: updatedAt } = taskRowSchema.parse(row)
  const record = recordSchema.parse(JSON.parse(body))
  return { id: brandString<MediaTaskId>(id), scope: { workspaceId: workspace, actorId: actor }, record, updatedAt }
}

function assetFromRow(row: object): MediaAsset {
  const { id, mime, size } = assetRowSchema.parse(row)
  return { id: brandString<MediaAssetId>(id), mime, size }
}

function openDatabase(path: string): DatabaseSync {
  // Closing a raw descriptor to an existing inode can release SQLite's POSIX locks.
  try {
    closeSync(openSync(path, 'wx', 0o600))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  return new DatabaseSync(path)
}

/** Owns the ledger and the separate SQLite file used for exclusive executor ownership. */
export class MediaLedger {
  private readonly lock: DatabaseSync
  private readonly db: DatabaseSync

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.lock = openDatabase(join(directory, 'executor.sqlite'))
    try {
      this.lock.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE')
    } catch (cause) {
      this.lock.close()
      throw new MediaError('MEDIA_STORAGE_BUSY', 'Cannot acquire the media executor lock', { cause })
    }
    try {
      this.db = openDatabase(join(directory, 'media.sqlite'))
      try {
        this.db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL')
        const { user_version: version } = z.object({ user_version: z.number() }).parse(this.db.prepare('PRAGMA user_version').get())
        if (version === 0) this.initialize()
        else if (version !== SCHEMA_VERSION) throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Unsupported media storage version')
      } catch (cause) {
        this.db.close()
        throw cause
      }
    } catch (cause) {
      this.lock.close()
      throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Cannot open media storage', { cause })
    }
  }

  private initialize(): void {
    this.db.exec(`
      BEGIN;
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY NOT NULL, workspace TEXT NOT NULL, actor TEXT NOT NULL,
        operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL, next_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(workspace, actor, operation_id)
      ) STRICT;
      CREATE INDEX tasks_ready ON tasks (state, next_at);
      CREATE INDEX tasks_owner ON tasks (workspace, actor, updated_at, id);
      CREATE TABLE assets (
        id TEXT PRIMARY KEY NOT NULL, task TEXT UNIQUE NOT NULL REFERENCES tasks(id),
        mime TEXT NOT NULL, bytes BLOB NOT NULL, published INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `)
  }

  /** Close the ledger and release executor ownership after the worker drains. */
  close(): void {
    try {
      this.db.close()
    } finally {
      this.lock.close()
    }
  }

  /**
   * Persist a new task and the unique operation reservation in one statement.
   * @param scope - validated owner.
   * @param operationId - stable consumer operation key.
   * @param fingerprint - canonical frozen request fingerprint.
   * @param record - initial task payload.
   * @returns the existing or newly committed task.
   */
  enqueue(scope: MediaScope, operationId: string, fingerprint: string, record: TaskRecord): StoredTask {
    const row = this.db.prepare(`
      INSERT INTO tasks (id, workspace, actor, operation_id, fingerprint, body, state, next_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace, actor, operation_id) DO NOTHING
      RETURNING *
    `).get(randomUUID(), scope.workspaceId, scope.actorId, operationId, fingerprint, JSON.stringify(record), record.state, record.nextAt, Date.now())
    if (row) return taskFromRow(row)
    const existing = this.submissionRow(scope, operationId)
    if (!existing || existing.fingerprint !== fingerprint) throw new MediaError('MEDIA_CONFLICT', 'This operation ID already belongs to a different request')
    return taskFromRow(existing)
  }

  private submissionRow(scope: MediaScope, operationId: string) {
    return this.db.prepare('SELECT * FROM tasks WHERE workspace = ? AND actor = ? AND operation_id = ?')
      .get(scope.workspaceId, scope.actorId, operationId)
  }

  /** Read an existing reservation without enqueuing another request.
   * @param scope - validated owner.
   * @param operationId - stable key originally used for submission.
   * @returns the matching task or undefined.
   */
  findSubmission(scope: MediaScope, operationId: string): StoredTask | undefined {
    const row = this.submissionRow(scope, operationId)
    return row && taskFromRow(row)
  }

  /**
   * Read a task owned by the scoped caller.
   * @param scope - validated owner.
   * @param id - opaque task identifier.
   * @returns the matching record or undefined.
   */
  get(scope: MediaScope, id: string): StoredTask | undefined {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ? AND workspace = ? AND actor = ?').get(id, scope.workspaceId, scope.actorId)
    return row && taskFromRow(row)
  }

  /**
   * Check whether an authorized owner has any existing tasks for status lookups.
   * @param scope - validated owner.
   * @returns whether the owner has a task in this Workspace.
   */
  hasTasks(scope: MediaScope): boolean {
    return this.db.prepare('SELECT 1 FROM tasks WHERE workspace = ? AND actor = ? LIMIT 1')
      .get(scope.workspaceId, scope.actorId) !== undefined
  }

  /**
   * List tasks in stable newest-first keyset order.
   * @param scope - validated owner.
   * @param limit - maximum count.
   * @param before - exclusive cursor in that ordering.
   * @returns the scoped page.
   */
  list(scope: MediaScope, limit: number, before?: { updatedAt: number; id: string }): StoredTask[] {
    const rows = before
      ? this.db.prepare('SELECT * FROM tasks WHERE workspace = ? AND actor = ? AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?')
        .all(scope.workspaceId, scope.actorId, before.updatedAt, before.id, limit)
      : this.db.prepare('SELECT * FROM tasks WHERE workspace = ? AND actor = ? ORDER BY updated_at DESC, id DESC LIMIT ?')
        .all(scope.workspaceId, scope.actorId, limit)
    return rows.map(taskFromRow)
  }

  /** Check whether a connection is still needed for paid work or a download retry.
   * @param id - configured connection identity.
   * @param version - frozen provider account fingerprint.
   * @returns whether the connection is still needed.
   */
  hasRecoverableConnection(id: string, version: string): boolean {
    return this.db.prepare(`SELECT 1 FROM tasks
      WHERE state IN ('queued', 'submitting', 'remote_running', 'fetching', 'cancelling', 'failed')
        AND (state <> 'failed' OR json_extract(body, '$.failure.action') = 'retry_fetch')
        AND json_extract(body, '$.spec.connectionId') = ? AND json_extract(body, '$.spec.connectionVersion') = ?
      LIMIT 1`).get(id, version) !== undefined
  }

  /**
   * Find executable or interrupted tasks ordered by due time.
   * @param limit - maximum number of candidate tasks.
   * @returns pending tasks, including tasks that are waiting for a scheduled retry.
   */
  pending(limit: number): StoredTask[] {
    return this.db.prepare(`SELECT * FROM tasks WHERE state IN ('queued', 'submitting', 'remote_running', 'fetching', 'cancelling')
      ORDER BY next_at, updated_at, id LIMIT ?`).all(limit).map(taskFromRow)
  }

  /**
   * Commit a task transition from the expected state.
   * @param task - current task snapshot.
   * @param record - successor payload.
   * @returns whether the transition committed.
   */
  transition(task: StoredTask, record: TaskRecord): boolean {
    return this.db.prepare('UPDATE tasks SET body = ?, state = ?, next_at = ?, updated_at = ? WHERE id = ? AND state = ?')
      .run(JSON.stringify(record), record.state, record.nextAt, Date.now(), task.id, task.record.state).changes === 1
  }

  /**
   * Durably stage a complete verified output. It becomes readable only after publication.
   * @param task - task whose output is being staged.
   * @param value - verified bytes and media type.
   */
  stage(task: StoredTask, value: MediaBytes): void {
    this.db.prepare('INSERT INTO assets (id, task, mime, bytes) VALUES (?, ?, ?, ?) ON CONFLICT(task) DO NOTHING')
      .run(randomUUID(), task.id, value.mime, value.bytes)
  }

  /**
   * Publish a complete staged asset and task success in the same transaction.
   * @param task - task that may already have staged its output.
   * @returns whether a staged asset was published.
   */
  publish(task: StoredTask): boolean {
    if (!this.db.prepare('SELECT id FROM assets WHERE task = ? AND published = 0').get(task.id)) return false
    this.db.exec('BEGIN')
    try {
      const { failure: _failure, reference: _reference, ...record } = task.record
      if (!this.transition(task, { ...record, state: 'succeeded' })) throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Task changed before asset publication')
      this.db.prepare('UPDATE assets SET published = 1 WHERE task = ?').run(task.id)
      this.db.exec('COMMIT')
      return true
    } catch (cause) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw cause
    }
  }

  /**
   * Construct a task view with published artifact metadata only.
   * @param task - authorized task.
   * @returns detached public view.
   */
  view(task: StoredTask): MediaTask {
    const { spec, state, failure } = task.record
    const assets = this.db.prepare('SELECT id, mime, length(bytes) AS size FROM assets WHERE task = ? AND published = 1').all(task.id)
    return {
      id: task.id, operation: spec.operation, state, assets: assets.map(assetFromRow),
      updatedAt: task.updatedAt, ...(failure && { failure }),
    }
  }

  /**
   * Read metadata for one published and authorized asset.
   * @param scope - validated owner.
   * @param id - opaque asset identifier.
   * @returns the metadata or undefined.
   */
  asset(scope: MediaScope, id: string): MediaAsset | undefined {
    const row = this.db.prepare(`SELECT a.id, a.mime, length(a.bytes) AS size FROM assets a JOIN tasks t ON t.id = a.task
      WHERE a.id = ? AND a.published = 1 AND t.workspace = ? AND t.actor = ?`).get(id, scope.workspaceId, scope.actorId)
    return row && assetFromRow(row)
  }

  /**
   * Read part of an already authorized immutable asset.
   * @param id - admitted asset id.
   * @param offset - zero-based offset.
   * @param length - maximum bytes to read.
   * @returns the bytes in the requested segment.
   */
  assetBytes(id: MediaAssetId, offset: number, length: number): Uint8Array {
    return z.object({ part: z.instanceof(Uint8Array) }).parse(this.db.prepare('SELECT substr(bytes, ?, ?) AS part FROM assets WHERE id = ? AND published = 1')
      .get(offset + 1, length, id)).part
  }
}
