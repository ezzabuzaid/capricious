import type { QueryType } from '@zukhruf/retrieval';

import { type Judge, RoutedJudge } from '@capricious/assessor';
import type {
  CheckPart,
  DeclaredFile,
  Evaluation,
  JudgeAndBudget,
} from '@capricious/declarations';
import type {
  JudgedLoadedEvaluation,
  LoadedCheck,
} from '@capricious/declarations/loaders';

import type { SplitRun } from './declared.ts';
import { stageNames } from './stage-names.ts';

type SplitFiles = {
  readonly collection: DeclaredFile;
  readonly split: string;
  readonly judge: DeclaredFile;
};

// An evaluation or a check that asks a judge for the grades of a split.
type Asker = {
  readonly name: string;
  readonly file: string;
  readonly judging: JudgeAndBudget;
};

// The judge of one file of judges/ on one split of a collection, for each
// declaration that asks for it: a grade belongs to a (query, document) pair,
// not to a declaration, so no pair is paid twice.
export abstract class SplitJudge {
  readonly collection: DeclaredFile;
  readonly split: string;
  readonly judge: DeclaredFile;
  readonly declared: Judge;
  readonly routed: RoutedJudge<number>;
  // Any of its askers names the command that sends its pairs.
  readonly askedBy: string;
  // The lowest budget that one of its askers declares, and its file: the
  // batch grades the pairs of each, so it keeps the budget of each.
  readonly budget: { readonly usd: number; readonly file: string } | undefined;

  constructor(
    { collection, split, judge }: SplitFiles,
    askers: readonly [Asker, ...Asker[]],
  ) {
    const [first] = askers;
    this.collection = collection;
    this.split = split;
    this.judge = judge;
    this.declared = first.judging.judge;
    this.routed = new RoutedJudge(first.judging.judge);
    this.askedBy = first.name;
    this.budget = askers
      .flatMap(({ file, judging: { budget } }) =>
        budget === undefined ? [] : [{ usd: budget, file }],
      )
      .toSorted((one, other) => one.usd - other.usd)[0];
  }

  // The loader that the collection's file declares, whose splits hold the
  // pairs and the texts that the judge reads.
  abstract get loader(): Evaluation<QueryType>['collection'];
}

// The evaluations that grade the holes of one split of a collection with one
// judge. They share its judge stage, which pools the runs of all of them on
// the split, at the deepest of their pools: a pool of depth k keeps every
// measure at a cutoff of k or less exact (TREC DL 2019).
export class CollectionJudge extends SplitJudge {
  readonly evaluations: readonly [
    JudgedLoadedEvaluation,
    ...JudgedLoadedEvaluation[],
  ];

  // groupCollectionJudges builds each, so its evaluations share a
  // collection, whose splits are one declaration's, and a judge.
  constructor(
    split: string,
    evaluations: readonly [JudgedLoadedEvaluation, ...JudgedLoadedEvaluation[]],
  ) {
    const [first, ...rest] = evaluations;
    super({ collection: first.collection, split, judge: first.judge }, [
      evaluationAsker(first),
      ...rest.map(evaluationAsker),
    ]);
    this.evaluations = evaluations;
  }

  get loader(): Evaluation<QueryType>['collection'] {
    return this.evaluations[0].evaluation.collection;
  }

  // Each system once: evaluations that declare one system of a collection
  // share its run (Stages.from).
  get pooledSystems(): string[] {
    return [
      ...new Set(
        this.evaluations.flatMap(({ evaluation }) =>
          Object.keys(evaluation.systems),
        ),
      ),
    ];
  }

  get poolDepth(): number {
    return Math.max(
      ...this.evaluations.map(({ evaluation }) => evaluation.pool.depth),
    );
  }
}

// The evaluations and the checks that ask one judge for the pairs that people
// graded of one split. They share its judge-check stage.
export class CheckedJudge extends SplitJudge {
  readonly graded: CheckPart['collection'];

  constructor(
    files: SplitFiles,
    graded: CheckPart['collection'],
    askers: readonly [Asker, ...Asker[]],
  ) {
    super(files, askers);
    this.graded = graded;
  }

  get loader(): CheckPart['collection'] {
    return this.graded;
  }
}

function evaluationAsker({
  name,
  file,
  evaluation,
}: JudgedLoadedEvaluation): Asker {
  return { name, file, judging: evaluation };
}

// One for each split of each collection and judge; an evaluation with no
// judge has none.
export function groupCollectionJudges(
  bySplit: readonly SplitRun[],
): CollectionJudge[] {
  const judged = bySplit.flatMap(({ split, loaded }) =>
    loaded.judge === undefined ? [] : [{ split, loaded }],
  );
  return Map.groupBy(judged, ({ split, loaded: { collection, judge } }) =>
    stageNames.judge(collection.name, split, judge.name),
  )
    .values()
    .flatMap(([first, ...rest]) =>
      first === undefined
        ? []
        : [
            new CollectionJudge(first.split, [
              first.loaded,
              ...rest.map(({ loaded }) => loaded),
            ]),
          ],
    )
    .toArray();
}

// One for each split of a collection that people graded and judge that an
// evaluation judges it with or a check names. None for a held-out split:
// confirm reads neither the check nor its agreement, and a judge tuned on the
// answers would then grade the holes that the confirmation scores (ADR 0007).
export function groupCheckedJudges(
  bySplit: readonly SplitRun[],
  checks: readonly LoadedCheck[],
): CheckedJudge[] {
  const asked = [
    ...bySplit.flatMap(({ kind, loaded, split }) => {
      if (kind === 'confirmation' || loaded.judge === undefined) return [];
      const { collection, judge } = loaded;
      return loaded.evaluation.collection.peopleGraded().map((graded) => ({
        files: { collection, split, judge },
        graded,
        asker: evaluationAsker(loaded),
      }));
    }),
    ...checks.flatMap(({ name, file, judge, check, parts }) =>
      parts.map(({ collection, split, graded }) => ({
        files: { collection, split, judge },
        graded,
        asker: { name, file, judging: check },
      })),
    ),
  ];
  return Map.groupBy(asked, ({ files: { collection, split, judge } }) =>
    stageNames['judge-check'](collection.name, split, judge.name),
  )
    .values()
    .flatMap(([first, ...rest]) =>
      first === undefined
        ? []
        : [
            new CheckedJudge(first.files, first.graded, [
              first.asker,
              ...rest.map(({ asker }) => asker),
            ]),
          ],
    )
    .toArray();
}
