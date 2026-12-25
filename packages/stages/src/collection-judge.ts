import type { QueryType } from '@zukhruf/retrieval';

import { type Judge, RoutedJudge } from '@capricious/assessor';
import type { DeclaredFile, Evaluation } from '@capricious/declarations';
import type { JudgedLoadedEvaluation } from '@capricious/declarations/loaders';

import type { SplitRun } from './declared.ts';
import { stageNames } from './stage-names.ts';

// The evaluations that grade one split of a collection with one judge. They
// share its judge stage, which pools the runs of all of them on the split, at
// the deepest of their pools, and its judge-check stage: a grade belongs to a
// (query, document) pair, not to an evaluation, and a pool of depth k keeps
// every measure at a cutoff of k or less exact (TREC DL 2019). No pair is paid
// twice, and no evaluation holds a copy.
export class CollectionJudge {
  readonly collection: DeclaredFile;
  readonly split: string;
  readonly judge: DeclaredFile;
  readonly evaluations: readonly [
    JudgedLoadedEvaluation,
    ...JudgedLoadedEvaluation[],
  ];
  // Its evaluations declare the judge of one file of judges/.
  readonly routed: RoutedJudge<number>;

  // groupCollectionJudges builds each, so its evaluations share a
  // collection, whose splits are one declaration's, and a judge.
  constructor(
    split: string,
    evaluations: readonly [JudgedLoadedEvaluation, ...JudgedLoadedEvaluation[]],
  ) {
    const [first] = evaluations;
    this.collection = first.collection;
    this.split = split;
    this.judge = first.judge;
    this.evaluations = evaluations;
    this.routed = new RoutedJudge(first.evaluation.judge);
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

  // Its evaluations declare the judge of one file of judges/ and the
  // collection of one file of collections/.
  get declared(): {
    readonly judge: Judge;
    readonly collection: Evaluation<QueryType>['collection'];
  } {
    const [{ evaluation }] = this.evaluations;
    return { judge: evaluation.judge, collection: evaluation.collection };
  }

  // The lowest budget that one of its evaluations declares, and its file: the
  // batch grades the pairs of each evaluation, so it keeps the budget of each.
  get budget(): { readonly usd: number; readonly file: string } | undefined {
    return this.evaluations
      .flatMap(({ file, evaluation }) =>
        evaluation.budget === undefined
          ? []
          : [{ usd: evaluation.budget, file }],
      )
      .toSorted((one, other) => one.usd - other.usd)[0];
  }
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
