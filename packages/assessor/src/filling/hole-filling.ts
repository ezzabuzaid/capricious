import {
  type Pair,
  Qrels,
  TestCollection,
  type Topics,
} from '@zukhruf/evals/ranking';

import type { Judgments } from '../judging/judgments.ts';
import type {
  Graded,
  JudgeModel,
  JudgedQuery,
  RubricJudge,
} from '../judging/rubric-judge.ts';
import {
  type GradeScale,
  gradeOnScale,
  gradesOffJudge,
} from './grade-scale.ts';
import { GradesOffJudgeError } from './grades-off-judge-error.ts';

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

// A collection that people graded, on the scale of its grades.
export type JudgedCollection = {
  readonly collection: TestCollection<JudgedQuery>;
  readonly scale: GradeScale;
};

// The corpus and the queries of a collection that no one graded yet: a
// judge's grades are its only grades, and stay as given.
export type UngradedTopics = { readonly topics: Topics<JudgedQuery> };

type Grades<S extends number> = ReadonlyMap<string, ReadonlyMap<string, S>>;

type Unfilled = {
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
};

export type Filled = Unfilled & { readonly qrels: Qrels };

// The judge's grades of the topics: none before the first judging, which
// Qrels refuses, so they are a map.
export type FilledTopics<G extends number> = Unfilled & {
  readonly grades: Grades<G>;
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

  // The judge that grades the collection's holes now, and the model of each
  // route that it sends its prompts on.
  constructor(
    judge: RubricJudge<G>,
    models: readonly [JudgeModel, ...JudgeModel[]],
  ) {
    this.#judge = judge;
    this.#models = models;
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
      // it is refused. One install of evals gives both, so its class tells.
      if (fillable.topics instanceof TestCollection)
        throw new TypeError(
          'A TestCollection holds human grades, so fill takes it with the scale of its grades, as { collection, scale }, not as { topics }',
        );
      const { grades, outside, changed } = await this.#fill(
        fillable.topics,
        new Map<string, ReadonlyMap<string, G>>(),
        (grade) => grade,
        judgments,
      );
      return { grades, outside, changed };
    }
    const { collection, scale } = fillable;
    const human = new Map(
      [...collection.qrels.queries].map((query) => [
        query,
        collection.qrels.case(query).expected,
      ]),
    );
    if (scale.relevance === 'graded') this.#refuseOffJudge(collection.qrels);
    const { grades, outside, changed } = await this.#fill(
      collection,
      human,
      (grade) => gradeOnScale(grade, scale),
      judgments,
    );
    return { qrels: new Qrels(grades), outside, changed };
  }

  // The human grades, and each judge's grade of a hole on the scale.
  async #fill<S extends number>(
    topics: Topics<JudgedQuery>,
    human: Grades<S>,
    scaled: (grade: G) => S,
    judgments: readonly Judgments<number>[],
  ): Promise<Unfilled & { readonly grades: Grades<S> }> {
    const qrels = new Map(
      human.entries().map(([query, grades]) => [query, new Map(grades)]),
    );
    const filledBy = new Map<string, Map<string, string>>();
    const outside: OutsidePair[] = [];
    const changed: ChangedPair[] = [];
    for (const judged of judgments) {
      const holes: (Pair & { readonly graded: Graded<number> })[] = [];
      for (const [query, grades] of judged.qrels) {
        for (const [document, graded] of grades) {
          if (!topics.queries.has(query) || !topics.corpus.has(document)) {
            outside.push({ judgments: judged.id, query, document });
            continue;
          }
          if (human.get(query)?.has(document)) continue;
          holes.push({ query, document, graded });
        }
      }
      const prompts = await this.#judge.prompts(topics, holes, this.#models);
      for (const [at, { query, document, graded }] of holes.entries()) {
        const grade = this.#judge.grades.find(
          (given) => given === graded.grade,
        );
        const sent = prompts[at]?.requests.includes(graded.request);
        if (sent !== true || grade === undefined) {
          changed.push({ judgments: judged.id, query, document });
          continue;
        }
        const earlier = filledBy.get(query)?.get(document);
        if (earlier !== undefined)
          throw new TypeError(
            `The pair of query ${query} and document ${document} has no human grade and is graded by both judgments ${earlier} and ${judged.id}; each hole takes the grade of one judge`,
          );
        filledBy
          .getOrInsertComputed(query, () => new Map())
          .set(document, judged.id);
        qrels
          .getOrInsertComputed(query, () => new Map())
          .set(document, scaled(grade));
      }
    }
    return { grades: qrels, outside, changed };
  }

  #refuseOffJudge(qrels: Qrels): void {
    const { grades } = this.#judge;
    const problems = gradesOffJudge(qrels, grades);
    if (problems.length > 0) throw new GradesOffJudgeError(grades, problems);
  }
}
