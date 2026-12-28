# Recipe: Load declared evaluations and comparisons

**Use case.** You write a script that runs the public pieces yourself, or a tool that shows what a root declares. The script needs each evaluation and each comparison as values it can call: the collection loader, each system's function, the depths, the judge, the measures and the slices, with the names that the output paths are made from. A file that is wrong must fail when it is loaded, with its path and each wrong field, and never halfway through a run. `EvaluationLoader` and `ComparisonLoader` of the `@capricious/cli` package give you both ([ADR 0002](../adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)).

**What you need.** A root that declares its evaluations and comparisons, such as SciFact's, `apps/scifact`, this repo's example root. How to write its files is in [Declare an evaluation in folders](./declare-an-evaluation-in-folders.md). The `@capricious/cli` package exports the two loaders, their `LoadedEvaluation` and `LoadedComparison` types, and the errors `DeclarationError`, `UnknownEvaluationError` and `UnknownComparisonError` (`packages/cli/src/index.ts`), which it re-exports from `@capricious/declarations`. It also exports `DecisionLoader` and `LoadedDecision`, which load a file of `decisions/` the same way, with `UnknownDecisionError` for a name that the folder does not list ([Confirm a decision](./confirm-a-decision.md)), and `CheckLoader` and `LoadedCheck`, which load a file of `checks/` the same way, with `UnknownCheckError` ([Check a judge against a pass mark](./check-a-judge-against-a-pass-mark.md)). SciFact declares no decision and no check, so the program below loads none.

## The steps

1. Make an `EvaluationLoader` with the root's srcDir, and a `ComparisonLoader` with that `EvaluationLoader`.
2. Call `list()` of each loader to get the names.
3. Call `load(name)` for each name. Catch `DeclarationError` to show the problems of a wrong file.
4. Read the loaded values.

## The program

The program loads every evaluation and every comparison of the root that its first argument names. It prints what each one declares and the file of each piece. Then it loads a name that has no file.

```ts title="load-declared.ts"
import { relative, resolve } from 'node:path';

import {
  ComparisonLoader,
  DeclarationError,
  EvaluationLoader,
  UnknownEvaluationError,
} from '@capricious/cli';

// The root is the first argument; its declared folders are in its src/.
const root = resolve(process.argv[2] ?? '.');
const srcDir = resolve(root, 'src');
const show = (file: string) => relative(root, file);

const evaluations = new EvaluationLoader({ srcDir });
const comparisons = new ComparisonLoader({ evaluations });

// A file with a wrong shape is a DeclarationError: print its problems and
// go on with the next file.
async function each<Loaded>(
  loader: { list(): Promise<string[]>; load(name: string): Promise<Loaded> },
  print: (loaded: Loaded) => void,
) {
  for (const name of await loader.list())
    try {
      print(await loader.load(name));
    } catch (error) {
      if (!(error instanceof DeclarationError)) throw error;
      console.log(`${show(error.file)}:\n- ${error.problems.join('\n- ')}`);
    }
}

await each(evaluations, (loaded) => {
  const { depth, measures } = loaded.evaluation;
  console.log(`evaluation ${loaded.name} (${show(loaded.file)})`);
  console.log(
    `  collection ${loaded.collection.name} (${show(loaded.collection.file)})`,
  );
  for (const [system, file] of Object.entries(loaded.systemFiles))
    console.log(`  system ${system} (${show(file)})`);
  // An evaluation of complete qrels has no judge and no pool (ADR 0011).
  if (loaded.judge === undefined) console.log(`  no judge, depth ${depth}`);
  else {
    console.log(`  judge ${loaded.judge.name} (${show(loaded.judge.file)})`);
    console.log(`  depth ${depth}, pool depth ${loaded.evaluation.pool.depth}`);
  }
  for (const measure of measures)
    console.log(
      `  measure ${measure.name}: ${measure.higherIsBetter ? 'higher' : 'lower'} is better`,
    );
});

await each(comparisons, (loaded) => {
  const { design, test } = loaded.comparison;
  console.log(
    `comparison ${loaded.name}: ${design.kind} on ${loaded.evaluation.name}, ${test.resamples} resamples, seed ${test.seed}`,
  );
});

// A name with no file.
try {
  await evaluations.load('scifact-bm5');
} catch (error) {
  if (!(error instanceof UnknownEvaluationError)) throw error;
  console.log(`${error.name}: no "${error.evaluation}"; known: ${error.known}`);
}
```

Put the file in a folder that resolves these packages, such as a folder with a link to the `node_modules` of the repository that holds the root. Run it from that repository's root. When the packages are workspace packages of that repository, as they were in the retrieval-eval repo until 2026-12-13 and are in this one, the condition `@capricious/source` makes each `@capricious/*` import read the package's source (`packages/cli/package.json` `exports`), so the program needs no build:

```sh
node --conditions=@capricious/source load-declared.ts apps/scifact
```

Output (2026-12-25):

```text
evaluation scifact-bm25 (src/evaluations/scifact-bm25.ts)
  collection scifact (src/collections/scifact.ts)
  system sqlite-bm25 (src/systems/sqlite-bm25.ts)
  system sqlite-bm25-unicode61 (src/systems/sqlite-bm25-unicode61.ts)
  judge umbrela-deepseek (src/judges/umbrela-deepseek.ts)
  depth 100, pool depth 10
  measure nDCG@10: higher is better
  measure RR: higher is better
  measure R@100: higher is better
  measure Unjudged@10: lower is better
comparison porter-vs-unicode61: many-to-one on scifact-bm25, 10000 resamples, seed 42
UnknownEvaluationError: no "scifact-bm5"; known: scifact-bm25
```

The `list` command of the bin loads and checks the same files. Run it from this repo's root:

```sh
npx capricious list --root apps/scifact
```

Output (2026-12-25):

```text
scifact-bm25  collection scifact  splits test  judge umbrela-deepseek  systems sqlite-bm25, sqlite-bm25-unicode61
porter-vs-unicode61  evaluation scifact-bm25  split test  many-to-one  systems sqlite-bm25, sqlite-bm25-unicode61
```

## What the output shows

- **`list()` gives the names, and imports no file.** A name is the stem of a `*.ts` file directly in `<srcDir>/evaluations` or `<srcDir>/comparisons`, sorted (`declaredFiles`, `packages/declarations/src/declared-files.ts`). So SciFact has one evaluation and one comparison, `porter-vs-unicode61`.
- **`load(name)` imports the file and checks its default export by its shape.** It imports the file with `import()`, and Node strips the types (`importDeclared` and `importFile`, `packages/declarations/src/declared-files.ts`). Then it checks each field. It puts every problem of the file in one `DeclarationError`, with the file and one line for each problem (`DeclarationError`, `packages/declarations/src/errors.ts`). The problems that each loader refuses are in [What the loaders refuse](./declare-an-evaluation-in-folders.md#what-the-loaders-refuse).
- **A loaded evaluation names each piece by its file** (`LoadedEvaluation`, `packages/declarations/src/evaluation-loader.ts`). `name` and `file` are the evaluation's own. `collection` and `judge` are the name and the file of the one file of `collections/` and of `judges/` that default-exports the evaluation's collection and judge: the loader finds each by identity, and refuses an evaluation whose collection or judge no such file exports, because their names name the folders of the runs and the grades (`findOwner`, `packages/declarations/src/evaluation-loader.ts`, #7862). `systemFiles` gives the file of `systems/` that exports each system: as its default export, by a name, or as a value of an object that it exports. A default export comes before another export of the same system. A system that no such file exports gets the evaluation's own file (`EvaluationLoader.load`, `packages/declarations/src/evaluation-loader.ts`).
- **A measure gives its name and its direction.** The loader checks that each measure has a `name` string, a `score` method and a `higherIsBetter` boolean, and that no two measures share a name (the `measures` of the `evaluation` schema, `packages/declarations/src/evaluation-loader.ts`). Each measure of `@zukhruf/evals/ranking` names itself as ir_measures prints it, so SciFact's are `nDCG@10`, `RR`, `R@100` and `Unjudged@10`. `Unjudged` declares `higherIsBetter: false`, so `Unjudged@10` is lower is better ([GLOSSARY.md](../../GLOSSARY.md)). The compare stage gives the measures to `compareRuns`, which compares each in its direction (`compare` in `packages/stages/src/compare-stage.ts`).
- **A loaded comparison holds its loaded evaluation** (`LoadedComparison`, `packages/declarations/src/comparison-loader.ts`). The loader finds the file of `evaluations/` that default-exports the comparison's `evaluation`, by identity, and loads it with the `EvaluationLoader` that it is made with (`ComparisonLoader.load`, `packages/declarations/src/comparison-loader.ts`). An `EvaluationLoader` loads each evaluation once and keeps the result, a failure too (`EvaluationLoader`, `packages/declarations/src/evaluation-loader.ts`), so the comparison holds the same object that `evaluations.load(name)` gives. Each problem of that evaluation is a problem of the comparison too, after `evaluation (<name>): `, and the evaluation's error is the cause of the comparison's. Then the loader checks that the design names only systems and measures of the evaluation (`fitProblems`, `packages/declarations/src/comparison-loader.ts`). A design can name any measure of the evaluation by its name, `Unjudged@10` too, and it is compared in its own direction.
- **A name that the folder does not list is `UnknownEvaluationError`**, or `UnknownComparisonError` for a comparison. Its `known` field lists the names that the folder has (`UnknownEvaluationError` and `UnknownComparisonError`, `packages/declarations/src/errors.ts`). A name with a path in it gives the same error (`importDeclared`, `packages/declarations/src/declared-files.ts`).
- **`list` of the bin loads every file in the same way** (`loadAll` and `loadEach`, `packages/stages/src/root.ts`). It prints one line for each evaluation, each comparison, each decision and each check that loads (`surveyText`, `packages/cli/src/render.ts`). When a file does not load, it prints the files that load, then fails with an `AggregateError` of the `DeclarationError`s. The bin prints the message of that error first, then the error of an evaluation once, and under it one line, `not loaded because of evaluation <name>: <names>`, for the comparisons and the decisions whose only problems are that evaluation's (`unloadedText`, `packages/cli/src/render.ts`). The message of the `AggregateError` counts every failure of each kind, such as `<n> of <m> evaluations do not load`. `--json` prints the same rows as JSON.

## Things to know

- **`EvaluationLoader` takes the srcDir, not the root.** So does `CheckLoader`. `ComparisonLoader` and `DecisionLoader` take the `EvaluationLoader`, and read its srcDir. The bin reads the root's `capricious.config.ts` to find the srcDir (`loadConfig`, `packages/declarations/src/config.ts`). The package does not export that function (`index.ts`), so a script gives the srcDir itself. SciFact's srcDir is the default, `./src`.
- **`loaded.evaluation` is not the file's default export.** The schema parses it into a new object, and the `judge` object into a new one too (the `evaluation` and `judge` schemas, `packages/declarations/src/evaluation-loader.ts`). The collection, each system, each measure, each slice and the judge's prompt are the declared instances. So compare a piece with a file's export by identity only for these.
- **A file that throws while Node loads it is a `DeclarationError` too**, with the one problem `does not load: <reason>` and the error as its cause (`importFile`, `packages/declarations/src/declared-files.ts`). The reason is the whole message, which can have several lines, when `report` of `@zukhruf/errors` says that a person can fix the error, as for the `ExitError` of a process; for any other error it is the first line, such as `Error: boom` (`loadFailure`, in the same file). `report` cuts the middle of a message of more than 10,000 characters. A file that the folder lists and that Node does not find, such as a symbolic link whose target is gone, is one too, with the problem `cannot be opened: …` (`importDeclared`, in the same file). The loaders let every other error propagate, and the program above throws it again.
- **The script and the bin call the same pieces.** The loaders give values, and the stages call the public pieces with them ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md#things-to-know)). To run the stages, use the bin: [Run a declared evaluation](./run-a-declared-evaluation.md) and [Compare declared evaluations](./compare-declared-evaluations.md).
