# Recipe: Compare declared evaluations

**Use case.** An evaluation gives each system's scores, but two means side by side do not say whether one system is better or only lucky in its queries. You want verdicts: better, worse or inconclusive for each measure, read as one family so that more systems or more measures do not give more false results. You write the question down before the scores exist, as a comparison file, and the `capricious` bin gives the verdicts file and the report page. A third system is one more entry in the design, with no new script ([ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).

**What you need.** A root with an evaluation that `capricious score` has scored, such as SciFact's, `apps/scifact`, this repo's example root ([Run a declared evaluation](./run-a-declared-evaluation.md)). How to write the files of a root is in [Declare an evaluation in folders](./declare-an-evaluation-in-folders.md). The bin runs from `packages/cli/dist`, so build it first with `npx nx run cli:build`.

## The steps

1. Write one file in the srcDir's `comparisons/`. It imports its evaluation and declares the design and the test, and the split whose scores it compares when the evaluation's collection has more than one (`split: 'test'`); with one split it names none ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)). `satisfies Comparison<typeof evaluation>` refuses a missing or unknown split before the bin runs.
2. Run `npx capricious plan <comparison> --root <root>` to see the stages that the comparison needs, and which of them will run.
3. Run `npx capricious compare <comparison> --root <root>`. It writes the verdicts file, `<outDir>/verdicts/<comparison>.json`.
4. Run `npx capricious report <comparison> --root <root>`. It writes the report page, `<outDir>/reports/<comparison>.html`.

## The program

The program is SciFact's comparison file. It asks a question about the scores of `scifact-bm25`: it compares the two tokenizers. Porter is the baseline, the plain `unicode61` tokenizer is the one change, nDCG@10 is the primary measure, and RR and R@100 are the secondary measures, each named as its measure names itself in the evaluation ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md#the-evaluation)):

```ts title="apps/scifact/src/comparisons/porter-vs-unicode61.ts"
import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/scifact-bm25.ts';

export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'sqlite-bm25',
    changes: ['sqlite-bm25-unicode61'],
    primary: 'nDCG@10',
    secondaries: ['RR', 'R@100'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
```

Until 2026-12-16 SciFact declared two more, `sqlite-bm25-vs-head.ts` and `sqlite-bm25-unicode61-vs-head.ts`, each a system against its own run file at `HEAD`. A stage keyed on `HEAD` is stale in the lock that the next commit records, so a refresh needed two commits (#8777). The question is now a command, [`capricious diff`](#a-comparison-with-the-run-file-at-head), and a declared past version names a commit sha or a tag.

Run the commands from this repo's root, where SciFact lives in `apps/scifact`. Each output below is pasted from a run there, with its date. First the plan of the comparison:

```sh
npx capricious plan porter-vs-unicode61 --root apps/scifact
```

Output (2026-12-12):

```text
run:scifact/sqlite-bm25: skip (automatic): up to date
run:scifact/sqlite-bm25-unicode61: skip (automatic): up to date
judge:scifact/umbrela-deepseek: hold (manual): up to date
score:scifact-bm25: skip (automatic): up to date
compare:porter-vs-unicode61: skip (automatic): up to date
report:porter-vs-unicode61: skip (automatic): up to date
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

Then the comparison and its page:

```sh
npx capricious compare porter-vs-unicode61 --root apps/scifact
npx capricious report porter-vs-unicode61 --root apps/scifact
```

Output (2026-12-11):

```text
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: up to date
compare:porter-vs-unicode61: up to date
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: up to date
compare:porter-vs-unicode61: up to date
report:porter-vs-unicode61: up to date
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

Every stage was up to date, so no stage ran. The lines that `compare` prints when its stage runs are in [Compare the runs of a comparison](../../packages/stages/docs/recipes/compare-the-runs-of-a-comparison.md#the-program). Since 2026-12-18 (#8014 change 10) a `compare` whose stage is up to date prints the same lines, read from the verdicts file, under its stage's line (`comparedVerdicts`, `packages/stages/src/compare-stage.ts`). Output of the second `compare` on 2026-12-18:

```text
run:scifact@test/sqlite-bm25: up to date
run:scifact@test/sqlite-bm25-unicode61: up to date
score:scifact-bm25@test: up to date
compare:porter-vs-unicode61: up to date
sqlite-bm25-unicode61 against sqlite-bm25: gate closed, family of 1
  nDCG@10: worse (primary), difference -0.0306, marginal interval [-0.0506, -0.0134], p 0.0016, adjusted p 0.0016, simultaneous interval (−∞, 0]
    38 improved, 58 regressed, 204 tied of 300 queries
  RR: inconclusive, difference -0.0339, marginal interval [-0.0575, -0.0133], p 0.0024, adjusted p 1.0000, simultaneous interval (−∞, ∞)
    32 improved, 53 regressed, 215 tied of 300 queries
  R@100: inconclusive, difference -0.0346, marginal interval [-0.0590, -0.0183], p 0.0004, adjusted p 1.0000, simultaneous interval (−∞, ∞)
    2 improved, 16 regressed, 282 tied of 300 queries
  coverage Unjudged@10: sqlite-bm25-unicode61 0.0000, sqlite-bm25 0.0000
apps/scifact/output/verdicts/porter-vs-unicode61.json
```

It exits 0, as it does for any verdict: only `confirm` sets an exit code by the verdict ([ADR 0010](../adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md)). The verdicts file is 3,545 bytes. This view of it, made with jq on 2026-12-18 after `@zukhruf` 0.8.661, gives the family of the one change and each measure's result, p and adjusted p:

```sh
jq -c '.verdicts[] | {change, gate, family}, (.primary, .secondaries[] | {name: .verdict.name, result, p: .verdict.p, adjusted})' apps/scifact/output/verdicts/porter-vs-unicode61.json
```

```text
{"change":"sqlite-bm25-unicode61","gate":"closed","family":1}
{"name":"nDCG@10","result":"worse","p":0.0015998400159984002,"adjusted":0.0015998400159984002}
{"name":"RR","result":"inconclusive","p":0.0023997600239976003,"adjusted":1}
{"name":"R@100","result":"inconclusive","p":0.00039996000399960006,"adjusted":1}
```

Since 2026-12-18 (zukhruf #8365, evals [ADR 0022](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0022-a-verdicts-record-carries-its-means-its-effect-size-and-its-intervals-method.md)) the file reads on its own: `test` names its marginal interval, and each tested verdict holds each run's mean and a paired effect size. `compare` prints neither:

```sh
jq -c '.test, (.verdicts[] | .primary, .secondaries[] | {name: .verdict.name, means: .verdict.means, effectSize: .verdict.effectSize})' apps/scifact/output/verdicts/porter-vs-unicode61.json
```

```text
{"resamples":10000,"seed":42,"interval":{"method":"bca","level":0.95,"quantile":"linear"}}
{"name":"nDCG@10","means":{"baseline":0.7286987945003878,"change":0.6980890204692265},"effectSize":{"kind":"standardized","value":-0.18587040789860554}}
{"name":"RR","means":{"baseline":0.7179942643767087,"change":0.684074721796198},"effectSize":{"kind":"standardized","value":-0.17363660219746976}}
{"name":"R@100","means":{"baseline":0.9362777777777778,"change":0.9017222222222222},"effectSize":{"kind":"standardized","value":-0.19689479024933074}}
```

Since 2026-12-15 (#8188, evals [ADR 0019](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0019-a-verdict-carries-a-simultaneous-interval-compatible-with-its-graph.md)) each tested verdict in the file also holds `simultaneous`, its interval in the family, and `compare` prints it after the adjusted p, beside the marginal interval ([a run that prints it](../../packages/stages/docs/recipes/compare-the-runs-of-a-comparison.md#the-program)).

Each compared run's coverage is beside the verdicts (2026-12-12):

```sh
jq -c .coverage apps/scifact/output/verdicts/porter-vs-unicode61.json
```

```text
{"k":10,"unjudged":{"sqlite-bm25":0,"sqlite-bm25-unicode61":0}}
```

These views read the files in `apps/scifact/output/verdicts/` at the time of the run. A new judge or a new run changes the scores, and then the verdicts.

## What the output shows

- **A comparison's plan is the whole chain**, from the runs of its systems to its page. `plan <name>` takes an evaluation or a comparison. For a comparison, it plans up to `report:<comparison>` (`plan` and `namedStages`, `packages/stages/src/root.ts`).
- **`compare` and `report` run the automatic stages that make their inputs, and never the judge.** `compare` targets `compare:<comparison>` and `report` targets `report:<comparison>` (`#targets` of `Root`, `packages/stages/src/root.ts`). The judge stage is manual. The engine runs a manual stage only when it is the target, so `plan` shows it as `hold` and `compare` prints no line for it ([`@zukhruf/incremental`'s README](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/incremental/README.md)). When the score stage warns that a run's top holds pairs that no one graded, run `capricious judge <evaluation>` yourself, then `compare` again.
- **A stage that is up to date does not run.** An up-to-date `compare` writes no file and prints the verdicts that its file holds, once: a `compare` whose stage runs prints them from its stage alone (`run`, `packages/stages/src/root.ts`).
- **The family of the porter comparison has one change, and its gate is closed.** nDCG@10, the primary measure, is worse beyond chance. RR and R@100 have a raw p below 0.05, but their adjusted p is 1, so they are inconclusive: a primary measure that is worse gives no share of alpha to its own secondary measures ([Primary measure](../../GLOSSARY.md), evals [ADR 0013](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0013-many-changes-are-compared-with-one-baseline-as-one-family-whose-secondary-scores-wait-for-their-primary.md)).
- **A system against a past version with the same run file ties on every query**, so each measure is inconclusive. When every query ties on every measure, `compare` and `diff` print `<change> against <baseline>: unchanged (<n> of <n> queries tied on every measure)` in place of the verdict lines (`verdictLines` in `packages/cli/src/render.ts`).
- **Each compared run shows its coverage beside its verdicts:** its `Unjudged@<pool depth>`, the share of its top documents that no one graded (trec_eval's `unj`, the complement of Judged@10). On SciFact it is 0 for both runs (2026-12-17): DeepSeek V4.1 Flash, SciFact's judge since 2026-12-12, graded the 3,664 holes of the pool in judging `cd9ad259` (`6d15376`), then the 267 pairs that the Lucene BM25 rerank (`7be5978`) brought into the top 10s in judging `4d9a9b56` (`9296827`). It changes no verdict, and `compare` neither warns nor refuses. The scores use the filled qrels, so a hole counts as not relevant, and a run that the judge never pooled, such as a past version or a new system before `judge`, can have many holes. When the value is high, run `capricious judge <evaluation>`, then `compare` again. An evaluation with no judge has no pool, so its coverage is `Unjudged@<depth>` of the whole run, the share that its collection's qrels do not grade, and `capricious judge` refuses it with `capricious: <evaluation> declares no judge` ([ADR 0011](../adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)). trec_eval prints `unj` in its table of measures, and Anserini's TREC-COVID tables put J@10 beside nDCG@10; neither warns about coverage or holds a verdict back. `compare` prints the coverage as `coverage Unjudged@10: <change> <value>, <baseline> <value>` under each change's verdicts. For all-pairs it prints one line before the families (`verdictLines` in `render.ts`).
- **A slice of the evaluation has a difference and no test.** After the verdicts, `compare` prints the counts of each slice and each change's difference of the means on it. There is no p, no interval and no verdict, as a tested slice would join the family of tests that the design corrects. The verdicts file holds them under `slices`, and the report page has a section for each ([ADR 0022](../adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).

## The two designs

The `design` of a comparison has one of two shapes (`ManyToOne` and `AllPairs`, `packages/declarations/src/declarations.ts`). The design decides the procedure, so a comparison names no alpha and no correction (`Comparison`, `packages/declarations/src/declarations.ts`). The alpha is 0.05 for each family ([Family](../../GLOSSARY.md)).

| Design        | Fields                                                        | Family                                                                                     | `@zukhruf/evals` call                                               |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `many-to-one` | `baseline`, `changes` (one or more), `primary`, `secondaries` | every change's primary and secondary measures: one graphical procedure (Bretz et al. 2009) | one `ManyToOneVerdicts` (`compareRuns` of `@zukhruf/evals/ranking`) |
| `all-pairs`   | `systems` (two or more), `measures` (one or more)             | every pair of the systems on one measure: Holm                                             | one `AllPairsVerdicts` for each measure, in the declared order      |

- **Many-to-one** asks whether each change is better than one baseline. Each change's primary measure is tested first. Its secondary measures are tested only behind its gate: when the primary measure is not better beyond chance, they are inconclusive ([Primary measure](../../GLOSSARY.md)).
- **All-pairs** asks which systems are better than which, with no baseline, no primary measure and no gate. SciFact declares no all-pairs comparison. This file, put beside SciFact's in a copy of its srcDir, loads:

  ```ts title="comparisons/every-tokenizer.ts"
  import type { Comparison } from '@capricious/cli';

  import evaluation from '../evaluations/scifact-bm25.ts';

  export default {
    evaluation,
    design: {
      kind: 'all-pairs',
      systems: ['sqlite-bm25', 'sqlite-bm25-unicode61'],
      measures: ['nDCG@10', 'Unjudged@10'],
    },
    test: { resamples: 10_000, seed: 42 },
  } satisfies Comparison<typeof evaluation>;
  ```

  `list` of that root printed it as `every-tokenizer  evaluation scifact-bm25  all-pairs  systems sqlite-bm25, sqlite-bm25-unicode61`; since 2026-12-15 (ADR 0006) the line also names the split, `split test`, after the evaluation.

- **Only the design's systems and measures are read.** A scores file holds every measure of the evaluation, and `compareRuns` of `@zukhruf/evals/ranking` keeps only the design's. Each system must hold the same queries for each measure, because the test is paired ([recipe: Compare runs from their per-query scores](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/compare-runs-from-their-scores.md#things-to-know)).
- **The loader refuses a design that the type cannot**, such as the baseline among the changes, or one system twice. The list is in [What the loaders refuse](./declare-an-evaluation-in-folders.md#what-the-loaders-refuse).

## Each measure's direction

Each measure is compared and shown in the direction that its `Scorer` declares, `higherIsBetter` (commit `a49acfe`, #7885, evals [ADR 0015](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0015-each-scorer-declares-whether-a-higher-value-is-better.md)). The comparison file does not give a direction.

- **`compare` gives the evaluation's measures to `compareRuns`**, as `compareRuns(declared, scores, measures, coverage)` (`compare` in `packages/stages/src/compare-stage.ts`). `compareRuns` of `@zukhruf/evals/ranking` reads the direction of each design measure. `report` gives the same measures to `ReportPage`, as `page(logs, result, measures, slices)`, where `slices` are those of the verdicts file (`report` in `packages/stages/src/compare-stage.ts`).
- **A design can name any measure of the evaluation, `Unjudged@10` too.** `Unjudged` declares `higherIsBetter: false`, so a drop of `Unjudged@10` is better, and the report page counts it as a better query. Both read the direction from the `Score` they give `@zukhruf/evals` (`compareRuns` of `@zukhruf/evals/ranking`, `manyToOne` in `packages/report/src/report-page.ts`): a test that rejects is `better` when the observed difference times the direction, 1 or -1, is above 0 (`resultOf` in `@zukhruf/evals`' `scoring/paired-comparison.js`), and the page counts a moved query as better the same way (`better` in its `report/tests-moved.js`).
- **The coverage is the runner's own measure.** The score stage scores `Unjudged@<pool depth>` of a judged evaluation, and `Unjudged@<depth>` of one with no judge, itself (`coverageDepth`), whether or not the evaluation declares `Unjudged@10` (`unjudgedCoverage` in `packages/stages/src/evaluated-runs.ts`). It writes the result to a coverage file, `scores/<evaluation>/<split>/unjudged/<system>.txt`, not to the scores file, and warns when a run's mean is above 0 (`score` and `unjudgedWarnings`, `packages/stages/src/score-stage.ts`). So the coverage beside the verdicts and the warning do not depend on the measures you declare.

## The test

`test: { resamples, seed }` sets the paired comparison of each measure: the difference with its marginal 95% interval from a paired bootstrap, and p from a paired permutation test, each with `resamples` draws ([Paired comparison](../../GLOSSARY.md)). The `compare` stage passes `test` to `compareRuns` of `@zukhruf/evals/ranking` (`compare` in `packages/stages/src/compare-stage.ts`) and seeds nothing itself: each verdict draws from its own generator of `@zukhruf/random`, seeded by the SHA-256 of `[seed, baseline, change, measure]`, so declaring another measure or system moves no other verdict's p or interval; only the adjusted p, over the family the design declares, depends on the other verdicts. So the same scores, design and test give the same verdicts file, byte for byte. The file holds no time and no hash.

## A past version

A system in a design is its name, or `{ system, at }`: its run file as the root's git holds it at the revision `at`. Its label is `<system>@<at>`, in the verdicts and on the page ([Past version](../../GLOSSARY.md)).

- **The revision is a commit sha, full or abbreviated, or a tag**, with a `~` or `^` suffix too. The loader refuses a revision that moves with each commit: `HEAD` and the other `*HEAD` names, `@`, a branch, a remote branch or a reflog entry (`@{`), each in one line, `design.baseline: sqlite-bm25@HEAD is at HEAD, which moves with each commit: name a commit sha or a tag, or compare sqlite-bm25 as it runs now with HEAD by capricious diff <comparison> --at HEAD, of a comparison that names sqlite-bm25` (`movingRevisionProblems`, `packages/declarations/src/comparison.ts`). A stage keyed on a moving revision is stale in the lock that the next commit records (#8777). A name that git does not know is checked when the stages run, as below.
- **The revision resolves to the run file's git blob when the stages are built** (`resolveOperands`, `packages/stages/src/operands.ts`). A stage `score:<evaluation>@<split>:<system>@<first 12 characters of the blob>` scores that blob with today's judgments and measures (`Past.score`, `packages/stages/src/operands.ts`). So a tag that moves to a commit with the same run file keeps the comparison up to date, and one that moves to a new run file makes it stale (`packages/cli/src/past-version.test.ts`).
- **A revision from before [ADR 0006](../adr/0006-a-collection-declares-its-splits.md) does not hold the run file.** The run file moved once, from `runs/<collection>/<system>.txt` to `runs/<collection>/<split>/<system>.txt`, and a past version is read from the new path only, so such a revision is unresolved, as below. Commit the run files at their new paths, and name a revision from then on.
- **A revision that does not hold the run file blocks only that comparison.** The root declares no `compare` and no `report` stage for it ([ADR 0014](../adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)): `plan` names both after the planned steps, `<stage>: blocked (automatic): <file>: the revision <at> has no <path>` (`UnresolvedOperandError`, `packages/stages/src/errors.ts`), and `compare` or `report` of the comparison refuses with that line before it runs anything. The other stages run (`past-version.test.ts`).
- **A revision that holds the run file and not its speed record blocks only the report.** The comparison compares; `plan` names its `report` stage as `blocked`, and `report` of the comparison refuses before it runs anything, compare included, with `MissingSpeedRecordError`: `the revision <at> has no <path of the .json>: report reads the speed record of each run, which capricious run <evaluation> writes beside its run file; a past revision needs it committed with its run file` ([ADR 0003](../adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md)).

## A comparison with the run file at HEAD

`capricious diff <comparison> --at <revision>` compares each system that the comparison names as it runs now with its own run file at the revision, `HEAD` when `--at` is not given. It is the question of a change that is not committed yet, asked as `dvc metrics diff` asks it, outside the lock: no stage declares its files, so the lock records none of them, and the revision may move (`diff`, `packages/stages/src/root.ts`; `diffSystem`, `packages/stages/src/compare-stage.ts`). For SciFact, the two tokenizers against their run files at `HEAD`:

```sh
npx capricious diff porter-vs-unicode61 --at HEAD --root apps/scifact
```

- **It uses the comparison's measures, test and split.** For each system, the design is the comparison's own kind: many-to-one with `<system>@<revision>` as the baseline and `<system>` as the one change, under the same primary and secondary measures, or all-pairs of the two under the same measures (`atRevision`, `packages/stages/src/compare-stage.ts`). A past version that the comparison declares is not compared again. A comparison that names no system as it runs now is refused with `NothingToDiffError`.
- **It runs the score stage of the comparison's evaluation first**, as `compare` does, so the scores of now are up to date. A judge stage upstream is held, and `diff` never sends a paid batch.
- **It prints the verdicts as `compare` does** (`verdictLines`), `<system> against <system>@<revision>: …`, and writes the verdicts file and the page of each system under `<outDir>/diffs/<comparison>/`: `verdicts/<system>.json`, `reports/<system>.html`, and the past run's scores in `scores/` (`DiffPaths`, `packages/stages/src/paths.ts`). The folder names are a comparison's, so a root that ignores `scores/`, `verdicts/` and `reports/` in git ignores these too. Each run of `diff` writes them again.
- **A revision that lacks the run file fails with `UnresolvedOperandError`**, and one that lacks its speed record with `MissingSpeedRecordError` after the verdicts. `diff` throws them itself; since ADR 0014 the compare and report stages of such a comparison are not declared, and `compare` and `report` refuse before running anything with the plan's `blocked` line.
- `packages/cli/src/past-version.test.ts` proves it on a tiny root: `diff` against `HEAD` prints `words against words@HEAD: unchanged (3 of 3 queries tied on every measure)` for the same run file and the gate for a run file that ranks one query apart, and leaves `capricious.lock.json` byte for byte as it was.

## The verdicts file

`compare` writes one file for each comparison, `<outDir>/verdicts/<comparison>.json` (`ComparisonPaths.from`, `packages/stages/src/paths.ts`). It is JSON with two spaces. It holds `comparison`, `evaluation`, `design`, `test` (the declared `resamples` and `seed`, and `interval: { method, level, quantile }`, the marginal interval's method, confidence level and NumPy quantile method) and `coverage`: `{ k, unjudged }`, the pool depth and each design system's mean `Unjudged@k`, by label, in the design's order. A many-to-one file then holds `verdicts`: one `ChangeVerdicts` of `@zukhruf/evals` for each change, with its `gate`, its `family` and each measure's `verdict`, `adjusted` p and `result`. An all-pairs file holds `families`: one `{ measure, pairs }` for each measure. In the design, each system is its label. These keys are `new JsonVerdicts().stringify(result)` of `@zukhruf/evals/ranking`, and `report` reads them back with `parse`; their type is `ComparisonResult` ([recipe: Compare runs from their per-query scores](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/recipes/compare-runs-from-their-scores.md)). When the evaluation declares slices, the last key is capricious's own, `slices`: for each slice its `name`, its `counts` and the `differences` of each change under each measure of the design, or the `reason` why it has no score (`writeVerdicts` and `readVerdicts`, `packages/stages/src/files.ts`).

## The report page

`report` writes one HTML page for each comparison, `<outDir>/reports/<comparison>.html` (`ComparisonPaths.from`, `packages/stages/src/paths.ts`). It reads the verdicts file, including each run's coverage, and each system's scores file, run file and speed record, `runs/<collection>/<split>/<system>.json`, whose times give the page its `Build`, `Latency` and `Throughput` sections and whose model calls (`calls`) its `Cost` section, after `Latency`, beside the verdicts. A past version's run and speed record are read from their git blobs (`RecordedPast.run()` and `RecordedPast.speed()` in `packages/stages/src/operands.ts`, the speed record as a `SpeedFile` of `packages/stages/src/files.ts`). SciFact's page is `sqlite-bm25-unicode61 against sqlite-bm25`.

- **Each verdict section has a table of its runs' coverage** under the table of its verdicts: `run` and `Unjudged@10`, to 3 decimals as the page's other numbers (`covered`, `packages/report/src/report-page.ts`).
- **Many-to-one:** the verdicts of each change first, then for each change the query scores and the queries that moved most on the primary measure, and the query whose removal moves each measure most (`manyToOne`, `packages/report/src/report-page.ts`).
- **All-pairs:** one `AllPairs` section for each measure, on the page `Every pair of <runs>` (`allPairs`, `packages/report/src/report-page.ts`).
- **A section for each slice of the evaluation ends the page of both designs:** how much of the split the slice holds, and a table of each change's difference, with no test (`SliceSection`, `packages/report/src/slice-section.ts`).

The sections, their claims and the API of `ReportPage` are in [Render the report page of a comparison](../../packages/report/docs/recipes/render-a-report-page.md).

## When the stages are stale

Each stage is stale when its inputs, its definition or its code change (the compare and report stages of `Stages.from`, `packages/stages/src/stages.ts`):

| Stage                  | Inputs                                                                                                                                                           | Definition                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `compare:<comparison>` | the scores file and the coverage file of each system of the design; for each slice of the evaluation, its `counts.json` and the scores file of each system on it | `{ design, test, past, higherIsBetter, pool }`, and `slices`, their names, when the evaluation declares one |
| `report:<comparison>`  | the same scores files, the run file and the speed record of each system now, and the verdicts file                                                               | `{ past, speeds, higherIsBetter }`                                                                          |

- `higherIsBetter` maps each measure of the evaluation to its direction (`directions`, `packages/stages/src/stages.ts`). So a measure whose direction changes makes both stages stale.
- `past` maps each past version's label to its blob.
- `speeds` holds the git blob of each past version's speed record by its label; a revision with none has no `report` stage, and one that gains the record declares it. The score stage never reads a speed record, so a run's new times stale `report` and no score.
- `pool` is the evaluation's pool depth, the `k` of the coverage that `compare` reads; an evaluation with no judge has `depth` in its place, its run depth ([ADR 0011](../adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)). A new coverage file makes `compare` stale, and its new verdicts file makes `report` stale.
- The comparison file is data, and all of it is in the definition. Its code is not an input of the stages. So an edit of a system whose scores do not change does not make the verdicts stale (`Stages.from`, `packages/stages/src/stages.ts`).

## Things to know

- **One evaluation serves many comparisons.** A new question about the same scores is a new file in `comparisons/`, and it runs no system and no judge again.
- **A comparison's name and an evaluation's name are one namespace.** `plan` and `dag` find a name in either folder. The loader refuses a comparison with the name of an evaluation, and the evaluation too ([What the loaders refuse](./declare-an-evaluation-in-folders.md#what-the-loaders-refuse)).
- **A script can call the same pieces.** Load the comparison with `DeclarationLoader` ([Load declared evaluations](./load-declared-evaluations.md)), then call `compareRuns` of `@zukhruf/evals/ranking`, `timedLog` and `ReportPage` ([Compare the runs of a comparison](../../packages/stages/docs/recipes/compare-the-runs-of-a-comparison.md), [Render the report page of a comparison](../../packages/report/docs/recipes/render-a-report-page.md)).
- **`judge` and `judge-check` send paid calls**, and no other command sends one: `repro` runs a judge stage only when it would send 0 requests, in no-send mode (#8387).
