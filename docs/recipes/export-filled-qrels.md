# Recipe: Export an evaluation's filled qrels

**Use case.** You want the filled qrels of an evaluation as a file. Maybe you share them, or you score another system with your own tools. capricious writes no filled qrels: the `judge` and `score` stages compute them in memory. The `qrels` command prints them.

**What you need.** A root that declares the evaluation, such as SciFact's, `apps/scifact`, this repo's example root. When the evaluation declares a judge, the judgments files of its collection by its judge, in `<outDir>/judgments/<collection>/<split>/<judge>/`, are optional; an evaluation with no judge reads none. The command needs no run file and no scores.

## The program

`qrels` of `Root`, `packages/stages/src/root.ts`:

```ts
class Root {
  // …

  // Not a stage: the qrels that score computes on the split, written nowhere.
  // The split is needed when the collection has more than one, as a
  // comparison's is.
  async qrels(
    evaluation: string,
    split: string | undefined,
  ): Promise<FilledQrels> {
    const loaded = this.#evaluationNamed(evaluation);
    const picked = pickSplit(loaded.evaluation.collection.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const problems = heldOutProblems(
      this.#declared.heldOut,
      loaded,
      picked.split,
    );
    if (problems.length > 0) throw new DeclarationError(loaded.file, problems);
    const warnings: Warning[] = [];
    const collection = await filledCollection(
      loaded,
      picked.split,
      this.#config.outDir,
      new DeclaredCollection(
        loaded.collection,
        loaded.evaluation.collection,
      ).loadOnce(),
      (warning) => {
        warnings.push(warning);
      },
    );
    return { qrels: collection.qrels, warnings };
  }
}
```

Run it from this repo's root, and send the output to a file:

```sh
npx capricious qrels scifact-bm25 --root apps/scifact > scifact-filled.json
```

The file is 84,072 bytes, so this recipe shows two short views of it, made with jq on 2026-12-17. The first view prints the grades of query 3:

```sh
npx capricious qrels scifact-bm25 --root apps/scifact | jq -c '."3"'
```

```text
{"2107238":0,"2739854":0,"3672261":0,"4378885":0,"4414547":0,"4632921":0,"13519661":0,"14019636":0,"14717500":1,"19497526":0,"23389795":0,"32181055":0}
```

The second view counts the queries, the pairs and each grade:

```sh
npx capricious qrels scifact-bm25 --root apps/scifact | jq -c '{queries: length, pairs: ([.[][]] | length), grades: ([.[][]] | group_by(.) | map({key: (.[0] | tostring), value: length}) | from_entries)}'
```

```text
{"queries":300,"pairs":4270,"grades":{"0":3821,"1":449}}
```

Both views come from the judgments files in `apps/scifact/output/judgments/scifact/test/umbrela-deepseek/` at the time of the run: DeepSeek's judging `cd9ad259` graded the 3,664 holes of the pool, and judging `4d9a9b56` graded the 267 pairs that the Lucene BM25 rerank (`7be5978`) brought into the top 10s, so the 339 human pairs and the 3,931 judged pairs make 4,270. A new `capricious judge scifact-bm25` adds grades, so the counts change.

## What it does

- It prints the filled qrels to stdout as ranx's qrels JSON: `{ query: { document: grade } }`, with a 2-space indent and a newline at the end. `new JsonQrels().stringify(qrels)` of `@zukhruf/evals/ranking` writes this text. `new JsonQrels().parse(text)` reads it back.
- It is not a stage. It writes no file and no lock entry, and it runs no other stage first.
- It prints one split. SciFact's collection has one, `test`, so the command names none. Of a collection with more than one split, `--split <split>` names it, and with none the bin exits 1 with an `UnknownSplitError` that names the splits, such as `capricious: no split is named, and the collection has 2: dev, test`.
- It computes the qrels with `filledCollection` of `packages/stages/src/score-stage.ts`, which returns the `TestCollection` that the `score` stage scores. The `score` stage calls the same function (`score`, `packages/stages/src/score-stage.ts`), so the printed qrels are the ones the scores use.
- Of an evaluation with no judge ([ADR 0011](../adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)), `filledCollection` returns the collection's qrels as they are and reads no judgments folder, so the output is the human qrels.
- Of a collection that people graded, a collection of `HumanGrades`, judged by the evaluation's judge, `filledCollection` starts from the collection's qrels. It adds the judge grade of each hole, from every `*.json` file of `<outDir>/judgments/<collection>/<split>/<judge>/`, the folder of the evaluation's collection and judge, except a `*.batch.json` file (`readJudgments`, `packages/stages/src/files.ts`). Every evaluation of one collection and one judge prints the same grades of the judge. `HoleFilling` of `@capricious/assessor` puts each judge grade on the collection's grade scale. SciFact is binary at relevance level 2, so every grade is 0 or 1. With no judgments file, the output is the human qrels.
- Of a collection that no one graded, a collection of `NoGrades` ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md)), the judge's grades are the only grades: `HoleFilling` gives them as the judge gave them, on no scale, and the output holds only the queries that the judge graded (`gradedCollection`, `packages/assessor/src/filling/hole-filling.ts`). With no grade yet, the command exits 1 with an `UngradedTopicsError`, which names the judgments folder and `capricious judge <evaluation>`.
- A judged pair whose query or document is not in the collection is left out. The command then prints one line on stderr for each judgments file that holds such pairs (`filling`, `packages/stages/src/score-stage.ts`). stdout stays valid JSON.
- A grade fills its hole only while the collection and the evaluation's judge send its pair as the request that the grade keeps, the SHA-256 of the judge's model, its sampling, its settings and the prompt that the judge sent. A pair whose query text, passage text, or judge model, sampling, settings or prompt changed since it was graded, or whose grade the judge cannot give now, is a hole again, and the command prints one stderr line for each judgments file that holds such pairs (`filling`, `packages/stages/src/score-stage.ts`). `capricious judge <evaluation>` grades only those pairs again.
- A judgments file written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of `@capricious/assessor`) stops the command with exit 1 and one line, a `JudgmentsFileError` of `@capricious/assessor`: `<file> is not a judgments file: judge.sampling: missing: … delete it and judge its pairs again`.
- Its options are `--root <folder>` (default `.`), `--split <split>`, `--env-file <file>` and `-h`, `--help` (`qrels` in the `commands` of `packages/cli/src/commands.ts`).

## The TREC text

The command prints JSON only. It has no `--format` option. trec_eval reads its own text qrels, one `query 0 document grade` line for each pair. `new TrecQrels().stringify(qrels)` of `@zukhruf/evals/ranking` writes that text, but the command does not call it.
