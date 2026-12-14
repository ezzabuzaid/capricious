import { type Pair, Qrels, type TestCollection } from '@zukhruf/evals/ranking';

import type { Judgments } from '../judging/judgments.ts';
import type {
  Grade,
  Graded,
  JudgeModel,
  UmbrelaJudge,
} from '../umbrela/umbrela-judge.ts';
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
// request than the one its grade answers: the query's text, the passage's
// text, or the judge's model, settings or prompt changed. It is a hole again.
export type ChangedPair = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
};

export type Filled = {
  readonly qrels: Qrels;
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
  readonly changed: readonly ChangedPair[];
};

// A grade holds for the pair it answers, not for a version of the
// collection: it fills a hole while the collection and the judge send the
// pair as the request the grade keeps, as UMBRELA caches a grade by its pair.
export class HoleFilling {
  readonly #judge: UmbrelaJudge;
  readonly #model: JudgeModel;

  // The judge that grades the collection's holes now, and its model.
  constructor(judge: UmbrelaJudge, model: JudgeModel) {
    this.#judge = judge;
    this.#model = model;
  }

  // Each judge's grade is put on the scale of the collection's grades.
  fill(
    {
      collection,
      scale,
    }: {
      readonly collection: TestCollection;
      readonly scale: GradeScale;
    },
    judgments: readonly Judgments[],
  ): Filled {
    const human = new Map(
      [...collection.qrels.queries].map((query) => [
        query,
        collection.qrels.case(query).expected,
      ]),
    );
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
          if (
            !collection.queries.has(query) ||
            !collection.corpus.has(document)
          ) {
            outside.push({ judgments: judged.id, query, document });
            continue;
          }
          if (human.get(query)?.has(document)) continue;
          holes.push({ query, document, graded });
        }
      }
      const prompts = this.#judge.prompts(collection, holes, this.#model);
      for (const [at, { query, document, graded }] of holes.entries()) {
        if (prompts[at]?.request !== graded.request) {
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
          .set(document, onScale(graded.grade, scale));
      }
    }
    return { qrels: new Qrels(qrels), outside, changed };
  }
}

function onScale(grade: Grade, scale: GradeScale): number {
  if (scale.relevance === 'graded') return grade;
  return grade >= scale.relevanceLevel ? 1 : 0;
}
