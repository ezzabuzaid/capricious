# 1. The package is named datasets, and its classes follow Hugging Face, TFDS, Dagster and dbt

Superseded in part on 2026-12-24 (#10134) for the name and the home. The package is `@capricious/datasets` in the capricious repo, moved from agent-backlog `packages/datasets`; the class names stay.

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

The framework builds the published artifact that Hugging Face `datasets`, TFDS and ir_datasets call a dataset. All three name their package in the plural. Go names packages in the singular and forbids repeating the package name in a type; .NET qualifies generic type names (`XmlNode`), and Ezz's packages already follow .NET (`SQLiteTable` in elt-sqlite, `DatasetCard` in `@zukhruf/evals`). Survey: `~/.claude/scratch/research/dataset-framework-naming.md`.

## Decision

The package is `@agent-backlog/datasets` (later `<littlebit scope>/datasets`). Its classes take the leaders' names: `DatasetBuilder` (HF, TFDS), `Release`, `ReleaseLock` (DVC `dvc.lock`), `GroupRoles` (sklearn `GroupShuffleSplit`), `Split` (HF), `Subset` (the word `HfDatasetLayout` already uses for an HF config). A name is qualified where the bare word collides in Ezz's stack: `Pipeline` (elt, `@zukhruf/incremental`), `Lock` (`@zukhruf/async`, `@zukhruf/incremental`), `Check`, `Snapshot`.

## Consequences

"Dataset" means the artifact here and one table in elt; this package calls a table an asset. Not `medallion` (a layout, not a concept), not `eval-datasets` (one letter from the project `eval-dataset`).
