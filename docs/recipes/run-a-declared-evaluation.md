# Recipe: Run a declared evaluation

**Use case.** A root declares an evaluation in files: the collection, the systems, the judge and the measures. You want the run files and the scores, and you do not want to write a script that names each step and each path. You also do not want a step to run again when nothing that it used changed, because a run of every system takes minutes and a judge costs money. The `capricious` bin of `@capricious/cli` derives the stages of each evaluation from its files, runs the stages that are stale, and skips the others by its lock. It never runs the judge for you ([ADR 0001](../adr/0001-the-scifact-evaluation-runs-in-six-targets-and-the-judge-runs-by-hand.md), [ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).

**What you need.** A root that declares an evaluation, such as SciFact's, `apps/scifact`, this repo's example root. How to write its files is in [Declare an evaluation in folders](./declare-an-evaluation-in-folders.md). The bin is `packages/cli/bin/capricious.js`, and it runs `packages/cli/dist/cli.js`, so build it first with `npx nx run cli:build`. For `judge` and `judge-check`, an API key of the judge's provider, in an env file.

## The steps

1. Run `npx capricious list --root <root>` to see the evaluations and the comparisons that the root declares.
2. Run `npx capricious plan [<name>] --root <root>` to see which stages will run, and why.
3. Run `npx capricious score <evaluation> --root <root>`. It runs the stale run stages, then the score stage.
4. When `score` warns that a run's top holds pairs that no one graded, run `npx capricious judge <evaluation> --root <root> --env-file <file>`. This sends paid calls. It grades the holes of the evaluation's collection by its judge, for every evaluation that declares both. Then run `score` again.
5. To compare the systems, run `compare` and `report` ([Compare declared evaluations](./compare-declared-evaluations.md)).
6. Before you commit, run `npx capricious plan --check --root <root>`. It exits 1 while an automatic stage is stale or cannot run now, and names the `repro` that brings a stale one up to date ([Check the lock in CI](#check-the-lock-in-ci)).

## The program

The program is the bin's commands on SciFact. Run them from this repo's root, where SciFact lives in `apps/scifact`. Each output below is pasted from a run there, with its date. The bin was named `retrieval-eval` until 2026-12-13, so an output of that time can show that name. First the declarations of the root:

```sh
npx capricious list --root apps/scifact
```

Output (2026-12-15):

```text
scifact-bm25  collection scifact  splits test  judge umbrela-deepseek  systems sqlite-bm25, sqlite-bm25-unicode61
porter-vs-unicode61  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25, sqlite-bm25-unicode61
sqlite-bm25-unicode61-vs-head  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25-unicode61@HEAD, sqlite-bm25-unicode61
sqlite-bm25-vs-head  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25@HEAD, sqlite-bm25
```

Since 2026-12-16 (#8777) SciFact declares no `-vs-head` comparison, so its stages below lose the `score:…@<blob>`, `compare:…-vs-head` and `report:…-vs-head` lines: a declared past version names a commit sha or a tag, and `npx capricious diff porter-vs-unicode61 --at HEAD --root apps/scifact` compares each system with its run file at `HEAD`, outside the lock.

Then the graph of the evaluation's stages and their files, as Mermaid:

```sh
npx capricious dag scifact-bm25 --root apps/scifact
```

Output (2026-12-25; `dag` reads no lock and no output):

```text
flowchart TD
  s0["run:scifact@test/sqlite-bm25"]
  s1["run:scifact@test/sqlite-bm25-unicode61"]
  s2[\"judge:scifact@test/umbrela-deepseek"/]
  s3[\"judge-check:scifact@test/umbrela-deepseek"/]
  s4["agreement:scifact@test/umbrela-deepseek"]
  s5["score:scifact-bm25@test"]
  f6[/"output/runs/scifact/test/sqlite-bm25.txt"/]
  f7[/"output/runs/scifact/test/sqlite-bm25.json"/]
  f8[/"output/runs/scifact/test/sqlite-bm25-unicode61.txt"/]
  f9[/"output/runs/scifact/test/sqlite-bm25-unicode61.json"/]
  f10[/"output/judgments/scifact/test/umbrela-deepseek"/]
  f11[/"output/judge-checks/scifact/test/umbrela-deepseek"/]
  f12[/"output/agreements/scifact/test/umbrela-deepseek.json"/]
  f13[/"output/scores/scifact-bm25/test/sqlite-bm25.txt"/]
  f14[/"output/scores/scifact-bm25/test/unjudged/sqlite-bm25.txt"/]
  f15[/"output/scores/scifact-bm25/test/sqlite-bm25-unicode61.txt"/]
  f16[/"output/scores/scifact-bm25/test/unjudged/sqlite-bm25-unicode61.txt"/]
  s0 --> f6
  s0 --> f7
  s1 --> f8
  s1 --> f9
  s2 --> f10
  s3 --> f11
  s4 --> f12
  s5 --> f13
  s5 --> f14
  s5 --> f15
  s5 --> f16
  f6 --> s2
  f8 --> s2
  f11 --> s4
  f6 --> s5
  f8 --> s5
  f10 --> s5
```

No run file leads into the judge check: its pairs come from the collection's qrels, which are a declaration and no file of the root. A collection that no one graded has no judge-check stage and no agreement stage, and neither has a split that a decision holds out, as its confirmation reads neither ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)).

Then the plan of every stage of the root. `--env-file` gives the judge's provider its key, for the count calls of a judge estimate when every route of the judge has a counter:

```sh
npx capricious plan --root apps/scifact --env-file .env
```

Output (2026-12-12; it reads the lock, so it changes when a declared file or an output changes):

```text
run:scifact/sqlite-bm25: skip (automatic): up to date
run:scifact/sqlite-bm25-unicode61: skip (automatic): up to date
judge:scifact/umbrela-deepseek: hold (manual): up to date
judge-check:scifact/umbrela-deepseek: hold (manual): up to date
score:scifact-bm25: skip (automatic): up to date
compare:porter-vs-unicode61: skip (automatic): up to date
report:porter-vs-unicode61: skip (automatic): up to date
score:scifact-bm25:sqlite-bm25-unicode61@a14e51a9e2af: skip (automatic): up to date
compare:sqlite-bm25-unicode61-vs-head: skip (automatic): up to date
report:sqlite-bm25-unicode61-vs-head: skip (automatic): up to date
score:scifact-bm25:sqlite-bm25@c02ccb408e15: skip (automatic): up to date
compare:sqlite-bm25-vs-head: skip (automatic): up to date
report:sqlite-bm25-vs-head: skip (automatic): up to date
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

Since 2026-12-15 a collection that people graded has one more stage after the judge check on each split that no decision holds out, `agreement:<collection>@<split>/<judge>`, an automatic stage that reads the check's `*.json` and writes `agreements/<collection>/<split>/<judge>.json`.

Then the scores:

```sh
npx capricious score scifact-bm25 --root apps/scifact
```

Output (2026-12-11):

```text
run:scifact/sqlite-bm25: up to date
run:scifact/sqlite-bm25-unicode61: up to date
score:scifact-bm25: up to date
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

Every stage was up to date, so no stage ran, and `score` printed no table. The means are in the `all` line of each scores file (2026-12-15, the scores that the score stage writes since each measure names itself, [ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md); the values are those of 2026-12-12, under `MRR` and `unjudged@10` then):

```sh
awk '$2 == "all"' apps/scifact/output/scores/scifact-bm25/test/sqlite-bm25.txt apps/scifact/output/scores/scifact-bm25/test/sqlite-bm25-unicode61.txt
```

```text
runid	all	sqlite-bm25
nDCG@10	all	0.7383326747972984
RR	all	0.7341823410441979
R@100	all	0.9336666666666668
Unjudged@10	all	0
runid	all	sqlite-bm25-unicode61
nDCG@10	all	0.707980194952074
RR	all	0.7006236739594065
R@100	all	0.8985555555555556
Unjudged@10	all	0
```

## What the output shows

- **`list` loads and checks every file, and runs no stage.** It prints one line for each evaluation, with its collection, its splits, its judge, or `no judge` for an evaluation that declares none (`null` in `--json`), and its systems, then one for each comparison, each decision and each check; the line of a check names its judge, its parts and their pass marks. A comparison's past version is `<system>@<revision>` (`surveyText` in `packages/cli/src/render.ts`). What `list` refuses is in [What the loaders refuse](./declare-an-evaluation-in-folders.md#what-the-loaders-refuse).
- **An evaluation has six stages.** One run stage for each system, the two manual stages of its split and judge, `judge:scifact@test/umbrela-deepseek` and `judge-check:scifact@test/umbrela-deepseek`, the automatic `agreement:scifact@test/umbrela-deepseek` of the check, and one score stage (the plan above, of before the agreement stage, shows five). The comparisons add their own stages ([When the stages are stale](./compare-declared-evaluations.md#when-the-stages-are-stale)).
- **The order comes from the files.** `score:scifact-bm25@test` reads both run files and the judgments folder, so it comes after the run stages. The judge stage reads the run files too. The judge-check stage reads no run, so no system has to run first. Only the agreement stage reads the judge check's folder; it reads the run files too, but only when 5 or more systems pool the collection for the judge.
- **A manual stage is an inverted trapezoid** (`s2`, `s3`). An automatic stage is a rectangle, and a file or a folder is a parallelogram ([`@zukhruf/incremental`'s README](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/incremental/README.md), "Plan before you run").
- **`dag <name>` draws the name's stages only**, because a graph reads no lock (`graph` of `Root` in `root.ts`). It also draws the other evaluations of the same collection and judge, with their run and score stages, because the judge stage pools their runs too (`declaredBy` in `root.ts`). `dag` with no name draws every stage of the root.
- **`plan` with no name plans every stage of the root**, the comparisons' too. Each stage is `skip` because the lock matches what it used.
- **The two judge stages are `hold`.** No command except `judge` and `judge-check` sends a request for them; `repro` runs one only when it would send none, in no-send mode (#8387). On 2026-12-25 the judge stage is up to date, so `plan` estimates nothing for it: its lock holds both judgings, `cd9ad259` of 2026-12-16, which graded the 3,664 holes of the pool, and `4d9a9b56`, which graded the 267 pairs that the Lucene BM25 rerank (`7be5978`) brought into the top 10s. The judge check stage is stale since `12aaa5c` (#8932), when it began to take every pair that the qrels grade: SciFact's qrels grade 339 pairs, and its checks `f95026c0` of 2026-12-16 (277 pairs) and `5b998dbe` of 2026-12-17 (1 pair) hold 278 of them with the request the judge sends now. So its line ends with `61 pairs in up to 2 attempts, cost unknown: a route of the judge has no counter`, and it stays stale until someone runs `judge-check`, a paid call.
- **A stale judge stage of SciFact would show no cost.** SciFact's judge, `umbrela-deepseek.ts`, declares no counter on its routes, since OpenRouter has no count endpoint. So `plan` would give such a stage's pairs as `<n> pairs in up to <k> attempts, cost unknown: a route of the judge has no counter` (`estimateLine`, `packages/cli/src/render.ts`), and SciFact declares no budget, which needs a counter.
- **`score` ran nothing.** Its stage and the run stages are up to date, so it prints no table and writes no file. `Unjudged@10` is 0 for both runs, because judgings `cd9ad259` and `4d9a9b56` graded every pair of both top 10s, so a `score` that runs warns for neither ([What the commands print](#what-the-commands-print)).

## The commands

The usage is `usage` in `packages/cli/src/usage.ts`, and `capricious --help` prints it, with the [exit codes](#exit-codes).

| Command                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`                     | Loads every evaluation, comparison, decision and check of the root, and prints one line for each. It runs no stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `plan [<name>]`            | Prints each stage that the name needs, in run order, and why it will run, a stale judge stage with its pairs and their estimated cost, then a `blocked` line for each stage that cannot run now, and why, then a `confirmed` line for each confirmed held-out split of a decision (with `--json`, a `confirmed` step with the record's `place`). It runs no stage. With no name, it prints every stage of the root, then an `undeclared` line for each paid batch or reply that no declared stage reads ([Paid replies of a stage that is gone](#paid-replies-of-a-stage-that-is-gone)). With `--check`, it exits 1 when an automatic stage is stale or cannot run now ([Check the lock in CI](#check-the-lock-in-ci)).                                                                                                                                                                                                                                                                                                                                                |
| `dag [<name>]`             | Prints the graph of the name's stages and files, as Mermaid. With no name, it draws every stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `run <evaluation>`         | Runs the stale run stages of the evaluation, one for each system on each split of its collection that no decision holds out. With `--limit <n>` it runs no stage: a smoke run of the first `n` queries of each such split, its means printed and no file or lock entry written ([A smoke run](#a-smoke-run)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `judge <evaluation>`       | Runs the stale run stages, then the judge stage of each split of the evaluation's collection and its judge: it grades the new holes of the split's pool in one paid batch. A held-out split's pool is the runs of its decision's baseline and change, until it is confirmed; while a decision record that does not read blocks its confirm stage, the split has no judge stage. An evaluation with no judge is refused: `<evaluation> declares no judge`, exit 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `judge-check <evaluation>` | Runs the judge check of each split of the evaluation's collection that no decision holds out and its judge, with no run stage before it: it grades, in one paid batch for each split, every pair that the collection's qrels grade for the split, a 0 too, but those that a check holds with the request the judge sends now. Then it runs the agreement stage of each of these splits, after the stale run stages when 5 or more systems pool the collection for the judge. It is a report: the exit code is 0 whatever the agreement is. An evaluation with no judge is refused, as by `judge`, and so is one whose collection has `NoGrades`, exit 1.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `judge-check <check>`      | Runs the judge check of each part of the check, as above, then the check's verdict stage. It prints each part with its wrong answers and its marks, then `<check>: pass`, exit 0, or `<check>: fail`, exit 3. A pair with no grade of the judge leaves no verdict, exit 1. A mark whose `of` is not the number that the data holds is refused before anything is sent, exit 1 ([Check a judge against a pass mark](./check-a-judge-against-a-pass-mark.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `score <evaluation>`       | Runs the stale run stages, then the score stage of each split that no decision holds out. It never runs the judge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `compare <comparison>`     | Runs the stages up to the verdicts file ([Compare declared evaluations](./compare-declared-evaluations.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `report <comparison>`      | Runs the stages up to the report page ([Compare declared evaluations](./compare-declared-evaluations.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `diff <comparison>`        | Compares each system that the comparison names as it runs now with its run file at `--at <revision>`, `HEAD` by default, under the comparison's measures, test and split, and prints the verdicts as `compare` does. It runs the score stage of the comparison's evaluation first, never a judge, and writes its verdicts and page under `<outDir>/diffs/<comparison>/`, files of no stage, so the lock records none of them (#8777, [A comparison with the run file at HEAD](./compare-declared-evaluations.md#a-comparison-with-the-run-file-at-head)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `confirm <decision>`       | Prints `confirm:<decision>@<split>: confirmed at <commit> (<path>)` for each held-out split that a record of its declaration confirmed, and runs nothing on it. While a decision record that does not read blocks one of its splits, it refuses with the `blocked` line, exit 1, before it runs anything on any of them. On each other held-out split, runs the stale run stages of the decision's baseline and change, then its confirm stage. With no batch recorded for the split's judge, the stage first writes the replies in the judge's journal to judgments files. Then it scores the two runs and writes the split's record. With a batch recorded, it exits 1 and writes no record while a pair of the judge's pool has no grade, or a run of that pool is not on disk. Then prints each split's decision. It exits 0 when every split ships and 3 when one does not. It never runs the judge. It needs git, as the record holds the commit; outside git, the other commands read the records on disk only ([Confirm a decision](./confirm-a-decision.md)). |
| `repro [<stage>]`          | Runs the stale stages upstream of one stage, by the name that `plan` prints, then the stage, then each stale judge and judge-check stage upstream that would send no request. It refuses a judge stage that would send one ([Bring one stage up to date](#bring-one-stage-up-to-date)). The confirm stage of a confirmed held-out split prints its `confirmed` line. With no stage, it runs every stale automatic stage of the root, then each stale judge and judge-check stage that would send no request, and holds every other manual stage ([Bring every stage up to date](#bring-every-stage-up-to-date)).                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `prune`                    | Deletes the outputs of the stages that no declaration derives any more: only those that are free to make again, or that nothing reads any more, and that have the bytes that the lock records. With `--dry-run` it prints the lines and deletes nothing ([Delete the outputs of a stage that is gone](#delete-the-outputs-of-a-stage-that-is-gone)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `qrels <evaluation>`       | Prints the filled qrels that `score` uses on one split that no decision holds out, as ranx's qrels JSON. It is no stage ([Export an evaluation's filled qrels](./export-filled-qrels.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

The options:

| Option              | Commands                                                                                | What it does                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--root <folder>`   | all                                                                                     | The folder of `capricious.config.ts` and the lock. The srcDir and the outDir are relative to it. Default `.`                                                                                                                                                                                                                                                                      |
| `--concurrency <n>` | `run`, `judge`, `judge-check`, `score`, `compare`, `report`, `diff`, `confirm`, `repro` | How many queries one system answers at once on each worker, when a run stage runs. A whole number of 1 or more. Default `1`                                                                                                                                                                                                                                                       |
| `--workers <n>`     | `run`, `judge`, `judge-check`, `score`, `compare`, `report`, `diff`, `confirm`, `repro` | How many worker threads answer one system's queries, when a run stage runs. Each worker loads the collection and calls the system's factory again, so it pays the build again; the run file is the same at any count ([ADR 0004](../adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)). A whole number of 1 or more. Default `1`, the main thread |
| `--limit <n>`       | `run`                                                                                   | A smoke run: each system on the first `n` queries of each split, its means printed and no file written (see [A smoke run](#a-smoke-run)). A whole number of 1 or more                                                                                                                                                                                                             |
| `--env-file <file>` | every command                                                                           | Loads the file's variables, such as the provider's key, with `process.loadEnvFile`, before the bin loads the declared files                                                                                                                                                                                                                                                       |
| `--at <revision>`   | `diff`                                                                                  | The git revision whose run files `diff` compares with, such as `HEAD`, a branch or a sha (default: `HEAD`).                                                                                                                                                                                                                                                                       |
| `--split <split>`   | `qrels`                                                                                 | The split of the evaluation's collection. Needed when the collection has more than one; with one, its only split. Any other is an `UnknownSplitError` that names the splits                                                                                                                                                                                                       |
| `--json`            | `list`, `plan`                                                                          | Prints JSON in place of the lines                                                                                                                                                                                                                                                                                                                                                 |
| `--check`           | `plan`                                                                                  | Exits 1 when an automatic stage is stale or cannot run now, with one line that names the stale stages and the `repro` that brings them up to date, then each stage that cannot run now and why. A stale manual stage is named in a last line on stdout, and never fails the check. It reads no collection data: the judge estimate is plain `plan`'s                              |
| `--dry-run`         | `prune`                                                                                 | Prints what `prune` would delete and what stays, and writes nothing                                                                                                                                                                                                                                                                                                               |
| `-h`, `--help`      | all                                                                                     | Prints the usage                                                                                                                                                                                                                                                                                                                                                                  |

- **Each command takes only its own options.** Each command parses its arguments with a strict `parseArgs` of its own options, so an option of another command is a usage error. The `commands` of `packages/cli/src/cli.ts` declare each command's options, its name rule and its body, as a `surveyed`, `opened` or `staged` command of `packages/cli/src/command.ts`, by what it opens before its body ([ADR 0015](../adr/0015-the-bin-declares-each-command-by-what-it-opens-on-node-util-parseargs.md)).
- **`plan` and `dag` take the name of any declaration**: an evaluation, a comparison, a decision or a check. `plan <evaluation>` plans up to the score stage of each split, `score:<evaluation>@<split>`, `plan <comparison>` up to `report:<comparison>`, `plan <decision>` up to `confirm:<decision>@<split>` of each held-out split, and `plan <check>` up to `check:<check>` (`namedStages` in `root.ts`).
- **A name is checked before any stage.** An unknown evaluation is an `UnknownEvaluationError`, an unknown comparison an `UnknownComparisonError`, and for `plan`, `dag` and `judge-check`, which look a name up in more than one folder, an unknown name is an `UnknownNameError` (`evaluationNamed`, `#targets`, `#decisionNamed` and `#named` of `Root` in `root.ts`). Each one lists the names that the root has. For `repro`, a name that no stage has is an `UnknownStageError`, which names the stage and `capricious plan`, which prints every stage.
- **`judge` takes an evaluation, as `run` does, and `judge-check` takes an evaluation or a check.** `run <evaluation>` targets the run stages of the evaluation's collection, and `judge <evaluation>` targets the judge stage of each split of its collection and its judge, which pools every evaluation that declares both (`#targets` of `Root` in `root.ts`). Any of those evaluations names the same stage. `judge-check <check>` targets the judge-check stage of each part of the check, then `check:<check>`. A check is no evaluation: `run`, `score` and `judge` refuse its name with the evaluations that the root has.

## The stages and the lock

`Stages.from` of `packages/stages/src/stages.ts` declares the stages of every evaluation, comparison, decision and check of the root. `@zukhruf/incremental` orders them by their files, decides which ones are stale, and runs them. Below are the stages of an evaluation, a decision and a check. The evaluations that declare one collection and one judge share its judge stage and its agreement stage (`CollectionJudge`, `packages/stages/src/collection-judge.ts`). They share its judge-check stage too, also with each check that names the judge and the split (`CheckedJudge`, in the same file):

| Stage                                                                                                                            | Trigger   | Reads                                                                                                                                              | Writes                                                                                                  | Definition                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run:<collection>@<split>/<system>`                                                                                              | automatic | nothing: the collection and the system are declarations                                                                                            | `runs/<collection>/<split>/<system>.txt` and its speed record `runs/<collection>/<split>/<system>.json` | the depth, `ignoreIdenticalIds` and the collection's key: its snapshot and its layout                                                                      |
| `judge:<collection>@<split>/<judge>`                                                                                             | manual    | the run files of every evaluation of the collection and judge, each system once                                                                    | the folder `judgments/<collection>/<split>/<judge>`                                                     | the deepest pool depth of those evaluations, the model, its sampling, its options, `maxOutputTokens`, the prompt, the key                                  |
| `judge-check:<collection>@<split>/<judge>`, of a collection that people graded, on a split that no decision holds out            | manual    | nothing: its pairs are those that the collection's qrels grade for the split, and the collection is a declaration                                  | the folder `judge-checks/<collection>/<split>/<judge>`                                                  | the same as `judge`, less the pool depth                                                                                                                   |
| `agreement:<collection>@<split>/<judge>`, of an evaluation whose collection people graded, on a split that no decision holds out | automatic | `judge-checks/<collection>/<split>/<judge>/*.json`, less `*.batch.json`; with 5 systems or more, their run files too                               | `agreements/<collection>/<split>/<judge>.json`                                                          | the model, its sampling, its options, `maxOutputTokens`, the prompt, the key, the grade scale, the systems, and with 5 systems or more the measures' names |
| `check:<check>`                                                                                                                  | automatic | `judge-checks/<collection>/<split>/<judge>/*.json` of each part, less `*.batch.json`                                                               | `checks/<check>.json`                                                                                   | each part's collection, split, grade scale and pass mark, the model, its sampling, its options, `maxOutputTokens`, the prompt, the key of each part        |
| `score:<evaluation>@<split>`                                                                                                     | automatic | the evaluation's run files and `judgments/<collection>/<split>/<judge>/*.json`, less `*.batch.json`                                                | `scores/<evaluation>/<split>/<system>.txt` and `scores/<evaluation>/<split>/unjudged/<system>.txt`      | the measures, the pool depth, the grade scale, `ignoreIdenticalIds`, the key                                                                               |
| `confirm:<decision>@<split>`, until a record of its declaration confirms the split                                               | manual    | the run files of the decision's baseline and change on the held-out split and `judgments/<collection>/<split>/<judge>/*.json`, less `*.batch.json` | `decisions/<decision>/<split>.<key>.json`                                                               | the score stage's, the hash of the declaration, the decision's evaluation, selection, baseline, change, rule and test, and each measure's direction        |

Each path is under the outDir ([Where the outputs go](./declare-an-evaluation-in-folders.md#where-the-outputs-go)).

- **A stage is stale when what it used changed** since its last run: its definition, an input file, an output file, its code, or a package that its code reaches. Node's version, the platform and the architecture are not part of it, so a lock committed on one machine stays valid on another (`@zukhruf/incremental` 0.8.478, zukhruf #8008). A stage upstream that will run makes it stale too. The engine reports every reason, as `plan` prints them ([`@zukhruf/incremental`'s README](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/incremental/README.md), "Know why a stage is stale").
- **The code of a stage is its modules.** A run stage's code is `packages/stages/src/stages.ts` with each module it imports, the stage bodies among them (`run-stage.ts`, `judge-stage.ts`, `score-stage.ts` and the others), `OnWorkers.modules` of `@capricious/run` (`packages/run/src/serve.ts`, what each worker runs), the system's file and the collection's file, so an edit of `serve.ts` makes every run stage stale. The worker's entry `packages/run/src/worker.ts`, the bin's system module `packages/stages/src/declared-system.ts`, which the run stage names by its URL alone (`system-module.ts`), and the loaders that find the declared files are no stage's code: their `import()` of a module by an expression is code that `@zukhruf/incremental` cannot follow, which would make the stage stale at every call (#8241). So an edit of one system makes only its run stage and the score stage stale. The score stage's code is `stages.ts` and the evaluation's file, which imports every system (`Stages.from`, `packages/stages/src/stages.ts`). The code of a judge stage and of a judge-check stage is `stages.ts`, the judge's file and the collection's file (`judgeCode`, `packages/stages/src/stages.ts`). The agreement stage's code is the same, with the files of the evaluations that pool the collection and the judge when they pool 5 systems or more, since their measures rank the systems; `stages.ts` imports `@capricious/assessor`, whose `JudgeCheck` computes the agreement, so its edits stale the agreement too. A check stage's code is `stages.ts`, the judge's file and the collection's file of each part; the check's own file is not in it, as what it declares is in the definition (`checkStage`, `packages/stages/src/stages.ts`).
- **The definition holds the collection's key**: `{ snapshot, layout }`, the snapshot of its file system and its layout's `toJSON()`. A stage loads the collection through its declaration, not as a file. So a new snapshot, or another layout of the same bytes such as another split, makes the stages stale, though no file of the root changed (`snapshotKey` in `Stages.from`, `packages/stages/src/stages.ts`).
- **The key parses nothing.** `CollectionLoader.snapshot()` asks the file system for its snapshot and parses no file (`packages/declarations/src/collection-loader.ts`): the commit of a Hub repo, the hash of a folder's bytes. So `dag` parses no collection, and `plan` parses one only for a judge estimate.
- **A command parses each collection at most once.** Its stages share one `loadEachCollectionOnce()` (`loadEachCollectionOnce` in `load-collection.ts`, `plan` and `buildPipeline` in `root.ts`): a run of both SciFact systems, then their score, parses the corpus once, where it parsed it four times before (once for the key, once per run, once for the score), and `plan` parses it once for both judge estimates. The next command parses again.
- **A scale change stales `score`, not the paid judge.** The judge's definition has no grade scale: a hole is a pair with no grade, whatever a grade's value (`judgeRequest`, `packages/stages/src/stages.ts`). It has no budget either, because a budget changes no grade. Nor has the judge-check stage's definition a pass mark: a new mark stales `check:<check>` alone, which decides again on the grades that are paid already.
- **The judge's earlier judgments files are its output, not its input.** An edit or a deletion of one makes the judge stage stale through its output (`judgeStage`, `packages/stages/src/stages.ts`).
- **Two evaluations of one collection share a run stage** when they declare one system at one depth. Any other two would write one run file, so `Stages.from` refuses them with a `DeclarationError` that names both evaluations (`Stages.from`, `packages/stages/src/stages.ts`, commit `25774f3`).
- **An evaluation with no judge has no judge, judge-check or agreement stage** ([An evaluation with no judge](./declare-an-evaluation-in-folders.md#an-evaluation-with-no-judge)). Its score and confirm stages read its run files and no judgments: they score the collection's qrels as they are, and a hole counts as not relevant. Its coverage is `Unjudged@<depth>`, of the whole run, and their definition holds the depth where a judged evaluation's holds the pool depth.
- **Two evaluations of one collection and one judge share the judge stages.** Their judge stage pools the runs of both, each system once, at the deeper of their two pool depths (`pooledSystems` and `poolDepth` of `CollectionJudge`, `packages/stages/src/collection-judge.ts`). A grade belongs to a (query, document) pair, so a pair that both pools hold is graded once, and a pool of depth k keeps every measure at a cutoff of k or less exact (TREC DL 2019). Their judge-check stage pools no run: its pairs are those of the collection's qrels. A check of the judge on one of those splits shares that judge-check stage, so no graded pair is paid for twice. Each evaluation's score stage reads the same judgments folder. Two evaluations with two judges of one collection have two judgings, and two folders.
- **The lock is `<root>/capricious.lock.json`** (`lock` in `root.ts`). Commit it: it records each stage's removal policy, the hash of its definition, modules, packages, inputs and outputs, and its former outputs, the files that an earlier run of the stage wrote and its last run does not list. The lock is format 3 since `@zukhruf/incremental` 0.8.759, and the engine reads no other format: a lock of format 2 fails `plan` and every run with a `LockFileError`. Convert it by hand as [the package's README](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/incremental/README.md) says ("Convert a lock of format 2"), with the policies below. Do not delete it: then every stage is stale, the paid ones too. Its file lock, `capricious.lock.json.lock`, stays out of git. While one command runs stages, a second one fails with `PipelineBusyError`.
- **Every command that plans or runs builds one pipeline of every stage of the root**, because `prune` needs the whole list: it takes a stage that the pipeline does not declare as one that the root removed (`buildPipeline` in `root.ts`). A run drops the lock entry of no such stage, and its files stay on the disk until a `prune`. So these commands fail when any declared file of the root does not load.
- **Each stage declares its `removalPolicy`**, which says what a prune of `@zukhruf/incremental` does with its outputs once no stage declares them (its ADR 0013). It is `'retain'` for `run`, `judge`, `judge-check` and `confirm`, and `'delete'` for `agreement`, `check`, `score`, `compare` and `report`, which cost nothing to make again; those of a held-out split cannot be made again, so `prune` keeps its scores and its agreement until a record of the declared decision confirms it as it is. A system can call a paid model, a judge does, and a confirm record spends its held-out split ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). A change of the policy makes no stage stale. `prune` acts on it ([Delete the outputs of a stage that is gone](#delete-the-outputs-of-a-stage-that-is-gone)). The policies are in `Stages.from`, `packages/stages/src/stages.ts`.
- **The lock fingerprints the modules that run.** The bin with no condition runs `dist`, and the lock records `dist`. A run with `--conditions=@capricious/source` runs `src`, and the lock records `src`: `@zukhruf/incremental` resolves each module with the export conditions of the running process, which it reads from Node's own resolve hook (its README, "Own code by content"). So a lock written by one of them is stale for the other. Write the committed lock with the bin.

## What the commands print

A command that runs stages prints one line for each event of the engine, on stdout (`eventLine` in `render.ts`):

| Line                                                                                                      | When                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<stage>: running`                                                                                        | The stage starts.                                                                                                                                                                                     |
| `<stage>: done`                                                                                           | The stage wrote each output, and the lock has its entry.                                                                                                                                              |
| `<stage>: up to date`                                                                                     | The stage is not stale, so it does not run.                                                                                                                                                           |
| `<stage>: up to date, its inputs did not change`                                                          | A stage upstream ran and wrote the same bytes, so this stage does not run.                                                                                                                            |
| `<stage>: a batch is recorded for it at <file>; it is read at the next change that makes the stage stale` | A judge or judge-check stage is up to date while a batch is recorded for it: the line after one of the two `up to date` lines ([The judge's estimate in the plan](#the-judges-estimate-in-the-plan)). |

`plan` prints one line for each stage, in run order: `<stage>: run (<trigger>): <reasons>`, `<stage>: skip (<trigger>): up to date` or `<stage>: hold (manual): <status>`. The status of a judge or judge-check stage that is up to date while a batch is recorded for it is `up to date; a batch is recorded for it at <file>; it is read at the next change that makes the stage stale`. Then it prints `<stage>: blocked (<trigger>): <reason>` for each stage that cannot run now and that the root therefore does not declare: a comparison stage of a revision that lacks a file ([A past version](./compare-declared-evaluations.md#a-past-version)), a confirm stage while the change is not set, a confirm stage while a decision record that does not read spent its split or can have spent it, the record of this decision or of another, or an open confirm stage in a shallow clone, while a folder of the repository that can hold a record cannot be read, while something that is no folder is where its record goes, or while its split does not load (a `TestCollectionError`; any other error stops the command) to compare its queries with a record of other data ([Confirm a decision](./confirm-a-decision.md#things-to-know), [ADR 0014](../adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)). A command that targets a blocked stage refuses with its line before it runs anything, and `repro` with no stage runs every other stage, prints the blocked lines last and exits 1 when one is automatic. With no name, `plan` then prints `<stage>: undeclared: …` for each judge or judge-check stage that the root does not declare and that left a recorded batch or paid replies ([Paid replies of a stage that is gone](#paid-replies-of-a-stage-that-is-gone)). `--json` prints the same steps as data (`planText` in `render.ts`). With `--check`, a last line names each stale manual stage, `manual stages not checked: <stages>`, and `--json` adds a `check` field ([Check the lock in CI](#check-the-lock-in-ci)).

Between `running` and `done` the bin prints the lines of a stage: the stage emits its events as data (`StagesEvent` of `@capricious/stages`), and `render.ts` of `@capricious/cli` turns each into its line. Below, "a stage prints" means those lines:

- **A run stage** prints `<system>: indexed in <n> ms`, the time its factory took, which is the system's index time (#7989) (with `--workers` above 1, `<system>: indexed in <n> ms, the slowest of <workers> workers`, once every worker is ready), then `<run file>: <n> queries` and `<speed record>: <n> query times`. A run that resumes prints `<system>: resumed with <n> of <m> queries answered` first ([A run that stops](#a-run-that-stops)). The speed record is JSON beside the run file, all in ms ([ADR 0003](../adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md)): `kind`, `whole` for a run of one process; `build`, the factory's time as a `Call` of `@zukhruf/evals`; `workers`; `concurrency`; `wallMs`, all the queries; `latencyMs`, the time of each query's retrieve by query id; `retries`, how many times each query was asked again after a transient failure ([ADR 0008](../adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)), by query id; `build.calls` and `calls`, the model calls of the factory and of each query's retrieve by query id. A resumed run's record is `kind` `resumed`, with `segments` in place of `build`, `workers`, `concurrency` and `wallMs`: one for each process that answered a query, each with those four fields and `queries`, how many it answered. The score stage never reads it; the report stage does. A record changes with every run, so a committed run stage is byte-identical in its run file only.

  The host writes nothing to record its model calls: each thread that builds a system and answers its queries registers the AI SDK's telemetry (`registerTelemetry`, `packages/run/src/model-calls.ts`), which records each language, embedding, reranking, decision and extraction model call that an AI SDK function makes under the query whose retrieve made it, or under the build. A language call keeps the AI SDK's `responseTimeMs`; the other kinds report no time, so their ms run from the call's start event to its end event. Each call is priced at the standard price of `ModelPrices` of `@zukhruf/batch`; a model that genai-prices has no price for keeps no `cost`, and a reranking, which reports no usage, keeps none either. It cannot see a model call made outside the AI SDK's functions (a provider's own client, a raw `fetch`), nor one whose function is given its own telemetry `integrations` or `isEnabled: false`. A call that fails is not recorded.

- **The score stage** prints a table of each system's mean of each measure, to 4 decimals, then `<scores file>: <n> measures` for each system (`score`, `packages/stages/src/score-stage.ts`). Then it scores each run's coverage itself, `Unjudged@<pool depth>`, writes it to the run's coverage file, `scores/<evaluation>/<split>/unjudged/<system>.txt`, not to its scores file, prints `<coverage file>: Unjudged@<pool depth>` for each system, and prints one line on stderr for each run above 0 (`score` and `unjudgedWarnings`, `packages/stages/src/score-stage.ts`, commits `a49acfe` and #7865). `compare` shows the coverage beside the verdicts ([Compare declared evaluations](./compare-declared-evaluations.md#what-the-output-shows)):

  ```text
  <system>: Unjudged@<pool depth> <mean> > 0: the top holds pairs no one graded; run capricious judge <evaluation>
  ```

  Of an evaluation with no judge, the coverage is of the run's whole depth, and the line names no command:

  ```text
  <system>: Unjudged@<depth> <mean> > 0: the top holds pairs no one graded; they count as not relevant, as <evaluation> declares no judge
  ```

  It is a warning, written with `console.warn`: the exit code stays 0, because the judge can fail a pair for good (ADR 0001). The warning does not depend on the measures you declare. SciFact's score warns for neither of its runs: `Unjudged@10` is 0 for both, because DeepSeek's judging `cd9ad259` (2026-12-16) graded the 3,664 holes of the pool, and judging `4d9a9b56` (2026-12-17, `9296827`) graded the 267 pairs that the Lucene BM25 rerank (`7be5978`) brought into the top 10s. Before DeepSeek's judgings, the score warned for both, under the coverage's name before 2026-12-15, `sqlite-bm25: unjudged@10 0.0047 > 0: …` and `sqlite-bm25-unicode61: unjudged@10 0.0047 > 0: …`, because 14 pairs of each run's top 10 were holes: pairs that Haiku refused to grade, again in judging `8ba84b30` (2026-12-11).

- **A judge stage** prints the pool, `<pairs> pairs: <judged> judged, <to grade> to grade`; the judge check prints `<graded> graded pairs: <checked> checked with the same request, <to check> to check`. When an earlier judge stopped with replies in its journal, `<judge>: resumed with <n> of <m> requests answered` comes first ([A judge that stops](#a-judge-that-stops)). With no pair to grade, it prints `0 pairs to grade`, and sends and grades nothing. Else it sends the pairs on the judge's `sending`, one batch on a `WaitForEnd` and up to one batch for each route on a `Failover`, and prints a line when a batch starts, stalls or ends (`batch <id> on route <n> (<model>) ended <status>`, then the provider's counts when a request failed, then the batch's own error when it gives one, such as `ended completed (0 of 6 completed, 6 failed)`, `ended expired` or `ended failed: HTTP 401: /jobs/1`), a line when a route refuses to start its batch and the send goes on, `batch on route <n> (<model>, <provider>) refused: <message>; its pairs go to route <n+1>` (or `no route is left` on the last route, while a batch of the send still runs), a line when a start ends with no proof that nothing started, `batch on route <n> (<model>, <provider>): the outcome of its start is unknown: <message>; the send stops, and no other route starts` (with `HTTP <status>: ` before the message when the status is below 400, such as a proxy's 302, because the message does not name it), and a line of its counts every 20th poll, every 10 minutes (`batchLines` in `render.ts`). When the only route or the last one refuses and no batch of the send runs, that refusal has no line: the stage fails, and stderr has the error. Only when the start cannot be removed from the batch's record does the refusal have a line and the stage fail too. After the send, it writes one judgments file for each route that answered, and prints, for each, its path, `judging: <id>`, the count of each of the judge's grades and of the failed pairs, a line for each distinct reason of the failed pairs, `<n> failed: <reason>`, the most frequent first and at most 5, then `and <n> more reasons` when there are more, the share graded at each grade above the least or more, and the calls with their tokens and cost (`judge` and `grade`, `packages/stages/src/judge-stage.ts`).
- **A check stage** prints for each part its marks with the judge's wrong answers, or `no pass mark`, then the pairs and the judge's rates as the agreement prints them. Its last lines are `<check>: pass` or `<check>: fail` and the file's path. While a pair has no grade it prints `<check>: no verdict: <n> of <m> pairs hold a grade` in place of the parts (`checkLines` in `render.ts`).
- **Each stage that fills the qrels** prints one stderr line for each judgments file that holds judged pairs outside the collection (`filling`, `packages/stages/src/score-stage.ts`), and one for each judgments file that holds pairs whose query text, passage text, or judge model, sampling, settings or prompt changed since they were graded, or whose grade the judge cannot give now, which are holes again (`filling`, `packages/stages/src/score-stage.ts`).

## What runs by itself, and what waits for you

- **`run`, `score`, `compare` and `report` run the automatic stages that make their inputs**, and skip each stage that is up to date. A target's stages downstream do not run: `score` runs no comparison.
- **The judge stages are manual.** The engine runs a manual stage only when it is the target. So only `judge` runs `judge:<collection>@<split>/<judge>`, and only `judge-check` runs `judge-check:<collection>@<split>/<judge>`. In a plan for any other target, they are `hold`. `score` reads the judgments folder as it is. One exception sends nothing: `repro` runs a stale judge or judge-check stage that would send no request ([Bring one stage up to date](#bring-one-stage-up-to-date)).
- **A judge stage costs money, and a person starts it.** It sends one batch to the provider, and a batch can take up to 24 hours (ADR 0001); a judge whose `sending` is a `Failover`, such as SciFact's `umbrela-deepseek`, sends the pairs with no answer yet to its next route when a batch completes no new request for the `NoNewCompletedFor` time, 60 minutes for SciFact's, and sends all the pairs of a route to the next route when the route refuses to start its batch, as Morph did on 2026-12-17 (`16fa21e`), or is overloaded (a 503 or a 529). So it may send a batch on each route. The judge grades only the new holes: it pools the runs against the filled qrels, so a pair that a judge graded already is no hole again ([Pool the runs to judge](../../packages/stages/docs/recipes/pool-the-runs-to-judge.md)).
- **`judge-check` grades the pairs that people graded and no check holds.** It takes every pair that the collection's qrels grade for the split, a 0 too and whether or not a run returned it. It reads no run, so no system has to run first, and a new system or a new run does not make a check stale (#8932). A collection of `NoGrades` has no such pair, so it has no judge-check stage, and `judge-check` of its evaluation is refused in one line, a `NoHumanGradesError`. A split that a decision holds out has no judge-check stage either. It sends a graded pair only when no file of `judge-checks/<collection>/<split>/<judge>/` holds its grade with the request that the judge sends now, as `judge` reuses a grade (#8278): a pair whose query text, passage text, or judge model, sampling, settings or prompt changed is sent again, and so is a pair a check failed. It writes `judge-checks/<collection>/<split>/<judge>/<id>.json`, which the agreement stage reads (`checking`, `JudgeCheck.unchecked`). Then `judge-check` runs `agreement:<collection>@<split>/<judge>`, which reads the runs only when 5 or more systems pool the collection for the judge: it writes how far the check's current grades agree with the people's to `agreements/<collection>/<split>/<judge>.json` and costs nothing (GLOSSARY "Agreement"). It prints the count of the checks, such as `2 checks: 3 of their grades are of pairs that people graded, with the request the judge sends now`, then three lines, the pairs, the judge's true and false positive rates at each relevance level, and the ranking, then the file's path. For a graded collection whose people gave more than one grade, the three lines are such as `3 pairs: quadratic kappa 0.4000, ordinal alpha 0.4444; kappa at relevance level 2 0.4000`, `true positive rate at relevance level 1 100.0%, 2 50.0%; false positive rate at relevance level 2 0.0%, 3 0.0%` and `ranking: 2 systems, fewer than 5: no tau`. When no check holds a grade that counts, one line that starts with `no pair:` replaces the three (`agreementLines` in `render.ts`). It is automatic, so `repro agreement:<collection>@<split>/<judge>` runs it too, with the check's folder as it is. Before the first `judge-check` the folder does not exist, so the agreement stage writes `{ "kind": "no-pairs" }` and prints `no judge-check yet: run capricious judge-check <evaluation>`; it is never blocked (ADR 0014). To let the command decide, and not a person, declare a check with a pass mark ([Check a judge against a pass mark](./check-a-judge-against-a-pass-mark.md)).
- **A stopped judge pays nothing twice.** The batch is recorded at `.journal/<collection>/<split>/judgments/<judge>.batch.json` under the outDir while it runs, or under `judge-checks/` for `judge-check` (`CollectionJudgePaths.from`, `packages/stages/src/paths.ts`). The next `judge` attaches to that batch and sends no new one (`newBatch`, `packages/stages/src/judge-stage.ts`). The replies that came are in a journal ([A judge that stops](#a-judge-that-stops)). A record that an earlier version left at `pending.batch.json` in the folder of the judgments, or of the checks, is moved to this path at the next start, before anything is sent, so its batch is attached to as well. When both files are there, the stage stops with one line that names both, a `TwoBatchRecordsError`, and nothing is sent: keep the record of the batch that runs, move the other out of the root, and never delete one. When the file system refuses the move, such as from a read-only folder or to a `.journal/` on another file system, the stage stops with one line, a `BatchRecordNotMovedError`: nothing is sent, the record is where it was, and you move the file to the path that the line names. The folders above the record are synced to the disk when they are made, so a power loss does not take the record with them.
- **A start whose outcome is unknown is never sent again by itself.** The start is saved in the same file before the provider is asked, and the batch is added once the provider answers (`@zukhruf/batch` ADR 0013). A process that ends in between, a dropped socket or a 500 leaves a start with no batch, which may run and cost money. The next `judge` or `judge-check` then fails with an `UnknownStartError` before it calls the provider, and `plan` shows the same text on the stage's line. The error says how to settle it.
- **A waiting judge holds the root.** A judge keeps the file lock while it waits for its batch, so every other command on the root fails with `PipelineBusyError` until the batch ends. DVC (one repo lock for a whole `dvc repro`) and Bazel (one command at a time) do the same. To use the root while a batch runs, stop the judge with Ctrl-C, run the other commands, then run `judge` again: it attaches to the saved batch (2026-12-12, SciFact's DeepSeek judge, #8009). In between, `score` and `agreement` do not see the replies in the journal: they read the judgments files and the checks.

## A run that stops

A run stage keeps a journal of the queries it answered, so a run that fails, or whose process dies (a crash, a second Ctrl-C), asks only the rest when it runs again ([ADR 0009](../adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)). Its retries come first: a query that fails for a moment is asked again in the same run ([ADR 0008](../adr/0008-a-run-asks-a-query-again-after-a-transient-failure.md)).

- **The journal is `.journal/<collection>/<split>/<system>.<key>.jsonl` under the outDir**, where the key is the first 12 hex digits of the run stage's fingerprint, the hash that the lock keys the stage by. The bin writes `.journal/.gitignore` with `*`, so git ignores the folder with no line of the root's own. No stage reads it, and the lock does not list it.
- **A failed run leaves the journal and no run file.** The journal holds one line for the process, its build, workers and concurrency, then one line for each query that the system answered, as it answered it. A failed query is not written, so the next run asks it again.
- **The next command that runs the stage resumes.** The lock leaves a failed stage stale, so `run`, `score`, `report` or `repro` runs it again. The stage builds the system, asks only the queries that the journal lacks, and writes the run file of all of them in the topics' order, byte for byte the run file of a run that never stopped. Then it writes the speed record, of kind `resumed`, and deletes the journal.
- **A changed system starts again.** An edit of anything that the lock follows for the stage (the system's file, a module it imports, a package, the collection, the depth) gives another key. The stage deletes the system's journals of other keys before it starts, and asks every query.
- **A system that the lock cannot follow keeps no journal.** A stage whose code imports a module by an expression is stale at every call, and it has no key, so it runs whole each time, and deletes the journals that tracked runs of its system left.
- **A journal cut short by a crash loses at most its last line.** A line counts once its newline is written, so the query of a cut line is asked again. Any other line that does not read fails the stage with `CorruptJournalError`, which names the file and the line; delete the file to run the system from its first query. Never do that with a judge's journal, which holds paid replies ([A judge that stops](#a-judge-that-stops)).
- **A rerun with a query left builds the system again.** The journal keeps the answers, not the index. A rerun whose journal holds every answer, because the run failed after its last answer, builds nothing: it writes the run file and the speed record from the journal.
- **On workers, a build that fails ends the bin at once.** A system that another worker is still building gets the abort, and the bin does not wait for it: its scope is not disposed of, so what its build started, such as a child process, can outlive the bin ([ADR 0004](../adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)).
- **On workers, an answer in flight when another query fails is kept.** The stage fails once every worker has stopped and each answer that came is in the journal.

A root whose system dies at its third query, `cherry`, run twice from the sources with `node --conditions=@capricious/source packages/cli/src/cli.ts` (2026-12-15, a temporary root with the tiny collection of `past-version.test.ts`, whose system exits at `cherry` while a file `stop` is in the root):

```text
$ capricious run tiny-eval --root <root>; echo "exit $?"
run:tiny@test/words: running
words: indexed in 0 ms
exit 1
$ cat output/.journal/tiny/test/words.d1437a140359.jsonl
{"kind":"segment","build":{"replayed":false,"latencyMs":0.10663100000010672,"calls":[]},"workers":1,"concurrency":1}
{"kind":"answer","query":"q1","latencyMs":0.16188000000011016,"retries":0,"documents":[{"id":"d1","score":3},{"id":"d2","score":2},{"id":"d3","score":1}],"calls":[],"wallMs":0.842630999999983}
{"kind":"answer","query":"q2","latencyMs":0.046260999999958585,"retries":0,"documents":[{"id":"d2","score":3},{"id":"d1","score":2},{"id":"d3","score":1}],"calls":[],"wallMs":1.3006820000000516}
$ capricious run tiny-eval --root <root>
run:tiny@test/words: running
words: resumed with 2 of 3 queries answered
words: indexed in 0 ms
output/runs/tiny/test/words.txt: 3 queries
output/runs/tiny/test/words.json: 3 query times
run:tiny@test/words: done
```

The speed record of the second run holds both processes; `latencyMs`, `retries` and `calls` keep the values of `q1` and `q2` from the first:

```json
{
  "kind": "resumed",
  "segments": [
    {
      "build": {
        "replayed": false,
        "latencyMs": 0.10663100000010672,
        "calls": []
      },
      "workers": 1,
      "concurrency": 1,
      "wallMs": 1.3006820000000516,
      "queries": 2
    },
    {
      "build": {
        "replayed": false,
        "latencyMs": 0.09599099999991267,
        "calls": []
      },
      "workers": 1,
      "concurrency": 1,
      "wallMs": 1.0978920000000016,
      "queries": 1
    }
  ],
  "latencyMs": {
    "q1": 0.16188000000011016,
    "q2": 0.046260999999958585,
    "q3": 0.22272099999986494
  },
  "retries": {
    "q1": 0,
    "q2": 0,
    "q3": 0
  },
  "calls": {
    "q1": [],
    "q2": [],
    "q3": []
  }
}
```

## A judge that stops

A `judge` or `judge-check` stage keeps each reply in a journal before it asks for the next one, so a stage that fails, or whose process dies, loses no reply that it kept ([ADR 0018](../adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md)). Run the same command again. When the journal holds a reply, the stage first prints how many it has:

```text
<judge>: resumed with <n> of <m> requests answered
```

- **The journal is `.journal/<collection>/<split>/judgments/<judge>.jsonl` under the outDir**, or `.journal/<collection>/<split>/judge-checks/<judge>.jsonl` for `judge-check`. Git ignores it, as it does a run's. A `judging` line names the judge on each route, then a `graded` or a `failed` line holds each reply.
- **With a recorded batch, the send attaches to it and does not pay for it again.** On a `Failover`, a batch that then stalls, or that ends with expired or cancelled pairs, can still start a batch on the next route, which is paid. While the record of the batch is there, the stage sends the same requests again. The batch gives all of its results, and the stage writes only those that the journal lacks. At the end it writes one judgments file for each route that answered, and deletes the journal.
- **With no recorded batch, the replies become judgments files first.** The stage writes the files, deletes the journal, prints the lines of each file, and sends only the pairs with no grade, a failed pair among them. So a round with pairs left to send leaves more than one file.
- **After an attach, a failed pair is not sent again by itself.** It is in the judgments file's `failed`, and the stage is up to date. It goes out the next time that something makes the stage stale, such as a changed run.
- **A changed judge keeps the old replies.** With no recorded batch, they become a judgments file, and their pairs are holes again. With one, the send fails with a `BatchMismatchError` when the batch was sent other requests; the batch's record and the journal stay.
- **`plan` counts what is left and writes nothing.** With no recorded batch, it counts the pairs that neither the judgments files nor the journal grades. With one, it prints `<n> pairs in a batch that runs already, nothing new to pay`.
- **For a damaged line, repair that line, and never delete the file.** The file holds paid replies, and with no recorded batch each lost one is paid again. A last line that a crash cut short is no damage: it is dropped. Any other line that does not read stops the stage before it sends, with exit 1 and this line on stderr:

  ```text
  capricious: The stage "judge:tiny@test/judge" failed: <file>:2 is not an entry of the journal; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired
  ```

  You can delete a damaged `graded` or `failed` line: that costs one reply, which a recorded batch gives again for free. Repair a damaged `judging` line. When line 1 is deleted, the next line is refused in its place. When a later `judging` line is deleted, there may be no error: its replies are then read as those of the judge before it, and their judgments file names the wrong judge.

## A smoke run

`capricious run <evaluation> --limit <n>` checks that the systems, the collection and the measures work together before a whole run, as lm-evaluation-harness's and inspect's `--limit`, HELM's `--max-eval-instances` and promptfoo's `--filter-first-n` do. Its numbers are not a result.

- **Each system answers the first `n` queries of each split**, in the split's own order, of each split that no decision holds out, as `run` runs, whether or not any of them is graded yet. Each system is built as the run stage builds it, on the whole split, in this thread one system at a time, or on `--workers` threads. A system that fails fails the command, as it fails `run`. An evaluation with no system prints nothing, as `run` does.
- **The means print as a table under the evaluation's measures and the coverage `Unjudged@k`**, `k` the pool's depth (with no judge, the run's depth), over those of the first `n` queries that the qrels grade: of an evaluation with a judge, the grades its judge has given so far. The judge never runs, so a run's top that holds a hole prints the same warning as `score`, after the table.
- **When none of the first `n` queries is graded**, as on a collection that only the judge grades before its first `judge`, nothing is scored, and the command exits 0. Each system prints a line, `<split>: <system> answered <n> queries, <depth> documents deep at most`, then the split prints `<split>: nothing is scored, as none of its first <n> queries is graded`.
- **It writes nothing.** It is no stage: no run file, speed record, journal, scores file or lock entry, and nothing under the outDir.
- **It pays what its systems pay.** A system that calls a paid model pays for its answers to the first `n` queries, and a system whose build calls a paid model (an embedding index of the whole split) pays for that build on every smoke run, on each of the `--workers` threads. The smoke run records no model call, so it prints no cost.
- **`n` is a whole number of 1 or more.** Any other value, and `--limit` on any other command, is a usage error, exit 2.

The two SciFact systems on the first 5 queries of its test split (2026-12-18, after `npx nx run cli:build`); `git status` and a hash of each file of `apps/scifact` were the same before and after:

```text
$ npx capricious run scifact-bm25 --limit 5 --root apps/scifact
smoke run of the first 5 queries of each split: its means are not a result, and it writes no file
test: means over 5 queries
┌───────────────────────┬─────────┬────────┬───────┬─────────────┐
│ (index)               │ nDCG@10 │ RR     │ R@100 │ Unjudged@10 │
├───────────────────────┼─────────┼────────┼───────┼─────────────┤
│ sqlite-bm25           │ 0.4513  │ 0.5022 │ 0.8   │ 0           │
│ sqlite-bm25-unicode61 │ 0.4096  │ 0.4524 │ 0.8   │ 0           │
└───────────────────────┴─────────┴────────┴───────┴─────────────┘
```

## Bring one stage up to date

`run <evaluation>` runs every stale run stage of the evaluation. When one system needs a new run file and the others call a paid model as they answer, `repro <stage>` runs that one stage. As `dvc repro <stage>` does, it runs the stale automatic stages upstream of the stage, then the stage, and nothing else (`reproduce` of `Root` in `root.ts`). The stage is a name that `plan` prints: `run:<collection>@<split>/<system>`, `score:<evaluation>@<split>`, `compare:<comparison>` or `report:<comparison>`.

On 2026-12-14, Meddit's evaluation `holdout-8026` had one free system, `today`, and three systems that called Cohere's paid reranker: `cross-encoder`, `ce-label-protected` and `ce-label-protected-per-document`. After a package upgrade all four run stages were stale, and `run holdout-8026` would pay the reranker again to refresh `today` (#8220). To run `today` alone, on the split of its collection (the stage names carry the split since [ADR 0006](../adr/0006-a-collection-declares-its-splits.md)):

```sh
npx capricious repro run:evidence-holdout@<split>/today --root <root>
```

Only that run file and its lock entry change. `score:holdout-8026@<split>` stays stale until its other three runs are new too, and `repro score:holdout-8026@<split>` runs them first. Meddit retired the reranker systems later (361aed0, #8193), so `holdout-8026` now declares only `today`.

On a scratch root of one evaluation, `tiny-eval`, with two free systems, `words` and `reverse`, run from the root (2026-12-14, the built bin):

```sh
npx capricious repro run:tiny@test/words
```

```text
run:tiny/words: running
words: indexed in 0 ms
output/runs/tiny/words.txt: 3 queries
output/runs/tiny/words.json: 3 query times
run:tiny/words: done
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

`run:tiny@test/reverse` did not run, and the lock holds the entry of `run:tiny@test/words` alone. Then the score stage, twice:

```sh
npx capricious repro score:tiny-eval@test
npx capricious repro score:tiny-eval@test
```

The first runs both run stages, then the score. In the second, nothing changed, so no stage runs:

```text
run:tiny/words: up to date
run:tiny/reverse: up to date
score:tiny-eval: up to date
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

- **A stage that is up to date runs nothing**, and `repro` prints `<stage>: up to date` for it ([What the commands print](#what-the-commands-print)).
- **A judge stage upstream is held**, as for every target but itself: the engine runs a manual stage only when it is the target, so the score reads the judgments folder as it is.
- **Then each stale judge and judge-check stage upstream that would send no request runs, in no-send mode** (#8387, `judgeWhatSendsNothing` in `root.ts`). A code change or an `@zukhruf` bump stales a judge stage through its code fingerprint, though its pool holds no hole and its check holds every graded pair with the request the judge sends now. `repro` first runs the stale runs that the judge stage pools, as they are upstream of the target through it. Then it counts the stage's requests from the disk alone, with no call to the provider, not even the free count (`pendingRequests` in `judge-stage.ts`). A stage with 0 requests runs: it prints `0 pairs to grade`, asks for no grade and rewrites its lock entry. When a judge that stopped left every reply in its journal and no batch is recorded, that stage first writes them to their judgments files ([A judge that stops](#a-judge-that-stops)). After a judge stage ran, the target and the stages upstream of it run once more, so a score, an agreement or a check reads those grades in the same `repro`. A stage with one request or more stays held. So the `repro` that `plan --check` names brings a root's free judge stages up to date with the rest, and no paid call. A judge stage built by any command but `judge` and `judge-check` runs in no-send mode (`Judging` in `judge-stage.ts`): one that would send a request fails before it sends, with a `PendingRequestsError`.
- **A judge stage that would send is refused.** `repro judge:<collection>@<split>/<judge>` and `repro judge-check:<collection>@<split>/<judge>` exit 1 before any stage runs, with one line that names the command that sends the batch (`paidStages` in `root.ts`). When the runs that a judge stage pools are stale, its requests are not known yet, and the line is a `PaidStageError` (a judge-check stage pools none, so its requests are always counted):

  ```text
  capricious: judge:tiny@test/judge sends a paid batch, which repro never does; run capricious judge tiny-eval
  ```

  When they are up to date and it would send one request or more, the line is a `PendingRequestsError` that names the count:

  ```text
  capricious: judge:tiny@test/judge would send 6 requests, which repro never does; run capricious judge tiny-eval
  ```

  When a batch is recorded for it, `judge` attaches to that batch, and the line says so:

  ```text
  capricious: judge:fruit@test/judge has 5 pairs with no grade and a batch recorded for it; run capricious judge fruit-eval, which reads that batch
  ```

  When it would send none, `repro` runs it in no-send mode, as above.

- **A name that no stage has is refused** with exit 1 and one line, an `UnknownStageError` (`packages/stages/src/errors.ts`):

  ```text
  capricious: no stage is named "run:tiny@test/word"; capricious plan prints every stage
  ```

- **`--concurrency` and `--workers` apply to each run stage that it runs**, as they do for `run`.

## Bring every stage up to date

`repro --root <root>` with no stage brings every stale automatic stage of the root up to date, as `dvc repro` with no target reproduces the whole pipeline (#8280, `reproduce` of `Root` in `root.ts`). It is the one command that `plan --check` names when it fails.

- **The engine runs every automatic stage and holds every manual one**: `run` of `@zukhruf/incremental`'s `Pipeline` with no targets. A stage that is up to date runs nothing.
- **Then each stale judge and judge-check stage that would send no request runs, in no-send mode**, as for one stage ([Bring one stage up to date](#bring-one-stage-up-to-date)).
- **A judge stage that would send one request or more is held, not refused**, and so is a confirm stage: a person runs each. It does not fail the command. A line names each manual stage still stale, as `plan --check` names them: `manual stages held: <stages>`. After it, `plan --check` exits 0 when only manual stages are stale.
- **A stage that cannot run now is named last**, with its `plan` line, `<stage>: blocked (<trigger>): <reason>`, after every other stage ran ([ADR 0014](../adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)). A blocked automatic stage makes `repro` exit 1 with those lines on stderr, as it fails `plan --check`; a blocked confirm stage does not.

On the tiny root of `config.test.ts` with a check of the judge, before any stage ran, `repro --root <root>` runs both runs, the scores, the agreement, the comparison and its report, then the judge check, which would send none, and its last line is `manual stages held: judge:tiny@test/judge`: the judge has holes to grade.

## Check the lock in CI

A root commits its lock and its outputs, and `plan` exits 0 whatever it finds. `plan --check [<name>] --root <root>` prints the same plan, then exits 1 when an automatic stage would run, as `dvc status -q` exits 1 on a change ([ADR 0010](../adr/0010-plan-check-fails-when-an-automatic-stage-is-stale.md), `checkPlan` in `root.ts`):

- **Exit 0** when every automatic stage is up to date.
- **Exit 1** when one is stale or blocked. stderr has one line, a `StaleStagesError`: `capricious: <n> stale automatic stages: <stages>; run capricious repro --root <root>`, then each blocked automatic stage as `<stage>: blocked (automatic): <reason>`, joined by `; ` (only the blocked part when no stage is stale; ADR 0014). That `repro` with no stage runs every stale automatic stage ([Bring every stage up to date](#bring-every-stage-up-to-date)). The root is the path from the current folder.
- **A manual stage never fails it.** `judge` and `judge-check` send a paid batch and `confirm` spends a held-out split, so a person runs each. A stale manual stage is named in a last line on stdout: `manual stages not checked: <stages>`. The `repro` that the check names also brings each stale judge and judge-check stage that would send no request up to date ([Bring every stage up to date](#bring-every-stage-up-to-date)), so after it that line names only a judge stage with work to pay for, or a confirm stage.
- **`--check` reads no collection data.** The judge estimate is plain `plan`'s ([The judge's estimate in the plan](#the-judges-estimate-in-the-plan)): a manual stage never fails the check, so `--check` estimates none, and a held judge stage shows its status, with the batch that is recorded for it when it is up to date. A held-out split whose data changed after its confirmation needs its queries to tell that it is still confirmed ([Confirm a decision](./confirm-a-decision.md#things-to-know)), so `--check` prints no `confirmed` line for it and names its confirm stage as not checked. So the check needs no network for a collection on the Hugging Face Hub, and no provider key.
- **`--json` adds a `check` field** to the plan's JSON: `{ "ok": true, "manual": [...] }`, or `{ "ok": false, "stale": [...], "blocked": [...], "manual": [...] }`, whose `blocked` names each blocked automatic stage (empty when none is). stdout stays one JSON document, and the exit code and the stderr line are the same as without `--json`.

SciFact on 2026-12-15, after `86c12a0` moved the `@zukhruf` packages to 0.8.565 and this change rebuilt `packages/cli/dist/errors.js`, with the built bin (the reasons cut here; the `check` field as the bin prints it since 2026-12-17, #8280; the stderr line as the bin prints it since 2026-12-25, #8944; since 2026-12-25, #8932, the judge check has no run upstream, so its line names none):

```sh
npx capricious plan --check --root apps/scifact; echo "exit $?"
```

```text
run:scifact@test/sqlite-bm25: run (automatic): module "../../packages/cli/dist/errors.js" modified, package @zukhruf/batch@0.8.565 modified
run:scifact@test/sqlite-bm25-unicode61: run (automatic): module "../../packages/cli/dist/errors.js" modified, package @zukhruf/batch@0.8.565 modified
judge:scifact@test/umbrela-deepseek: hold (manual): stale: module "../../packages/assessor/dist/filling/grade-scale.js" modified, …, upstream "run:scifact@test/sqlite-bm25-unicode61"
judge-check:scifact@test/umbrela-deepseek: hold (manual): stale: module "../../packages/assessor/dist/filling/grade-scale.js" modified, …, upstream "run:scifact@test/sqlite-bm25-unicode61"
agreement:scifact@test/umbrela-deepseek: run (automatic): module "../../packages/cli/dist/errors.js" modified, package @zukhruf/batch@0.8.565 modified
…
report:sqlite-bm25-vs-head: run (automatic): definition, module "../../packages/cli/dist/errors.js" modified, …
manual stages not checked: judge:scifact@test/umbrela-deepseek, judge-check:scifact@test/umbrela-deepseek
capricious: 12 stale automatic stages: run:scifact@test/sqlite-bm25, run:scifact@test/sqlite-bm25-unicode61, agreement:scifact@test/umbrela-deepseek, score:scifact-bm25@test, compare:porter-vs-unicode61, report:porter-vs-unicode61, score:scifact-bm25@test:sqlite-bm25-unicode61@527011e4a084, compare:sqlite-bm25-unicode61-vs-head, report:sqlite-bm25-unicode61-vs-head, score:scifact-bm25@test:sqlite-bm25@464fb56d80f7, compare:sqlite-bm25-vs-head, report:sqlite-bm25-vs-head; run capricious repro --root apps/scifact
exit 1
```

With `--json`, the same plan's `check` field:

```json
{
  "ok": false,
  "stale": [
    "run:scifact@test/sqlite-bm25",
    "run:scifact@test/sqlite-bm25-unicode61",
    "agreement:scifact@test/umbrela-deepseek",
    "score:scifact-bm25@test",
    "compare:porter-vs-unicode61",
    "report:porter-vs-unicode61",
    "score:scifact-bm25@test:sqlite-bm25-unicode61@527011e4a084",
    "compare:sqlite-bm25-unicode61-vs-head",
    "report:sqlite-bm25-unicode61-vs-head",
    "score:scifact-bm25@test:sqlite-bm25@464fb56d80f7",
    "compare:sqlite-bm25-vs-head",
    "report:sqlite-bm25-vs-head"
  ],
  "blocked": [],
  "manual": [
    "judge:scifact@test/umbrela-deepseek",
    "judge-check:scifact@test/umbrela-deepseek"
  ]
}
```

Since 2026-12-16 (#8777) the vs-HEAD stages above are gone: their reports keyed `HEAD`'s speed record, which the refresh commit moves, so `plan --check` was red on the commit that brought every stage up to date until a second commit. A declared past version names a commit sha or a tag, and `capricious diff` compares with `HEAD` outside the lock.

On the tiny root of `config.test.ts`, after `report words-vs-reverse` and the agreement of a check, `plan --check` exits 0 with nothing on stderr, and its last line is `manual stages not checked: judge:tiny@test/judge`: the judge has holes to grade, and the repro of the agreement brought the check up to date, as its check holds every pair that people graded. When the judge, its check and the score ran too (`past-version.test.ts`), it prints no such line, and after an edit of the collection's file, the `repro` that the check names brings both judge stages up to date with no batch sent, so it prints none again. With a collection whose read fails, as a Hub collection fails on a runner with no cache and no network, plain `plan` exits 1 on the judge estimate, and `plan --check` exits 0.

- **Every change to the code that a stage reaches fails the check** until someone runs the `repro` and commits the lock and the outputs. An `@zukhruf` bump, or an edit of `packages/cli`, stales every SciFact stage.
- **It needs the packages built.** The built bin's lock fingerprints `dist` (AGENTS.md), so build every package first.
- **No network.** Plain `plan` estimates SciFact's held judge stage once its runs are up to date, and its held judge-check stage at any time, and the estimate loads the collection (`estimateHeldJudges` in `root.ts`, `sending` of the `JudgeStage` in `judge-stage.ts`), which downloads `mteb/scifact` from the Hugging Face Hub into an empty cache: with an empty cache and no network the load fails with `TestCollectionError: The test collection in hf://datasets/mteb/scifact@d56462d0e63a25450459c4f213e49ffdb866f7f9 has 1 problems: - fetch failed` (recorded on 2026-12-15, through `HfFileSystem`, with `HF_HOME` on an empty folder and a proxy that refuses each connection). `plan --check` skipped that estimate: on the same empty cache and proxy it printed the same plan and line as above, and left the cache empty. Since #9028, SciFact's collection file runs `hf download` when the bin imports it (`apps/scifact/src/collections/scifact.ts`), so with an empty cache and no network no command loads the root: on 2026-12-24, with `HF_HUB_OFFLINE=1` and `HF_HOME` on a folder with no dataset, `plan --check` exits 1 with ``- does not load: ExitError: hf download ended (exit code 1): Error: Local entry not found. Cannot reach https://huggingface.co/api/datasets/mteb/scifact/tree/d56462d0e63a25450459c4f213e49ffdb866f7f9?recursive=true&expand=false: offline mode is enabled. To disable it, please unset the `HF_HUB_OFFLINE` environment variable.`` for each evaluation and comparison file, then `capricious: 1 of 1 evaluations and 1 of 1 comparisons do not load`. The bin prints only the first line of `hf`'s stderr: on the first run on an empty `HF_HOME`, `hf` 2.7.0 without its `hf-cli` skill wrote a hint there first, so the line ended in ``Hint: The `hf-cli` skill is not installed. …`` in place of the error.
- **This repo's CI runs it on SciFact on every push** (#8549), in the step `Check SciFact's lock` of `.github/workflows/check-and-test.yml`, after the step that checks what changed:

  ```sh
  npx nx run scifact:refresh
  npx capricious plan --check --root apps/scifact
  git diff --exit-code -- apps/scifact
  ```

  `scifact:refresh` builds every project that SciFact imports (`dependsOn: ["^build"]`), as the lock fingerprints `dist`, and the Nx cache serves a build that did not change; then it runs `capricious repro --root apps/scifact`. The pre-commit hook runs the same target through the `Codegen` step of `@zukhruf/git-hooks` on each commit that affects SciFact, and stages the lock and the run files it rewrites, so the commit carries them (#8280). A fresh checkout has no scores, verdicts or pages, which are git-ignored, so the step runs `repro` with no stage first: it rebuilds those outputs, and a stage of the committed lock runs only when it is stale (#8280). A judge or judge-check stage runs only when it would send 0 requests, and one with pending requests is held, so the step sends no batch and has no provider key. The `repro` of a stale stage loads `mteb/scifact`, which downloads from the Hugging Face Hub without a token. The check must exit 0, and `git diff` must find no change: a commit that changes the code or the packages a run stage reaches without refreshing the lock reruns that stage, which rewrites the lock and the run files, so the step fails with the diff in its log. Refresh the lock with `npx capricious repro --root <root>`, and commit the lock and the outputs with the change.

## Delete the outputs of a stage that is gone

A comparison that you delete, or a system that you drop, leaves its files on the disk: `repro` deletes nothing. `prune` deletes those that are free to make again, or that nothing reads any more, and `--dry-run` lists them first and changes nothing:

```sh
npx capricious prune --dry-run --root <root>
npx capricious prune --root <root>
```

Output of both, after the comparison `words-vs-v1` of a past run is deleted (2026-12-25, on a temporary root):

```text
compare:words-vs-v1: delete "output/verdicts/words-vs-v1.json"
compare:words-vs-v1: forget
report:words-vs-v1: delete "output/reports/words-vs-v1.html"
report:words-vs-v1: forget
score:tiny-eval@test:words@498f86f762c5: delete "output/scores/tiny-eval/test/unjudged/words@498f86f762c5.txt"
score:tiny-eval@test:words@498f86f762c5: delete "output/scores/tiny-eval/test/words@498f86f762c5.txt"
score:tiny-eval@test:words@498f86f762c5: forget
```

`prune` prints each line once it is done. `prune` changes the lock, so commit it afterwards; `forget` means that the stage's entry leaves it. With no line to print, both print `nothing to prune`. The other lines name a file that stays:

| Line                                         | Why the file stays                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `<stage>: retain "<file>"`                   | It is a run file, a speed record, a judgment, a judge check or a decision record, or it is of the scores or the agreement of a split that a decision holds out. No option deletes one. The files of a held-out split are the evidence of what was seen before the confirmation, and no command makes them again while the split is held out. They stay until a record of the decision confirms the split as it is. |
| `<stage>: leave "<file>": modified`          | It does not have the bytes that the lock records, such as after an edit.                                                                                                                                                                                                                                                                                                                                           |
| `<stage>: leave "<file>": used by "<stage>"` | A stage that stays uses it.                                                                                                                                                                                                                                                                                                                                                                                        |
| `<stage>: leave "<file>": outside the root`  | A symbolic link puts it outside the root.                                                                                                                                                                                                                                                                                                                                                                          |
| `<stage>: blocked (<trigger>): <reason>`     | The root declares the stage, and it cannot run now, such as a comparison whose tag is gone. Its files stay ([ADR 0014](../adr/0014-a-stage-that-cannot-run-now-is-left-out-and-named-in-the-plan.md)).                                                                                                                                                                                                             |

It exits 0 in each case. A root with a file that does not load exits 1, and nothing is deleted. `prune` sees only the files that the lock records, so it never touches `.journal/`, nor the files of `diff` ([ADR 0020](../adr/0020-capricious-prune-deletes-the-free-outputs-that-no-declaration-derives.md)).

## Paid replies of a stage that is gone

A judge that stops leaves the record of its batch, and the replies that came, in `<outDir>/.journal` ([A judge that stops](#a-judge-that-stops)). When the declarations then change so that its stage is gone, no command reads them. `plan` and `plan --check` of the whole root name each such stage; `plan <name>` does not, as the stage is of no declaration. The line says what is on disk: `a batch is recorded for it at <file>`, or `paid replies are kept for it at <file>` when only the journal is left. The replies of a recorded batch that are not in the journal are at the provider only, which keeps them for a limited time: the last condition of [Collect the replies by hand](#collect-the-replies-by-hand) says how long. Then the line says what the root declares of the stage:

- `no declared stage reads its replies, and decision <name>, <file>, holds the split out`: a held-out split has no judge check, and has a judge only for the change of a decision. The judge, the evaluation or the split can have changed too, and the line does not say so. A decision record that does not read also takes away the judge stage of a held-out split: `plan` then prints the `blocked (manual)` line of the confirm stage too, which names the damaged file. Restore that file first ([Confirm a decision](./confirm-a-decision.md#things-to-know)), and run `plan` again: the judge stage is declared again, or the line says that the split is confirmed.
- `no declared stage reads its replies, and decision <name>, <file>, confirmed the split; its record is final`: there is nothing to run. The split is confirmed under every name that a collection gives the same data.
- `no evaluation or check declares it, so no stage reads its replies`: the evaluation or the check was deleted, the judge's file has another name, the collection lost the split, or the collection has `NoGrades` now. When a decision also holds the split out, the line is that of the decision, unless no declaration has that collection any more.

With two records of one stage, the line is the message of a `TwoBatchRecordsError` alone: keep the record of the batch that runs, and move the other out of the root. The next `plan` then prints one of the lines above.

The exit code stays as it is without these lines, and capricious deletes none of the files. `--json` adds a step for each line, with every file as an absolute path. The `kind` of its `reason` is `held-out`, with the `decisions`; `confirmed`, with the `decision`; or `not-declared`:

```json
{
  "action": "undeclared",
  "stage": "judge-check:tiny@test/judge",
  "files": ["<outDir>/.journal/tiny/test/judge-checks/judge.batch.json"],
  "reason": {
    "kind": "held-out",
    "decisions": [{ "name": "pick", "file": "<srcDir>/decisions/pick.ts" }]
  }
}
```

### Collect the replies by hand

`plan` prints no command for these replies: the way to them changes the declarations by hand, and it can pay again. Read every condition below before you start. For a batch on a split that a decision holds out:

1. Look for `<outDir>/decisions/<decision>/<split>.<key>.json` on disk and in git. When it is there, stop: a split that a decision has confirmed is spent and must not be judged ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). A confirmed decision whose change was removed prints no confirmed line, so `plan` does not tell you.
2. When the judge, the evaluation or the split changed too, put that back first, and run `plan` again. When the line is gone, a declared stage has the batch: leave the files of the decisions where they are, and skip steps 3 and 6.
3. Move the file of each decision that the line names out of `decisions/`.
4. Run `plan` again and read what the command would send. For a `judge` stage, when `plan` prints `run (automatic)` for a `run:` stage of the held-out split, stop and put the files of the decisions back, because `judge` would run it.
5. Run `capricious judge-check <name>` for a `judge-check` stage, or `capricious judge <name>` for a `judge` stage, with the name of the evaluation or the check.
6. Put the files of the decisions back.
7. Run `plan` again and read its line. When the replies were read, the line is gone.

For a stage that no evaluation or check declares, the line names no decision, and the decision that confirmed the split can be deleted. So look at every `<outDir>/decisions/*/<split>.<key>.json`, on disk and in `git log --all --full-history`, and compare the split's data (`confirmation.snapshot` and `confirmation.queries` of the record), not only its name. The part that a person can read is `confirmation.snapshot.layout`: it holds the format and the split of the data. When a record has the same data, stop, as in step 1. When you cannot tell that the data differ, treat the split as spent and stop. Then put back the evaluation or the check, the split and the judge, and run `plan` again: when a decision holds the split out, the line now names it, and you go on with step 3. When the line is gone, go on with step 4. A check of a held-out split does not load, so the file of the decision must be out while that check is back. After any other step, run `plan` again too and read its line.

The conditions:

- The procedure works only for a batch that was sent before the decision.
- For a `judge` batch, the evaluation must have the same systems, unchanged, as when the batch was sent. With another system, `judge` runs it on the held-out split, and then refuses the batch.
- For a `judge` batch that was sent for a decision's two systems, set the decision's change again instead, and run `judge`. With the decision's file out, `judge` first runs the evaluation's other systems on the held-out split, and then refuses the batch.
- With 5 systems or more, `judge-check` runs every system on the held-out split and ranks them, which ADR 0007 forbids. The evaluation must declare fewer than 5 systems while the file is out.
- The command also sends the pairs of the evaluation's other splits that have no grade yet, as a new batch, which is paid. No option gives it one split.
- `plan` counts the pairs that `judge` would send only once the runs of their split are up to date. Until then it prints `pairs unknown until the runs run`.
- When only the journal is left, there is no batch to attach to, so the command also sends the pairs of this split that have no reply.
- The batch is read only when the stage is stale, with the judge that sent it. A stage that is up to date reads nothing, exits 0, and the line stays: this is so when the judge changed, was stopped in the batch of the change, and changed back.
- A provider does not keep the replies of a batch for ever: Anthropic keeps them for [29 days](https://platform.claude.com/docs/en/build-with-claude/batch-processing).

## The judge's estimate in the plan

For each stale judge stage that it holds, `plan` adds what the stage would send and pay, after a `;`. `plan --check` adds none, and reads no collection ([Check the lock in CI](#check-the-lock-in-ci)) (`estimateHeldJudges` in `root.ts`, `estimateJudging` in `judge-stage.ts`, commit `8317ca9`). The estimate makes only free calls: the provider's count endpoint counts the input tokens of each request. It sends no batch. Give the provider's key with `--env-file`. The line is one of these:

| Line                                                                                             | When                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pairs unknown until the runs run`                                                               | A run stage that the judge stage pools is not up to date, so the pool is not known. Nothing is counted. A judge-check stage pools no run, so it never gets this line.                                                                                                                                                                                                                |
| `<n> pairs, <tokens> input tokens, $<low> to $<high> in 1 attempt`, or `… in up to <k> attempts` | Every route of the judge has a counter. A `WaitForEnd` makes 1 attempt, a `Failover` up to one for each route. The low cost assumes no output and the first attempt alone. The high cost assumes each reply's `maxOutputTokens` and every route's attempt at every pair. Both are at the batch price.                                                                                |
| the same, then `, budget $<budget>` or `, above the budget of $<budget>`                         | An evaluation of the collection and judge declares a budget, or, for a judge check, a check of them does. The line names the lowest one.                                                                                                                                                                                                                                             |
| `<n> pairs in up to <k> attempts, cost unknown: a route of the judge has no counter`             | A route of the judge declares no `counter`.                                                                                                                                                                                                                                                                                                                                          |
| `<n> pairs in a batch that runs already, nothing new to pay`                                     | A stopped judge started a batch, and the next `judge` attaches to it.                                                                                                                                                                                                                                                                                                                |
| `<n> pairs, not counted: <reason>`                                                               | The count failed for a reason that a person can fix, such as no key or a model with no price, or with an error of the AI SDK, such as for an answer that cannot be read. The plan goes on; any other failure of the count, such as a bug in a counter, fails the plan.                                                                                                               |
| `<n> pairs, not counted: <file> holds a start of … whose outcome is unknown, …`                  | The stage's batch file holds a start with no batch, so `judge` would refuse too ([What runs by itself, and what waits for you](#what-runs-by-itself-and-what-waits-for-you)). The line holds the whole error, with its two ways out. The plan goes on.                                                                                                                               |
| `pairs unknown: <file> and <file> each record a batch of the same judge, …`                      | The record of the stage's batch is at the path of an earlier version and at that of now, a `TwoBatchRecordsError`. Nothing is counted; the plan goes on. Keep the record of the batch that runs, and move the other out of the root. Never delete one: only its record finds a paid batch.                                                                                           |
| `pairs unknown: <file> is not a judgments file: <problem>`                                       | A judgments file of the stage is refused. Nothing is counted; the plan goes on. Delete the file only when the line says so: it was written before judges declared their sampling ([assessor ADR 0003](../../packages/assessor/docs/adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md)). Any other holds paid grades: take it back from git, or repair it. |
| `pairs unknown: <file>:<line> is not an entry of the journal; repair or delete that line, …`     | The journal of a judge that stopped has a damaged line, and no batch is recorded ([A judge that stops](#a-judge-that-stops)). Nothing is counted; the plan goes on.                                                                                                                                                                                                                  |

A judge stage that is up to date gets no estimate. When a batch is recorded for it, its line names the record, so the paid batch is not hidden: `<stage>: hold (manual): up to date; a batch is recorded for it at <file>; it is read at the next change that makes the stage stale`. `plan --check` says the same, `--json` gives the step its `records` as absolute paths, and `judge`, `judge-check` and `repro <stage>` print `<stage>: a batch is recorded for it at <file>; …` after `<stage>: up to date`. This is so when a change made the stage stale, its judge died while the batch ran, and the change was undone. No command runs a stage that is up to date.

`estimateLine` in `render.ts` writes each line of the table. `plan <name>` plans apart the runs that the name's judge stage pools, since its own plan holds only the runs that the name's stages read (`upToDate` in `root.ts`). On 2026-12-11, before the 8ba84b30 judging, `plan --root apps/scifact` gave these lines, first with both runs stale, then with them up to date:

```text
judge:scifact/umbrela-haiku: hold (manual): stale: never run, upstream "run:scifact/sqlite-bm25", upstream "run:scifact/sqlite-bm25-unicode61"; pairs unknown until the runs run
judge:scifact/umbrela-haiku: hold (manual): stale: never run; 0 pairs, 0 input tokens, $0.0000 to $0.0000, budget $5.0000
judge-check:scifact/umbrela-haiku: hold (manual): stale: never run; 277 pairs, 336965 input tokens, $0.0168 to $0.3005, budget $5.0000
```

Since 2026-12-15 ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)) the same stages are named `run:<collection>@<split>/<system>` and `score:<evaluation>@<split>`, and their files sit under `<split>/` folders.

At that moment SciFact's judge stage had no hole to grade, so its batch had no request and cost $0. The judge-check stage's 277 pairs were counted with Anthropic's free count call (one call for each pair) and priced with the batch's price list. On 2026-12-12 DeepSeek V4.1 Flash replaced Haiku as SciFact's judge (`d31b9ca`). Its judge has no counter, so a stale stage of it gets the line `<n> pairs in up to <k> attempts, cost unknown: a route of the judge has no counter`. On 2026-12-16, at temperature 0 (`6d15376`), its judging `cd9ad259` graded all 3,664 holes and its judge check `f95026c0` all 277 graded pairs of the pool, so both stages were then up to date. Since 2026-12-25 (`12aaa5c`, #8932) the judge check takes its pairs from the qrels, not from the pool, so it is stale with 61 pairs to send: the qrels grade 339, and its checks hold 278.

## A budget stops a judge before it pays

An evaluation can declare a `budget` in US dollars, beside a judge whose every route has a counter ([The evaluation](./declare-an-evaluation-in-folders.md#the-evaluation)), and so can a check. Before `judge` or `judge-check` sends a batch, it counts the pairs. When the high cost is above the budget, the stage fails with an `OverBudgetError`, and nothing is sent (`grade`, `packages/stages/src/judge-stage.ts`; `OverBudgetError`, `packages/stages/src/errors.ts`). A judge stage pools the runs of every evaluation of its split and judge, so it keeps the budget of each: it checks the lowest budget that one of them declares (`budget` of `SplitJudge`, `packages/stages/src/collection-judge.ts`). A judge-check stage keeps the lowest budget of its evaluations and its checks in the same way. Within the budget, the stage prints its estimate line and sends the batch. A batch that a stopped judge started is sent with no check, because it is paid already.

The bin exits 1, and stderr is one line, the message of `OverBudgetError` (`packages/stages/src/errors.ts`) after the stage's name:

```text
capricious: The stage "judge:<collection>@<split>/<judge>" failed: <pairs> pairs of <input tokens> input tokens and at most <output tokens> output tokens cost $<low> to $<high>, above the budget of $<budget> that <file> declares; nothing was sent
```

`<file>` is the file of the evaluation or the check that declares the lowest budget, relative to the current folder. The costs have 4 decimals (`usd`, `packages/stages/src/errors.ts`).

## Exit codes

The codes are `exit` in `packages/cli/src/exit.ts`, and `capricious --help` lists them. `packages/cli/src/docs.test.ts` fails when this table or the list of the errors of exit 1 differs from the code.

| Exit | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The command did its work. Also when `score` warns about holes, when `judge` finds 0 pairs to grade, when the agreement after `judge-check` finds no pair that people graded (`no-pairs`), and when a reader closes stdout early, such as `capricious qrels <evaluation> \| head`.                                                                                                                                                                                                                                                                                                                                                       |
| 1    | A declared file, a stage or the pipeline failed with an error that a person can fix. stderr has one line: `capricious: <message>`, or `capricious: The stage "<stage>" failed: <message>` when a stage failed. Also `plan --check` when an automatic stage is stale or cannot run now, and `repro` when an automatic stage cannot run now. Any other error, such as a bug, a folder that you may not read, or a file or folder that `prune` may not delete, prints its stack and the stack of each error under it (its causes and the members of an `AggregateError`), without their other fields, such as the request of a model call. |
| 2    | The command line is wrong: no command, an unknown command, an unknown option, a missing or an extra name, or a `--concurrency`, `--workers` or `--limit` that is not a whole number of 1 or more. stderr has the message, then the usage.                                                                                                                                                                                                                                                                                                                                                                                               |
| 3    | The command did its work, and the answer is no. `confirm`: a held-out split does not ship, so its record's decision is `dont-ship`; stdout has each split's decision and each measure's status. `judge-check <check>`: the judge is over a pass mark; stdout has the wrong answers of each mark.                                                                                                                                                                                                                                                                                                                                        |

- **The errors of exit 1 are a list** (`userErrors` in `packages/cli/src/cli.ts`): `DeclarationError`, `UnknownEvaluationError`, `UnknownComparisonError`, `UnknownDecisionError`, `UnknownNameError`, `UnknownSplitError`, `UnknownStageError`, `PaidStageError`, `PendingRequestsError`, `StaleStagesError`, `BlockedStageError`, `SpentSplitError`, `UnknownPriceError`, `UnknownStartError`, `OverBudgetError`, `UnresolvedOperandError`, `NothingToDiffError`, `MissingSpeedRecordError`, `FileContentError`, `JudgmentsFileError`, `TwoBatchRecordsError`, `BatchRecordNotMovedError`, `CorruptJournalError`, `TestCollectionError`, `UngradedTopicsError`, `NoJudgeError`, `NoHumanGradesError`, `NoVerdictError`, `GradesOffJudgeError`, `RunError`, `OwnDocumentError`, `MissingOutputError`, `LockFileError` and `PipelineBusyError`. Each prints its message.
- **Seven more errors print a line of their own.** The engine's `InvalidPipelineError` prints `the stages cannot form a pipeline: <problems>`. A process that failed, such as `git` outside a repository, prints the first line of its `ExitError`. `FileNotFoundError` and `NetworkDirectoryError` of `@zukhruf/fs`, and `UnknownCheckError` of `@capricious/declarations`, print their message, because their packages mark them as errors that a person can fix (`report` of `@zukhruf/errors`); with `--workers` above 1 the two of `@zukhruf/fs` lose the mark and print their stack. A judge batch that the provider refuses prints the message of its `ModelCallError` (`@zukhruf/model-middleware`) or, when no route of a `Failover` started, of its `NoRouteStartedError` (`@zukhruf/batch`), which their packages mark too. The bin looks for them along the cause chain, because the engine wraps a stage's error in a `StageFailedError` (`exitCode` in `cli.ts`).
- **Declared files that do not load** print the `DeclarationError` of each, then one line such as `capricious: 1 of 1 evaluations do not load` (`exitCode` in `cli.ts`). A comparison or a decision with no problem but its evaluation's prints no error of its own: one line under the evaluation's error names each, `not loaded because of evaluation <evaluation>: <names>` (`unloadedText` in `render.ts`).
- **A reader that closes stdout early ends the bin with exit 0** and nothing on stderr. The bin exits quietly on `EPIPE`, as coreutils end on SIGPIPE (`cli` in `cli.ts`, commit `caeabaf`). On SciFact, `npx capricious qrels scifact-bm25 --root apps/scifact | head -n 3` prints 3 of the 4,605 lines, and the bin exits 0 with nothing on stderr.
- **Node reads `--env-file` itself, before the bin.** When the file does not exist, Node exits 9 with `<node>: <file>: not found`, and the bin does not run. This is so on every command, and also after the command's name. Run on Node 26.14:

  ```sh
  npx capricious list --root apps/scifact --env-file missing.env; echo "exit $?"
  ```

  Output (2026-12-11; the path of Node changes from machine to machine):

  ```text
  /nix/store/r4hghrlcy6wswx6pvbky2pdqip36fzkx-nodejs-slim-26.14.0/bin/node: missing.env: not found
  exit 9
  ```

  With a file that exists, `list` loads it, as every command does (`runner` in `packages/cli/src/command.ts`), so a root whose collection reads a key when it loads can be listed.

## Ctrl-C

`run`, `judge`, `judge-check`, `score`, `compare`, `report`, `diff`, `confirm` and `repro` take Ctrl-C through a `Shutdown` of `@zukhruf/shutdown`: each is a `staged` command, whose body gets the `Shutdown`'s signal (`staged` in `packages/cli/src/command.ts`). `prune` is an `opened` command, whose body makes a `Shutdown` of its own (`prune` in `packages/cli/src/cli.ts`); `prune --dry-run` makes none, so the first Ctrl-C ends it at once:

- **The first Ctrl-C aborts the run.** The engine starts no other stage, and the running stage gets the abort. The bin prints `capricious: The process received SIGINT` on stderr and, once the stage has settled, dies by SIGINT, so a shell shows `$?` as 130 and a script's loop stops, and a parent process that waits for it sees the signal SIGINT, not an exit code. SIGTERM and SIGHUP stop it the same way, by their own signal. The aborted stage writes no lock entry.
- **A run stage stops at the next query, and writes no run file.** While a system is being built, the run rejects at once: the build gets the abort as its `signal`, and a build that ignores it is left behind and its scope is disposed of once it settles. The bin prints its line, and the process lives on while such a build holds a socket or a timer, and while a worker disposes of its scope; a second Ctrl-C ends it. Once the system is built, on one worker, the abort starts no further query, gives each retrieval in flight and each wait before a retry the abort, and rejects once they have settled (`InThread` and `Runner.answer` of `@capricious/run`, `packages/run/src/in-thread.ts` and `runner.ts`). With `--workers` above 1, the main thread posts the abort to each worker, which aborts its retrievals, disposes its scope and exits, and the run rejects once each worker whose system is built has exited (`OnWorkers`, `packages/run/src/on-workers.ts`, ADR 0004). Either rejection comes before the stage writes its run file (`runSystem`, `packages/stages/src/run-stage.ts`).
- **A second Ctrl-C ends the process at once**: the first one removes the listeners, so the second gets the default action. A run file is written with `durableWrite` of `@zukhruf/fs`, so the file is whole or absent, never cut, and it is on the disk before the run's journal is deleted (`runSystem`, `packages/stages/src/run-stage.ts`).
- **A judge stage stops waiting, and the batch goes on at the provider.** The next `judge` attaches to it and does not pay for it again. The replies that came stay in the journal, after a second Ctrl-C too ([A judge that stops](#a-judge-that-stops)).
- **A prune stops before the next file, and the next `prune` deletes the rest.** The files that it deleted stay deleted, and the stage that it was in keeps its lock entry. The bin prints `capricious: The process received SIGINT` on stderr and dies by SIGINT (2026-12-25, on a temporary root: a SIGINT after 58 `delete` lines, then a `prune` that deleted the rest and exited 0).

## Files of a root

A root holds its declared files and the bin's outputs, under the outDir (`./output` by default). Some outputs are data that no command can make again for free, and the rest are made again from them. This repo's `.gitignore` holds the lines for every root, under "Run files (runs/) are committed": `scores/`, for example, matches under the output folder of each one.

| Files                                                                                                                      | What they are                                                                                                              | In git                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capricious.config.ts`, the srcDir                                                                                         | the config and the declarations                                                                                            | commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `capricious.lock.json`                                                                                                     | the lock                                                                                                                   | commit. Its file lock, `capricious.lock.json.lock`, is a SQLite file held only while a run lasts: ignore it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `runs/<collection>/<split>/<system>.txt` and `<system>.json`                                                               | a run file and its speed record, with the model calls of its build and of each query                                       | commit, both: a comparison with a past version reads them from git at that revision (#7762), and its report needs the record ([ADR 0003](../adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md))                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `.journal/<collection>/<split>/<system>.<key>.jsonl` and `.journal/.gitignore`                                             | the journal of a run stage, keyed by the first 12 hex digits of its stage fingerprint, and the `*` that ignores the folder | ignore: the folder ignores itself. A run that stops resumes from its journal, which the stage removes once the run file and the speed record are written ([ADR 0009](../adr/0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md))                                                                                                                                                                                                                                                                                                                                                                                                         |
| `.journal/<collection>/<split>/judgments/<judge>.jsonl` and `.journal/<collection>/<split>/judge-checks/<judge>.jsonl`     | the paid replies of a judging, or of a judge check, that has not ended                                                     | ignore, as above, and never delete it: the next `judge` or `judge-check`, or a `confirm` for its held-out split's judge when no batch is recorded, writes its replies to judgments files, then removes it ([ADR 0018](../adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md))                                                                                                                                                                                                                                                                                                                                |
| `.journal/<collection>/<split>/judgments/<judge>.batch.json`, and the same under `judge-checks/`                           | the record of a judge's batch, or of a judge check's, that has not ended                                                   | ignore, as above, and never delete it: the next start finds the paid batch by it ([ADR 0018](../adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `judgments/<collection>/<split>/<judge>/*.json`, `judge-checks/<collection>/<split>/<judge>/*.json`                        | the judge's grades and its checks                                                                                          | commit: paid data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `agreements/<collection>/<split>/<judge>.json`                                                                             | the agreement of the judge's checks with the people's grades                                                               | commit or ignore: `judge-check` and `repro agreement:<collection>@<split>/<judge>` make it again, for free, from the committed checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `checks/<check>.json`                                                                                                      | the verdict of a check: the wrong answers of each mark, and the agreement of each part                                     | commit or ignore: `judge-check <check>` and `repro check:<check>` make it again, for free, from the committed judge checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `scores/<evaluation>/<split>/<system>.txt`, `scores/<evaluation>/<split>/unjudged/<system>.txt`, and their `@<blob>` files | the scores files and the coverage files                                                                                    | commit or ignore: `score` and `compare` make them again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `verdicts/<comparison>.json`                                                                                               | the verdicts file                                                                                                          | commit or ignore: `compare` makes it again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reports/<comparison>.html`                                                                                                | the report page                                                                                                            | commit or ignore: `report` makes it again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `decisions/<decision>/<split>.<key>.json`                                                                                  | the record of a held-out split that a decision confirmed                                                                   | commit: git keeps it, the split has no stage left and `confirm` prints the record, and `confirm` refuses another declaration, of any decision, while a record of the split's queries is in git's history (any branch, reflog included) or on disk ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). The key in its name is that of the split's data. A record that does not read, with no whole copy, still spends that data, and blocks each open confirm stage when no declared split has the data: never delete it, restore it from git or a backup ([Confirm a decision](./confirm-a-decision.md#things-to-know)) |

The bin does not write every output in Prettier's style: with no ignore file, `npx prettier --check apps/scifact/output` fails on each of the three verdicts files and passes the run files, the speed records, the judgments and the judge checks (Prettier 3.10.1, 2026-12-14); an agreement file with a short list of systems fails too (2026-12-15). A report page and a data folder of a collection's files (such as the README card of a Hugging Face dataset that `HfDatasetLayout` reads) are not in its style either (#8164). Prettier 3 skips what `.gitignore` ignores, but SciFact commits its agreement, so this repo's `.prettierignore` names `apps/*/output`. Formatting an output would change the bytes that the lock holds and that a decision's record must keep. A host that commits its outputs, or keeps a collection's files in its tree, adds its root's `data/` and `output/` folders to `.prettierignore`, as Meddit did:

```text
apps/backend/evals/*/data
apps/backend/evals/*/output
```

The bin writes these files, and no one edits them by hand, so Prettier has nothing to check there.

## Things to know

- **The bin never sends a judge's batch for you.** `judge` and `judge-check` send paid calls, and no other command sends one: `repro` runs a judge stage only when it would send no request: `repro <stage>` refuses one that would send, and `repro` with no stage holds it and names it in `manual stages held: <stages>`. `plan` only counts, and the count calls are free.
- **A script can call the same pieces.** Load the evaluation with `EvaluationLoader` ([Load declared evaluations](./load-declared-evaluations.md)), then call `Runner`, `HoleFilling`, and `DepthPool` and `RelevanceEvaluator` of `@zukhruf/evals/ranking` ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md#things-to-know)).
- **A grade carries over a rebuilt collection, pair by pair.** Each grade of a judgments file keeps its request, the SHA-256 of the batch request that the judge sent: the judge's model, its sampling, its settings and the prompt, UMBRELA's template with the query's information need (the string, or a record's `query`) and the passage's text in it. Each stage that fills the qrels renders the request of each judged pair from the collection as it is now, with the evaluation's judge and its model, sampling and settings, and a grade fills its hole only when the two requests are equal (`HoleFilling`, `packages/assessor/src/filling/hole-filling.ts`). So after a rebuild that changes one passage, `judge` grades only that passage's pairs again, and after a change of the judge's model, sampling or settings, every pair. Each grade's request records where it was made, so the file holds no snapshot (#8181); a file that still holds one reads as before. A judgments file written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of `@capricious/assessor`) stops the stage with one line, a `JudgmentsFileError`: `<file> is not a judgments file: judge.sampling: missing: … delete it and judge its pairs again`.
- **The filled qrels are no file.** The judge and score stages compute them in memory from the collection's qrels and every judgments file. `qrels` prints them ([Export an evaluation's filled qrels](./export-filled-qrels.md)).
