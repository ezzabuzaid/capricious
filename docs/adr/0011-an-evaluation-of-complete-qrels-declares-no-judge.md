# An evaluation of complete qrels declares no judge

Superseded in part on 2026-12-17 (#8252) for decisions 1 and 2's `TopicsLoader`. A collection that no one graded is a `CollectionLoader` of `NoGrades`; an unjudged evaluation declares a `CollectionLoader<Q, Splits, 'HumanGrades'>`, which the loader gives from `collection.peopleGraded()`, and the loader refuses one of `NoGrades` with `collection: has NoGrades, so it holds no grades: …` ([ADR 0012](./0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md)). The union of a judged and an unjudged evaluation and the rest of these decisions stay true.

Status: Accepted 2026-12-16 (backlog #8014, Tier 2 change 7).

Changed 2026-12-28 (#10705, [ADR 0023](./0023-one-loader-loads-each-kind-of-declaration-by-a-strategy.md)), decision 2: the strategy of an evaluation, `packages/declarations/src/evaluation.ts`, refuses these declarations, where the text names `evaluation-loader.ts`.

Changed 2026-12-18 (#9220 step C5, Ezz approved the design on 2026-12-18): the engine left `@capricious/cli` for `@capricious/stages` ([ADR 0013](./0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)). `NoJudgeError` is an error of `@capricious/stages`, thrown by `Root`. The engine's code that this record names under `packages/cli/src/` is under `packages/stages/src/`, and `stages.ts` is split into modules: `stages.ts` declares the stages and is the code that every stage lists, and the stage bodies are `run-stage.ts`, `judge-stage.ts`, `agreement-stage.ts`, `score-stage.ts`, `operands.ts`, `compare-stage.ts` and `confirm-stage.ts`. The pointers below name the new paths; what the record tells of the code as it was stays as written.

Decision-makers: Ezz, on the change and its design (2026-12-16, through the coordinating session): `Evaluation` becomes a union of a judged evaluation, with its pool and its judge, and one with neither, told apart by its judge, with no judge stage and a score of the collection's own qrels; the implementer session, on the rest from the evidence below.

Until this change `Evaluation` required `pool` and `judge` (`packages/declarations/src/declarations.ts`), so a root whose qrels are complete, with nothing to grade, declared a judge that no stage called: the fruit root of [Confirm a decision](../recipes/confirm-a-decision.md) declared "a stub that no stage calls", and the tiny roots of `packages/cli/src/config.test.ts` and `past-version.test.ts` declare one with a provider that sends nothing. A judge that is never called still names a folder of judgments that each score stage reads, its stages show in `plan`, and `judge <evaluation>` would send its batch.

The leaders score a run on the qrels alone, with no judge in the declaration:

- pytrec_eval's `RelevanceEvaluator(qrels, measures).evaluate(run)` and ir_measures' `calc_aggregate(measures, qrels, run)` take the qrels and the run; a document that the qrels do not hold counts as not relevant, and trec_eval's `unj` reports the share of the run they do not hold. `RelevanceEvaluator` of `@zukhruf/evals/ranking` follows them, as its documentation says.
- BEIR's `EvaluateRetrieval.evaluate(qrels, results, k_values)` and MTEB's retrieval tasks score each run on the dataset's qrels through pytrec_eval; neither has a judge.
- PyTerrier's `pt.Experiment(systems, topics, qrels, eval_metrics)` needs the topics and the qrels only.

A pool is how a judge gets its pairs (`DepthPool`, TREC's depth-k pool): it exists only to feed the judge, so an evaluation without a judge has no pool either.

## Decision

1. **`Evaluation` is `JudgedEvaluation | UnjudgedEvaluation`** (`declarations.ts`). Both declare the systems, the run depth and the measures. A judged evaluation declares a `CollectionLoader` or a `TopicsLoader`, `pool`, `judge` and an optional `budget`, as before. An unjudged evaluation declares a `CollectionLoader`, and has `pool?: never`, `judge?: never` and `budget?: never`, so `satisfies Evaluation` refuses a judge with no pool, a pool with no judge, a budget with no judge and a `TopicsLoader` with no judge: a collection that no one graded has no grade to score. The judge tells the two apart, and each reader narrows by it (`evaluation.judge === undefined`), never by an optional chain.
2. **The loader refuses the same declarations**, each with a `DeclarationError` line that names the field: `pool: is missing: …`, `judge: is missing: …`, `budget: is the most that a judge batch may cost, and the evaluation declares no judge`, and `collection: is a TopicsLoader, which holds no grades: …` (`evaluation-loader.ts`). A loaded evaluation is `JudgedLoadedEvaluation`, with the file of its judge, or `UnjudgedLoadedEvaluation`, with none.
3. **An unjudged evaluation has no judge, judge-check or agreement stage.** `groupCollectionJudges` groups only judged evaluations (`packages/stages/src/collection-judge.ts`), so the paid stages, the plan's estimates and `repro`'s refusal of a paid stage see none of it.
4. **Its score reads the collection's qrels as they are.** `filledCollection` returns the loaded collection with no judgments read, and its score, past-version score and confirm stages have no judgments input. A hole counts as not relevant, as in pytrec_eval.
5. **Its coverage is `Unjudged@<depth>`**, of the whole run, where a judged evaluation's is `Unjudged@<pool.depth>`, the top that the judge grades (`coverageDepth`). The score stage writes it and warns of a run above 0 as before, with `they count as not relevant, as <evaluation> declares no judge` in place of the judge command; `compare` and the report page show it beside the verdicts. The definition of the score and compare stages holds `depth` where a judged evaluation's holds `pool`, so the locks of judged roots stay as they are.
6. **`judge <evaluation>` and `judge-check <evaluation>` refuse it** with one line, `capricious: <evaluation> declares no judge`, and exit 1, running nothing (`NoJudgeError`, thrown by `Root` in `packages/stages/src/root.ts` and printed by `packages/cli/src/cli.ts`). `list` shows `no judge` in its place, and `list --json` gives the judge as `null`.
7. **Comparisons and decisions over it are unchanged**: they read the scores, and a decision's declaration hash holds no judge.

## Considered Options

- **Optional `pool` and `judge` on one type.** It lets a judge without a pool and a pool without a judge compile, and each reader would test both fields; the union makes those declarations unrepresentable.
- **A `judged: boolean` flag.** A flag beside fields that are valid only when it is set; the judge's presence already tells the two apart.
- **A judge kept as a stub.** It still names a judgments folder that every score stage reads, shows its stages in `plan`, and sends a batch on `judge`.
- **Coverage at the deepest cutoff of the measures.** A measure's cutoff is not part of `Measure`, so the bin cannot read it; the run depth is the top that every measure reads.
- **An unjudged `TopicsLoader` scored on no grades.** Every score would be 0, so it is refused, and the problem names the pool and the judge that grade it.

## Consequences

- A root whose qrels are complete, such as a BEIR or MTEB collection, declares its collection, systems, depth and measures and nothing else, and its `plan` shows run, score, compare, report and confirm stages only.
- Sparse qrels, such as BEIR's, grade only the relevant documents, so the coverage of such a root is above 0 and its score stage warns on every run, as the fruit root shows (`Unjudged@8 0.875`).
- The tiny roots of the tests still declare a judge where the test is of the judged path; the new tests declare none.

## Confirmation

Through the bin on temporary roots, 2026-12-16:

- `packages/cli/src/config.test.ts`: an evaluation of the tiny collection with no pool and no judge plans run, score, compare and report stages and no judge stage, `report` writes the same outputs as the judged root, each query's nDCG@10 is 1, and the coverage file holds `Unjudged@3`; `list` shows `no judge`, and `--json` `null`; `judge` and `judge-check` exit 1 with `capricious: tiny-eval declares no judge` and write no output; a judge with no pool, a pool with no judge, a budget with no judge and a `TopicsLoader` with no judge are each refused with the field's line.
- `packages/cli/src/past-version.test.ts`: a decision of an evaluation with no judge plans its run and confirm stages and no judge stage, and `confirm` ships `words` against `reverse`.
- `packages/declarations/src/declarations.test.ts`: `satisfies Evaluation` refuses each of the four declarations above, by `@ts-expect-error`.

Two mutations, each run against these tests and reverted: letting `judge`/`judge-check` through on an evaluation with no judge fails both refusal tests (exit 0 for 1); an unjudged coverage depth of `depth - 1` fails the score test (`Unjudged@2` for `Unjudged@3`).
