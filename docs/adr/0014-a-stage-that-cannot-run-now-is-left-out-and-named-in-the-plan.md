# A stage that cannot run now is left out and named in the plan

Status: Accepted 2026-12-18 (backlog #9220, step C0, commit C5.0).

Changed 2026-12-18 (#9220 step C5, Ezz approved the design on 2026-12-18): the engine left `@capricious/cli` for `@capricious/stages` ([ADR 0013](./0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)). `Stages.from` is in `packages/stages/src/stages.ts`, and `Blocked`, `BlockedStageError` and the three reasons are in `packages/stages/src/errors.ts`. The engine's code that this record names under `packages/cli/src/` is under `packages/stages/src/`, and `stages.ts` is split into modules: `stages.ts` declares the stages and is the code that every stage lists, and the stage bodies are `run-stage.ts`, `judge-stage.ts`, `agreement-stage.ts`, `score-stage.ts`, `operands.ts`, `compare-stage.ts` and `confirm-stage.ts`. The pointers below name the new paths; what the record tells of the code as it was stays as written.

Changed 2026-12-24 (#10210, on zukhruf #10035): a blocked stage keeps its lock entry (Consequences, first point). Since `@zukhruf/incremental` 0.8.759 a run drops the entry of no stage; only a prune does, and the bin has no command that prunes.

Changed 2026-12-25 (#9178): the bin has `capricious prune` ([ADR 0020](./0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md)). It leaves out each blocked stage, which the engine would take as removed, so the files and the lock entry of a blocked stage stay. It prints the stage's blocked line last when the lock has an entry of it.

Changed 2026-12-25 (#8944, Ezz: "Yes, plur"): the stale part of the line that `plan --check` prints (point 5) is `<n> stale automatic stages: …; run capricious repro --root <root>`. The blocked lines and the exit code stand.

Changed 2026-12-25 (#10701, 30ba2e4): the plan of the whole root (point 2) prints an `undeclared` line for each judge or judge-check stage that the root does not declare and that left a recorded batch or paid replies. These lines come after the confirmed lines and before the `manual stages not checked` line, and `--json` gives their steps last. `plan <name>` prints none.

Changed 2026-12-25 (#10823, #10975), point 1: `reason` is one of five error classes. The fourth, `FileContentError`, is the reason of a confirm stage while a decision record is cut everywhere, on disk and in git, and its key is that of the stage's split or of no declared split ([ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). It names the cut file, or its commit and path. The same class names a folder that the user has no permission to read, as it can hold a record, and a whole record of the declaration over other data while the split does not load, as only its queries tell whether that record confirmed it. The fifth, `ShallowRepositoryError`, is the reason of each open confirm stage in a shallow clone.

Changed 2026-12-25 (#11065), the change of #10975 above: `FileContentError` names each folder that the system cannot read, whatever the cause (no permission, a link that leads to itself or to nothing, a name that is too long, a disk that does not answer, another entry that took its place), and what is no folder in a place where the record of the confirm stage goes ([ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)).

Decision-makers: Ezz, on the design of section 3 of the C5 design ("C0: before and after", 2026-12-18), on the agreement that writes no pairs before the first check in place of being blocked, and on keeping exit 1 for a blocked automatic stage in `plan --check` and `repro` (point 1 of [ADR 0010](./0010-plan-check-fails-when-an-automatic-stage-is-stale.md)), through the coordinating session; the implementer session, on the rest from the evidence below.

Until this change `Stages.from` (`packages/cli/src/stages.ts`) declared every stage of a root, also one that could not run in the root's state, and kept a map from such a stage to the error it would fail with. The stage's `run` threw that error, `plan` replaced the engine's step of it by `<stage>: blocked (<trigger>): <reason>`, and `plan --check` failed on it only when the lock held it stale. Four kinds were blocked:

- the agreement of a judge before its first judge-check (`NoJudgeCheckError`);
- a decision's confirm stage while `confirm.change` is not set (`ChangeNotSetError`, manual);
- the compare and report stages of a comparison whose past operand's revision lacks its run file (`UnresolvedOperandError`);
- the report of a comparison whose past revision lacks the speed record ([ADR 0003](./0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md), `MissingSpeedRecordError`).

So a blocked stage ran as far as its own body: `compare <comparison>` ran the runs and the score and printed their warnings before it failed with `The stage "compare:<comparison>" failed: <reason>`, and `repro` with no stage stopped at the first blocked automatic stage, so the stages after it, the no-send judge stages and the `manual stages held` line never ran or printed. Each stage body held a guard (`failsIfUnresolved`, `if (speedError !== undefined) throw speedError`, `run: () => Promise.reject(error)`), and the compare and report definitions held `{ unresolved: '<at>:<path>' }` and `{ unrecorded: '<at>:<path>' }` entries, only so that such a stage planned stale.

## Decision

1. **A stage that cannot run now is not declared.** `Stages.from` returns the stages that can run and, beside them, a `Blocked { stage, trigger, reason }` for each one that cannot, where `reason` is one of three error classes, `ChangeNotSetError`, `UnresolvedOperandError` or `MissingSpeedRecordError` (`packages/stages/src/errors.ts`). The engine plans, runs and draws (`dag`) only the declared stages, so no stage body and no definition holds a guard for a state it cannot run in.
2. **The plan names each blocked stage after the planned steps**, with the line it always had, `<stage>: blocked (<trigger>): <reason>`, in the order `Stages.from` finds them: the planned steps in run order, then the blocked lines, then the confirmed lines, then the `manual stages not checked` line. `--json` gives the same `{ action: 'blocked', stage, trigger, reason }` objects after the planned steps. `plan <name>` plans the name's stages that are declared (an evaluation's score stages, a comparison's score stage on its split with its compare and report, a decision's unconfirmed confirm stages) and names those that are blocked.
3. **A command that targets a blocked stage refuses before it runs anything.** `compare`, `report`, `confirm` and `repro <stage>` throw `BlockedStageError`, whose message is the blocked lines joined by `; `: `capricious: compare:<comparison>: blocked (automatic): <reason>`, exit 1.
4. **`repro` with no stage runs every other stage**, then the free judge stages, then prints `manual stages held: …`, then each blocked line on stdout. It exits 1 with a `BlockedStageError` of the blocked automatic stages, and 0 when only manual ones are blocked.
5. **`plan --check` fails on a blocked automatic stage**, as on a stale one (ADR 0010 point 1 kept): stderr is the stale part, `<n> automatic stages are stale: …; bring them up to date with capricious repro --root <root>`, then the blocked lines, joined by `; `; with only blocked stages, only the blocked lines. A blocked manual stage is named in `manual stages not checked`. The `--json` check is `{ ok: false, stale: [...], blocked: [<stage names>], manual: [...] }`.
6. **The agreement is never blocked.** Before the first judge-check its checks folder is missing or empty: the stage runs as any automatic stage, writes `{ "kind": "no-pairs" }`, the kind it writes when no check holds a current grade, and prints `no judge-check yet: run capricious judge-check <evaluation>` in place of its count line. Reading the folder is a glob, which reads a missing folder as zero checks. `NoJudgeCheckError` is gone.

## Considered Options

- **The blocked map (the state before this change).** Every guard lived in a stage body, the plan patched the engine's steps, and a stage that could not run still ran its upstream stages and stopped `repro` at the first one. The guards and the patch had no other use.
- **Bazel's incompatible targets** (`target_compatible_with`): an incompatible target is skipped by a wildcard build and is an error when it is requested by name. Bazel needs a state for it because people write the BUILD targets; capricious computes its stage list in code, so it leaves the stage out and names it, which gives the same two behaviours: `repro` skips and names it, `repro <stage>` refuses it.
- **A "cannot run" step in `@zukhruf/incremental`** (was #9201, judged no gap and deleted): a host that computes its stages leaves an unrunnable one out, as capricious already left out a confirmed decision's confirm stage. No declared stage reads a blocked stage's outputs, so leaving it out breaks no edge of the graph.
- **The agreement blocked until the first judge-check.** `judge-check <evaluation>` would then have needed a second pass, declaring the stages again after the check so that its agreement could run in the same command, and a filter of the duplicate `skip` event of that pass. Writing no pairs is what the agreement already writes when no check holds a current grade, and with it no stage in the graph makes the input of a blocked stage, so neither the second pass nor the filter is built.

## Consequences

- A blocked stage loses its lock entry at the next write. Each kind was stale anyway (its definition or its inputs said so), so the cost is one rerun of an automatic stage, or a confirm that never ran.
- `compare` and `report` of a comparison that does not resolve print no score warnings: nothing runs. `report` of a comparison whose past revision lacks the speed record no longer runs its compare.
- A root whose people graded a collection writes an agreement of no pairs until a judge-check runs, so `plan --check` passes there without a paid batch; after the first check the agreement's glob input changes and it runs again.
- `diff` resolves its own operands as before and still throws `UnresolvedOperandError` and `MissingSpeedRecordError` itself.

## Confirmation

`packages/cli/src/config.test.ts` and `past-version.test.ts`, through the bin on temporary roots with fake providers:

- the agreement before any check plans `run (automatic)`, its repro writes `{ "kind": "no-pairs" }` and prints the judge-check line, and `repro` with no stage then `plan --check` exits 0;
- `compare` of a comparison that does not resolve, and `report` of one whose revision lacks the speed record, print nothing on stdout and one `blocked` line on stderr;
- `plan` lists the blocked compare and report after every planned step;
- `repro` with no stage on a root with an unresolved comparison runs the runs, the agreement and the score, prints the two blocked lines last and exits 1; `plan --check` then exits 1 naming only the blocked stages, and `--json` gives `stale: []` and their names in `blocked`;
- `repro report:<comparison>` runs nothing, not even the runs, and exits 1;
- `confirm` while the change is not set runs nothing and exits 1 with the confirm stage's line.
