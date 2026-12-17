import {
  type Layout,
  Qrels,
  TestCollection,
  Topics,
  TopicsWithQrels,
} from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';
import type { JsonValue } from '@zukhruf/incremental';

import {
  type ChangedPair,
  type FilledTopics,
  type GradeScale,
  type HoleFilling,
  type JudgedQuery,
  type Judgments,
  type OutsidePair,
  gradesOffScale,
} from '@capricious/assessor';

import type { CollectionLoader } from './collection-loader.ts';
import type { Splits } from './splits.ts';

// What a split holds, by the grades part that reads it: the TestCollection
// that people graded, with the scale of their grades, which a judge's grade
// is put on (the assessor's JudgedCollection); or the topics that no one
// graded yet, whose only grades are a judge's, as given (its UngradedTopics).
export type SplitContents<Q> = {
  readonly HumanGrades: {
    readonly scale: GradeScale;
    readonly collection: TestCollection<Q>;
  };
  readonly NoGrades: { readonly topics: Topics<Q> };
};

// The name of each grades part, which keys what its split holds.
export type GradesName = keyof SplitContents<unknown>;

// A split as a stage reads it: what its grades part read, and the snapshot of
// the files it was read from, which a system gets to key the index it keeps
// between runs. Q is each query, as the layout reads it.
export type LoadedSplit<Q, G extends GradesName> = {
  readonly snapshot: string;
} & SplitContents<Q>[G];

export type LoadedCollection<Q = string> = LoadedSplit<Q, 'HumanGrades'>;
export type LoadedTopics<Q = string> = LoadedSplit<Q, 'NoGrades'>;

// What a grades part reads a split through. The loader owns what no part
// changes: the split's layout and the collection's files, each refusal of a
// layout or of evals mapped to one TestCollectionError, and whether the
// queries are documents of the corpus.
export type SplitFiles<Q> = {
  // A layout stops at the first missing file, or at the first problem of a
  // text with a RangeError, a TypeError or a SyntaxError.
  read<D>(
    read: (layout: Layout<Q>, fileSystem: FileSystem) => Promise<D>,
  ): Promise<D>;
  // evals stops at its first problem with a RangeError, refused with the
  // part's own problems of the data; problems alone are refused too.
  build<C>(
    build: (ignoreIdenticalIds: boolean) => C,
    problems: readonly string[],
  ): C;
};

// The holes of a split that a judge's grades fill, whatever the part.
export type FilledSplit<Q> = {
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
  // What a judge stage pools: the topics with every grade so far, which
  // DepthPool keeps, so it marks each other pooled pair a hole.
  readonly pooled: Topics<Q>;
  // What score scores: undefined while no grade is in a split that no one
  // graded, as Qrels holds one query or more.
  readonly scored: TestCollection<Q> | undefined;
};

// What a collection's splits hold, the Strategy that CollectionLoader reads
// each split with and the factory of the split it loads: HumanGrades or
// NoGrades. A new kind of split content is a new grades part, never a sibling
// loader (ADR 0012). The stages ask the part, not its name, what follows from
// it.
export interface CollectionGrades<G extends GradesName> {
  // Its class's name: the evaluation's loader tells the parts apart by it, as
  // a declared file can resolve another copy of this package, whose classes
  // differ.
  readonly name: G;
  // Reads the split's files and checks what they hold.
  load<Q>(files: SplitFiles<Q>): Promise<SplitContents<Q>[G]>;
  // What the part adds to the definition of a score stage: a change of it
  // stales the score, not the paid judge.
  toJSON(): { readonly [key: string]: JsonValue };
  // The collection, of the grades of people: the one an agreement of a judge
  // with them reads and an evaluation with no judge scores. None when no one
  // graded it.
  peopleGraded<Q, T extends Splits>(
    collection: CollectionLoader<Q, T, G>,
  ): readonly CollectionLoader<Q, T, 'HumanGrades'>[];
  // The problems of the part beside a judge's grades, each with its path in
  // the part.
  judgeProblems(grades: readonly number[]): readonly {
    readonly path: readonly string[];
    readonly message: string;
  }[];
  // The split's topics with the grades of its people, which a judge check
  // pools; a system gets them as Topics, with no grade on them.
  topics<Q>(split: SplitContents<Q>[G]): Topics<Q>;
  // The split with a judge's grades in its holes.
  fill<Q extends JudgedQuery>(
    holeFilling: HoleFilling<number>,
    split: SplitContents<Q>[G],
    judgments: readonly Judgments<number>[],
  ): Promise<FilledSplit<Q>>;
}

// A collection that people graded: each split's layout reads its qrels, and
// each grade is checked on the scale, which says what a person's grade means
// beside a judge's.
export class HumanGrades implements CollectionGrades<'HumanGrades'> {
  readonly name = 'HumanGrades';
  readonly scale: GradeScale;

  constructor(scale: GradeScale) {
    this.scale = scale;
  }

  async load<Q>(
    files: SplitFiles<Q>,
  ): Promise<SplitContents<Q>['HumanGrades']> {
    const data = await files.read((layout, fileSystem) =>
      layout.read(fileSystem),
    );
    return {
      scale: this.scale,
      // Each grade off the scale is a problem of the same error.
      collection: files.build(
        (ignoreIdenticalIds) =>
          new TestCollection({ ...data, ignoreIdenticalIds }),
        gradesOffScale(data.qrels, this.scale),
      ),
    };
  }

  toJSON(): { readonly scale: GradeScale } {
    return { scale: this.scale };
  }

  peopleGraded<Q, T extends Splits>(
    collection: CollectionLoader<Q, T, 'HumanGrades'>,
  ): readonly [CollectionLoader<Q, T, 'HumanGrades'>] {
    return [collection];
  }

  // A binary collection's level is a grade of the judge above the least, so a
  // judge grade can fall on each side of it.
  judgeProblems(grades: readonly number[]): readonly {
    readonly path: readonly string[];
    readonly message: string;
  }[] {
    if (this.scale.relevance !== 'binary') return [];
    const { relevanceLevel } = this.scale;
    const [, ...levels] = grades;
    if (levels.includes(relevanceLevel)) return [];
    return [
      {
        path: ['scale', 'relevanceLevel'],
        message: `is ${relevanceLevel}, not a grade of the judge above its least: ${levels.join(', ')}`,
      },
    ];
  }

  // A TestCollection keeps its qrels, which DepthPool keeps.
  topics<Q>({ collection }: SplitContents<Q>['HumanGrades']): Topics<Q> {
    return collection;
  }

  // Each judge's grade is put on the scale.
  async fill<Q extends JudgedQuery>(
    holeFilling: HoleFilling<number>,
    split: SplitContents<Q>['HumanGrades'],
    judgments: readonly Judgments<number>[],
  ): Promise<FilledSplit<Q>> {
    const { qrels, outside, changed } = await holeFilling.fill(
      split,
      judgments,
    );
    const { corpus, queries, ignoreIdenticalIds } = split.collection;
    const collection = new TestCollection({
      corpus,
      queries,
      qrels,
      ignoreIdenticalIds,
    });
    return { outside, changed, pooled: collection, scored: collection };
  }
}

// A collection that no one graded yet, pooled first and then judged, as TREC
// pools its runs before any judgment: the layout of each split reads its
// corpus and every query and opens no qrels file. It has no scale: no person
// gave a grade for a judge's grade to be put beside, so each judge's grade
// stays as given.
export class NoGrades implements CollectionGrades<'NoGrades'> {
  readonly name = 'NoGrades';

  async load<Q>(files: SplitFiles<Q>): Promise<SplitContents<Q>['NoGrades']> {
    const data = await files.read((layout, fileSystem) =>
      layout.readTopics(fileSystem),
    );
    return {
      topics: files.build(
        (ignoreIdenticalIds) => new Topics({ ...data, ignoreIdenticalIds }),
        [],
      ),
    };
  }

  // No scale: the score of a judge's grades as given.
  toJSON(): { readonly [key: string]: never } {
    return {};
  }

  peopleGraded(): readonly [] {
    return [];
  }

  judgeProblems(): readonly [] {
    return [];
  }

  // No person graded, so a judge check pools no pair to check.
  topics<Q>({ topics }: SplitContents<Q>['NoGrades']): Topics<Q> {
    return topics;
  }

  // The judge's grades as given. Score scores only the queries that they
  // judge.
  async fill<Q extends JudgedQuery>(
    holeFilling: HoleFilling<number>,
    split: SplitContents<Q>['NoGrades'],
    judgments: readonly Judgments<number>[],
  ): Promise<FilledSplit<Q>> {
    const { grades, outside, changed } = await holeFilling.fill(
      split,
      judgments,
    );
    const { topics } = split;
    // DepthPool keeps the grades of TopicsWithQrels and marks every other
    // pooled pair a hole. Qrels hold one query or more, so before the first
    // grade the topics pool alone.
    if (grades.size === 0)
      return { outside, changed, pooled: topics, scored: undefined };
    const { corpus, queries, ignoreIdenticalIds } = topics;
    return {
      outside,
      changed,
      pooled: new TopicsWithQrels({
        corpus,
        queries,
        qrels: new Qrels(grades),
        ignoreIdenticalIds,
      }),
      scored: gradedCollection(topics, grades),
    };
  }
}

// The topics' queries that the grades judge, with the grades as their qrels:
// trec_eval and BEIR score only the queries that the qrels judge.
export function gradedCollection<Q>(
  { corpus, queries, ignoreIdenticalIds }: Topics<Q>,
  grades: FilledTopics<number>['grades'],
): TestCollection<Q> {
  return new TestCollection({
    corpus,
    queries: new Map(queries.entries().filter(([query]) => grades.has(query))),
    qrels: new Qrels(grades),
    ignoreIdenticalIds,
  });
}
