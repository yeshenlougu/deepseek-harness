# Agent Note: Durable media operations

Status: implemented

English | [中文](2026-12-03-durable-media-operations.zh.md)

## Problem

Media generation can charge the provider before the Host receives a response. Chat and Canvas must recover accepted work after disconnects and restarts without making the same purchase again.

## Decision

The Workspace-scoped [media service](../../../../packages/experimental/media-generation/README.md) reserves one task for a caller operation ID and frozen request. Its SQLite ledger commits the intent before sending the request. If the Host cannot recover a provider task ID or a complete result after an interrupted submission, it keeps the outcome unknown. A Canvas run persists the resolved node request and its operation ID before reserving a media task. It can repeat the local reservation when the task link was not committed.

## Alternatives considered

**Resume by resending the provider request.** Without a verified provider idempotency guarantee, a timeout does not distinguish an unsubmitted request from an accepted purchase. The unknown outcome remains visible for reconciliation instead.

**Use Session-owned background jobs for durability.** The [job runtime](../../../../docs/subsystems/jobs.md) owns live execution; the same media task must remain usable by Canvas and Chat after the creating Session closes. Chat records the model-visible results without taking ownership of task execution.

## Consequences

A crash after the intent commit can leave an unknown task even if no request was sent. When a remote identifier or staged result survives, recovery continues from those records. The same operation ID cannot turn a changed specification into a new purchase; an intentional rerun needs a new ID.
