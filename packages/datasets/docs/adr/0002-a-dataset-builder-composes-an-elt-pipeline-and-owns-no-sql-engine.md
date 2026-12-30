# 2. A dataset builder composes an elt pipeline and owns no SQL engine

Superseded in part on 2026-12-21 (#9557) for its destinations. `DatasetBuilder` takes one `SQLiteDestination` that holds every layer, kept apart by table prefix, not two (`bronze`, `warehouse`): Ezz ruled on 2026-12-21 that all layers live in one database file, as dbt and Dagster keep schemas of one warehouse (agent-backlog's docs/dataset-framework.md).

Superseded in part on 2026-12-22 (#9609) for the pipeline. The project runs its elt `Pipeline` once, and each builder reads the warehouse it filled ([ADR 0008](./0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md)).

Superseded in part on 2026-12-30 (#12051) for the views of tool calls. A project that declares `ToolCalls`, `ToolCallQueries` or `ConversationGroups` needs this package to run those views ([ADR 0015](./0015-the-queries-of-a-dataset-can-be-the-tool-calls-that-a-product-recorded.md)).

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

elt already copies sources, refreshes derived tables (`View`, `ComputedDataset`), reads as of a point and keys each rule by a fingerprint. Ezz ruled that elt is the machinery and never the home (2026-12-17), and that the layer lives in files and folders (2026-12-18).

## Decision

`DatasetBuilder` takes the project's elt `Pipeline` and two `SQLiteDestination`s (`bronze`, `warehouse`) as constructor inputs and runs them. It adds only what elt has no concept of: releases, roles, splits, subsets, the gate before writing, the HF folder and the lock file. Every elt gap it meets is filed in elt, never worked around here.

## Consequences

A project's tables stay plain elt declarations it can run and test without this package. The builder has no defaults for paths or the clock (zukhruf ADR 0004 style): the caller passes them.
