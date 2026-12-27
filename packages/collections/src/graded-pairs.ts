import { Qrels, isJudged } from '@zukhruf/evals/ranking';

type Grades = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** The grades of qrels, which a slice narrows and counts. Unlike `Qrels`, they can be of no query. */
export class GradedPairs {
  readonly #grades: Grades;

  constructor(grades: Grades) {
    this.#grades = grades;
  }

  static from(qrels: Qrels): GradedPairs {
    return new GradedPairs(
      new Map(
        [...qrels.queries].map((query) => [query, qrels.case(query).expected]),
      ),
    );
  }

  get queries(): ReadonlySet<string> {
    return new Set(this.#grades.keys());
  }

  get documents(): ReadonlySet<string> {
    return new Set(
      this.#grades.values().flatMap((documents) => documents.keys()),
    );
  }

  get judged(): number {
    return this.#count(isJudged);
  }

  get relevant(): number {
    return this.#count(isRelevant);
  }

  /** The pairs of these queries and these documents, without each query that keeps no relevant pair. */
  within(
    queries: ReadonlySet<string>,
    documents: ReadonlySet<string>,
  ): GradedPairs {
    return new GradedPairs(
      new Map(
        this.#grades
          .entries()
          .filter(([query]) => queries.has(query))
          .map(
            ([query, grades]) =>
              [
                query,
                new Map([...grades].filter(([id]) => documents.has(id))),
              ] as const,
          )
          .filter(([, grades]) => grades.values().some(isRelevant)),
      ),
    );
  }

  toQrels(): Qrels {
    return new Qrels(this.#grades);
  }

  #count(counts: (grade: number) => boolean): number {
    return this.#grades
      .values()
      .flatMap((grades) => grades.values())
      .filter(counts)
      .reduce((count) => count + 1, 0);
  }
}

// trec_eval's relevance level when no measure names another.
function isRelevant(grade: number): boolean {
  return grade >= 1;
}
