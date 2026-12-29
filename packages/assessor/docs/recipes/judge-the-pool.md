# Recipe: Judge the pool

**Use case.** The pool of SciFact's two runs holds 3,946 pairs, and 3,671 of them have no human grade. An LLM judge grades them, so that a document no one judged no longer counts as not relevant by default. To test the judge, the judge check has it grade the 339 pairs that SciFact's people graded, in the pool or not, and compares its grades with theirs. One judge: DeepSeek V4.1 Flash, in OpenRouter batches at the batch price, on a `Failover` of two routes: Ambient, then Sail Research, where the next route takes the pairs with no answer yet when a batch completes no new request for 60 minutes. Until 2026-12-12 it was Claude Haiku 5.5 with low effort, in one Anthropic Message Batch.

**What you need.** A loaded collection from stage 1 (`{ snapshot, scale, collection }` of `CollectionLoader.load(split)`), the `Pool` of stage 3a (`Pool` of `@capricious/collections`); `UmbrelaJudge` (or a `RubricJudge` of your own, [Judge with your own rubric](#judge-with-your-own-rubric)) and `JudgmentsFile` of `@capricious/assessor`; `ProviderBatch` of `@zukhruf/batch`; `OpenRouterBatch` of `@zukhruf/batch/openrouter`, with `@openrouter/ai-sdk-provider` installed; and an OpenRouter API key in `OPENROUTER_API_KEY`. The example is SciFact, this repo's example root (`apps/scifact`); its outputs and numbers below come from runs there, each with its date, while the bin was still named `retrieval-eval`.

## The steps

1. **`new Pool(qrels).select(which)`** gives the pairs to ask about: `'to-grade'` the pairs with a grade below 0 (`-1` in a pool that `DepthPool` makes), `'graded'` the pairs that have a grade (0 or more), or a list of `{ query, document }`. A listed pair that is not in the pool is refused with a `TypeError` that names it. With no pair, the program prints `0 pairs to grade` and ends: no batch, no request and no file.
2. **`new UmbrelaJudge()`** is the `RubricJudge` of UMBRELA's zero-shot Bing prompt (the `prefix_user` of castorini/umbrela's `qrel_zeroshot_bing.yaml`, less its last line, SHA-256 `b79b0657…a6ea`) and its grades, `[0, 1, 2, 3]`; the answer shape `output` is the AI SDK structured output `{ rationale, score }`, the rationale first so the model writes why before it scores, and the score one of the grades. It holds no model: the host chooses who answers. `await umbrela.prompts(collection, pairs, models)` fills the prompt with each pair's query text and passage (the document's title and text joined by a space, as the indexer joins them), with the pair's index as its id, reading each passage from the corpus, and gives each prompt's `requests`, one for each route of the judge in its order: the SHA-256 of the whole request on that route, `sha256:<hex>`, the JSON of `{ model, prompt, sampling, settings }` with the keys of each object sorted. `models` holds a `JudgeModel` for each route, the route's model, the judge's sampling and the settings that the route sends (`RoutedJudge.models`), as the judgments file records them, so a change of any of them makes every grade's pair a hole again. The judge stage renders the prompts once, from the texts of the collection's `judgeLayout` when it declares one, sends them, and gives the same prompts to `judged`, so each grade keeps the request of the route that answered it.
3. **`new ProviderBatch({ sending, progress, reference, interval, clock })`** of `@zukhruf/batch` sends the requests the way the judge's `sending` says (a judge whose `sending` is a `LocalBatch` sends one call for each request through it, and needs no `ProviderBatch`): `new WaitForEnd(route)` waits for the one route's batch to end, and `new Failover([route, route, ...], new NoNewCompletedFor(ms))` sends the pairs with no answer yet to the next route when the newest batch completes no new request for ms, and lets the stalled batch run on beside it (`@zukhruf/batch` ADR 0012). When a route refuses to start its batch, as Morph did with a 404 on 2026-12-17, the next route takes all of its pairs (`@zukhruf/batch` 0.8.641, `16fa21e`). Each `Route` is a batch API with its model, its provider options and, where the provider counts, its token counter; SciFact's routes are `new OpenRouterBatch({ provider: { only: [provider] } })` on Ambient, then Sail Research, with no counter. `progress` prints a line when a batch starts, stalls or ends (`batch <id> on route <n> (<model>) ended <status>`, then ` (<n> of <n> completed, <n> failed)` when the provider counts a failed request, then `: <message>` when it gives an error; an expired or cancelled batch ends as `expired` or `cancelled` on OpenRouter, and as `completed` on Anthropic, which counts its expired and cancelled requests as failed), a line when a route refuses to start its batch and the send goes on, `batch on route <n> (<model>, <provider>) refused: <message>; its pairs go to route <n+1>` (or `no route is left` on the last route; [What the commands print](../../../../docs/recipes/run-a-declared-evaluation.md#what-the-commands-print) says when the refusal of the only route or the last one has a line), a line when a start ends with no proof that nothing started, `batch on route <n> (<model>, <provider>): the outcome of its start is unknown: <message>; the send stops, and no other route starts: run capricious plan for the way out` (with `HTTP <status>: ` before the message when the status is below 400), and the counts of a running batch every 20th poll (10 minutes at 30 s), and each result carries the `Route` that answered it. Each request carries the judge's `maxOutputTokens` and its sampling: SciFact's `{ kind: 'temperature', temperature: 0 }` sends `temperature: 0`, as UMBRELA does, and a seed when the sampling names one; a `{ kind: 'fixed' }` sampling sends neither. Before it starts, it looks up the batch price of the model with genai-prices and refuses a model that has none with its `UnknownPriceError`, so nothing is paid for a model with no price. It then sends every request in one batch to `deepseek/deepseek-v4.1-flash-1017:batch` on the first route, sends the pairs with no answer yet in a new batch on the next route at each stall, waits until the batches end, and gives one result for each request; an answered result carries its `cost` in US dollars, or a `costError`. Each start is saved in the batch's record, `<judge>.batch.json` beside the judge's journal, before the provider is asked, and its batch once the provider answers, so a rerun after a crash attaches to the batch and pays nothing twice. A start with no batch may run, so a rerun refuses it with an `UnknownStartError` that says how to settle it.
4. **`umbrela.judged(prompts, routes, results)`** gives one reply for each result as it arrives, found by its id among the prompts sent, with the request of the route that answered it. The judge stage gives the replies to `JudgmentsJournal.keep`, which writes each one to the journal before it asks for the next: a reply in the structured output is a grade, kept as `{ grade, request, rationale }` with the rationale trimmed; a refused, cut or expired request, a reply that does not fit the output, or a reply whose rationale is blank, is a failed pair with its request and its reason. Each reply that was paid for has its tokens and its `cost`, each where it is known, and the judgments add them up and count the calls. A paid reply whose cost is not known keeps its grade, and the judgments count it as such ([A reply whose cost is not known](#a-reply-whose-cost-is-not-known)). The batch's record is deleted once the last reply is in the journal.
5. **`new JudgmentsFile(path).write(judgments)`** writes the grades of the journal into `<judgments folder>/<judging id>.json`, one file for each route that answered, with `judge`: the route's model, its sampling, its settings and the prompt, and the usage of its replies. The write is `durableWrite` of `@zukhruf/fs`: a crash during it leaves no file or the whole file, never a truncated one, and a power loss after it does not take the file back. The journal is deleted after the last file. It holds the ids of the files, so when the process dies before that, the next round writes the same files again ([ADR 0018](../../../../docs/adr/0018-the-judge-stage-keeps-each-paid-reply-in-a-journal-and-settles-it-at-the-next-start.md)).

## The program

`packages/stages/src/judge-stage.ts` holds the two manual stages of a split of a collection and a judge, each a paid round that a person starts: no other command runs them, and `plan` shows them as `hold`. The evaluations that declare one collection and one judge share the judge stage (`CollectionJudge`), and with the checks of that judge and split the judge-check stage (`CheckedJudge`, both in `packages/stages/src/collection-judge.ts`). Each reads what it sends with the `sending` of its `JudgeStage`, `grading` or `checking`. `grading` pools the runs of every evaluation of the judge stage ([recipe: Pool the runs to judge](../../../stages/docs/recipes/pool-the-runs-to-judge.md)) and selects the holes. `checking` reads no run: it takes every pair that the collection's qrels grade for the split, a 0 too, and drops each pair that a check holds with the same request. A collection of `NoGrades` has no judge-check stage, and neither has a split that a decision holds out. Each renders the prompts of its pairs once, then `grade` sends those prompts, into the folder the stage owns, `<outDir>/judgments/<collection>/<split>/<judge>/` or `<outDir>/judge-checks/<collection>/<split>/<judge>/` (`CollectionJudgePaths.from`, `packages/stages/src/paths.ts`). `judge <evaluation>` names any of those evaluations, and runs the stage of each split of its collection and its judge. The bin reads the provider's key with `--env-file`, as `node --env-file` reads one.

| Command                          | Stage                                       | Takes its pairs from                                                                                    | Pairs                                                                                                        | Writes into                                                                                        |
| -------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `npx nx run scifact:judge`       | `judge:scifact@test/umbrela-deepseek`       | the pool of the runs against the filled qrels, computed in memory, so only a pair no one graded is `-1` | `to-grade`                                                                                                   | `apps/scifact/output/judgments/scifact/test/umbrela-deepseek/`, which `score` reads                |
| `npx nx run scifact:judge-check` | `judge-check:scifact@test/umbrela-deepseek` | SciFact's human qrels, with no run                                                                      | `graded`: the 339 pairs that people graded, but each that a check holds with the request the judge sends now | `apps/scifact/output/judge-checks/scifact/test/umbrela-deepseek/`, which the agreement stage reads |

Both targets run `capricious` through `varlock run`, which gives `capricious` the key that `apps/scifact/.env.schema` names, and stops it when there is none. Store the key once with `npx keyring set dev-keys openrouter`, which asks for its value, or set `OPENROUTER_API_KEY` yourself.

With no judgments file the filled qrels are the human qrels, so the judge pools against them on a first round. A pair the judge failed stays a hole: the stage writes its files, then fails with an `IncompleteJudgingError`, exit 1, so it stays stale and the next round sends that pair again. With every pair graded, a stage that runs prints `0 pairs to grade`. The judge check reuses its grades the same way (#8278): `JudgeCheck.unchecked` renders the prompt of each graded pair once, and drops each pair that a file of the check's folder holds with that prompt's request and a grade the judge can give (the rule that `HoleFilling` keeps a grade by; two files that hold one pair are refused with a `TypeError`), so a second `judge-check` with nothing changed prints `0 pairs to grade` and sends nothing.

After the check, `judge-check` runs the automatic stage `agreement:scifact@test/umbrela-deepseek`, which costs nothing: it compares the check's grades with the people's, on the pairs whose grade the judge would give with the request it sends now (the same rule, `JudgeCheck.agreement`), and writes `apps/scifact/output/agreements/scifact/test/umbrela-deepseek.json` (`agree`, `packages/stages/src/agreement-stage.ts`; GLOSSARY "Agreement"). SciFact's people graded every pair 1, so its file is of kind `one-class`: the judge's true positive rate at relevance levels 1, 2 and 3, the share of the pairs that it graded the level or more, in place of a kappa ([recipe: Fill the holes](./fill-the-holes.md), "The tension with the check"). It is of `pairs` of the `gradedPairs` of the file: 339 of 339 since the check `47361cc4` of 2026-12-28, and 278 before it. No other stage reads the agreement: a judge of low agreement still fills the holes, and `score`, `compare` and `report` run as usual. Read it yourself before you trust the judge, or declare a check with a pass mark, on which `judge-check <check>` exits 0 or 3 ([recipe: Check a judge against a pass mark](../../../../docs/recipes/check-a-judge-against-a-pass-mark.md)).

```ts
async function grade(
  splitJudge: SplitJudge,
  prompts: readonly Prompt[],
  files: JudgingFiles,
  {
    signal,
    emit,
  }: { readonly signal: AbortSignal; readonly emit: Emit<StagesEvent> },
): Promise<void> {
  if (prompts.length === 0) {
    emit({ type: 'nothing-to-grade' });
    return;
  }

  const { routed, budget } = splitJudge;
  const unknownStarts = new Set<unknown>();
  const batch = newBatch(splitJudge, files.pendingBatch, (event) => {
    if (
      event.type === 'batch' &&
      event.progress.kind === 'refused' &&
      event.progress.outcome === 'unknown'
    )
      unknownStarts.add(event.progress.error);
    emit(event);
  });
  // One rendering: the batch is sent these prompts, and each grade keeps the
  // request of the route that answered it.
  const options = routed.options(prompts, signal);
  // The count is free and the batch is not: a budget is kept before the send.
  // A resumed batch is paid already.
  if (budget !== undefined) {
    const estimate = await batch.estimate(options);
    if (
      estimate.status === 'counted' &&
      estimate.cost.high.total_price > budget.usd
    )
      throw new OverBudgetError(shown(budget.file), budget.usd, {
        pairs: estimate.requests,
        inputTokens: estimate.inputTokens,
        maxOutputTokens: estimate.maxOutputTokens,
        low: estimate.cost.low.total_price,
        high: estimate.cost.high.total_price,
      });
    emit({ type: 'estimated', estimate: estimated(estimate, splitJudge) });
  }
  // A provider's batch deletes its record once its last reply is in the
  // journal, so from here the journal alone holds the judging.
  try {
    await files.keep({
      prompts,
      judges: routed.judges,
      replies: routed.judged(prompts, batch.send(options)),
    });
  } catch (error) {
    if (unknownStarts.has(error)) {
      const refusal = report(error);
      if (refusal.kind === 'operational')
        throw new StartOutcomeUnknownError(refusal.message, { cause: error });
    }
    throw error;
  }
  const failed = await settle(splitJudge, files, emit);
  if (failed > 0)
    throw new IncompleteJudgingError({ sent: prompts.length, failed });
}
```

`settle` writes the judgments files, deletes the journal, and gives the counts of each file that are named below.

### What `grade` checks before it sends

| Check                                                                                        | When                                                                                                                                                                                                                                                                                  | What happens                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no pair                                                                                      | always                                                                                                                                                                                                                                                                                | `0 pairs to grade`; no batch, no count, no file                                                                                                                                                                                                                             |
| the model's price                                                                            | always                                                                                                                                                                                                                                                                                | genai-prices has no price for the model: `UnknownPriceError`, one line, exit 1, nothing sent                                                                                                                                                                                |
| the estimate against the budget                                                              | an evaluation of the collection and judge declares a `budget` (so every route of its judge, or its `LocalBatch`, has a counter); for a judge check, a check of them can declare one too; the lowest one is kept (`budget` of `SplitJudge`, `packages/stages/src/collection-judge.ts`) | the counter counts each request (free calls); a high bound above the budget is `OverBudgetError`, one line that names the pairs, the input tokens, the most output tokens, both bounds and the budget, exit 1, nothing sent; else one line with the estimate, then the send |
| a batch that a stopped round started                                                         | an evaluation of the collection and judge declares a `budget`                                                                                                                                                                                                                         | `resumed`: no count, and the send attaches to the batch, whatever the budget, because that batch is not paid again                                                                                                                                                          |
| a saved start with no batch                                                                  | always                                                                                                                                                                                                                                                                                | its batch may run and cost money: `UnknownStartError`, one line that says how to settle it, exit 1, nothing sent                                                                                                                                                            |
| a recorded batch, or a start of one, beside a judge that now sends one call for each request | always, with a pair to send (`refuseUncollected`, which `judge` calls before `grade`)                                                                                                                                                                                                 | its calls could pay again for what the batch answers: `UncollectedBatchError`, one line that says how to settle the record, exit 1, nothing sent                                                                                                                            |
| no budget                                                                                    | no evaluation of the collection and judge declares one                                                                                                                                                                                                                                | no estimate: the requests are sent as before; `plan` still shows the estimate when every route of the judge, or its `LocalBatch`, has a counter                                                                                                                             |

The refusal is the message of `OverBudgetError` (`packages/stages/src/errors.ts`), with each cost to 4 decimals and the file of the evaluation or the check with the lowest budget named from the working directory:

```text
capricious: The stage "judge:<collection>@<split>/<judge>" failed: the cost of <pairs> pairs, <input tokens> input tokens and at most <output tokens> output tokens, is $<low> to $<high>, above the budget of $<budget> that <file> declares; nothing was sent
```

A budget beside a judge with a route, or a `LocalBatch`, that has no counter never reaches `grade`: the loader refuses it, because the cost of an uncounted send is not known before it is paid.

The judge is declared in `apps/scifact/src/judges/umbrela-deepseek.ts`: a `Failover` of two routes of `new OpenRouterBatch({ provider: { only: [provider] } })` of `@zukhruf/batch/openrouter` (it reads `OPENROUTER_API_KEY` itself), Ambient, then Sail Research, each on `deepseek/deepseek-v4.1-flash-1017:batch`, with `new NoNewCompletedFor(60 * 60_000)`, at `{ kind: 'temperature', temperature: 0 }`, at most 4,096 output tokens a reply, no counter, since OpenRouter has no count endpoint, and `UmbrelaJudge` as its prompt. Its evaluation declares no budget, which needs a counter. `grade` then prints the path of the judgments file, the id, the count of each of the judge's grades and of the failed pairs, one line for each distinct reason of the failed pairs with the number of pairs it covers (the most frequent first, at most 5, then how many more reasons there are), the share graded at each grade above the least or more (for UMBRELA's 0 to 3: 1, 2 and 3), the calls, their tokens and their cost.

**Output.** Run once since the judge moved off promptfoo (2026-12-09), on 2026-12-11, for the 40 holes at the end of this paragraph; this recipe does not show its printed lines. At the batch price, the tokens of the last full run (3,624,462 in, 803,650 out) cost $0.382, half of the $0.764 that promptfoo recorded at the normal price. Two older files in `apps/scifact/output/judgments/scifact/test/umbrela-haiku/` and `apps/scifact/output/judge-checks/scifact/test/umbrela-haiku/` were graded by the judge before this one (promptfoo, the full prompt and the reply parser); they were deleted on 2026-12-14 (fa4ace5, #8161), since their prompt can never match the current judge. They had moved from the repository's `judgments/scifact/test/` and `judgments/scifact/test/check/` on 2026-12-10 (#7756 B4), byte for byte, and into `apps/scifact/output/` the same day (47f513a), and into the folder of their collection and judge, `scifact/umbrela-haiku/`, on 2026-12-11 (#7862), byte for byte each time. DeepSeek V4.1 Flash's grades of the 40 pairs Haiku refused were removed on 2026-12-11 (Ezz), so those pairs were holes again (plan: 40 pairs, $0.0023 to $0.0432). On 2026-12-11 (Ezz's go) `judge` graded them: judging `8ba84b30-01a0-4d74-b268-5702a9148992` in `apps/scifact/output/judgments/scifact/test/umbrela-haiku/` (`4bb0218`), 18 pairs graded 0 and 4 graded 1, and 18 failed (`No output generated`: Haiku refused them again), so those 18 stay holes; 40 calls, 45,265 input and 198 output tokens, $0.00231275. The judge stage was then up to date, so `plan` estimated only `judge-check`.

On 2026-12-12 (`d31b9ca`) DeepSeek V4.1 Flash replaced Haiku as SciFact's judge, with its own folders, `scifact/umbrela-deepseek/`; SciFact no longer read Haiku's one remaining judgments file, `8ba84b30-01a0-4d74-b268-5702a9148992`. Its judge check `e5708928-1ec5-42ff-84e2-d9296e791b5f` graded the 277 pairs that people graded: 3 graded 0, 90 graded 1, 50 graded 2 and 134 graded 3, none failed; 277 calls, 204,088 input and 82,346 output tokens, $0.0186. A first check at `maxOutputTokens: 1024`, `80900abe-a6ae-4f4f-bd71-daab4f11b34b`, lost 6 pairs whose reasoning filled the limit, so the judge runs at 4,096. Its judging `13d98323-63eb-4b5c-9a70-253a40d1808c` graded all 3,664 holes: 1,927 graded 0, 1,611 graded 1, 97 graded 2 and 29 graded 3, none failed; 3,664 calls, 2,628,304 input and 683,139 output tokens, $0.1623.

On 2026-12-16 ([ADR 0003](../adr/0003-a-judge-declares-its-sampling-and-each-grade-keeps-its-rationale.md)) each judge declared its sampling and each grade began to keep its rationale. No file above held either, so `JudgmentsFile.read` refused each of them, and the four were deleted (`6d15376`). The same day (Ezz's go) DeepSeek V4.1 Flash, now at temperature 0, graded both again. Its judge check `f95026c0-bdd6-4737-850e-6c781ff73196` graded the 277 pairs: 1 graded 0, 102 graded 1, 46 graded 2 and 128 graded 3, none failed; 277 calls, 207,966 input and 89,454 output tokens, $0.0202. Its judging `cd9ad259-217b-4de9-ad46-1a9a90f03fd3` graded all 3,664 holes: 1,974 graded 0, 1,582 graded 1, 80 graded 2 and 28 graded 3, none failed; 3,664 calls, 2,679,600 input and 806,424 output tokens, $0.1908. Both stages were then up to date.

On 2026-12-17 (`7be5978`) Lucene BM25 reranked both runs, and the reranked top 10s held 267 pairs that no judging graded, so the judge stage was stale. The same day (Ezz's go, `9296827`) the batch on Ambient, the judge's first route since `c3adbe6`, graded the pairs in about 5 minutes: judging `4d9a9b56-1afc-4353-9ea3-1750bb096f3d` graded 215 pairs 0, 50 graded 1, 2 graded 2 and none 3, none failed; 267 calls, 162,737 input and 73,846 output tokens, $0.0161. The judge stage reads both judgings and is up to date. The judge check then graded the 1 pair that people graded and the rerank brought into the top 10s (Ezz's go): check `5b998dbe-c055-45d7-81d2-9de422ed239d` graded it 3, none failed, 1 call, $0.0000474; the other 274 pairs kept their grades of the same request. Both stages were then up to date.

On 2026-12-25 (`12aaa5c`, #8932) the judge check began to take its pairs from the collection's qrels, where it took only the graded pairs in the pool of the runs. SciFact's qrels grade 339 pairs, and the two checks hold 278 of them with the request the judge sends now, so the judge-check stage was stale with 61 pairs to send, until `judge-check` sent them on 2026-12-28 (`47361cc4`, $0.0057).

## Judge with your own rubric

A collection whose relevance UMBRELA's 0 to 3 does not say, such as a clinical one where a passage counts when it is "directly useful to a prescribing decision", declares a `RubricJudge` of its own in place of `UmbrelaJudge`, in its file of `judges/`:

```ts
import { anthropic } from '@ai-sdk/anthropic';
import { Route, WaitForEnd } from '@zukhruf/batch';

import { RubricJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

export default {
  prompt: new RubricJudge({
    template: [
      'Given a query and a passage, grade on 0 to 2 how useful the passage is to a prescribing decision:',
      '0 = the passage does not help the decision,',
      '1 = the passage is related but does not settle the decision,',
      '2 = the passage is directly useful to the decision.',
      '',
      'Query: {query}',
      'Passage: {passage}',
    ].join('\n'),
    grades: [0, 1, 2],
  }),
  sending: new WaitForEnd(
    new Route({
      api: anthropic.experimental_batch(),
      model: 'claude-haiku-5-5',
    }),
  ),
  // Haiku 5.5 refuses a temperature.
  sampling: { kind: 'fixed' },
} satisfies Judge;
```

- **The template** holds `{query}` and `{passage}`, which each pair's query, its information need (the string, or a record's `query`), and passage fill in one pass, as UMBRELA's own `prompt_file` must hold them (castorini/umbrela `template_loader.py`, `REQUIRED_CUSTOM_PLACEHOLDERS`; UMBRELA also requires `{examples}`, which a `RubricJudge` has no slot for: write any examples into the template). The prompt says what each grade means, as promptfoo's `llm-rubric` takes a `rubricPrompt` and DeepEval's G-Eval takes a `Rubric` of a `score_range` and its `expected_outcome`.
- **The grades** are the scores the model may answer with, least first: whole numbers of 0 or more, each once, since a pool marks a hole with -1. The answer is `{ rationale, score }`, its score a literal union of the grades, so a reply of 3 to a judge on 0 to 2 does not fit the output and is a failed pair. The judge's type carries them too: this judge is a `RubricJudge<0 | 1 | 2>`, so its `Graded<0 | 1 | 2>` cannot hold 3.
- **A refusal when it is built.** A template without `{query}` or `{passage}`, or grades that are empty, repeated, negative, not whole numbers or not least first, throw a `RangeError` from the constructor, all problems in one line. The evaluation that imports the judge does not load, and the bin prints the count, then names its file: `capricious: <n> of <m> evaluations do not load`, `<root>/src/evaluations/<evaluation>.ts has 1 problem:` and `- does not load: RangeError: A RubricJudge is refused: its template has no {passage}`.
- **Its sampling** is declared: `{ kind: 'temperature', temperature, seed? }` for a model that takes a temperature, the seed only where the provider takes one, or `{ kind: 'fixed' }` for a model that refuses one, such as Claude Haiku 5.5. A judge without it is refused by the loader, `judge.sampling: is missing: …`, so no grade depends on a provider's default temperature.
- **Its prompt id** is `sha256:<hex>` of the template, and each grade keeps its request, `{ model, prompt, sampling, settings }` with the rendered prompt and the model and settings of the route that answered it. A grade fills its hole while the judge sends the same request on one of its routes and can give that grade, so a route removed from the judge makes its grades holes again, so an edit of the template, or a grade the judge's grades no longer hold, makes the pair a hole again.
- **The collection's scale reads the judge's grades.** A binary collection's `relevanceLevel` is a grade of the judge above its least; the loader refuses another in the evaluation's file, `collection.grades.scale.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2`. A graded collection's people grade on the judge's grades; `HoleFilling.fill` refuses a human grade the judge cannot give with a `GradesOffJudgeError` that names each pair.
- **The judge stage prints the judge's grades:** `grades: 0 <n>, 1 <n>, 2 <n>, failed <n>`, then a line for each reason why pairs failed, `  <n> failed: <reason>`, the most frequent first and at most 5, then `  and <n> more reasons`, then `graded 1 or more: <n>/<all>; graded 2 or more: <n>/<all>`. A text of a provider or a model is read to 10,000 characters and prints as one line of at most 200, and `…` ends a first line of more than 200 characters, and one that others follow; the judgments file, whose path is printed above the grades, holds each reason whole, with its pair.

## Who answers lives on the route

A `Route` of `@zukhruf/batch` takes the model id and its provider options, next to the batch API it sends through (`@zukhruf/batch` ADR 0007 and ADR 0012). A request names its own `model` or `providerOptions` only to replace the batch's for that one request. So the host says who answers in one constructor for each route, and each request is only its question: an id and a prompt.

It cannot be one `anthropic('claude-haiku-5-5')` wrapped with `defaultSettingsMiddleware`: a batch request names its model by id and reads its settings from its own fields. In `ai` 7.1.3, `startBatch` builds each provider request as `{ modelId: request.model, options: { …, providerOptions: request.providerOptions } }`, so no `LanguageModel` or middleware takes part, and a middleware's settings would be lost. Anthropic's own API has the same shape: `messages.batches.create({ requests: [{ custom_id, params: { model, … } }] })`.

## The price of the tokens

Anthropic returns no price. A full raw Messages API response (2026-12-09, `claude-haiku-5-5`) has `usage` with token counts, `service_tier`, `inference_geo` and `speed`, and no cost field or cost header. A batch result holds the same Message (Anthropic: "`result.message` has the Messages API response"), and `@ai-sdk/anthropic` 4.0.118 reads no cost field. Anthropic reports money only in the Console and its Admin Usage & Cost API, per organization and per day. So the cost of one judging is its tokens times a price from outside, and the line that the bin prints says so: it ends with `at list price`. On a plan login nobody is charged that amount.

`@zukhruf/batch` prices each answered result itself, with `@pydantic/genai-prices`, and gives it a `cost`, or a `costError` when the price cannot be computed (its ADR 0009). genai-prices has Haiku's batch price when it is asked with `priceContext: { processing: 'batch' }`: $0.05 in and $0.25 out per million tokens, as Anthropic's batch page lists it; the probe of 2026-12-09, which passed no context, saw only the normal price. It prices each request on its own, so the cache rates and Haiku's tier for prompts over 100,000 tokens apply. Its normal price for the last full run's tokens is $0.7642712, the cost promptfoo recorded. A model genai-prices has no price for is never a cost of 0: the batch refuses it before it starts with `@zukhruf/batch`'s `UnknownPriceError`, one line that names the model and its provider (exit 1).

### A reply whose cost is not known

A provider can give a usage that genai-prices refuses, such as 50 cached input tokens above 10 input tokens, or no count of the input or the output tokens. `@zukhruf/batch` then gives the result a `costError` in place of its `cost` (its ADR 0009). The grade was paid for, so it is kept and never asked again. The line gives the cost of the other calls, and how many they are:

```text
3 calls: 30 input tokens, 3 output tokens, $0.0000015 (2 of 3 calls) at list price
```

The judgments file has that sum and, in `unknown`, the calls that lack the part: `"cost": 0.0000015, "unknown": { "cost": 1 }`. A script that adds up `.usage.cost` must read `unknown` too. When no call has a cost, the file has no `cost` and the line ends with `cost unknown`.

A count of tokens has the same form, `20 input tokens (2 of 3 calls)` or `input tokens unknown`. A count is not known when the provider did not give it, or gave a number that is not a whole number of 0 or more, such as -5. Some provider packages give 0 for a count that the provider left out; such a 0 is a count here.

## What happens underneath

| Step                                 | What happens                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the request id                       | the pair's index in `pairs`: Anthropic takes only letters, digits, `_` and `-` in a request id, and a SciFact document id would pass, but another collection's might not                                                                                                                                                                          |
| the answer                           | AI SDK structured output: Anthropic's native output format forces the reply into `{ rationale, score }`, so no reply parser runs; Morph, SciFact's provider on OpenRouter until 2026-12-17, enforced the schema with a system prompt it adds, not by constrained decoding (#7991 probe); how Ambient and Sail Research enforce it is not measured |
| a refusal                            | a `failed` result with its reason, as a failed pair; the other requests go on                                                                                                                                                                                                                                                                     |
| a reply that does not fit the output | a succeeded result with an `outputError`, which `judged()` gives as a failed reply with that reason; its tokens still count; a blank rationale is a failed reply too, `the reply gives no rationale`                                                                                                                                              |
| the wait                             | `@zukhruf/batch` polls the batch every 30 seconds; Anthropic ends every batch within 24 hours, most within an hour                                                                                                                                                                                                                                |
| a crash during the wait              | the next run finds the batch's record, `<outDir>/.journal/<collection>/<split>/judgments/<judge>.batch.json`, attaches to the same batch and pays nothing twice; the file is deleted once the last reply is in the journal                                                                                                                        |
| a crash while the replies come       | the journal holds the replies that came; the next run prints `<judge>: resumed with <n> of <m> requests answered`, attaches, and writes only the replies that the journal lacks                                                                                                                                                                   |
| a crash after the last reply         | with the batch's record gone, the next run writes the journal to its judgments files first, then sends only the pairs with no grade                                                                                                                                                                                                               |
| the cost                             | the sum of `cost.total_price` over the answered results that have a `cost`, which `@zukhruf/batch` gives from genai-prices at the batch price; a result with a `costError` is counted in `unknown.cost`                                                                                                                                           |
| a model with no price                | refused before the batch is sent, in one line that names the model and its provider; exit 1                                                                                                                                                                                                                                                       |

## The judgments file

```ts
// G is the grades of the judge that gave them; a file names no grades, so
// JudgmentsFile.read gives Judgments<number>.
type Judgments<G extends number> = {
  readonly id: string; // names the judging
  readonly judge: {
    readonly model: string; // 'deepseek/deepseek-v4.1-flash-1017:batch'
    readonly sampling: Sampling; // { kind: 'temperature', temperature: 0 }
    readonly settings: Readonly<Record<string, unknown>>; // { maxOutputTokens: 4096 }
    readonly prompt: string; // 'sha256:<hex>' of the judge's template; a file written before 2026-12-14 names UMBRELA's 'umbrela qrel_zeroshot_bing sha256:<hex>'
  };
  // query → document → { grade, request, rationale }, request the SHA-256
  // of the model, the sampling, the settings and the prompt sent,
  // 'sha256:<hex>'
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, Graded<G>>>;
  readonly failed: readonly {
    readonly query: string;
    readonly document: string;
    readonly request: string;
    readonly reason: string;
  }[];
  readonly usage: {
    readonly calls: number; // the requests that answered
    // each the sum of the calls that have it, absent when none does
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cost?: number; // US dollars
    // how many calls lack each part; absent when none lacks one
    readonly unknown?: {
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly cost?: number;
    };
  };
};
```

In the file a grade is `{ "grade": 2, "request": "sha256:<hex>", "rationale": "The passage states the dose…" }` and a failed pair is `{ "query", "document", "request", "reason" }`. A file has one shape: `JudgmentsFile.read` refuses a file written before judges declared their sampling with a `JudgmentsFileError` whose one line names the file and the fix, `<file> is not a judgments file: judge.sampling: missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again`. No default stands in for the missing sampling or rationale: its grades answer requests that no judge sends now.
