import { Qrels, type TestCollection } from '@zukhruf/evals/ranking';

import type { Judgments } from '../judging/judgments.ts';
import type { Grade } from '../umbrela/umbrela-judge.ts';
import type { GradeScale } from './grade-scale.ts';
import { StaleJudgmentsError } from './stale-judgments-error.ts';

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

export type Filled = {
  readonly qrels: Qrels;
  // In the order of the judgments, then of their pairs.
  readonly outside: readonly OutsidePair[];
};

export class HoleFilling {
  // The collection as it was loaded: the snapshot of its files, which each
  // judgments must be made from, and the scale that its grades are on, which
  // each judge's grade is put on.
  fill(
    {
      collection,
      snapshot,
      scale,
    }: {
      readonly collection: TestCollection;
      readonly snapshot: string;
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
    for (const graded of judgments) {
      if (graded.snapshot !== snapshot)
        throw new StaleJudgmentsError(graded.id, graded.snapshot, snapshot);
      for (const [query, grades] of graded.qrels) {
        for (const [document, grade] of grades) {
          if (
            !collection.queries.has(query) ||
            !collection.corpus.has(document)
          ) {
            outside.push({ judgments: graded.id, query, document });
            continue;
          }
          if (human.get(query)?.has(document)) continue;
          const earlier = filledBy.get(query)?.get(document);
          if (earlier !== undefined)
            throw new TypeError(
              `The pair of query ${query} and document ${document} has no human grade and is graded by both judgments ${earlier} and ${graded.id}; each hole takes the grade of one judge`,
            );
          filledBy
            .getOrInsertComputed(query, () => new Map())
            .set(document, graded.id);
          qrels
            .getOrInsertComputed(query, () => new Map())
            .set(document, onScale(grade, scale));
        }
      }
    }
    return { qrels: new Qrels(qrels), outside };
  }
}

function onScale(grade: Grade, scale: GradeScale): number {
  if (scale.relevance === 'graded') return grade;
  return grade >= scale.relevanceLevel ? 1 : 0;
}
