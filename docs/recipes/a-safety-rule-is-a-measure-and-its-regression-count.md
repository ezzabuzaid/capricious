# Recipe: A safety rule is a measure and its regression count

**Use case.** A change ships only when it makes no query worse on something you care about: "no question has fewer useful passages in its top 10", or "no question loses its useful passages of one source". You state the rule before the run, as a measure in the evaluation and a gate of 0 on the `regressed` count that `compare` prints under each measure. You do not write a script outside Capricious that diffs two runs. The rule then runs in the same stages as the verdicts, is stale when its inputs change, and reads the qrels, not the baseline's list (agent-backlog #8167, decided by Ezz on 2026-12-14).

**What you need.** A root with an evaluation and a many-to-one comparison ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md), [Compare declared evaluations](./compare-declared-evaluations.md)). A measure that reads document ids needs `Ranking.ids`, and one that reads the qrels needs `Ranking.qrels`. Both are public in `@zukhruf/evals` 0.8.502 and later (`dist/ranking/ranking.d.ts`).

## The steps

1. Write each safety measure as a `Measure` of `@zukhruf/evals/ranking` in the srcDir's `measures/`: one number per query, higher is better, and a name that it gives itself from its options, in ir_measures' grammar: an identifier, its params in parentheses, then `@` and its cut-off, with no white space.
2. Add each one to the evaluation's `measures`.
3. Name each one in the comparison's `secondaries`, and write the rule beside the design: "0 regressed on `<measure>`".
4. Run `npx capricious compare <comparison> --root <root>`, and read the `regressed` count under each safety measure.

## The program

The example is Meddit's #8026 holdout round, `apps/backend/evals/evidence-search` in Meddit, at commit `7767675`. Its comparison `protected-vs-today-holdout` fixed three rules before the run. `ce-label-protected` ships only if, on the 80 holdout questions:

1. it drops no useful (UMBRELA 2 or more) DailyMed place of today's top 10;
2. its nDCG@10 is better than today's beyond chance;
3. no question has fewer useful (2 or more) passages in its top 10 than today's top 10 has.

Rule 2 is the primary measure's verdict. Meddit counted rules 1 and 3 with a script, `src/report/dropped.ts`, that read the filled qrels on stdin and the run files from `output/runs/`. Here rule 3 is one measure, and rule 1, as Ezz restated it against the qrels on 2026-12-14 (Meddit agent-backlog #8178), is two.

### Rule 3: useful passages in the top k

`Useful` counts the places of the top k whose grade is the level or more. It is written like Meddit's `measures/off-topic.ts`, which counts the places graded 0:

```ts title="src/measures/useful.ts"
import { Ratio } from '@zukhruf/evals';
import type { Measure, Ranking } from '@zukhruf/evals/ranking';

// The places of the top k whose grade is relevanceLevel or more, as a count
// per query: #8026's useful passages (UMBRELA 2 or more). An unjudged place is
// not counted; Unjudged@k shows those.
export class Useful<
  const K extends number,
  const L extends number,
> implements Measure<`Useful(rel=${L})@${K}`> {
  readonly higherIsBetter = true;
  readonly name: `Useful(rel=${L})@${K}`;
  readonly #k: number;
  readonly #level: number;

  constructor({
    k,
    relevanceLevel,
  }: {
    readonly k: K;
    readonly relevanceLevel: L;
  }) {
    this.name = `Useful(rel=${relevanceLevel})@${k}`;
    this.#k = k;
    this.#level = relevanceLevel;
  }

  score({ grades }: Ranking): Ratio {
    return new Ratio(
      grades
        .slice(0, this.#k)
        .filter((grade) => grade !== undefined && grade >= this.#level).length,
      1,
    );
  }
}
```

The name is typed from the options, as the measures of `@zukhruf/evals/ranking` type theirs: `new Useful({ k: 10, relevanceLevel: 2 }).name` is `'Useful(rel=2)@10'`, so a comparison that names `useful@10` does not compile, as long as every measure of the evaluation types its name as a literal, `OffTopic` too; one name typed `string` lets any name compile, and the loader refuses it at load. A query that `Useful(rel=2)@10` regresses on has fewer useful passages in the change's top 10 than in the baseline's. So "0 regressed on `Useful(rel=2)@10`" is rule 3, word for word. A swap of one useful passage for another is a tie.

### Rule 1: useful passages of one source

Meddit's rule 1 compares the change with today's list: a useful DailyMed passage of today's top 10 that the change's top 10 leaves out is a drop. Ezz restated it against the qrels, as two measures, each gated on 0 regressed. A document's source is the prefix of its id: Meddit's ids are `dailymed:…`, `pubmed:…`, `pmc:…` and `bookshelf:…`.

`UsefulFrom` counts the useful places of the top k whose document is from the source:

```ts title="src/measures/useful-from.ts"
import { Ratio } from '@zukhruf/evals';
import type { Measure, Ranking } from '@zukhruf/evals/ranking';

// The places of the top k whose document is a passage of the source (its id
// starts with `<source>:`) and whose grade is relevanceLevel or more, as a
// count per query.
export class UsefulFrom<
  const S extends string,
  const K extends number,
  const L extends number,
> implements Measure<`UsefulFrom(source='${S}',rel=${L})@${K}`> {
  readonly higherIsBetter = true;
  readonly name: `UsefulFrom(source='${S}',rel=${L})@${K}`;
  readonly #prefix: string;
  readonly #k: number;
  readonly #level: number;

  constructor({
    source,
    k,
    relevanceLevel,
  }: {
    readonly source: S;
    readonly k: K;
    readonly relevanceLevel: L;
  }) {
    this.name = `UsefulFrom(source='${source}',rel=${relevanceLevel})@${k}`;
    this.#prefix = `${source}:`;
    this.#k = k;
    this.#level = relevanceLevel;
  }

  score({ ids, grades }: Ranking): Ratio {
    return new Ratio(
      ids.slice(0, this.#k).filter((id, at) => {
        const grade = grades[at];
        return (
          id.startsWith(this.#prefix) &&
          grade !== undefined &&
          grade >= this.#level
        );
      }).length,
      1,
    );
  }
}
```

`CoveredFrom` is the source's coverage: 1 when the top k holds a useful passage of the source, and 0 when it holds none although the qrels hold one. It is `HitRate@k` of `@zukhruf/evals/ranking` with only the source's passages counted as relevant: TREC's subtopic recall, with the source as the one subtopic.

```ts title="src/measures/covered-from.ts"
import { Ratio } from '@zukhruf/evals';
import type { Measure, Ranking } from '@zukhruf/evals/ranking';

// Ratio(1, 1) when the top k holds a passage of the source (its id starts
// with `<source>:`) graded relevanceLevel or more, else Ratio(0, 1): HitRate@k
// with the source's passages as the only relevant ones. A query whose qrels
// hold no such passage gives Ratio(0, 0), as HitRate gives a query with no
// relevant document: it makes no claim, so it ties in every comparison.
export class CoveredFrom<
  const S extends string,
  const K extends number,
  const L extends number,
> implements Measure<`CoveredFrom(source='${S}',rel=${L})@${K}`> {
  readonly higherIsBetter = true;
  readonly name: `CoveredFrom(source='${S}',rel=${L})@${K}`;
  readonly #prefix: string;
  readonly #k: number;
  readonly #level: number;

  constructor({
    source,
    k,
    relevanceLevel,
  }: {
    readonly source: S;
    readonly k: K;
    readonly relevanceLevel: L;
  }) {
    this.name = `CoveredFrom(source='${source}',rel=${relevanceLevel})@${k}`;
    this.#prefix = `${source}:`;
    this.#k = k;
    this.#level = relevanceLevel;
  }

  score({ ids, grades, qrels }: Ranking): Ratio {
    const useful = (id: string, grade: number | undefined) =>
      id.startsWith(this.#prefix) &&
      grade !== undefined &&
      grade >= this.#level;
    if (!qrels.entries().some(([id, grade]) => useful(id, grade)))
      return new Ratio(0, 0);
    const hit = ids.slice(0, this.#k).some((id, at) => useful(id, grades[at]));
    return new Ratio(hit ? 1 : 0, 1);
  }
}
```

A query whose qrels hold no useful passage of the source gives `Ratio(0, 0)`, the form `HitRate` gives a query with no relevant document (`hit-rate.js` of `@zukhruf/evals`). It is the honest form: such a query can neither keep nor lose the source's evidence, so it makes no claim. A score of 1 would claim coverage of evidence that does not exist. The qrels are the same for every system, so such a query gets the same value in every run, and it ties in every comparison. Its tie can never break the gate. The scores give it the value 0, as `Ratio.value` gives a ratio with no whole, so the mean of `CoveredFrom(source='dailymed',rel=2)@10` is over all the questions. On Meddit's holdout, today's 0.25 is 20 of 80: 20 of the 21 questions whose qrels hold a useful DailyMed passage.

### The evaluation and the comparison

Each measure is one more entry in the evaluation's `measures`, beside Meddit's others, `OffTopic` named `OffTopic@10` the same way:

```ts title="src/evaluations/holdout-8026.ts"
  measures: [
    new NormalizedDcg({ k: 10 }),
    new OffTopic({ k: 10 }),
    new Useful({ k: 10, relevanceLevel: 2 }),
    new UsefulFrom({ source: 'dailymed', k: 10, relevanceLevel: 2 }),
    new CoveredFrom({ source: 'dailymed', k: 10, relevanceLevel: 2 }),
    new Unjudged({ k: 10 }),
  ],
```

The comparison names them as secondary measures. The rule stays beside the design, and names the measures in place of the script:

```ts title="src/comparisons/protected-vs-today-holdout.ts"
// Meddit ships ce-label-protected only if, on these 80 questions:
// 1. 0 regressed on UsefulFrom(source='dailymed',rel=2)@10 and on
//    CoveredFrom(source='dailymed',rel=2)@10;
// 2. nDCG@10, the primary measure, is better;
// 3. 0 regressed on Useful(rel=2)@10.
export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'today',
    changes: ['ce-label-protected', 'cross-encoder'],
    primary: 'nDCG@10',
    secondaries: [
      'OffTopic@10',
      'Useful(rel=2)@10',
      "UsefulFrom(source='dailymed',rel=2)@10",
      "CoveredFrom(source='dailymed',rel=2)@10",
    ],
  },
  test: { resamples: 10_000, seed: 8026 },
} satisfies Comparison<typeof evaluation>;
```

### What compare prints

Meddit's root declares these measures since `a719af8` (#8178), and their regression counts match its old `report/dropped.ts` question by question. The lines below were printed before that, by a script run on 2026-12-14 that calls the pieces that `compare` calls: `RelevanceEvaluator` and `RunComparison` of `@zukhruf/evals/ranking` 0.8.502, on Meddit's three holdout runs at `7767675` and the filled qrels that `capricious qrels holdout-8026` printed. Its p values were drawn before 0.8.512, from one generator for every verdict, so the bin prints other values now. It uses the comparison's seed and resamples, and prints each change in the format of `verdictLines` (`packages/cli/src/render.ts`). Its nDCG@10 lines equal the committed verdicts file, `output/verdicts/protected-vs-today-holdout.json`. `off-topic@10` is left out of the design, so the adjusted p values differ from the ones the bin would print with it:

```text
ce-label-protected against today: gate open, family of 2
  nDCG@10: better (primary), difference 0.1363 in [0.1171, 0.1554], p 0.0002, adjusted p 0.0004
    75 improved, 3 regressed, 2 tied of 80 queries
  useful@10: better, difference 1.6875 in [1.4125, 1.9625], p 0.0002, adjusted p 0.0012
    68 improved, 1 regressed, 11 tied of 80 queries
  useful-dailymed@10: better, difference 0.2125 in [0.0625, 0.4500], p 0.0038, adjusted p 0.0152
    9 improved, 0 regressed, 71 tied of 80 queries
  covered-dailymed@10: inconclusive, difference 0.0000 in [0.0000, 0.0000], p 1.0000, adjusted p 1.0000
    0 improved, 0 regressed, 80 tied of 80 queries
cross-encoder against today: gate open, family of 2
  nDCG@10: better (primary), difference 0.1823 in [0.1580, 0.2068], p 0.0002, adjusted p 0.0004
    77 improved, 1 regressed, 2 tied of 80 queries
  useful@10: better, difference 2.6750 in [2.3000, 3.0500], p 0.0002, adjusted p 0.0012
    71 improved, 0 regressed, 9 tied of 80 queries
  useful-dailymed@10: inconclusive, difference 0.0250 in [-0.2125, 0.3125], p 0.9361, adjusted p 1.0000
    8 improved, 8 regressed, 64 tied of 80 queries
  covered-dailymed@10: inconclusive, difference -0.0625 in [-0.1250, 0.0000], p 0.1326, adjusted p 0.5303
    1 improved, 6 regressed, 73 tied of 80 queries
```

Each measure then had a name given by hand in the evaluation: `useful@10`, `useful-dailymed@10` and `covered-dailymed@10` are `Useful(rel=2)@10`, `UsefulFrom(source='dailymed',rel=2)@10` and `CoveredFrom(source='dailymed',rel=2)@10` since 2026-12-15, when each measure names itself ([ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)). Each verdict's resamples are seeded by its measure's name, so a renamed measure's p and interval move.

Since 2026-12-15 (#8188, evals [ADR 0019](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/evals/docs/adr/0019-a-verdict-carries-a-simultaneous-interval-compatible-with-its-graph.md)) `verdictLines` labels the interval above as the marginal interval and also prints each verdict's simultaneous interval after its adjusted p.

The same counts are in the verdicts file, so a gate in CI reads them with jq:

```sh
jq -c '.verdicts[] | {change, gate}, (.primary, .secondaries[] | {name: .verdict.name, regressions: .verdict.regressions})' output/verdicts/protected-vs-today-holdout.json
```

## What the output shows

- **`ce-label-protected` meets rules 1 and 2 and fails rule 3**, as Meddit's script found at `7767675`: 0 regressed on `UsefulFrom(source='dailymed',rel=2)@10` and on `CoveredFrom(source='dailymed',rel=2)@10`, nDCG@10 better, and 1 regressed on `Useful(rel=2)@10`. That question is `q-fc892ff77130`, whose useful passages go from 7 to 6: two DailyMed label sections graded 1, which the change protects, push out two papers graded 2. On 2026-12-14 Ezz first chose to ship it as a recorded override of rule 3, then held it until a re-ranker that keeps no data can serve it (Meddit #8170).
- **The plain cross-encoder fails rule 1 on both measures**: 8 questions have fewer useful DailyMed passages, and 6 of the 21 questions with useful DailyMed evidence in the qrels lose all of it from the top 10. It meets rule 3: no question has fewer useful passages in all.
- **A regression count is a count, not a test.** It is the number of queries where the change's value minus the baseline's, in the measure's direction, is below 0 (`PairedComparison` in `scoring/paired-comparison.js` of `@zukhruf/evals`). "0 regressed" is a rule about every query, as the rule says, so the verdict's p does not decide it. A safety measure can be `better` and still fail its gate, as `Useful(rel=2)@10` does here.
- **The count does not wait for the gate.** A secondary measure behind a closed gate is `inconclusive`, and its verdict still holds its counts, so `compare` prints them. Only a verdict that is `untested`, such as one of fewer than two queries, has no count line in the output. Its counts are still in the verdicts file.

## Why not the two-run set difference

Meddit's `dropped.ts` counted the useful passages of today's top 10 that a change's top 10 leaves out, by source. Capricious has no such measure, on purpose:

- **It compares with the baseline's list, not with the qrels.** The question it answers is "did the change keep today's passages", not "does the change find the useful evidence".
- **It punishes a swap.** A change that replaces one useful DailyMed passage with another, equally useful, drops one. `UsefulFrom` ties there.
- **It credits no new evidence.** A useful passage that today missed and the change finds counts for nothing. `UsefulFrom` and `CoveredFrom` count it.
- **It led to the wrong system.** `ce-label-protected` hard-codes a place for every DailyMed passage of today's top 10, in order to pass this rule. That protection is what failed rule 3 (#8178).
- **The leading tools compare per-query values of an ordinary measure.** PyTerrier's `Experiment` with a `baseline` adds the columns of queries improved and degraded on each measure, and ranx's `compare` counts the wins, ties and losses of each query on each measure. Neither has a measure of what one run drops from another's list (agent-backlog #8167's survey).

## Things to know

- **A new measure scores again and runs no system and no judge.** The measures are in the definition of `score:<evaluation>@<split>` ([The stages and the lock](./run-a-declared-evaluation.md#the-stages-and-the-lock)). So the score stage and the comparisons of the evaluation are stale. The runs and the judgments do not change.
- **A safety measure joins the comparison's family.** It is a secondary measure, so the graphical procedure shares alpha among more secondary measures, and the adjusted p of each one can grow. The gate on its count does not depend on p.
- **A safety measure moves no other verdict's p or interval.** Each verdict draws its resamples from its own stream, seeded by the comparison's seed and the verdict's baseline, change and measure (`compareRuns` of `@zukhruf/evals/ranking`, since 0.8.512). So declaring a safety measure leaves the primary's difference, interval and p as they were. Only the multiplicity adjustment over the family depends on the declared measures: the graph's adjusted p of each verdict, and so which ones it rejects (`ManyToOneVerdicts` in `scoring/many-to-one-verdicts.js` of `@zukhruf/evals`).
- **An unjudged place counts as not useful.** Each measure here reads `grades`, which is `undefined` for a document that no one graded. Read `Unjudged@10` beside the counts: a change outside the pool can regress only because its new passages are holes. Run `capricious judge <evaluation>` first, which sends paid requests.
- **The source is in the id.** These measures read the host's id scheme, `<source>:…`. A host whose ids hold no source writes a measure that maps an id to its source in another way. The measure stays a `Measure`.
- **Meddit's measures check against the installed packages.** The three files above type-check with the `tsconfig.base.json` of this repo and `@zukhruf/evals` 0.8.502, inside a `measures` map that `satisfies Evaluation['measures']` of `@capricious/cli`.
