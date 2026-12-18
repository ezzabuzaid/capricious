# A judge declares its sampling, and each grade keeps its rationale

Status: Accepted 2026-12-17 (Ezz; shipped in ee1cc70, backlog #8014 change 8). Ezz decided the change on 2026-12-16 (#8014 change 8): a judge declares its sampling, the declaration is part of every request hash, each grade keeps the judge's rationale, with no backward compatibility ("no mercy"; "no backward compatibility": the judgments file has one shape, and a file of the old shape is refused). The shapes below, an optional `seed` and the rationale as a field of the structured reply, were chosen in the implementation, and Ezz accepted them with the ADR on 2026-12-17.

Changed 2026-12-18 (#9220 step C3, Ezz approved the design on 2026-12-18): "the batch sends it" lives in the assessor: the model of each route is `RoutedJudge.models` and the batch's input, with a fixed sampling sending no temperature, is `RoutedJudge.options` (`src/judging/routed-judge.ts`), no longer `judgeModels` and `batchOptions` of `packages/cli/src/stages.ts`. The request hash and the settings it holds are unchanged ([ADR 0004](./0004-a-judge-sends-on-its-routes-and-the-judge-check-is-the-assessors.md)).

Changed 2026-12-17 (#9082): a judge sends through `sending` of `@zukhruf/batch` (`new WaitForEnd(route)` or `new Failover([route, ...], stall)`, zukhruf #9062 and `@zukhruf/batch` ADR 0012), and its model, provider options and counter moved onto each `Route`. The request hash keeps this ADR's formula, `{ model, prompt, sampling, settings }`, computed with the model and the settings of the route that answered the grade; a grade fills its hole when its request equals the request of any route the judge declares, and the judge stage writes one judgments file for each route that answered. SciFact's first route is its model and settings of before, so its grades still fill.

Until 2026-12-16 a grade's request was the SHA-256 of `{ model, prompt, settings }` (ADR 0002), and `settings` held only what a judge declared: `providerOptions` and `maxOutputTokens` (`judgeModel`, `packages/cli/src/stages.ts`). No judge declared a temperature, and the batch sent none (`batchOptions`), so each reply was drawn at the provider's default, which the provider can change without a request changing: every grade would still fill its hole. SciFact's `umbrela-deepseek` declared only `maxOutputTokens: 4096`. A grade was `{ grade, request }`: why the judge gave it was lost, so a cell off the diagonal of the agreement's confusion matrix could not be read.

The leaders:

- **UMBRELA** sends `temperature = 0.0` and `top_p = 1` (castorini/umbrela `src/umbrela/gpt_judge.py:178-193`; its paper: "Temperature is set to 0, top p = 1"), and stores `reasoning` beside each `prediction` (`common_utils.py:145-154`).
- **OpenAI's score model grader** takes `sampling_params`: `temperature`, `seed`, `reasoning_effort` (`types/graders/score_model_grader.py:79-97`).
- **The AI SDK** (`ai` 7.1.5) carries `temperature?` and `seed?` on every batch request (`LanguageModelCallOptions`); its seed is used "if set and supported by the model".
- **autoevals** asks for `reasons` before `choice` and returns them as `metadata.rationale`; **Phoenix** keeps an explanation by default (`include_explanation`, "in accordance with best practices"); **promptfoo**'s grader answers `{ reason, pass, score }`; **MLflow**'s judges have a `rationale` output field.

The providers SciFact uses:

- `deepseek/deepseek-v4.1-flash-1017` on Morph, through `OpenRouterBatch` of `@zukhruf/batch`: OpenRouter's endpoint list for the model (2026-12-16) gives Morph `temperature` and `seed` among its supported parameters, and `@openrouter/ai-sdk-provider` sends both.
- `claude-haiku-5-5` through `anthropic.experimental_batch()`: `@ai-sdk/anthropic` 4.0.120 lists the model's sampling as `false`, so it drops a temperature with the warning "temperature is not supported by claude-haiku-5-5 and will be ignored", and it never sends a seed ("unsupported" for every Anthropic model).
- Haiku at `effort: 'low'` does not think on UMBRELA's prompt: its judging `8ba84b30` spent 198 output tokens on 40 calls, 4.95 a call, a bare `{ "score": n }`. DeepSeek's `13d98323` spent 186 a call, its reasoning. The structured reply holds the score alone in its text.

## Decision

- **`Sampling`** of `@capricious/assessor` is a discriminated union: `{ kind: 'temperature'; temperature: number; seed?: number }` for a model that takes a temperature, or `{ kind: 'fixed' }` for a model that fixes its own, such as a reasoning model that refuses one. `JudgeModel` holds it beside `model` and `settings`, and `Judge` of `@capricious/cli` requires it: the loader refuses a judge without it, `judge.sampling: is missing: declare { kind: 'temperature', temperature } …, or { kind: 'fixed' } …`. A fixed sampling has no temperature field, so a temperature that a model would drop cannot be declared for it.
- **The request holds it.** A grade's request is the SHA-256 of `{ model, prompt, sampling, settings }`, keys sorted, so a change of kind, temperature or seed makes every judged pair a hole again, as a change of model does. The judge stages' keys hold it too, so the lock makes them stale.
- **The batch sends it.** A temperature sampling sends `temperature`, and `seed` when it names one, with each request; a fixed one sends neither.
- **The seed is optional, not a sentinel.** No seed is a state of its own: the request asks for none and the provider draws its own, as the AI SDK and OpenAI model it, and the request records the absence. A required `seed: number | 'unsupported'` would make each judge state a fact about its provider that nothing checks, and Anthropic's case is already the `fixed` kind.
- **The rationale is a field of the structured reply.** `RubricJudge`'s output is `{ rationale: string, score }`, the rationale first, so the model writes why before it scores, as autoevals asks for reasons before the choice. `read` keeps it trimmed: a grade is `{ grade, request, rationale }`, and a reply whose rationale is blank is a failed pair, `the reply gives no rationale`. It is not in the request: it is what came back.
- **A judgments file has one shape.** The judge holds `sampling` and each grade holds a non-empty `rationale`. A file of the earlier shape is refused, never read with a default: `<file> is not a judgments file: judge.sampling: missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again`. `plan` does not stop on it: the judge stage's estimate is `pairs unknown: <the refusal>`.
- **SciFact's judges declare theirs.** `umbrela-deepseek` declares `{ kind: 'temperature', temperature: 0 }`, UMBRELA's temperature and no seed, as UMBRELA sends none; `umbrela-haiku` declares `{ kind: 'fixed' }`.

## Considered Options

- **The AI SDK's call settings in `settings`**, as the audit first proposed: `temperature?` beside `maxOutputTokens`. It keeps the undeclared state: a judge that names no temperature still sends the provider's default, and nothing says so.
- **The rationale from the model's reasoning** (its thinking, the AI SDK's reasoning parts). Haiku at low effort gives none (4.95 output tokens a call), a provider may hide it, and a non-reasoning model has none, so a grade would have a rationale only by chance, and the file would need a state for "no rationale".
- **A rationale optional in the file, a union with the old grade, or a version field.** Each keeps a second shape alive for files whose grades no judge can reuse: their requests hold no sampling, so every one of them is a hole again whatever the reader does. Ezz: no backward compatibility.
- **The output schema in the prompt id.** The schema, now `{ rationale, score }`, is sent with each request but is not in the request hash: it is the same for every `RubricJudge`, so only a change of this package's code changes it, and that change makes the judge stages stale through their code fingerprint. Its grades are in it, which ADR 0002 keeps out of the request.

## Consequences

- Every request changes once, so every root's judgments and judge checks are refused until they are deleted and judged again: a paid regrade of each root on adoption. SciFact's four files (`13d98323`, `8ba84b30`, `80900abe`, `e5708928`) are refused by every command that reads them: the score stage (with `compare` and `report` when they run it), the score of a past version, `confirm`, `qrels`, `judge`, `judge-check` and the agreement stage.
- A reply is longer by its rationale, so each judging pays more output tokens; Haiku's replies, which held a bare score, grow the most.
- The sampling's zod schema has two places, the evaluation's loader and the judgments file's reader, recorded in `packages/cli/docs/copied-code.md`.
