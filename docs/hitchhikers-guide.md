# The Hitchhiker's Guide to capricious

**DON'T PANIC.**

The recipes, the ADRs and the glossary give every detail, and every detail is correct. This guide is the short version. It tells you what capricious is, gives you a small root that works in five minutes, shows the loop you will use every day, and tells you where the money goes. Each output below is pasted from a run on 2026-12-18.

## What it is, in one breath

You have a search system, and you want to know if a change makes it better. capricious runs each system on the queries of a test collection, scores the results against the grades (qrels), and tells you if the difference is real or only chance. When people did not grade every result, a paid LLM judge grades the gaps (holes), but only when you tell it to.

You do not write a pipeline. You write down what exists, one file per thing, and the `capricious` bin works out the steps (stages). It runs only the stages whose inputs changed, as `make` and `dvc repro` do. The lock file, `capricious.lock.json`, records what each stage used and wrote.

## The map

A **root** is one folder. You write the files in `src/`, and the bin writes everything in `output/`:

```text
my-root/
├── capricious.config.ts      optional: srcDir and outDir (default ./src and ./output)
├── capricious.lock.json      the lock: commit it
├── src/
│   ├── collections/          the test collection: corpus, queries, qrels, splits
│   ├── systems/              one file per search system, or a file that exports an object of them
│   ├── judges/               the LLM judge: only when the qrels have holes
│   ├── evaluations/          runs the systems and scores them: output is scores
│   ├── comparisons/          reads those scores, tests one change: output is verdicts
│   ├── decisions/            optional: runs a held-out split once: output is ship or not
│   └── checks/               optional: tests a judge against a pass mark: output is pass or fail
└── output/
    ├── runs/                 TREC run files and speed records: commit them
    ├── judgments/            the judge's paid grades: commit them
    ├── judge-checks/         the judge graded against people: commit them
    ├── agreements/           how far the judge agrees with people: commit them
    ├── checks/               derived: the verdict of each check of a judge
    ├── scores/               derived: ignored by git
    ├── verdicts/             derived: ignored by git
    └── reports/              HTML pages: ignored by git
```

The file name is the name. `src/systems/word-overlap.ts` declares the system `word-overlap`.

The stages flow in one direction:

```text
      ┌─────────── evaluation ───────────┐   ┌──── comparison ────┐
      run ──► (judge) ──► score ──► scores ──► compare ──► report

      the collection's qrels ──► (judge-check) ──► agreement   of an evaluation
                                               └──► check       of a check: pass or fail
```

`judge-check` reads no run, so it can go first. The `agreement` stage reads the runs too, but only when 5 or more systems pool the collection for the judge.

All four kinds of file are declarations: none runs by itself. The bin derives stages from each one:

- An **evaluation** says what to score: the collection, the systems, the measures, and the pool and the judge when the qrels have holes. It can also declare [slices](./recipes/declare-an-evaluation-in-folders.md#a-part-of-the-collection-scored-apart), parts of the collection that are scored beside the whole. Its stages run each system, judge the pool, and score each run. Their output is the scores files: each run's value of each measure on each query, of the whole split and of each slice.
- A **comparison** asks one question about one evaluation's scores, such as "is `word-overlap` better than `by-id` on nDCG@10?" It holds no system code and names the systems and the measures by name. Its stages read the scores files and write the verdicts and the report page. One evaluation can have many comparisons, each with its own question.
- A **decision** also imports an evaluation. It reads the evaluation's scores on the selection split to name the leader, but on the held-out split it has stages of its own: only it runs the baseline and the change there, and it confirms the change once ([Decisions](#decisions-when-you-want-to-ship-it)).
- A **check** asks one question about a judge: "does it make at most this many mistakes on pairs that people graded?" It imports a judge and collections, and no evaluation, because it scores no system ([Where the money goes](#where-the-money-goes)).

`capricious compare <comparison>` first runs the stale stages of its evaluation, so you never run `score` by hand before `compare`.

`judge` and `judge-check` are **manual** stages: they send paid requests, and they run only when you name them. Every other stage is **automatic** and free.

## Your first root (the towel)

A hitchhiker always knows where the towel is. This root is the towel: four documents, four queries, two systems, no judge and no cost. Make the folder anywhere that can import `@capricious/cli`, `@capricious/collections`, `@zukhruf/evals` and `@zukhruf/fs`.

The data, in BEIR's layout:

```text
data/corpus.jsonl
{"_id":"d1","title":"Towels","text":"A towel is the most useful thing a hitchhiker can carry."}
{"_id":"d2","title":"Babel fish","text":"Put a babel fish in your ear to understand any language."}
{"_id":"d3","title":"Vogon poetry","text":"Vogon poetry is the third worst poetry in the universe."}
{"_id":"d4","title":"The answer","text":"The answer to life, the universe and everything is 42."}

data/queries.jsonl
{"_id":"q1","text":"what should a hitchhiker carry"}
{"_id":"q2","text":"how to understand any language"}
{"_id":"q3","text":"the answer to everything"}
{"_id":"q4","text":"worst poetry"}

data/qrels/test.tsv
query-id	corpus-id	score
q1	d1	1
q2	d2	1
q3	d4	1
q4	d3	1
```

**The collection.** Where the files are, how a split reads them, and what the grades mean. Import `CollectionLoader` from `@capricious/cli/collection`, not from `@capricious/cli`. Import the layouts, the query formats, `Topics`, `TestCollection` and `DepthPool` from `@capricious/collections`, not from `@zukhruf/evals/ranking`. The classes tell each other by `instanceof`, so a layout or a `DepthPool` of `@capricious/collections` takes a `TestCollection` of `@zukhruf/evals/ranking` as one with no grades, with no error ([Move from `@zukhruf/evals/ranking`](../packages/collections/README.md#move-from-zukhrufevalsranking)).

```ts title="src/collections/guide.ts"
import { fileURLToPath } from 'node:url';

import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { BeirLayout } from '@capricious/collections';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
```

**A system.** A function from the collection's topics (corpus and queries, never the grades) to a `Retriever`: a query in, passages out, best first. Each passage's `source` is the document id that the run records:

```ts title="src/systems/word-overlap.ts"
import type { Topics } from '@capricious/collections';

// Ranks each document by how many words of the query it holds.
export default async function wordOverlap(collection: Topics) {
  const documents: { id: string; words: Set<string>; text: string }[] = [];
  for await (const [id, { title, text }] of collection.corpus) {
    const all = `${title ?? ''} ${text}`.toLowerCase();
    documents.push({ id, text, words: new Set(all.match(/\w+/g)) });
  }
  return {
    // No error of this system means that its source did not answer.
    unavailable: [],
    async retrieve(query: string) {
      const words = query.toLowerCase().match(/\w+/g) ?? [];
      const ranked = documents
        .map((d) => ({ d, hits: words.filter((w) => d.words.has(w)).length }))
        .sort((a, b) => b.hits - a.hits);
      return {
        passages: ranked.map(({ d }) => ({
          passage: { id: d.id, source: d.id, text: d.text, metadata: {} },
        })),
        failures: new Map(),
      };
    },
  };
}
```

```ts title="src/systems/by-id.ts"
import type { Topics } from '@capricious/collections';

// Ignores the query: every document, by id. A floor to beat.
export default async function byId(collection: Topics) {
  const passages = await Array.fromAsync(
    collection.corpus,
    ([id, { text }]) => ({ passage: { id, source: id, text, metadata: {} } }),
  );
  return {
    unavailable: [],
    async retrieve() {
      return { passages, failures: new Map() };
    },
  };
}
```

A real system builds an index here and puts it on the second argument, `scope`, which the bin disposes after the run (`apps/scifact/src/systems/sqlite-bm25.ts`). It gives the fourth argument, `signal`, to what the build waits for, such as a `fetch`, so Ctrl-C ends the build.

**The evaluation.** The collection, the systems by name, how deep each run goes, and the measures:

```ts title="src/evaluations/guide.ts"
import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';

import type { Evaluation } from '@capricious/cli';

import guide from '../collections/guide.ts';
import byId from '../systems/by-id.ts';
import wordOverlap from '../systems/word-overlap.ts';

// The qrels grade every pair that matters, so: no pool, no judge, no cost.
export default {
  collection: guide,
  systems: { 'by-id': byId, 'word-overlap': wordOverlap },
  depth: 10,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
} satisfies Evaluation;
```

**The comparison.** Write it before you see the scores. A `many-to-one` design tests each change against one baseline, primary measure first:

```ts title="src/comparisons/overlap-vs-by-id.ts"
import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/guide.ts';

export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'by-id',
    changes: ['word-overlap'],
    primary: 'nDCG@10',
    secondaries: ['RR'],
  },
  test: { resamples: 1000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
```

A measure name that the evaluation does not have, such as `'MRR'`, does not compile.

**Run it.** In this repo, build the bin once with `npx nx run cli:build`. Then:

```text
$ npx capricious list --root .
guide  collection guide  splits test  no judge  systems by-id, word-overlap
overlap-vs-by-id  evaluation guide  split test  many-to-one  systems by-id, word-overlap

$ npx capricious plan --root .
run:guide@test/by-id: run (automatic): never run
run:guide@test/word-overlap: run (automatic): never run
score:guide@test: run (automatic): never run, upstream "run:guide@test/by-id", upstream "run:guide@test/word-overlap"
compare:overlap-vs-by-id: run (automatic): never run, upstream "score:guide@test"
report:overlap-vs-by-id: run (automatic): never run, upstream "run:guide@test/by-id", upstream "run:guide@test/word-overlap", upstream "score:guide@test", upstream "compare:overlap-vs-by-id"

$ npx capricious score guide --root .
run:guide@test/by-id: running
by-id: indexed in 0 ms
output/runs/guide/test/by-id.txt: 4 queries
output/runs/guide/test/by-id.json: 4 query times
run:guide@test/by-id: done
run:guide@test/word-overlap: running
word-overlap: indexed in 0 ms
output/runs/guide/test/word-overlap.txt: 4 queries
output/runs/guide/test/word-overlap.json: 4 query times
run:guide@test/word-overlap: done
score:guide@test: running
┌──────────────┬─────────┬────────┐
│ (index)      │ nDCG@10 │ RR     │
├──────────────┼─────────┼────────┤
│ by-id        │ 0.6404  │ 0.5208 │
│ word-overlap │ 1       │ 1      │
└──────────────┴─────────┴────────┘
output/scores/guide/test/by-id.txt: 2 measures
output/scores/guide/test/word-overlap.txt: 2 measures
output/scores/guide/test/unjudged/by-id.txt: Unjudged@10
output/scores/guide/test/unjudged/word-overlap.txt: Unjudged@10
by-id: Unjudged@10 0.3 > 0: the top holds pairs no one graded; they count as not relevant, as guide declares no judge
word-overlap: Unjudged@10 0.3 > 0: the top holds pairs no one graded; they count as not relevant, as guide declares no judge
score:guide@test: done

$ npx capricious compare overlap-vs-by-id --root .
run:guide@test/by-id: up to date
run:guide@test/word-overlap: up to date
score:guide@test: up to date
compare:overlap-vs-by-id: running
word-overlap against by-id: gate closed, family of 1
  nDCG@10: inconclusive (primary), difference 0.3596, marginal interval [0.0923, 0.5019], p 0.2500, adjusted p 0.2500, simultaneous interval [+0.092, +0.502] at 95%
    3 improved, 0 regressed, 1 tied of 4 queries
    nDCG@10: this test cannot give a p below 0.2500, above this hypothesis's local level 0.0500, so it cannot reject: it needs more queries, or more resamples when its p is drawn
  RR: inconclusive, difference 0.4792, marginal interval [0.0000, 0.6667], p 0.2500, adjusted p 0.2500, simultaneous interval (−∞, ∞)
    3 improved, 0 regressed, 1 tied of 4 queries
  coverage Unjudged@10: word-overlap 0.3000, by-id 0.3000
output/verdicts/overlap-vs-by-id.json
compare:overlap-vs-by-id: done

$ npx capricious report overlap-vs-by-id --root .
…
output/reports/overlap-vs-by-id.html
report:overlap-vs-by-id: done
```

Two lessons are in this output already:

- **A perfect score is not a verdict.** `word-overlap` is perfect on every query and still `inconclusive`: with 4 queries, no test can give a p below 0.25. The bin tells you that, in the "cannot reject" line. Get more queries.
- **`Unjudged@10` 0.3** is coverage, not quality. Each run returns 4 documents, and 3 of them have no grade, which is 3 of the top 10. Here that is correct: the qrels are complete, so an ungraded document is not relevant. On a collection with holes, a high value means "run the judge".

## The daily loop

You change a system. Then:

```text
$ npx capricious plan --check --root .
run:guide@test/by-id: skip (automatic): up to date
run:guide@test/word-overlap: run (automatic): module "src/systems/word-overlap.ts" modified
score:guide@test: run (automatic): module "src/systems/word-overlap.ts" modified, upstream "run:guide@test/word-overlap"
compare:overlap-vs-by-id: run (automatic): upstream "score:guide@test"
report:overlap-vs-by-id: run (automatic): upstream "run:guide@test/word-overlap", upstream "score:guide@test", upstream "compare:overlap-vs-by-id"
capricious: 4 stale automatic stages: run:guide@test/word-overlap, score:guide@test, compare:overlap-vs-by-id, report:overlap-vs-by-id; run capricious repro --root .
exit 1

$ npx capricious repro --root .
run:guide@test/by-id: up to date
run:guide@test/word-overlap: running
…
score:guide@test: done
compare:overlap-vs-by-id: up to date, its inputs did not change
report:overlap-vs-by-id: running
output/reports/overlap-vs-by-id.html
report:overlap-vs-by-id: done
```

The lock follows the code that each stage imports. Only the edited system runs again, and `by-id` does not. The edit added a tie-break and changed no score, so `compare` stopped early: its inputs did not change.

The loop, then:

1. Edit a system, an evaluation or a comparison.
2. `plan` tells you what will run and why. `plan <name>` shows one evaluation, comparison, decision or check.
3. `repro` (or `score`, `compare`, `report` for one target) runs the stale automatic stages.
4. `plan --check` exits 0. Put it in CI: it fails on a stale lock.
5. Commit the lock, the run files and any judgments, with the code that made them. A comparison can name a past version of a system by commit (`{ system, at: '<sha or tag>' }`), so the run files must be in git. To compare with `HEAD` before you commit, use `capricious diff <comparison> --at HEAD`.

## Where the money goes

Most real collections have holes: pairs that a system now returns and no person ever graded. A hole counts as not relevant, so a new system that finds good documents that nobody graded looks worse than it is. The fix is a **judge**: an LLM with a rubric that grades the holes.

- An evaluation with a judge also declares a **pool**: `pool: { depth: 10 }` takes the top 10 of every run, as TREC does. The holes of the pool are what the judge grades.
- `capricious judge <evaluation>` sends **paid requests**: one batch, or one call for each pair, as the judge declares. Nothing else sends one. `score`, `compare`, `repro` and CI never do, and `plan` shows the judge stage as `hold (manual)`.
- `capricious judge-check <evaluation>` is also paid. It has the judge grade pairs that people already graded, and the free `agreement` stage then tells you how far the judge agrees with them. Run it before you trust a judge.
- `capricious judge-check <check>` asks the same paid question with a pass mark that you wrote down first, such as "at most 6 wrong of the 100 pairs that people graded 0". It exits 0 when the judge passes and 3 when it fails, so a script can stop on it. Once each pair has a grade, a second run, or a new mark on the same pairs, sends nothing ([Check a judge against a pass mark](./recipes/check-a-judge-against-a-pass-mark.md)).
- Before you pay, `plan --env-file <file>` shows each stale judge stage with its pairs and an estimated cost, when every route of the judge, or its `LocalBatch`, has a token counter. An evaluation can declare `budget` (US dollars): above it the stage refuses and sends nothing. A budget is a limit, not a permission.
- A grade is kept by its **request**: a hash of the model, the sampling, the settings, the prompt, the query text and the passage text. Change any of them, and the pair is a hole again. Change none, and you never pay for the same pair twice.
- A collection whose qrels are complete declares no pool and no judge, as the towel does. Then nothing costs money.

SciFact (`apps/scifact`) is the full example: an UMBRELA rubric on DeepSeek V4.1 Flash, sent through OpenRouter batches with a failover to a second provider (`src/judges/umbrela-deepseek.ts`).

## Reading a verdict

This is SciFact's real comparison of two SQLite FTS5 tokenizers, `porter` (baseline) against `unicode61` (change):

```text
$ jq -c '.verdicts[] | {change, gate, family}, (.primary, .secondaries[] | {name: .verdict.name, result, p: .verdict.p, adjusted})' apps/scifact/output/verdicts/porter-vs-unicode61.json
{"change":"sqlite-bm25-unicode61","gate":"closed","family":1}
{"name":"nDCG@10","result":"worse","p":0.0015998400159984002,"adjusted":0.0015998400159984002}
{"name":"RR","result":"inconclusive","p":0.0023997600239976003,"adjusted":1}
{"name":"R@100","result":"inconclusive","p":0.00039996000399960006,"adjusted":1}
```

How to read it:

- **Read the adjusted p, not the p.** Each verdict is one of a _family_ of tests that are read together, and the adjusted p keeps the chance of one false alarm in the family at 5%.
- **The primary measure is a gate.** nDCG@10 is worse beyond chance, so the gate is closed. RR and R@100 have a raw p below 0.05, but they are behind the gate, so their adjusted p is 1 and they are `inconclusive`. This is the design working correctly, not a bug.
- **Two intervals.** The _marginal_ interval is for one difference alone. The _simultaneous_ interval goes with the adjusted p. When they disagree, the adjusted p decides.
- `capricious report <comparison>` writes the HTML page: the verdicts, each query's score, the queries that moved most, each run's build time, latency (p50/p95/p99), model cost and throughput, and the differences on each slice of the evaluation.

## Decisions: when you want to ship it

A comparison is for exploring. If you try ten changes on the same queries and keep the best one, its lead is partly luck. A **decision** stops that:

```ts title="src/decisions/pick.ts"
import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/fruit-eval.ts';

export default {
  evaluation,
  selection: 'dev', // explore and pick here
  confirm: {
    splits: ['test'], // held out: nothing else may run here
    baseline: 'by-id',
    // change: 'exact',   ← set this only after you pick it on dev
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: ['RR'] },
  },
  test: { resamples: 1000, seed: 42 },
} satisfies Decision<typeof evaluation>;
```

- The collection must declare two splits or more. From the moment the decision exists, no evaluation and no comparison can touch the held-out split.
- `plan <decision>` names the leader on `dev` while `change` is not set.
- `capricious confirm <decision>` runs the baseline and the change on `test` **once**, writes `output/decisions/pick/test.<key>.json`, where `<key>` is the key of the split's data (such as `test.995a83708006b5f3.json`), and exits 0 for `ship` or 3 for `dont-ship`. Commit the record.
- The split is now **spent**. A new rule or a new change on the same data or the same queries is refused, by this decision or any other, in any branch. To try again, you need a new held-out split. This is the point.
- A **guardrail** is a measure that must not get worse by more than its margin, such as latency or recall when you make search cheaper.

The full walk-through is [Confirm a decision](./recipes/confirm-a-decision.md).

## Questions you will ask

These are the questions that real first sessions asked. Each answer was checked in the code.

**Does the evaluation run, or does the comparison run it?** The evaluation's stages run. Both files are declarations, and the bin derives stages from each. The evaluation's stages run the systems, judge the pool and write the scores. The comparison's stages only read those scores and write verdicts. `compare` first brings its evaluation's stages up to date, so it looks as if the comparison runs everything. See [The map](#the-map).

**How do the pool and the judge work together?** The pool picks the pairs, and the judge grades them. For each query, the pool takes the top `pool.depth` documents of every run. A pair that people graded keeps its grade. Every other pair is a hole, and `capricious judge` sends only the holes. The score stage then reads the filled qrels: the people's grades plus the judge's grades of the holes.

**If people graded a pair, does the judge grade it too?** Not when you run `judge`, because it sends only the holes. The rule that a human grade stays, and a judge grade of the same pair is skipped, is only a guard for grades that the bin keeps from earlier batches. Suppose the judge grades a hole today, and later a new version of the dataset adds a human grade for the same pair. The judgments file still holds the old judge grade, and the score skips it (`packages/assessor/src/filling/hole-filling.ts`). `judge-check` grades human-graded pairs on purpose, but it writes to `judge-checks/`, and the score never reads those grades.

**Why does the evaluation declare the judge, when the judge is in its own file?** The judge file says _how_ to grade: the prompt, the model, the sampling. The evaluation says _which_ judge its scores use, because its systems make the holes, and the judge's grades change its scores. The paid work is not the evaluation's, though. One judge stage serves each collection, split and judge (`judge:scifact@test/umbrela-deepseek`). It pools the runs of every evaluation that declares that collection and judge, at the deepest `pool.depth` of them, and keeps the grades in `judgments/<collection>/<split>/<judge>/`.

**Does a hole graded for one evaluation count for another?** Yes, when both evaluations declare the same collection, split and judge, and the request of the pair is the same: the same query text, document text, model, sampling, settings and prompt. The judge stage pools against the filled qrels, so a new evaluation pays only for the pairs that are new to it.

**Can one evaluation have two judges?** No. `judge` takes one judge, so that the score reads one set of grades. To compare two judges, declare two evaluations with the same collection and systems and a different judge. They share the runs. Each one gets its own judge stage, its own grades and its own scores.

**What does `Unjudged@10` count, and must I declare it?** It counts the share of a run's top 10 that has _no grade at all_, from people or from the judge, because it reads the filled qrels. It does not count "no human grade". The score stage always checks it, with no declaration, at the pool depth of a judged evaluation or at the run depth of one with no judge, and warns above 0. Declare `new Unjudged({ k: 10 })` as a measure only when you want a verdict on coverage in a comparison. To see how many pairs have no human grade, look at `plan`: it shows the pairs that a stale judge stage would send.

**Judged or unjudged: which one do I write?** It depends on what an ungraded pair means in your qrels:

|                     | Judged (SciFact)                          | Unjudged (the towel)                 |
| ------------------- | ----------------------------------------- | ------------------------------------ |
| An ungraded pair is | unknown: people graded only some pairs    | not relevant: the qrels are complete |
| You declare         | `pool` and `judge` (`budget` is optional) | neither: the type refuses them       |
| Paid stages         | `judge`, `judge-check`                    | none                                 |
| The score reads     | the filled qrels                          | the qrels as they are                |
| Coverage depth      | `pool.depth`                              | `depth`                              |

One collection can have both. An evaluation with no judge, beside a judged one, reuses the same runs and shows how much the judge moves the scores.

**What is the judge check for? Is it like LLM evals?** It evaluates the judge, not the people. The industry names this _judge validation_ or _meta-evaluation_, and in LLM evals it is called "aligning the judge with human labels". `judge-check` has the judge grade the pairs that people graded, and `agreement` measures how far the two agree (Cohen's kappa, Krippendorff's alpha, and at each relevance level the judge's true positive rate on the pairs that people found relevant and its false positive rate on the pairs that they did not). There is one difference from a typical LLM eval. There, the judge grades each new output of a system, so it is the metric. Here, the judge grades (query, document) pairs from a fixed corpus, so it is a source of qrels, and its grades are reused by every system. The agreement blocks nothing: `score` and `compare` do not read it. Read it yourself before you trust a judge, or declare a check, whose pass mark gives the command a yes or a no. A failed check blocks nothing either: it gives an exit code.

**How do the judge check and the agreement work together?** Like run and score: one stage pays for grades, and the next reads them for free.

1. `judge-check` (manual, paid) takes every pair that the collection's qrels grade for the split, a 0 too. It reads no run, so no system has to run first; `judge` is the opposite, as it takes the holes in the pool of the runs. A collection of `NoGrades` has no such pair, so it has neither of these two stages, and `judge-check` of its evaluation is refused. A split that a decision holds out has neither of them too. The stage skips each pair that an earlier check holds with the same request, refuses two checks that hold one pair, sends the rest in one batch, or in one call for each pair, as the judge declares, and writes `judge-checks/<collection>/<split>/<judge>/<id>.json`. Both rules are `JudgeCheck` of `@capricious/assessor`, the rule that `HoleFilling` keeps a judge's grade by.
2. `agreement` (automatic, free) runs right after. It reads every check file of that folder, keeps only the grades that the judge gives with the request it sends now, compares them with the people's grades of the same pairs, and writes `agreements/<collection>/<split>/<judge>.json`. The file holds how many pairs people graded (`gradedPairs`) and how many of them the agreement counts (`pairs`). Before the first check it writes `gradedPairs` and `"kind": "no-pairs"` and prints `no judge-check yet: run capricious judge-check <evaluation>`.

SciFact's people graded every pair 1, so its agreement is `one-class`, and at every level people found all the pairs relevant: the file holds the judge's true positive rate (its recall), the share of those pairs that it graded the level or more. The agreement is of all 339 graded pairs since 2026-12-28.

```text
$ jq -c '{gradedPairs, kind, pairs, judgeGrades, atRelevanceLevel}' apps/scifact/output/agreements/scifact/test/umbrela-deepseek.json
{"gradedPairs":339,"kind":"one-class","pairs":339,"judgeGrades":{"0":9,"1":141,"2":53,"3":136},"atRelevanceLevel":{"1":{"people":"all-relevant","truePositiveRate":0.9734513274336283},"2":{"people":"all-relevant","truePositiveRate":0.5575221238938053},"3":{"people":"all-relevant","truePositiveRate":0.40117994100294985}}}
```

SciFact counts a judge grade of 2 or more as relevant, so the judge agrees with the people on 63% of the pairs that they called relevant. With no human "not relevant" grade, the check cannot show how often the judge calls a non-relevant document relevant: its false positive rate, which the file leaves out.

**What is deep human pooling?** It is a general IR term, not a capricious term. It means a depth-k pool with a large k, such as TREC's depth 100, in which people grade every pair. The qrels are then almost complete, but the cost in human time is high. An LLM judge is the cheaper option: people grade a small part, and the judge grades the rest.

## Mostly harmless: the errors you will meet

| You see                                                     | It means                                                                                                                                                                                  | Do this                                                                                                                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `Unjudged@10 0.3 > 0: the top holds pairs no one graded`    | The runs return documents that the qrels do not grade.                                                                                                                                    | With a judge: `capricious judge <evaluation>`, then `score` again. Without one: expected.                                                     |
| `this test cannot give a p below …, so it cannot reject`    | Too few queries for any verdict.                                                                                                                                                          | More queries. More resamples helps only when its p is drawn.                                                                                  |
| `N stale automatic stages: … run capricious repro`          | `plan --check` found work to do.                                                                                                                                                          | `capricious repro --root <root>`, then commit the lock.                                                                                       |
| `<stage>: blocked (automatic): <reason>`                    | A comparison's revision lacks a run file or a speed record, so its stage cannot run.                                                                                                      | Commit the file at that revision, or name another one.                                                                                        |
| `hold (manual)` in `plan`                                   | A paid judge stage. The bin never runs it alone.                                                                                                                                          | Run `judge` or `judge-check` yourself, when you choose to pay.                                                                                |
| `… holds a start of … whose outcome is unknown`             | The process or the connection ended while `judge` asked the provider for a batch, or the provider answered with a server error, so a batch may run and cost money.                        | Follow the message: it names the two ways out.                                                                                                |
| `The lock file … is of format 2`                            | The lock is from before `@zukhruf/incremental` 0.8.759.                                                                                                                                   | [Convert it by hand](./recipes/run-a-declared-evaluation.md#the-stages-and-the-lock). Do not delete it: the paid judge stages would be stale. |
| `TestCollectionError`                                       | The collection's files do not agree, such as a qrels row for a document that the corpus does not hold, or a file is missing or holds a bad row.                                           | Fix the data. The error lists each problem.                                                                                                   |
| `DeclarationError`                                          | A declared file does not load, its default export has the wrong shape, a collection file names a folder that is not there, or its `judgeLayout` lacks a query or a document of its split. | The error names the file and lists each problem of it, such as `There is no folder <root>/data: make it, or correct the path`.                |
| `UnknownNameError`                                          | No file of that name.                                                                                                                                                                     | `known` lists the names. `capricious list` too.                                                                                               |
| `blocked (manual): confirm.change is not set`               | `confirm` on a decision with no `change`.                                                                                                                                                 | It names the leader on the selection split. Set `confirm.change`.                                                                             |
| `<file>: does not read as a decision record, and may say …` | A confirm stage is `blocked (manual)`: the damaged file may say that its held-out split is spent.                                                                                         | Never delete it: run `git checkout HEAD -- <file>` at the repository's top. [No whole copy?](./recipes/confirm-a-decision.md#things-to-know)  |
| `split … is spent` (`SpentSplitError`)                      | The held-out split was already confirmed under another declaration. Its confirm stage is `blocked (manual)`.                                                                              | Replace it in `confirm.splits` with a new held-out split. Do not edit the record.                                                             |
| `<evaluation> declares no judge`                            | `judge` on an evaluation of complete qrels.                                                                                                                                               | Nothing to judge.                                                                                                                             |
| `2 of the 5 pairs sent got no grade; run the same …`        | The judge failed these pairs. The other grades are written, and a check has no verdict yet.                                                                                               | Run the same `judge` or `judge-check` again: it sends only the pairs with no grade.                                                           |
| `parts.0.pass.falsePositives.of: is 5, and … holds 4 pairs` | The pass mark of a check was written for other data. Nothing was sent.                                                                                                                    | Count again, and choose `atMost` again for the new number.                                                                                    |

Exit codes: 0 is done, 1 is an error that you can fix (also a stale or blocked automatic stage under `plan --check`, and a blocked automatic stage under `repro`), 2 is a wrong command line, and 3 is an answer of no: a `dont-ship` from `confirm`, or a judge over a pass mark from `judge-check <check>`.

## The Babel fish

The docs use one word for each idea. Most are the standard IR words:

| You may say                       | The docs say           |
| --------------------------------- | ---------------------- |
| dataset, benchmark                | test collection        |
| labels, ground truth              | qrels, grades          |
| unlabelled pair                   | hole                   |
| LLM-as-a-judge                    | judge                  |
| judge validation, meta-evaluation | judge check            |
| a threshold for the judge         | pass mark, of a check  |
| the judge's labels                | judgments              |
| results of one system             | run (a TREC run file)  |
| metric                            | measure                |
| holdout, test set                 | held-out split         |
| pre-registered A/B decision       | decision, confirmation |
| stale cache                       | stale stage            |

Every word has a full entry in [GLOSSARY.md](../GLOSSARY.md).

## Where to go next

| You want to                                  | Read                                                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Write each file of a root, in full           | [Declare an evaluation in folders](./recipes/declare-an-evaluation-in-folders.md)                                       |
| Every command, its output and exit code      | [Run a declared evaluation](./recipes/run-a-declared-evaluation.md)                                                     |
| All-pairs designs, past versions, `diff`     | [Compare declared evaluations](./recipes/compare-declared-evaluations.md)                                               |
| A ship rule with a regression count          | [A safety rule is a measure and its regression count](./recipes/a-safety-rule-is-a-measure-and-its-regression-count.md) |
| Confirm a change on a held-out split         | [Confirm a decision](./recipes/confirm-a-decision.md)                                                                   |
| Test a judge, with an exit code              | [Check a judge against a pass mark](./recipes/check-a-judge-against-a-pass-mark.md)                                     |
| Use the pieces from your own script          | [Load declared evaluations](./recipes/load-declared-evaluations.md)                                                     |
| The qrels that `score` really used           | [Export an evaluation's filled qrels](./recipes/export-filled-qrels.md)                                                 |
| Hugging Face datasets, layouts, grade scales | [Load a test collection](../packages/cli/docs/recipes/load-a-test-collection.md)                                        |
| Your own judge rubric                        | [`@capricious/assessor`](../packages/assessor/README.md)                                                                |
| Why it works this way                        | [docs/adr](./adr)                                                                                                       |

So long, and thanks for all the qrels.
