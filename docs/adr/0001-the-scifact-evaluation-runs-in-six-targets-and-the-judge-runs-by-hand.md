# The SciFact evaluation runs in six targets, and the judge runs by hand

Moved 2026-12-13 (#8014) from the retrieval-eval repo at a057a68, where it was recorded, with the packages of the framework: the package `retrieval-eval` is now `@capricious/cli`, its bin `retrieval-eval` is now `capricious`, and `@retrieval-eval/judge` is now `@capricious/assessor`. The commits, the backlog items and the `apps/` paths below are those of the retrieval-eval repo, where SciFact stays as a consumer of these packages. The commands below use the new name of the bin.

Status: Accepted 2026-12-10 (backlog #7608, #7738). Superseded 2026-12-10 by [ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)'s runner.

Changed 2026-12-10 (#7756 B4): the six targets and the scripts of `apps/scifact/src` they ran are deleted. The `retrieval-eval` bin gives the same triggers on the declared evaluation `scifact-bm25` and comparison `porter-vs-unicode61`, with `apps/scifact` as its root: `run`, `score`, `compare` and `report` run the stale stages that a name needs, and the paid `judge` and `judge-check` are manual stages that only their own command runs. There is no fill stage: the filled qrels are computed in memory. The judgments files moved to `apps/scifact/judgments/scifact/`, and the judge check's two files to `apps/scifact/judge-checks/scifact/`, byte for byte. The run files and the scores files are byte-identical to the targets' last outputs, and the verdicts file and the report page to the engine step's (0b0c8eb). What this ADR decided about triggers, the filled qrels only and the judge by hand stands. The text below is the decision as accepted.

Changed 2026-12-10 (#7847): SciFact's outputs live under `apps/scifact/output/`, its `retrieval-eval.config.ts` declaring `outDir: './output'` (47f513a), which is also the default since a08dc61. The run files are in `apps/scifact/output/runs/scifact/` and committed since 99eae7b, so a comparison can name a past version of a system (#7762); the judgments files are in `apps/scifact/output/judgments/scifact/` and the judge check's two files in `apps/scifact/output/judge-checks/scifact/`, moved with `git mv`; the scores, verdicts and report page are made again under `apps/scifact/output/scores/`, `verdicts/` and `reports/`. The paths below (`runs/scifact/`, `judgments/scifact/`, `judgments/scifact/check/`) are the decision's, as accepted.

Changed 2026-12-11 (#7962, #7866 finding 13): the judge by hand now knows its cost before it pays. A judge declares `maxOutputTokens`, the most output of one reply, and may declare a token counter (`counter`, such as `AnthropicTokenCounter` of `@zukhruf/batch/anthropic`), which counts each request through the provider's free count endpoint (`@zukhruf/batch` 0.8.467, its ADR 0010). An evaluation may declare a `budget` in US dollars, but only beside a judge with a counter: the type and the loader refuse a budget whose cost cannot be known before it is paid (Ezz, 2026-12-11: "Refuse"). Before it sends, the judge stage estimates the batch: above the budget at the estimate's high bound, it refuses in one line, exit 1, and sends nothing; a batch that runs already (`resumed`) is sent, because nothing new is paid. `plan` shows each stale judge stage whose runs are up to date with its pairs and their estimated cost, and with the budget; it only counts. With stale runs it says the pairs are unknown until the runs run. No stage runs the judge, as decided below.

Changed 2026-12-15 (#8014 change 6): each measure names itself ([ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)), so the coverage that this record calls `unjudged@10` is `Unjudged@10`.

Changed 2026-12-26 (#10181): a pair the judge failed stays a hole and fails the judge stage, so the stage stays stale and the next `judge` sends the pair again. From 2026-12-25 to then this record said that `judge` alone started no such round.

Decision-makers: Ezz, on four splits that the evidence did not decide: the report is not part of the evaluation ("it is presentation of an artifact made by an eval"); fewer targets ("I don't want many targets"); each step runs on its own trigger ("run executes whenever system changes and judge whenever there is holes and score is cheap so it doesn't matter and the output of score can be used by reports"); and the judge runs by hand first, with an automatic mode later ("we should offer 2 ways but let us do by hand now and then we can do the other mode"). He also chose to score against the filled qrels only. The session retrieval-eval-report-page decided the rest from the evidence below.

`apps/scifact/project.json` has 11 targets: `run`, `pool`, `judge`, `judge-check`, `fill`, `score`, `compare`, `report`, `score-filled`, `compare-filled` and `report-filled`. Since 38419c1 (#7699) each one declares `dependsOn`, and no target depends on a paid judge; since 732e0ab the paid `judge` and `judge-check` are not cached and have no inputs or outputs, and the others declare inputs and outputs. Two problems remain:

- **Variants are targets.** Scoring against the human qrels or the filled qrels is an argument of one stage, but it doubles `score`, `compare` and `report`. Score and compare are cheap, and the report reads what they write.
- **A second judging round pays again.** `pool-runs.ts` pools the runs against SciFact's human qrels, so the 3,664 pairs the judge already graded are holes again. The judge would send them again, and `HoleFilling` then refuses two judgments files that grade the same hole ("each hole takes the grade of one judge", `packages/assessor/src/filling/hole-filling.ts`).

## Decision

The evaluation has six targets. You type three of them.

| Target        | Does                                                                                                                                                                      | `dependsOn`    | Typed |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----- |
| `run`         | Runs the systems and writes `runs/scifact/*.txt`. Cached on its inputs.                                                                                                   | none           | no    |
| `fill`        | Fills the human qrels with every judgments file in `judgments/scifact/` and writes `qrels/scifact/filled.json`. Free. Cached on the judgments files.                      | none           | no    |
| `judge`       | Pools the runs against the filled qrels, so only pairs no one graded are holes, and sends the holes in one Message Batch. No hole, no request. Writes one judgments file. | `run`, `fill`  | yes   |
| `score`       | Scores every run against the filled qrels, then compares the baseline with the change, and writes `scores/scifact/` and `verdicts/scifact/`.                              | `run`, `fill`  | yes   |
| `report`      | Renders the page from the runs, scores and verdicts.                                                                                                                      | `run`, `score` | yes   |
| `judge-check` | Grades the pairs that people graded, to compare the judge with them. Outside the chain.                                                                                   | `run`          | no    |

- **No target depends on `judge`.** A judging round costs money and can take minutes to 24 hours. A person starts it.
- **`score` warns about holes.** When a run's unjudged@10 against the filled qrels is above 0, `score` prints that the top 10 holds pairs no one graded and names `nx run scifact:judge`. It warns and does not refuse, because the judge can fail a pair for good, and a refusal would then block every score.
- **The stages stay apart and joined by files.** A target with more than one step runs the stage scripts one after the other (`score` runs `score-runs.ts`, then `compare-runs.ts`), so no stage reads another stage's objects from memory.
- **One judgments file for each round**, named by its judging id. A pair the judge failed stays a hole, so the next round sends it again.

## Considered Options

- **Keep the 11 targets.** The human and filled variants are arguments, not stages, and `pool` and `compare` are steps that nobody runs alone.
- **`score` depends on `judge` (the automatic mode).** Each score fills the new holes first, so a verdict never rests on qrels with holes. But a cheap command then starts a paid job that can take up to 24 hours (zukhruf `packages/batch/docs/adr/0005-…md`: "A provider batch ends between minutes and 24 hours after it starts"). Deferred to #7738 as a second mode, not rejected.
- **One target for the whole evaluation.** The paid judge sits on every path, unless a hidden "skip when the file exists" rule rebuilds Make inside a script.
- **`run` inside `score`.** `judge` and `score` must read the same runs. If each ran the systems itself, the pool and the scores could come from different runs.
- **Pool against the human qrels, as today.** Every round would pay again for every pair a judge has graded.
- **Score against the human qrels too.** The human qrels leave 0.9093 and 0.9123 of the two systems' top 10 ungraded (unjudged@10), and an ungraded document counts as not relevant, so those verdicts are biased. The filled qrels hold every human grade.

## Consequences

- You type `nx run scifact:score`, then `nx run scifact:report`. When `score` warns, you type `nx run scifact:judge`, then `score` again.
- `pool`, `compare`, `score-filled`, `compare-filled` and `report-filled` are deleted. `pool-runs.ts` takes the qrels to pool against (`human`, or a filled qrels file); `judge-runs.ts` takes the judgments folder and writes `<id>.json` in it; `fill-runs.ts` reads every judgments file of the folder; `score-runs.ts` loses its `human` argument.
- The judge-check files move to `judgments/scifact/check/`, so `fill` never reads them.
- Open: the automatic mode (#7738), and the declared folders of the recipe [docs/recipes/declare-an-evaluation-in-folders.md](../recipes/declare-an-evaluation-in-folders.md).

## Confirmation

- With no system change and no new judgments file, `nx run scifact:score` gives the same grades, scores and verdicts as `fill`, `score-filled` and `compare-filled` gave before: `filled.json`, the scores files and the verdicts file compared byte for byte, and `fill-runs.ts` prints the ids of the same judgments files.
- `nx run scifact:judge` right after it reports 0 pairs to grade and sends no request.
- `nx run scifact:report --graph=stdout` lists `run`, `fill`, `score` and `report`, and no `judge`.
- Precedents: a frozen stage in DVC is never run again by `dvc repro`, which removes its edges from the graph (`dvc/repo/reproduce.py`, `get_active_graph`); TREC adds to a pool only the pairs a new run brings, and keeps every grade already given.
