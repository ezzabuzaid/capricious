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
// give now: the query's information need (the string, or a record's query),
// the passage's text, or the judge's model, settings, prompt or grades
// changed. It is a hole again.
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
// pair as the request the grade keeps, as UMBRELA caches a grade by its pair.
// The request holds the rendered prompt and not the grades, so a grade that
// the judge cannot give now is a hole again too. A judgments file does not
// name its judge's grades: fill takes any judge's, and a grade that fills a
// hole is one of G.
export class HoleFilling<G extends number> {
  readonly #judge: RubricJudge<G>;
  readonly #model: JudgeModel;

  // The judge that grades the collection's holes now, and its model.
  constructor(judge: RubricJudge<G>, model: JudgeModel) {
    this.#judge = judge;
    this.#model = model;
  }

  // Each judge's grade is put on the scale of the collection's grades. One
  // qrels holds one scale, so a graded collection whose people gave a grade
  // that the judge cannot give is refused, with a RangeError that names each.
  fill(
    topics: UngradedTopics,
    judgments: readonly Judgments<number>[],
  ): FilledTopics<G>;
  fill(
    collection: JudgedCollection,
    judgments: readonly Judgments<number>[],
  ): Filled;
  fill(
    fillable: JudgedCollection | UngradedTopics,
    judgments: readonly Judgments<number>[],
  ): Filled | FilledTopics<G> {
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
  #fill<S extends number>(
    topics: Topics<JudgedQuery>,
    human: Grades<S>,
    scaled: (grade: G) => S,
    judgments: readonly Judgments<number>[],
  ): Unfilled & { readonly grades: Grades<S> } {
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
      const prompts = this.#judge.prompts(topics, holes, this.#model);
      for (const [at, { query, document, graded }] of holes.entries()) {
        const grade = this.#judge.grades.find(
          (given) => given === graded.grade,
        );
        if (prompts[at]?.request !== graded.request || grade === undefined) {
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

  #refuseOffJudge(human: Grades<number>): void {
    const { grades } = this.#judge;
    const problems = human
      .entries()
      .flatMap(([query, documents]) =>
        documents
          .entries()
          .filter(([, grade]) => !grades.some((given) => given === grade))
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
