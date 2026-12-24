# A judge sends on its routes, and the judge check is the assessor's

Status: Accepted 2026-12-18 (#9220 step C3; Ezz approved the design on 2026-12-18: "Go as shown").

Changed 2026-12-18 (#9220 steps C5.2 and C5, Ezz approved the design on 2026-12-18): the engine prints nothing. The stages emit `StagesEvent` data and `@capricious/cli` renders every line (`packages/cli/src/render.ts`), so in Pooling, folders and printing the lines are the bin's, rendered from the engine's events; the engine is `@capricious/stages` ([the repository's ADR 0013](../../../../docs/adr/0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)), and its `JudgeStage` strategy, `grading` and `checking`, is in `packages/stages/src/judge-stage.ts`.

Changed 2026-12-25 (#10293, Ezz approved the design on 2026-12-25): `RoutedJudge` has no `judgments(prompts, results)`. `judged(prompts, results)` gives one `JudgedReply` for each result as it arrives, and `judges` is the judge on each route, as a judgments file names it. `JudgingRoutes` makes one `Judgments` for each route that answered from the replies, and `JudgmentsJournal` keeps the replies of a judging that has not ended (`src/judging/judging-routes.ts`, `src/judging/judgments-journal.ts`).

Until 2026-12-18 the knowledge of a judge's request lived in `packages/cli/src/stages.ts`: the model of each route (`judgeModels`, `routeModel`), the batch's input for the judge's sampling (`batchOptions`, `callSampling`), the judgments of each route that answered, the selection of the judge check (`readSending`, `checkedGrades`) and the agreement of a check with people (`agree`, `packages/cli/src/agreement.ts`). `Judge` was a type of `@capricious/declarations`. The rule that keeps a grade, its request and a grade the judge can give, had two copies: `HoleFilling`'s and `checkedGrades`, with no ledger. ADR 0003's "the batch sends it" pointed into the bin, and the recipe [Judge the pool](../recipes/judge-the-pool.md) quoted its code.

## Decision

1. **`Judge` is the assessor's** (`src/judging/judge.ts`): `{ prompt: RubricJudge<G>, sending, sampling, maxOutputTokens? }`. Every part is the assessor's or `@zukhruf/batch`'s, and `@capricious/declarations` depends on the assessor, so the assessor cannot import the type. `@capricious/declarations` uses it for its own types; `@capricious/cli` re-exports it, so a root's judge file keeps `import type { Judge } from '@capricious/cli'`.
2. **`RoutedJudge` is a judge on the routes of its sending** (`src/judging/routed-judge.ts`). `models` is the `JudgeModel` of each route, in their order, with the judge's sampling as declared and the settings `{ providerOptions?, maxOutputTokens? }` with an absent key left out, so each grade's request hashes as before (ADR 0003). `prompts(topics, pairs)` renders on those models; `options(prompts, signal)` is the batch's input, a fixed sampling sending no temperature; `judgments(prompts, results)` gives one `Judgments` for each route that answered. It holds no `ProviderBatch` and never sends or estimates: the program builds the batch and passes `options`.
3. **One rule keeps a grade** (`src/judging/held-grades.ts`, internal): a grade holds for its pair while the judge sends the pair as the request it keeps and can give the grade, and one grade holds for a pair; two that hold one pair are a `TypeError` naming both. `HoleFilling.fill`, `JudgeCheck.unchecked` and `JudgeCheck.agreement` keep a grade by it, so the check's selection now refuses two checks that hold one pair, as the agreement did one stage later. The refusal of a graded collection's grade off the judge is one internal function too.
4. **`JudgeCheck` checks a judge against people** (`src/checking/judge-check.ts`). `unchecked(topics, pairs, checks)` is what a check sends; `agreement(collection, checks, ranking)` is kappa, alpha and tau of `@zukhruf/statistics`, which moved from `@capricious/cli` to the assessor. `Ranking` is `too-few` (its systems) or `ranked` (runs and measures), split at `rankingFloor`; a count on the wrong side is a `RangeError`. The statistics moved verbatim, so the agreement file keeps its bytes and key order.
5. **`HoleFilling` takes `Pick<RoutedJudge, 'prompt' | 'models'>`**, the same concept, so no third type repeats `Judge` (ADR 0002).
6. **`gradedCollection` is the assessor's**: the ranking of the agreement scores the collection of its judged queries, as `NoGrades.fill` of `@capricious/declarations` does, which imports it.

## What stays in the program

- **The estimate.** `JudgeEstimate`, `estimateJudging`, `estimated` and `pendingRequests` stay in `packages/stages/src/judge-stage.ts`: their states (`runs-stale`, `unreadable`, `not-counted`) and `plan --json` are the plan's, and `BatchEstimate` of `@zukhruf/batch` is the estimate itself.
- **Pooling, folders and printing.** `DepthPool`, the stage's folders, the pending batch, the budget and the lines the stages print are the engine's. Its two judge stages are a `JudgeStage` strategy, `grading` and `checking`, each composing these pieces.

## Consequences

- The `stagesModule` code fingerprint changes, so SciFact's judge, judge-check, agreement and score stages go stale once; their definitions do not change, and `repro` re-locks them in no-send mode with 0 requests.
- The duplicate's message no longer names the check folder.
