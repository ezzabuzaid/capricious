import { Qrels } from '@zukhruf/evals/ranking';

import { TestCollection, type Topics } from '@capricious/collections';

import {
  type JudgedGrade,
  heldGrades,
  judgedPairs,
} from '../judging/held-grades.ts';
import type { Judgments } from '../judging/judgments.ts';
import type { RoutedJudge } from '../judging/routed-judge.ts';
import type {
  JudgeModel,
  JudgedQuery,
  RubricJudge,
} from '../judging/rubric-judge.ts';
import {
  type GradeScale,
  gradeOnScale,
  refuseOffJudge,
} from './grade-scale.ts';

// A judged pair whose query is not one of the collection's queries, or whose
// document is not in its corpus. It is not part of the evaluation, as a
// qrels line of another collection is not: trec_eval and pytrec_eval score
// only the queries of the run, and BEIR's loader keeps only the qrels of its
// queries.
export type OutsidePair = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
};

// A judged pair that the collection and the judge send now as another
// request than the one its grade answers, or whose grade the judge cannot
// give now: the query's information need (the string, or a record's query),
// the passage's text, or the judge's model, sampling, settings, prompt or
// grades changed. It is a hole again.
export type ChangedPair = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
};

// A collection that people graded, on the scale of its grades. judgeTopics are
// the texts that its judge reads: the collection itself, or other texts of the
// same queries and documents, as TREC's assessors read a topic's narrative
// that no system gets. Only a prompt is rendered from them: which pairs are
// the collection's is the collection's to say, so the two are apart.
export type JudgedCollection = {
  readonly collection: TestCollection<JudgedQuery>;
  readonly scale: GradeScale;
  readonly judgeTopics: Topics<JudgedQuery>;
};

// The corpus and the queries of a collection that no one graded yet: a
// judge's grades are its only grades, and stay as given. judgeTopics are the
// texts that the judge reads, as in a JudgedCollection.
export type UngradedTopics = {
  readonly topics: Topics<JudgedQuery>;
  readonly judgeTopics: Topics<JudgedQuery>;
};

export type GradesByQuery<S extends number> = ReadonlyMap<
  string,
  ReadonlyMap<string, S>
>;

export type UnfilledPairs = {
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
};

export type Filled = UnfilledPairs & { readonly qrels: Qrels };

// The judge's grades of the topics: none before the first judging, which
// Qrels refuses, so they are a map.
export type FilledTopics<G extends number> = UnfilledPairs & {
  readonly grades: GradesByQuery<G>;
};

// A grade holds for the pair it answers, not for a version of the
// collection: it fills a hole while the collection and the judge send the
// pair as the request the grade keeps. autoqrels caches a grade by its pair
// alone; the request also holds the judge's model, settings and prompt.
// A judge sends a pair on each of its routes as the request of that route's
// model and settings, so a grade of any route it declares fills the hole, and
// a grade of a route it no longer declares does not.
// The request holds the rendered prompt and not the grades, so a grade that
// the judge cannot give now is a hole again too. A judgments file does not
// name its judge's grades: fill takes any judge's, and a grade that fills a
// hole is one of G.
export class HoleFilling<G extends number> {
  readonly #judge: RubricJudge<G>;
  readonly #models: readonly [JudgeModel, ...JudgeModel[]];

  // The judge that grades the collection's holes now, on the model of each
  // route that it sends its prompts on.
  constructor(judge: Pick<RoutedJudge<G>, 'prompt' | 'models'>) {
    this.#judge = judge.prompt;
    this.#models = judge.models;
  }

  // Each judge's grade is put on the scale of the collection's grades. One
  // qrels holds one scale, so a graded collection whose people gave a grade
  // that the judge cannot give is refused, with a RangeError that names each.
  fill(
    topics: UngradedTopics,
    judgments: readonly Judgments<number>[],
  ): Promise<FilledTopics<G>>;
  fill(
    collection: JudgedCollection,
    judgments: readonly Judgments<number>[],
  ): Promise<Filled>;
  async fill(
    fillable: JudgedCollection | UngradedTopics,
    judgments: readonly Judgments<number>[],
  ): Promise<Filled | FilledTopics<G>> {
    if ('topics' in fillable) {
      // A TestCollection is Topics with its qrels: as topics, its human
      // grades would be dropped and each judge's grade kept beside none, so
      // it is refused. One install of collections gives both, so its class
      // tells.
      if (fillable.topics instanceof TestCollection)
        throw new TypeError(
          'A TestCollection holds human grades, so fill takes it with the scale of its grades, as { collection, scale }, not as { topics }',
        );
      const { grades, outside, changed } = await this.#fill(
        fillable,
        new Map<string, ReadonlyMap<string, G>>(),
        (grade) => grade,
        judgments,
      );
      return { grades, outside, changed };
    }
    const { collection, scale, judgeTopics } = fillable;
    const human = new Map(
      [...collection.qrels.queries].map((query) => [
        query,
        collection.qrels.case(query).expected,
      ]),
    );
    if (scale.relevance === 'graded')
      refuseOffJudge(collection.qrels, this.#judge.grades);
    const { grades, outside, changed } = await this.#fill(
      { topics: collection, judgeTopics },
      human,
      (grade) => gradeOnScale(grade, scale),
      judgments,
    );
    return { qrels: new Qrels(grades), outside, changed };
  }

  // The human grades, and each judge's grade of a hole on the scale.
  async #fill<S extends number>(
    { topics, judgeTopics }: UngradedTopics,
    human: GradesByQuery<S>,
    scaled: (grade: G) => S,
    judgments: readonly Judgments<number>[],
  ): Promise<UnfilledPairs & { readonly grades: GradesByQuery<S> }> {
    const qrels = new Map(
      human.entries().map(([query, grades]) => [query, new Map(grades)]),
    );
    const outside: OutsidePair[] = [];
    const holes: JudgedGrade[] = [];
    for (const { id, qrels: judged } of judgments)
      for (const [query, grades] of judged)
        for (const [document, graded] of grades) {
          if (!topics.queries.has(query) || !topics.corpus.has(document)) {
            outside.push({ judgments: id, query, document });
            continue;
          }
          if (human.get(query)?.has(document)) continue;
          holes.push({ judgments: id, query, document, graded });
        }
    const { held, changed } = heldGrades(
      this.#judge.grades,
      await this.#judge.prompts(judgeTopics, judgedPairs(holes), this.#models),
      holes,
    );
    for (const [query, documents] of held)
      for (const [document, { grade }] of documents)
        qrels
          .getOrInsertComputed(query, () => new Map())
          .set(document, scaled(grade));
    return { grades: qrels, outside, changed };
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
