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
  RubricJudge,
} from '../judging/rubric-judge.ts';
import type { GradeScale } from './grade-scale.ts';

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
// give now: the query's text, the passage's text, or the judge's model,
// settings, prompt or grades changed. It is a hole again.
export type ChangedPair = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
};

// A collection that people graded, on the scale of its grades.
export type JudgedCollection = {
  readonly collection: TestCollection;
  readonly scale: GradeScale;
};

// The corpus and the queries of a collection that no one graded yet: a
// judge's grades are its only grades, and stay as given.
export type UngradedTopics = { readonly topics: Topics };

type Grades = ReadonlyMap<string, ReadonlyMap<string, number>>;

type Unfilled = {
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
};

export type Filled = Unfilled & { readonly qrels: Qrels };

// The judge's grades of the topics: none before the first judging, which
// Qrels refuses, so they are a map.
export type FilledTopics = Unfilled & { readonly grades: Grades };

// A grade holds for the pair it answers, not for a version of the
// collection: it fills a hole while the collection and the judge send the
// pair as the request the grade keeps, as UMBRELA caches a grade by its pair.
// The request holds the rendered prompt and not the grades, so a grade that
// the judge cannot give now is a hole again too.
export class HoleFilling {
  readonly #judge: RubricJudge;
  readonly #model: JudgeModel;

  // The judge that grades the collection's holes now, and its model.
  constructor(judge: RubricJudge, model: JudgeModel) {
    this.#judge = judge;
    this.#model = model;
  }

  // Each judge's grade is put on the scale of the collection's grades. One
  // qrels holds one scale, so a graded collection whose people gave a grade
  // that the judge cannot give is refused, with a RangeError that names each.
  fill(topics: UngradedTopics, judgments: readonly Judgments[]): FilledTopics;
  fill(collection: JudgedCollection, judgments: readonly Judgments[]): Filled;
  fill(
    fillable: JudgedCollection | UngradedTopics,
    judgments: readonly Judgments[],
  ): Filled | FilledTopics {
    if ('topics' in fillable) {
      // A TestCollection is Topics with its qrels: as topics, its human
      // grades would be dropped and each judge's grade kept beside none, so
      // it is refused. One install of evals gives both, so its class tells.
      if (fillable.topics instanceof TestCollection)
        throw new TypeError(
          'A TestCollection holds human grades, so fill takes it with the scale of its grades, as { collection, scale }, not as { topics }',
        );
      const { grades, outside, changed } = this.#fill(
        fillable.topics,
        new Map(),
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
    if (scale.relevance === 'graded') this.#refuseOffJudge(human);
    const { grades, outside, changed } = this.#fill(
      collection,
      human,
      (grade) => onScale(grade, scale),
      judgments,
    );
    return { qrels: new Qrels(grades), outside, changed };
  }

  // The human grades, and each judge's grade of a hole on the scale.
  #fill(
    topics: Topics,
    human: Grades,
    scaled: (grade: number) => number,
    judgments: readonly Judgments[],
  ): Unfilled & { readonly grades: Grades } {
    const qrels = new Map(
      human.entries().map(([query, grades]) => [query, new Map(grades)]),
    );
    const filledBy = new Map<string, Map<string, string>>();
    const outside: OutsidePair[] = [];
    const changed: ChangedPair[] = [];
    for (const judged of judgments) {
      const holes: (Pair & { readonly graded: Graded })[] = [];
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
      const prompts = this.#judge.prompts(topics, holes, this.#model);
      for (const [at, { query, document, graded }] of holes.entries()) {
        if (
          prompts[at]?.request !== graded.request ||
          !this.#judge.grades.includes(graded.grade)
        ) {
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
          .set(document, scaled(graded.grade));
      }
    }
    return { grades: qrels, outside, changed };
  }

  #refuseOffJudge(
    human: ReadonlyMap<string, ReadonlyMap<string, number>>,
  ): void {
    const { grades } = this.#judge;
    const problems = human
      .entries()
      .flatMap(([query, documents]) =>
        documents
          .entries()
          .filter(([, grade]) => !grades.includes(grade))
          .map(
            ([document, grade]) =>
              `the grade of "${document}" for query "${query}" is ${grade}`,
          ),
      )
      .toArray();
    if (problems.length > 0)
      throw new RangeError(
        `A graded collection's people grade on its judge's grades, ${grades.join(', ')}: ${problems.join('; ')}`,
      );
  }
}

function onScale(grade: number, scale: GradeScale): number {
  if (scale.relevance === 'graded') return grade;
  return grade >= scale.relevanceLevel ? 1 : 0;
}
