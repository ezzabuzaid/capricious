# `capricious prune` deletes the free outputs that no declaration derives

Status: Accepted 2026-12-25 (backlog #9178).

Changed 2026-12-25 (#10975), point 5: the score and agreement stages of a held-out split become targets only when a record of the declared decision confirmed the data of now, that is, when the key of the record is the key of the split. After a change of the data, such as a new grade, a record of the earlier data can still confirm the split, and `prune` keeps the files: that record does not tell a later confirm that the split of now was scored before ([ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)).

Decision-makers: Ezz, on a command of its own that never runs inside `repro` ("learn from leaders", 2026-12-24); the coordinating session, on the rest from the evidence below, in his absence.

A comparison that is deleted, or a system that an evaluation drops, leaves its verdicts, its page and its scores in the outDir. No stage derives them, no command names them, and a glob over `scores/<evaluation>/<split>/*.txt` reads them beside the scores of now.

## Decision

1. **`capricious prune` deletes them, and `prune --dry-run` lists them.** Both are the prune of `@zukhruf/incremental` and print its own lines. `repro` deletes nothing.
2. **Only a file that is free to make again, or that nothing reads any more, goes.** The lock keeps each stage's removal policy ([ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)): run files, judgments, judge checks and decision records are `retain`, and no option overrides it. So the command asks nothing and has no `--yes`. A file that was edited stays, and so does everything that no lock entry records, such as `.journal/`.
3. **A blocked stage is not a removed one.** The pipeline lacks it ([ADR 0014](./0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)), so the engine alone would delete its files. The prune leaves it out of its targets and plans again, as what a stage that is left out reads stays too. When another prune took a target after the plan, the engine refuses the target before it deletes anything, and the prune starts again on what is left.
4. **A retained stage is no target.** The engine drops the lock record of each of its files that is not on the disk when a target names it, and a fresh clone can lack the files. The prune names those that are there from its first plan.
5. **The score and agreement stages of a held-out split are no target until a record of the declared decision confirms the split.** No command makes their files again while a decision holds the split out, and they are the evidence of what was seen before the confirmation: the confirm stage finds in the scores files that the split was scored before (`foreknowledge`, [ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). Each file has the engine's line of a retained stage, `retain "<file>"`, as the confirm stage does not read the agreement, the coverage files or a past run's scores. After the confirm nothing reads them: the record holds the foreknowledge, and a later confirm learns from the record that the split was scored. So they go then.

## Considered Options

- **`repro` prunes first.** DVC's `repro` deletes nothing, and CMake withdrew the `cleandead` that it ran by itself (commit 73a961eaba).
- **Lines in `plan`.** `plan` lists what `repro` does, and `repro` deletes nothing. npm, git and Snakemake put the preview on the command that deletes.
- **A sweep of the outDir for files that no stage names.** It would meet the paid replies in `.journal/`.

## Consequences

- A prune changes the lock, so the root commits it.
- An evaluation that declares no judge any more loses its agreement file, which the kept judge checks make again.
- The verdicts, the page and the check verdict of a removed comparison or check on a held-out split go, though no command makes them again while the split is held out: their stages name no split, and no stage reads them. The scores that the verdicts came from stay.
- The scores of an evaluation that the root no longer declares go, on a held-out split too: the confirm stage reads the scores of declared evaluations only.
- The files of `capricious diff` stay, as no lock entry records them.

## Confirmation

The `prune` tests of `packages/cli/src/past-version.test.ts`, through the bin on temporary roots.
