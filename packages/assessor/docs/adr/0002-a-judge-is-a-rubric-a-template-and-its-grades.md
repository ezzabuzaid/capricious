# A judge is a rubric: a template and its grades

Status: accepted by Ezz on 2026-12-14 (#8166): "one configurable judge prompt that takes the rubric text and its grade values (as UMBRELA's prompt_file, promptfoo's rubricPrompt, DeepEval's G-Eval rubric); UmbrelaJudge stays as its built-in preset; the 0-3 literals read the judge's grade values", and the shape `new RubricJudge({ template, grades })` approved in chat the same day. Amended by Ezz the same day (make illegal states unrepresentable): the judge is generic over its grades, so `new RubricJudge({ template, grades: [0, 1, 2] })` is a `RubricJudge<0 | 1 | 2>` whose `Graded`, answer schema and filled topics hold only 0, 1 or 2, and a grade of 7 does not type-check.

Changed 2026-12-18 (#9220 step C3, Ezz approved the design on 2026-12-18): the first Considered Option's reason holds, and the pair now lives inside the assessor as one type, not a third: `Judge` moved from `@capricious/declarations` into the assessor (`src/judging/judge.ts`), and `RoutedJudge` gives the model of each of its routes. `HoleFilling` takes `{ prompt, models }`, a `RoutedJudge` or its two fields, instead of the rubric and the models apart ([ADR 0004](./0004-a-judge-sends-on-its-routes-and-the-judge-check-is-the-assessors.md)).

Changed 2026-12-25 (#10293, Ezz approved the design on 2026-12-25): the method that reads a batch's results is `judged`, not `read`. `judged(prompts, routes, results)` gives one `JudgedReply` for each result as it arrives, a grade or the reason there is none, so a judging can keep each reply before it asks for the next (`JudgmentsJournal`, `src/judging/judgments-journal.ts`).

Until 2026-12-14 `Judge.prompt` of `@capricious/cli` took only `UmbrelaJudge` (`packages/cli/src/declarations.ts:29`), and UMBRELA's 0 to 3 was written into six places: the grade type and the answer schema (`umbrela-judge.ts`), the judgments file's schema (`judgments-file.ts`), the graded scale's top grade and the binary scale's `relevanceLevel: 1 | 2 | 3` (`grade-scale.ts`, `evaluation-loader.ts`), and the judge stage's count of each grade (`stages.ts`). Meddit's first comparison used a clinical rubric on 0 to 2, and to run in Capricious it had to take UMBRELA's 0 to 3; a clinical host may need its own rubric, such as "directly useful to a prescribing decision".

The leaders take the rubric from the user:

- **UMBRELA** (castorini/umbrela, `template_loader.py`) takes a `prompt_file` and requires it to hold the placeholders of its `REQUIRED_CUSTOM_PLACEHOLDERS`, `{examples}`, `{query}` and `{passage}`.
- **promptfoo**'s `llm-rubric` assertion takes a `rubricPrompt` that replaces its default grading prompt.
- **DeepEval**'s G-Eval takes a `rubric`, a list of `Rubric(score_range, expected_outcome)`, which bounds the scores the model may give and says what each means.

## Decision

- **`RubricJudge({ template, grades })`** of `@capricious/assessor` is the one judge prompt. The template holds `{query}` and `{passage}`, which each pair's query and passage fill in one pass. `{query}` is the query's information need: a string query itself, or the `query` of a host's record (`JudgedQuery`, `string | { readonly query: string }`), the field that `@zukhruf/retrieval` ADR 0013 names for whatever reads meaning; no other field of a record reaches the prompt, and a string query renders the prompt it rendered before records (capricious ADR 0005, #8168), so no request hash changed. `grades` are the scores the model may answer with, least first. The answer is the structured output `{ score }`, whose score is a literal union of the grades, so a reply off the grades does not fit the output and its pair is failed.
- **`UmbrelaJudge` is a preset**: `RubricJudge` with UMBRELA's zero-shot Bing template and the grades `[0, 1, 2, 3]`. There is one rendering path, one answer schema built from `grades` and one request hash. A judge file that declares `new UmbrelaJudge()` is unchanged.
- **A rubric that makes no sense is refused when it is built**, with a `RangeError` that names each problem: a template without `{query}` or `{passage}`, or grades that are empty, repeated, negative, not whole numbers or not least first. The type makes empty grades unrepresentable (`JudgeGrades<G>`, `readonly [G, ...G[]]`), and its union `G` types every grade the judge gives (`Graded<G>`, `Grades<G>`, `Judgments<G>`, the answer's `z.literal`, `FilledTopics<G>`); the constructor also refuses empty grades, since the bin loads a declaration without a type check, and the refusals that a literal type cannot express stay there. Grades are 0 or more because a pool marks a hole with -1.
- **The prompt id is `sha256:<hex>` of the template**, for every judge. The request a grade keeps stays the SHA-256 of `{ model, prompt, settings }` with the rendered prompt, so every grade of the committed judgments files keeps its request: `capricious qrels scifact-bm25` printed the same bytes before and after the change.
- **The grades are not in the request**, so `HoleFilling` makes a grade that the evaluation's judge cannot give a hole again, as it does for a changed request.
- **The scale reads the judge's grades.** A binary collection's `relevanceLevel` is a grade of the judge above its least; the evaluation's loader refuses another (`collection.scale.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2`), since the collection and the judge are declared apart. A graded collection's people grade on the judge's grades: `CollectionLoader` refuses only a grade below 0, since a collection names no judge, and `HoleFilling.fill` refuses a human grade that the judge cannot give.
- **The judgments file reads any whole grade of 0 or more**: a file does not name its judge's grades, so it reads `Judgments<number>`. `HoleFilling<G>` is where a file's grade becomes one of `G`: the judge's grade equal to it fills the hole, and a grade that is none of them is a changed pair.
- **The method that reads a batch's results is `read`**, since `grades` names the judge's grades now.

## Considered Options

- **The rubric and the model as one value of the assessor.** `prompts(collection, pairs, model)` and `new HoleFilling(judge, model)` take the rubric and the model apart. They stay apart: the assessor chooses no model (its README), and `Judge` of `@capricious/cli` already pairs the rubric with the model, the provider and the settings, so a third type would hold the same two values.
- **The grades in the request hash.** A judge that changes only its grades would then make every pair a hole again by its request. It would change the request of every committed grade, and the rendered prompt already says what each grade means; a grade that the judge cannot give is a hole again by the check above instead.
- **UMBRELA's prefix in the prompt id**, `umbrela qrel_zeroshot_bing sha256:<hex>`. It needs a name beside the template, a second field that only the preset fills. The judgments files written before 2026-12-14 keep that id, and no code reads it.
- **A template-literal type for `{query}` and `{passage}`.** A template read from a file, as UMBRELA's `prompt_file` is, is a `string`, so the constructor checks the value instead.
- **A slot for UMBRELA's `{examples}`.** Few-shot examples are part of a host's text, so they go into its template.

## Consequences

- A host declares its own rubric in its judge file ([Judge with your own rubric](../recipes/judge-the-pool.md#judge-with-your-own-rubric)).
- The judge stage prints the count of each of the judge's grades and the share at each grade above the least: for UMBRELA's 0 to 3 it adds `graded 3 or more`.
- A new judgments file of `UmbrelaJudge` names its prompt `sha256:<hex>`; the earlier files keep `umbrela qrel_zeroshot_bing sha256:<hex>`, the same hash.
- The lock's judge and score stages are stale once, as every change of the package's code makes them.
