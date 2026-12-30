# A collection loader composes its file system, its layout and its grades

Status: Accepted 2026-12-17 (backlog #8252).

Changed 2026-12-30 (#12047): the loader tells a refusal (decision 1) by its kind, not by its class. An error that `report` of `@zukhruf/errors` calls operational becomes a `TestCollectionError`, with the text of the report, in which a known secret is redacted, as the problem and the error as the cause. So a layout of a host throws a class of its own that `brandOperational` marked, not the `RefusedDataError` of `@zukhruf/evals` that the entry of 2026-12-26 names. A missing file keeps its own sentence, and any other error still passes as it is.

Changed 2026-12-27 (#10429, [ADR 0021](./0021-a-collection-declares-the-layout-that-only-its-judge-reads.md)): the loader can hold a second layout, `judgeLayout`, which only a judge reads. `fill` of the grades part (decision 3) takes the split with its `judgeTopics`, a `SplitForJudge`, and `topics(split)` has one more caller, `loadForJudge`, as a judge reads the collection's own topics when there is no `judgeLayout`.

Changed 2026-12-26 (#10786, on zukhruf #10865): the loader tells a refusal (decision 1) by its class. A `RefusedDataError` of `@zukhruf/evals`, which a layout of a host throws too, and a `FileNotFoundError` of `@zukhruf/fs` become a `TestCollectionError`. Any other error of a read or of the build passes as it is, so a mistake in a host's layout keeps its class and its stack. Before, each `RangeError`, `TypeError` and `SyntaxError` became a problem of the collection.

Changed 2026-12-25 (#8932, d03c0cb): `judge-check` of an evaluation of a `NoGrades` collection is refused with a `NoHumanGradesError` of `@capricious/stages`, not with the `DeclarationError` that the next entry names. `peopleGraded()` has one more caller: the loader of a check refuses a part whose collection is `NoGrades` ([ADR 0019](./0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md)).

Changed 2026-12-25 (#8932, 12aaa5c): two methods of the grades part (decision 3) have another use. `peopleGraded()` now also decides whether a judge-check stage exists: a `NoGrades` collection has none, and `judge-check` of its evaluation is refused with a `DeclarationError`. `topics(split)` now serves only the systems: a judge check pools nothing and does not call it. The check takes its pairs from the qrels of the `TestCollection` that `peopleGraded()`'s loader loads (`checking`, `packages/stages/src/judge-stage.ts`).

Changed 2026-12-18 (#9220 step C5, Ezz approved the design on 2026-12-18): the engine left `@capricious/cli` for `@capricious/stages` ([ADR 0013](./0013-the-engine-is-capricious-stages-the-bin-parses-renders-and-exits.md)). The engine's code that this record names under `packages/cli/src/` is under `packages/stages/src/`, and `stages.ts` is split into modules: `stages.ts` declares the stages and is the code that every stage lists, and the stage bodies are `run-stage.ts`, `judge-stage.ts`, `agreement-stage.ts`, `score-stage.ts`, `operands.ts`, `compare-stage.ts` and `confirm-stage.ts`. The pointers below name the new paths; what the record tells of the code as it was stays as written.

Decision-makers: Ezz, on the design (2026-12-17, through the coordinating session): one `CollectionLoader` that composes three parts, the file system, the layout of each split and the grades, where the grades part is a Strategy and the factory of the loaded split (`HumanGrades` or `NoGrades`); no static methods, no flag or optional field that is valid for one part only, no type assertion, and no path for the old names. The implementer session, on the method set of the grades part from the evidence below.

A collection that no one graded yet came in as a second class beside `CollectionLoader` (#8128, ADR 0002's change of 2026-12-14): `TopicsLoader(fileSystem, layout, { ignoreIdenticalIds, splits })`. The two classes held the same file system, the same layout of each split, the same splits, the same `snapshot()` and the same mapping of a layout's refusal to a `TestCollectionError`: `TopicsLoader#read` was a recorded copy of `CollectionLoader#read` (`packages/cli/docs/copied-code.md`). They differed only in what a split holds: qrels on a scale, or topics alone. Each stage told them apart by a `kind` tag, `'judged'` or `'topics'`, in eleven places (`stages.ts`, `commands.ts`, `evaluation-loader.ts`, `load-collection.ts`), and each place repeated what follows from the kind: the score stage's key part, whether an agreement stage exists, the check of a binary relevance level against the judge's grades, the refusal of an evaluation with no judge, how a judge's grades fill the split and the topics a system gets. Ezz did not like the second loader, its name or how it came in (#8252).

The leaders keep one dataset type and make the qrels a part of it. ir_datasets builds a `Dataset(*constituents)`, where the qrels are a constituent that a dataset can lack, fixed when the dataset is declared (`has_qrels()`), and the qrels part carries its own grade definitions (`TrecQrels(file, QRELS_DEFS)`, `qrels.defs`). PyTerrier's `Dataset` has `get_topics()` and `get_qrels()`, and a dataset without qrels raises `NotImplementedError` when it is called. MTEB's `RetrievalDatasetLoader` requires qrels.

## Decision

1. **`CollectionLoader` composes three parts that vary apart:** where the files are (`FileSystem`), how each split lays them out (`(split) => Layout`), and what a split holds (`grades`). It owns once what none of them changes: the splits, `snapshot()`, the refusal of an undeclared split, and the mapping of each refusal of a layout or of `@zukhruf/evals` to one `TestCollectionError`. **Caller-visible: every collection file changes.**

   ```ts
   new CollectionLoader(fileSystem, (split) => layout, grades, {
     ignoreIdenticalIds,
     splits,
   });
   ```

2. **The grades part is a Strategy and the factory of the loaded split** (`CollectionGrades<G>` in `packages/declarations/src/grades.ts`):
   - `new HumanGrades(scale)`: people graded the collection. It reads each split with `layout.read`, checks each grade on the scale (`gradesOffScale`), and builds a `TestCollection`. A split loads as `{ snapshot, collection, scale }` (`LoadedCollection`), which the assessor's `HoleFilling.fill` takes as a `JudgedCollection`.
   - `new NoGrades()`: no one graded the collection yet; it is the Null Object of the grades. It reads each split with `layout.readTopics`, which opens no qrels file, and builds `Topics`. A split loads as `{ snapshot, topics }` (`LoadedTopics`), which `HoleFilling.fill` takes as `UngradedTopics`.
3. **Each switch on the kind became a call on the grades part** (Replace Conditional with Polymorphism). The part has these methods, and each site calls one:
   - `load(files)`: `CollectionLoader.load(split)` reads the split through it. `files` gives the part the layout's read and the build of an evals object, with the refusals mapped once by the loader.
   - `toJSON()`: what the part adds to the definition of a score stage and of an agreement stage, `{ scale }` of `HumanGrades` and nothing of `NoGrades`. The stage keys are the same as before.
   - `peopleGraded(loader)`, called as `loader.peopleGraded()`: the loader typed as one of `HumanGrades`, or none. It decides whether an agreement stage exists (its stage, the blocked stage of `plan` and the stages of `judge-check`), and an evaluation with no judge takes the loader it gives, so its type is `CollectionLoader<Q, Splits, 'HumanGrades'>`.
   - `judgeProblems(grades)`: the problems of the part beside a judge's grades. A binary `HumanGrades` whose `relevanceLevel` is not a grade of the judge above its least gives one, at `collection.grades.scale.relevanceLevel`.
   - `topics(split)`: the split's topics with the people's grades, which a judge check pools. A system gets them as `Topics`, with no grade.
   - `fill(holeFilling, split, judgments)`: the split with a judge's grades in its holes, as what the judge stage pools and what score scores (none before the first grade of a `NoGrades` split).
4. **A part names itself with a literal `name`, `'HumanGrades'` or `'NoGrades'`.** A declared file can resolve another copy of `@capricious/cli`, whose classes differ, so the evaluation's loader checks a part by its members and its name, never by `instanceof`: a `HumanGrades` declares a scale that the loader checks. The name also keys `SplitContents`, the type of what each part's split holds, so `CollectionLoader<Q, T, G>` types `load(split)` with no assertion. No stage reads the name.
5. **`TopicsLoader`, its copied `#read`, the copy's entry in `copied-code.md` and the `kind` tag are deleted**, with no alias.

## Considered Options

- **One class with an optional `scale`** (the design study of #8252: `scale?: GradeScale` in the options, stages routing on `loader.scale === undefined`). Rejected by Ezz: the absence of an optional field becomes the type code, each stage still branches on it, and the constructor needs a cast to type the scale.
- **A generic list of parts** (an Extension Object, as ir_datasets' constituents: a collection with a list of optional parts, asked by type). Speculative: there is one optional part, the grades, and a list lets a declaration name two grades parts or none.
- **Two loader classes under new names.** It keeps the copied file system, layout, splits, snapshot and read, and still needs a tag, as classes of two copies of the package differ.
- **The grades found from the files** (a missing qrels file read as ungraded, as MTEB finds its optional parts). Rejected before, in [Load a test collection](../../packages/cli/docs/recipes/load-a-test-collection.md): a lost qrels file would read as a collection that no one graded, and the judge would grade it again, paid.

## Consequences

- **A new kind of split content is a new grades part, never a sibling loader.** It implements `CollectionGrades`, adds its split's type to `SplitContents`, and each stage gets its behaviour through the part's methods.
- Every host's collection file changes: the third argument is a grades part, and a `TopicsLoader` becomes a `CollectionLoader` with `new NoGrades()`. agent-backlog and meddit migrate in their own repositories.
- A declaration error of an evaluation with no judge on a `NoGrades` collection now reads `collection: has NoGrades, so it holds no grades: …`, and the relevance-level problem is at `collection.grades.scale.relevanceLevel`.
- A system of a `NoGrades` collection gets a new `Topics` of the same corpus and queries, where it got the loaded one.

## Confirmation

- `npx nx run cli:typecheck` and `npx nx run scifact:typecheck` pass; `declarations.test.ts` still refuses, by `@ts-expect-error`, an evaluation with no judge of a `NoGrades` collection.
- `npx nx run cli:test` runs the stages on temporary roots of both parts, `HumanGrades` and `NoGrades` (`config.test.ts`, `past-version.test.ts`), with the stage keys of the committed SciFact lock unchanged.
- ir_datasets [base.py](https://raw.githubusercontent.com/allenai/ir_datasets/master/ir_datasets/datasets/base.py) :12-99 (`has_qrels` :88), :186-189 (`defs`); PyTerrier [_core.py](https://raw.githubusercontent.com/terrier-org/pyterrier/master/pyterrier/datasets/_core.py) :65-89, :403-415; MTEB [retrieval_dataset_loaders.py](https://raw.githubusercontent.com/embeddings-benchmark/mteb/main/mteb/abstasks/retrieval_dataset_loaders.py) :44-121.
