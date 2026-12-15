# Retrieval evaluation

Retrieval evaluation scores what a retrieval system returns for the queries of a test collection, against the collection's qrels. It then compares two systems on the same queries and tells whether the difference is beyond chance. Each stage writes a file that the next stage reads.

The examples name two roots that use these packages: SciFact, the example root of this repo in `apps/scifact`, and agent-backlog, whose root lives in the [agent-backlog repo](https://github.com/ezzabuzaid/agent-backlog), in `apps/eval`.

## Language

### Test collection

**Task**:
One job that a retrieval system does for its users, given as one test collection, as MTEB calls each of its datasets a task and scores each one on its own. Tasks are never averaged into one score: a system can do one job well and another badly (agent-backlog's `search` scores nDCG@10 0.04 on duplicate question retrieval and 0.19 on known-item search). The framework has no type for it: a root names a task's collection, its evaluation and its comparison after it, such as `collections/lookup-search.ts`, `evaluations/lookup-search.ts` and `comparisons/lookup-search-vs-today.ts`, and says what the task is in its README. That is the target shape of ADR 0006, where the dev and test splits of a task are one collection's splits, not a collection each: agent-backlog's root still declares a collection for each split, such as `collections/lookup-search-dev.ts`, until it migrates.
_Avoid_: Job (the user's word for it), exam

**Test collection**:
The corpus, the queries and the qrels of one eval, and whether its queries are documents of its corpus (`TestCollection` of `@zukhruf/evals/ranking`): topics with their qrels, each query of which the qrels judge. `CollectionLoader` (`packages/cli/src/collection-loader.ts`) reads the parts of one split with the split's layout from a file system, and gives the collection beside the snapshot they were read from and its grade scale (`LoadedCollection`); it refuses parts that do not agree, such as qrels that grade a document that the corpus does not hold, and a folder without its qrels file. The score stage scores a test collection: the human qrels filled with the judge's grades, or, of topics, the judge's grades alone, with only the queries that they judge (`filledCollection`, `packages/cli/src/stages.ts`).
_Avoid_: Dataset (the files on the Hugging Face Hub, before the loader reads them)

**Topics**:
The corpus and the queries of a collection, with no grade, and whether its queries are documents of its corpus (`Topics` of `@zukhruf/evals/ranking`, as trectools and PyTerrier's `get_topics()` name them). A system gets the topics of its collection, never its grades (`System`, `packages/cli/src/declarations.ts`). A collection that no one graded yet is declared as topics: `TopicsLoader` (`packages/cli/src/topics-loader.ts`) reads them with `layout(split).readTopics`, opens no qrels file, has no grade scale, and gives them beside their snapshot (`LoadedTopics`). Its runs are pooled first, every pooled pair a hole, and the judge's grades are its only grades, as given.
_Avoid_: Unjudged collection, empty qrels

**Corpus**:
The documents that a retrieval system searches, each one by its id, with a title and a text.

**Query**:
A question of the test collection, by its id: its text, or a record of the host's that the layout's `QueryFormat` reads from its row, such as a `QueryBundle` of `@zukhruf/retrieval` with keywords beside the question. A system's retriever gets it as read, and the judge reads its information need, the text or the record's `query` (ADR 0005). The collection keeps only the queries that its qrels grade, as BEIR and MTEB evaluate them (the layouts of `@zukhruf/evals/ranking`, since 149fb2a).

**Qrels**:
The grades of the test collection: for each query, the grade of each document that someone graded (query → document → grade, ranx's qrels map). A document that the qrels do not grade counts as not relevant in nDCG@10, MRR and R@100. SciFact's qrels are made by people and are binary: people graded a pair only when they found the document relevant (`packages/assessor/docs/recipes/fill-the-holes.md`).
_Avoid_: Labels (the papers' word for the grades of a person or of a judge)

**Grade**:
A whole number that says how relevant a document is to a query. SciFact's people give 1. A judge gives one of its own grades (`grades` of its `RubricJudge`, whole numbers of 0 or more, whose union types its grades: `Graded<0 | 1 | 2>` of a judge on 0 to 2 cannot hold 3), UMBRELA's judge 0 to 3. A judgments file does not name its judge's grades, so the grades it reads are any judge's until `HoleFilling` keeps those that the evaluation's judge can give. In a pool, -1 marks a hole.

**Grade scale**:
What the grades of a test collection's people mean, declared with the collection (`GradeScale`, `packages/assessor/src/filling/grade-scale.ts`, the third argument of `CollectionLoader`), so that one qrels holds one scale, as trec_eval, ir_measures and ranx read it, and ir_datasets declares in each collection's `qrels_defs`. Binary (`{ relevance: 'binary', relevanceLevel }`): 1 is relevant, and a judge's grade becomes 1 at the relevance level or more, else 0 (`gradeOnScale`, which the filled qrels and the agreement use); SciFact is binary at level 2. Graded (`{ relevance: 'graded' }`): the people grade on the judge's grades, such as TREC DL's 0 to 3, which is UMBRELA's, so a judge's grade stays as given, and each binary measure of the evaluation takes its `relevanceLevel`. `CollectionLoader` refuses a human grade outside the declared scale, one problem for each pair: 0 or 1 in a binary collection, 0 or more in a graded one, since a collection names no judge. `HoleFilling.fill` refuses a graded collection's human grade that the evaluation's judge cannot give (a `GradesOffJudgeError` that names each pair).
_Avoid_: Judge level (the judge grades on its own grades; the collection says what a grade means)

**Identical ids**:
A query that is also a document of the corpus, under the same id, as in a duplicate-question collection. A collection declares it with `ignoreIdenticalIds: true` in the fourth argument of `CollectionLoader`, which every collection gives, `ignoreIdenticalIds: boolean` (no default since b72d9c2; @zukhruf/evals' TestCollection holds it), as MTEB declares `ignore_identical_ids` for each retrieval task. `RelevanceEvaluator` of `@zukhruf/evals/ranking` then drops the query's own document from each ranked list before any measure, so the next document moves up one rank, as BEIR's `EvaluateRetrieval.evaluate(ignore_identical_ids=True)` does, and a run whose every document is its query's own scores 0 on each judged query, as BEIR's pytrec_eval scores a query with no results. `DepthPool` of `@zukhruf/evals/ranking` drops it too before it takes the top depth, so the judge never grades a query against itself (#7848). The flag is in the score stage's definition, so a change of it stales score.

**Snapshot**:
The name of the bytes of the whole file system that a test collection is read from (`fileSystem.snapshot()` of `@zukhruf/fs`, zukhruf fs ADR 0015): `hf://datasets/<name>@<commit>` for a Hugging Face dataset, since git already names the bytes of a commit, and `h1:` and Go's dirhash of every file for a folder. A judgments file does not name it: a grade holds for a collection by its request, not by the snapshot (ADR 0002, Changed 2026-12-14). The pool and the filled qrels are computed in memory, never written; the lock of a declared evaluation holds the snapshot and the `toJSON()` of the split's collection layout in each stage's definition, so a layout that reads other files for a split stales that split's stages (ADR 0002, ADR 0006). Each system searches the frozen snapshot, never a live store (`packages/run/docs/recipes/run-several-systems.md`).

**File system**:
Where the files of a test collection come from (`FileSystem` of `@zukhruf/fs`, the first argument of `CollectionLoader`): `DirFileSystem`, a folder on disk, or `HfFileSystem` of `@zukhruf/fs/hugging-face`, a dataset repository on the Hugging Face Hub at one commit. It opens a file by its name, and gives the snapshot of all its files.

**Collection layout**:
Which files of the file system a test collection is, and how its qrels are written (`Layout` of `@zukhruf/evals/ranking`), which reads and parses them. The second argument of `CollectionLoader` and `TopicsLoader` gives the layout of each split, `(split) => layout`. `new BeirLayout({ split })` reads BEIR's folder, which MTEB's copies on the Hub keep: `corpus.jsonl`, `queries.jsonl` and `qrels/<split>.tsv`. `new JsonQrelsLayout()` reads ranx's `qrels.json` in place of the TSV file. `new HfDatasetLayout({ subset, split })` reads one subset and split of a Hugging Face dataset repo, by the configs its `README.md` names under MTEB's names (`<subset>-corpus`, `<subset>-queries`, `<subset>-qrels`, or with no subset `corpus`, `queries` and `default`), and its `write` adds a subset and split to such a repo; both example roots read through it.

**Split**:
One part of a test collection's queries and qrels, by name, such as `dev` and `test`, which a collection declares as MTEB's tasks declare `eval_splits`: `splits` in the fourth argument of `CollectionLoader` and `TopicsLoader`, one or more, each a layout of the second argument (ADR 0006). The splits share the file system, the grade scale and `ignoreIdenticalIds`. Each split is run, judged and scored apart: its stages carry it after `@`, as DVC names a stage of a `foreach` (`run:<collection>@<split>/<system>`, `judge:<collection>@<split>/<judge>`, `score:<evaluation>@<split>`), and its outputs have folders of their own (`runs/<collection>/<split>/`, `judgments/<collection>/<split>/<judge>/`, `scores/<evaluation>/<split>/`). A split names a stage, a folder and a part of a glob, so it takes a system key's characters, letters, digits, `_`, `.` and `-`, is not `.` or `..`, and is declared once. A comparison compares the scores of one split: the one it names in `split`, needed when its evaluation's collection has more than one; the type of `Comparison` holds the collection's split names, so a missing or unknown split does not type-check. A split that a decision holds out is run, judged and scored by the decision's stages only (see Held-out split). A held-out set with a corpus of its own, such as Meddit's holdout, is a collection of its own, not a split.
_Avoid_: Subset (a Hugging Face config, which a layout names apart), a collection for each split

### Runs

**Retrieval system**:
A ready `Retriever` of `@zukhruf/retrieval`, by its name: a query in, as the collection's layout read it, passages out, best first (`RankedPassage`; a scored list fits, and its scores are not read). `Runner` only asks it. A system file default-exports a `System`: a function from the test collection to the retriever, which indexes the corpus itself and puts what it holds (an index) on the scope that the caller disposes after the run (`apps/scifact/src/systems/*.ts`, `packages/cli/src/declarations.ts`).

**Evaluation**:
What makes the scores, declared in one file of the srcDir's `evaluations/`: the collection, the systems by name, the run depth, the pool depth, the judge and the measures (`Evaluation`, `packages/cli/src/declarations.ts`). `EvaluationLoader` loads it by its file's name and checks each field by its shape (`apps/scifact/src/evaluations/scifact-bm25.ts`, ADR 0002).

**Comparison**:
A question about one evaluation's scores, declared in one file of the srcDir's `comparisons/` before the scores exist: the evaluation it imports, the design (`many-to-one`: a baseline, its changes, a primary measure and secondary measures; `all-pairs`: the systems and the measures; each system now or a past version) the test's resamples and seed, and the split whose scores it compares, which a collection of more than one split needs (`Comparison`, `packages/cli/src/declarations.ts`). `ComparisonLoader` loads it by its file's name, finds its evaluation by the module it imports, and checks what the type cannot (`apps/scifact/src/comparisons/porter-vs-unicode61.ts`, ADR 0002).

**Decision**:
A confirmatory comparison, declared in one file of the srcDir's `decisions/` before its held-out scores exist (`Decision`, `packages/cli/src/declarations.ts`, ADR 0007): the evaluation it imports, the selection split, and `confirm`: the held-out splits, the baseline, the change once it is picked, and the rule, `DecisionRule` of `@zukhruf/evals` (success measures, guardrails with their margins, secondary measures); and the test's resamples and seed. Its confirmation of each held-out split gives `ship` or `dont-ship`, the Decision of `@zukhruf/evals` (`decideRuns`, evals ADR 0020), and `capricious confirm <decision>` exits 0 when every split ships and 3 when one does not. `DecisionLoader` loads it by its file's name and checks what the type cannot. A decision's name is no evaluation's and no comparison's.
_Avoid_: Confirm comparison, pre-registered comparison (a comparison that only a comment guards)

**Selection split**:
The split of a decision's collection on which the systems are explored and the change is picked (`selection` of a decision), by its scores as any comparison reads them. It is no decision's held-out split. While a decision's change is not set, its confirm stages are blocked with the leader on the selection split by the rule's first success measure, else its first guardrail.
_Avoid_: Dev split (a split's name, which a root chooses), tuning set

**Held-out split**:
A split that a decision names in `confirm.splits`, one or more, none of them the selection split. It is the data's, held out by its key (the collection's snapshot and the split's layout), not by the collection file's name: no evaluation over a collection of that key runs, judges or scores it, and a comparison of it or `qrels` of it is refused; only the decision's stages run its baseline and its change on it, judge their pool and confirm the change, and none runs before the change is set (ADR 0007). Its first confirmation is final, and spends its queries: a confirmation of any split that shares one of them under another declaration, by the same decision or any other, is refused (see Confirmation).
_Avoid_: Holdout (in GrowthBook, Statsig and LaunchDarkly, a population held back from features), test set (a split's name)

**Confirmation**:
The one confirmation of a decision's change against its baseline on one held-out split, under the rule declared before: the manual stage `confirm:<decision>@<split>`, which scores the two runs on the split in memory, decides with `decideRuns`, and writes the record `decisions/<decision>/<split>.json`: the Decision JSON of `@zukhruf/evals` and a `confirmation` key with the collection and the split, the split's snapshot key, `declaration`, `queries`, the commit of `HEAD` and `foreknowledge`, the splits of the data that had scores before it. `declaration` is the SHA-256 of the canonical JSON (RFC 8785) of what the decision declares for the split (its evaluation, collection, selection split, the held-out split, baseline, change, rule and test; a comment or a reflow of its file, or another held-out split added beside it, changes nothing), never a name or a path; `queries` is a digest of each query of the split. The bin reads every record of every decision of the repository, whatever its root or outDir, in git's history on any branch (a reflog's too, until gc) or on disk under the repository's top, dot folders included (outside git, on disk under the root). A record of the split's own declaration and snapshot key is its confirmation, final: the split has no stage left, `confirm` prints the record and runs nothing, and an edited system changes nothing in it. Other data (more grades, new documents) runs the split's stages again, and the confirm stage then prints the record of its own declaration and queries, and writes nothing. Else a record whose queries meet the split's spent them, and the confirmation is refused: a new rule or a new change needs a new held-out split. A confirmation that fails writes nothing and spends nothing.
_Avoid_: Verdict (of one measure of a comparison), unlock

**Config**:
What a root's optional `capricious.config.ts` default-exports (`Config`, `packages/cli/src/config.ts`): the srcDir, the folder of `collections/`, `systems/`, `judges/`, `evaluations/`, `comparisons/` and `decisions/` (default `./src`), and the outDir, the folder of `runs/`, `scores/`, `judgments/`, `judge-checks/`, `agreements/`, `verdicts/`, `reports/` and `decisions/` (default `./output`, as Astro's `outDir` defaults to `./dist`), each absolute or relative to the root, as Astro's `srcDir` and `outDir`. The root is the folder that `--root` names: it holds the config and the lock, and the outDir stays under it, because the lock records each output by its path under the root. Every command reads the config once (ADR 0002).

**Run**:
What a retrieval system returned for every query of a test collection: for each query, the documents that its passages come from (each passage's `source`), each once, in the order of their first passages (MaxP), each scored by its place: the document in place `i` of `n` (from 0) scores `n - i`, so the run keeps the system's order, its ties too (`Run` of `@zukhruf/evals/ranking`, which `Runner` of `packages/run/src/runner.ts` builds). The run has the system's name.

**Run file**:
A run in TREC's run format: one line for each document, `query Q0 document rank score name` (`new TrecRun().stringify(run)` and `new TrecRun().parse(text, { name })` of `@zukhruf/evals/ranking`, the caller naming the run; a run that answered no query is a file with no line). It orders each query's documents as trec_eval does, by score from the highest, ties by the greater document id, and a read drops the rank, as trec_eval reads a run. The score column is the place score of the run, so trec_eval's order is the system's (#8129).

**Speed record**:
The speed of a run, which TREC's run format has no room for: `runs/<collection>/<split>/<system>.json` beside the run file, with `build` (a `Call` of `@zukhruf/evals`: the ms of the system's factory and `calls`, the model calls of every worker's factory, or `{ replayed: true }`), `workers` (the worker threads that answered the queries, `--workers`, ADR 0004), `concurrency` (the retrieves in flight in each worker), `wallMs` (the ms of the whole run), `latencyMs` (the ms of each query's retrieve, by query id) and `calls` (the `ModelCall`s of `@zukhruf/evals` that each query's retrieve made through the AI SDK, by query id; an empty list for a query that made none, #8119). A record written before #8119 holds no `calls` and reads as a run of no model call. The run stage writes it as a second output; `report` reads it and `score` never does, so timing noise stales no score; percentiles and queries a second are derived when the report reads it, never stored (ADR 0003, #8093).

**Depth**:
How many documents of a ranking a stage takes for each query. `Runner({ depth })` asks each system for that many passages (100 for SciFact), so a system that gives several passages of one document ranks fewer documents. `DepthPool({ depth })` takes each run's top documents to that depth (10 for SciFact).

### Judging

**Pool**:
The pairs that runs returned within a depth for each query of a snapshot, as a qrels map: a pair that people graded keeps its grade, and a hole has -1. A pair outside the pool is absent (`Pool` of `@zukhruf/evals/ranking`). It is pooled from topics (`DepthPool.pool(topics, runs)`): `TopicsWithQrels` (a test collection is one) keeps its grades in the pool and marks every other pooled pair a hole, and each pair of plain topics is a hole, so a collection can be pooled before any grade, as TREC pools its runs before its assessors judge.

**Depth-k pool**:
TREC's pool: for each query, the union of every run's top k documents, in the run's order, after the query's own document leaves the run when the collection ignores identical ids (`DepthPool` of `@zukhruf/evals/ranking`).

**Pair**:
A query and one of its documents.

**Hole**:
A pair of the pool that no one graded. Its grade in the pool is -1; trec_eval reads every negative grade as in the pool but not judged (`Pool` of `@zukhruf/evals/ranking`). A judge grades the holes; a hole that the judge could not grade stays a hole, and the scorer reads it as not relevant. A graded pair whose query text, passage text, or judge model, settings or prompt changed since its grade is a hole again: the judge sends it as another request than the grade's; so is a pair whose grade the judge's grades no longer hold (`changed` of `HoleFilling.fill`).
_Avoid_: Unjudged pair (trec_eval's `unj_k` counts every document that the qrels do not grade, also one outside the pool)

**Judge**:
The prompt and the model that grade a pair in place of people. The prompt is a `RubricJudge` (`packages/assessor/src/judging/rubric-judge.ts`): a template that holds `{query}` and `{passage}`, as UMBRELA's `prompt_file` does, and the grades that the model may answer with, its structured `{ score }` a literal union of them; it holds no model. The judge's type carries its grades: `new RubricJudge({ template, grades: [0, 1, 2] })` is a `RubricJudge<0 | 1 | 2>`, and `UmbrelaJudge` a `RubricJudge<0 | 1 | 2 | 3>`; `Judge` of `@capricious/cli` takes a `RubricJudge<number>`, since the bin runs any judge's grades. `UmbrelaJudge` is the `RubricJudge` of UMBRELA's zero-shot Bing prompt (castorini/umbrela at e2c4e412, `qrel_zeroshot_bing.yaml`) and its 0 to 3 (`packages/assessor/src/umbrela/umbrela-judge.ts`); a host with its own rubric declares a `RubricJudge` (`packages/assessor/docs/recipes/judge-the-pool.md`, Judge with your own rubric; assessor ADR 0002). SciFact's judge asks DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1017:batch`, at most 4,096 output tokens), in one OpenRouter batch that Morph runs, through `ProviderBatch` of `@zukhruf/batch` and `OpenRouterBatch` of `@zukhruf/batch/openrouter` (`apps/scifact/src/judges/umbrela-deepseek.ts`, and `grade` of `packages/cli/src/stages.ts`). It has no token counter, so SciFact's evaluation declares no budget. A judge is the default export of one file of a root's `judges/`, and the name of that file names it, as a collection's file names the collection. Its grades of a collection are in the outDir's `judgments/<collection>/<split>/<judge>/` (`CollectionJudgePaths.from`, `packages/cli/src/paths.ts:23-51`), and every evaluation that declares that collection and that judge shares them (`CollectionJudge`, `packages/cli/src/stages.ts:130-160`).
_Avoid_: Judges (for the people who graded the qrels)

**Judgments**:
What one judging gave for the pairs it was asked about: the grades as a qrels map, each grade with its request, the failed pairs with their requests and reasons, the calls and their tokens, and their cost (`Judgments`, `packages/assessor/src/judging/judgments.ts`). It names the judge: the model, its settings and the prompt.

**Request**:
The SHA-256 of the whole batch request that the judge sent for one pair, `sha256:<hex>`: the JSON of `{ model, prompt, settings }` with the keys of each object sorted, where `model` and `settings` are the ones a judgments file records for its judge and `prompt` is the judge's template, which the judge's prompt id names, with the query's information need (the string, or a record's `query`) and the passage's text in it (`request` of `Prompt`, `RubricJudge.prompts`, given the `JudgeModel`). The judge's grades are not in it. Each grade of a judgments file keeps it, and a grade fills its hole only while the collection and the evaluation's judge send the pair as the same request and the judge can give that grade, so a grade carries over a rebuilt collection when its texts are unchanged, and no grade carries over a change of the judge's model or settings (`HoleFilling`, ADR 0002, Changed 2026-12-14).
_Avoid_: Snapshot (names the whole collection's bytes, not one pair's prompt)

**Estimate**:
What a judge stage would send and pay, known before it pays: the pairs, their input tokens as the provider's own count endpoint counts them (free calls), and the cost from no output (low) to each reply's `maxOutputTokens` (high), at the batch price (`estimate()` of `ProviderBatch`, `@zukhruf/batch` ADR 0010). Only a judge that declares a token counter (`counter`) has one; `plan` shows it on each stale judge stage whose runs are up to date (`estimateJudging`, `packages/cli/src/stages.ts`). A batch that a stopped judge started is `resumed`: nothing new is paid. A judge stage pools every evaluation of its split and judge, so it keeps the lowest budget that one of them declares (`CollectionJudge.budget`, `packages/cli/src/stages.ts:175-185`).
_Avoid_: Cost (the paid sum that the judgments file records after the batch)

**Budget**:
The most, in US dollars, that one `judge` or `judge-check` batch of an evaluation may cost at its estimate's high bound (`budget` of `Evaluation`, `packages/cli/src/declarations.ts`). The evaluation declares it, because its pool sets how many pairs a batch holds; only beside a judge with a counter, because an uncounted batch's cost is not known before it is paid. Above it, the stage refuses in one line and sends nothing (`OverBudgetError`, `packages/cli/src/errors.ts`). A budget is a limit, not a go: a person still starts each judging. One judge stage serves every evaluation of its split and judge, so the lowest budget that one of them declares applies to its batch (`CollectionJudge.budget`).

**Judge check**:
The judge grades the pairs that people graded, so that its grades can be compared with theirs: the manual stage `judge-check:<collection>@<split>/<judge>`, which `capricious judge-check <evaluation>` runs for each split of the evaluation's collection and its judge (`pool.select('graded')`, less each pair that a check of the folder holds with the request the judge sends now), writes the outDir's `judge-checks/<collection>/<split>/<judge>/<id>.json`, which the agreement stage reads. SciFact has no human "not relevant" grade, so the check shows only how often the judge finds a relevant document (`packages/assessor/docs/recipes/fill-the-holes.md`).

**Agreement**:
How far a judge's check grades agree with the people's grades of the same pairs: the automatic stage `agreement:<collection>@<split>/<judge>`, which `capricious judge-check <evaluation>` runs after the check, for a collection that people graded (`agree`, `packages/cli/src/stages.ts`; `packages/cli/src/agreement.ts`). It reads the `*.json` of the check's folder, and counts only a grade that the judge would give with the request it sends now (`checkedGrades`, the rule of the check's reuse and of `HoleFilling`), so a check made with other settings counts for nothing; a pair that two checks hold with that request is refused. It writes the outDir's `agreements/<collection>/<split>/<judge>.json`, outside the check's folder, since the engine refuses an output inside another stage's output, and prints it in two lines. Its kind follows the people's grades: `graded` (people of a graded collection who gave more than one grade: the matrix of people's grade by judge's grade, Cohen's kappa with quadratic weights, the unweighted kappa at each grade of the judge above its least with both sides made 0 or 1 there, and Krippendorff's ordinal alpha), `binary` (people of a binary collection who gave 0 and 1: the matrix, and the kappa of the people with the judge's grade made 0 or 1 at each level, beside the collection's own level), or `one-class` (people who gave every pair one grade, as SciFact's 1: the count of each judge grade and the share of the pairs the judge graded each grade or more, `recallAt`, since kappa is 0 by construction there). The statistics are `CohenKappa`, `KrippendorffAlpha` and `kendallTauB` of `@zukhruf/statistics`, equal to scikit-learn, krippendorff and SciPy (statistics ADR 0008); a kappa with no value is `null`. People of a graded collection who gave a grade that the judge cannot give are refused in one line that names each such pair and the judge's grades (`GradesOffJudgeError`, `gradesOffJudge` of `@capricious/assessor`, as `HoleFilling` refuses them). When no check holds a current grade of a pair that people graded, as when the pool of the runs holds no such pair, the file is `{ "kind": "no-pairs" }` and the stage prints one line. Before the first `judge-check` of the collection and the judge, the check's folder does not exist: `plan` shows the stage `blocked` with `no judge-check yet, … : run capricious judge-check <evaluation>`, and `repro` of it fails with that line (`NoJudgeCheckError`). `ranking` holds, for each measure of the evaluations that pool the collection and the judge, Kendall's tau-b and its p of the systems' mean scores under the people's grades and under the judge's grades of the same pairs, put on the collection's scale; with fewer than 5 systems it is `{ systems, tooFew: true }`. The floor of 5 is capricious's own, not a standard (`rankingFloor`).

**Relevance level**:
The least grade that counts as relevant: trec_eval's `-l`. A binary collection declares it in its grade scale as a grade of the evaluation's judge above its least, which the evaluation's loader checks (`collection.scale.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2`): a judge grade of the level or more becomes 1 in the filled qrels, and a lower one becomes 0. SciFact uses level 2, TREC DL's level for UMBRELA's 0 to 3 scale (`HoleFilling`, `packages/assessor/src/filling/hole-filling.ts`, reads the collection's scale). A graded collection's qrels keep the judge's grades, and each binary measure of `@zukhruf/evals/ranking` takes the level as `relevanceLevel` (ranking ADR 0005).

**Filled qrels**:
The human qrels with the holes that a judge graded, each judge grade on the collection's grade scale: mapped to 1 or 0 at the relevance level of a binary collection, as given in a graded one (`HoleFilling.fill` returns `{ qrels, outside, changed }`, the filled qrels and the judged pairs left out of them). A human grade always wins, so a judge grade of a pair that people graded is skipped (Upadhyay et al. 2024, Eq. 1). A judged pair whose query is not one of the collection's queries, or whose document is not in its corpus, is not in the filled qrels: the stages that fill them print one stderr line for each judgments file that holds such pairs. A grade whose request the judge no longer sends for its pair is not in the filled qrels either, and its pair is a hole again, with one stderr line for each judgments file. `capricious score <evaluation>` scores the runs on the filled qrels only (ADR 0001), computed in memory from every judgments file of the evaluation's collection by its judge, in `judgments/<collection>/<split>/<judge>/`.

### Scoring and comparing

**Measure**:
A number that a run gets on one query from the qrels. The score stage gives each run the mean of each measure over the judged queries (`RelevanceEvaluator` of `@zukhruf/evals/ranking`, in `score` of `packages/cli/src/stages.ts`).

**nDCG@10**:
Normalized discounted cumulative gain of the first 10 documents (`NormalizedDcg({ k: 10 })` of `@zukhruf/evals`). It is the primary measure of SciFact.

**MRR**:
Mean reciprocal rank: 1 divided by the rank of the first relevant document (`ReciprocalRank` of `@zukhruf/evals`).

**R@100**:
Recall of the first 100 documents: the share of the query's relevant documents that the run returns in its first 100 (`Recall(new RankedMatches({ k: 100 }))` of `@zukhruf/evals`).

**unjudged@k**:
The share of a run's first k documents that the qrels do not grade, or grade -1: trec_eval's `unj_k` (`m_unjudged.c`, as `Unjudged` of `@zukhruf/evals` cites). It is a coverage check of the qrels, not a quality measure, and lower is better: its `Scorer` declares `higherIsBetter: false`, so a design that names it compares it in that direction. The score stage runs its own coverage check at the pool depth, `unjudged@<pool.depth>`, and warns of each run above 0. The score stages write each run's value to its coverage file, `scores/<evaluation>/<split>/unjudged/<system>.txt` (`<system>@<blob>.txt` for a past version), and `compare` and the report page show it beside each verdict as `coverage unjudged@<pool depth>`, as trec_eval prints `unj` beside its measures.

**Scores**:
One run's value of each measure on each judged query: what `trec_eval -q` prints, and what a paired comparison reads (`RunScores` of `@zukhruf/evals/ranking`). `TrecRes` writes them as that text.

**Past version**:
A system's run file as the root's git holds it at a revision, named in a comparison as `{ system, at }` and labelled `<system>@<at>` in the verdicts and the report (`SystemRef`, `packages/cli/src/declarations.ts`). The revision resolves to the file's git blob when the stages are built, and the stage `score:<evaluation>@<split>:<system>@<blob 12>` scores that blob with today's judgments and measures, so a past version and the system now are judged by one answer key (ADR 0002, #7762). A system compared with its own past version is `unchanged` when every query ties on every measure.
_Avoid_: Expected scores (#7760's hand-written means, removed by #7762)

**Baseline**:
The run that a comparison starts from. The verdicts say whether the change is better or worse than it.

**Change**:
The run that a comparison tests against the baseline, on the same queries and the same measures.

**Success measure**:
A measure of a decision's rule that the change sets out to improve (`success` of `DecisionRule`), the success measure of `@zukhruf/evals`' CONTEXT: Spotify's success metric. Each gets a superiority test, Bonferroni-corrected over the success measures, and a deterioration test; its status is won, lost or neutral. A decision ships only when one won, or when its rule has none.
_Avoid_: Primary measure (of a comparison's design, which gates its secondary measures)

**Guardrail**:
A measure of a decision's rule that the change must not make worse by more than its margin, and is not trying to improve, such as a latency or a recall that a cheaper change keeps (`guardrails` of `DecisionRule`), the guardrail of `@zukhruf/evals`' CONTEXT. Each gets a non-inferiority test at 0.05 with no correction, and a deterioration test; its status is safe, lost or neutral, and a decision ships only when every guardrail is safe.
_Avoid_: Safety rule (a measure and its regression count, which a comparison prints)

**Margin**:
The largest loss of a guardrail that a change may have and still ship, a finite number above 0: `{ absolute }` in the measure's units, or `{ relative }`, a share of the baseline's mean on the held-out split, which must then be above 0 (`Margin` of `@zukhruf/evals`, as Spotify's confidence reads its non-inferiority margins). A relative margin of a measure whose baseline mean is 0 fails the confirmation, which writes nothing.

**Primary measure**:
The measure chosen before the runs, tested first for each change (`primary` of a many-to-one design, `ManyToOneVerdicts` of `@zukhruf/evals`). The secondary measures of a change are tested only behind its gate: when the primary measure is not better beyond chance, they are inconclusive, and when it is worse their adjusted p is 1.

**Paired comparison**:
The verdict of one measure on two runs, `PairedComparison` of `@zukhruf/evals`: the difference with its 95% percentile interval from a paired bootstrap, which resamples the queries with the scores of both runs on the same queries (Koehn 2004), and p from a paired permutation test, which swaps the two runs' scores of each query at random and asks how often the swapped gap is as large as the real one (scipy's `permutation_test`; never 0). The leaders give the permutation p (Urbano et al. 2019, Smucker et al. 2007; #7757). `compareRuns` of `@zukhruf/evals/ranking`. That 95% interval is marginal: it covers one difference alone, with no correction for the family, so it can exclude 0 beside an inconclusive verdict; the verdict's simultaneous interval is the one that goes with its adjusted p (see Verdict).

**Family**:
The verdicts that are read together, so the chance of one false "better" or "worse" among them stays at 0.05: every change's primary and secondary measures in a many-to-one design (the graph of Bretz et al. 2009, `ManyToOneVerdicts`), or every pair of one measure in an all-pairs design (Holm, `AllPairsVerdicts`). Each verdict's adjusted p decides it (evals ADR 0013).

**Verdict**:
The result of the comparison for one measure: better, worse or inconclusive, with the difference, its marginal interval and p, and, in its family, its adjusted p and its simultaneous interval (`simultaneous`, evals ADR 0019, #8188). The simultaneous interval comes from the same graph that decides the verdict: an inconclusive verdict has the two-sided interval at its local level (`[-0.250, 0.000] at 95%`), a better or worse one the half-line from 0 on the side of its observed difference, change − baseline (`[0, ∞)` above 0, `(−∞, 0]` below, so a better lower-is-better measure prints `(−∞, 0]`), and a verdict with a local level of 0, such as a secondary measure behind a closed gate, the whole line (`(−∞, ∞)`). The bootstrap cut is not the dual of the permutation test, so an inconclusive verdict's interval can still exclude 0; the adjusted p decides (evals ADR 0014). `compare` prints both intervals, each labelled, as the report page's verdict tables do. When a verdict that is not rejected has a smallest p (`smallestP`, the smallest p its permutation test could give) above its local level, no data could have rejected it, and `compare` prints a line under it that names the smallest p and the level, and says the test needs more queries, or more resamples when its p is drawn. A measure that no resample could test is untested and has no p. `JsonVerdicts` of `@zukhruf/evals/ranking` gives the text of a comparison's verdicts file.

### Reporting

**Report page**:
One HTML page of a comparison, the outDir's `reports/<comparison>.html` (`ReportPage`, `packages/report/src/report-page.ts`). For a many-to-one comparison: the verdicts of each change with both runs' means, each query's score in both runs, the queries that moved most, and the query whose removal moves each measure most. For an all-pairs comparison: one `AllPairs` section for each measure, titled "Every pair of <runs>". Under each verdict table (many-to-one and all-pairs), a `run | unjudged@<k>` table shows each compared run's coverage (`covered` in `report-page.ts`, #7865). After the verdicts, the speed of each compared run, one row per run: `Build` (index time), `Latency` (p50, p95 and p99 of the ms of each query), `Cost` (the model calls of the run's queries, their tokens and their price, #8119) and `Throughput` (queries a second at the run's concurrency), from its speed record (`speed` in `report-page.ts`, ADR 0003, #8093).
