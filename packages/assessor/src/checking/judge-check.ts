import type { Measure, Run } from '@zukhruf/evals/ranking';
import plur from 'plur';

import {
  type Pair,
  RetrievalEvaluator,
  type TestCollection,
  type Topics,
} from '@capricious/collections';

import {
  type GradeScale,
  gradeOnScale,
  gradesOffScale,
  refuseOffJudge,
} from '../filling/grade-scale.ts';
import {
  type JudgedCollection,
  gradedCollection,
} from '../filling/hole-filling.ts';
import {
  type JudgedGrade,
  heldGrades,
  judgedPairs,
} from '../judging/held-grades.ts';
import type { Judgments } from '../judging/judgments.ts';
import type { RoutedJudge } from '../judging/routed-judge.ts';
import type { JudgedQuery, Prompt } from '../judging/rubric-judge.ts';
import {
  type Agreement,
  type CheckedPair,
  type RankedMeans,
  type RankingAgreement,
  humanAgreement,
  measureTaus,
  rankingFloor,
} from './agreement.ts';

// The systems whose ranking under the judge's grades is compared with their
// ranking under the people's: fewer than rankingFloor give no tau, so only
// their names; rankingFloor or more give their runs and the measures that
// rank them. A count on the wrong side is a RangeError.
export type Ranking =
  | { readonly kind: 'too-few'; readonly systems: readonly string[] }
  | {
      readonly kind: 'ranked';
      readonly runs: readonly Run[];
      readonly measures: readonly Measure[];
    };

// A judge checked against people (ADR 0004): a check grades pairs that people
// graded, and keeps a grade by the rule that HoleFilling keeps one by, so a
// check made with other settings counts for nothing and is sent again.
export class JudgeCheck<G extends number> {
  readonly #judge: Pick<RoutedJudge<G>, 'prompt' | 'models'>;

  constructor(judge: Pick<RoutedJudge<G>, 'prompt' | 'models'>) {
    this.#judge = judge;
  }

  // What a check sends: the prompts of the pairs, less each that a check
  // holds a grade of. A failed pair is no grade, so it is sent again.
  async unchecked(
    judgeTopics: Topics<JudgedQuery>,
    pairs: readonly Pair[],
    checks: readonly Judgments<number>[],
  ): Promise<Prompt[]> {
    const prompts = await this.#judge.prompt.prompts(
      judgeTopics,
      pairs,
      this.#judge.models,
    );
    const pooled = new Map<string, Set<string>>();
    for (const { query, document } of pairs)
      pooled.getOrInsertComputed(query, () => new Set()).add(document);
    const { held } = heldGrades(
      this.#judge.prompt.grades,
      prompts,
      judgedGrades(
        checks,
        (query, document) => pooled.get(query)?.has(document) === true,
      ),
    );
    return prompts.filter(
      ({ query, document }) => held.get(query)?.has(document) !== true,
    );
  }

  // The agreement of the checks' grades with the people's, and of the ranking
  // of the systems under each.
  async agreement(
    judged: JudgedCollection,
    checks: readonly Judgments<number>[],
    ranking: Ranking,
  ): Promise<Agreement> {
    refuseRanking(ranking);
    const { collection, scale } = judged;
    const pairs = await this.checkedPairs(judged, checks);
    const [first, ...rest] = pairs;
    if (first === undefined) return { kind: 'no-pairs' };
    return {
      ...humanAgreement([first, ...rest], scale, this.#judge.prompt.grades),
      ranking: this.#rankingAgreement(collection, pairs, scale, ranking),
    };
  }

  // The pairs that people graded and the corpus holds, with the grade that a
  // check gave each: what every count of a judge against people is made of. A
  // graded collection whose people gave a grade that the judge cannot give: a
  // GradesOffJudgeError. A binary one whose people gave a grade other than 0
  // or 1: a RangeError.
  async checkedPairs(
    { collection, scale, judgeTopics }: JudgedCollection,
    checks: readonly Judgments<number>[],
  ): Promise<readonly CheckedPair[]> {
    const { grades } = this.#judge.prompt;
    const { qrels, corpus, ignoreIdenticalIds } = collection;
    switch (scale.relevance) {
      case 'graded':
        refuseOffJudge(qrels, grades);
        break;
      case 'binary': {
        const problems = gradesOffScale(qrels, scale);
        if (problems.length > 0) throw new RangeError(problems.join('; '));
        break;
      }
    }
    // The checked pairs that people graded, as the collection is now: it may
    // have lost a pair since a check graded it, or ignore a query against
    // itself.
    const peopleGraded = judgedGrades(
      checks,
      (query, document) =>
        qrels.queries.has(query) &&
        qrels.case(query).expected.has(document) &&
        corpus.has(document) &&
        !(ignoreIdenticalIds && document === query),
    );
    const { held } = heldGrades(
      grades,
      await this.#judge.prompt.prompts(
        judgeTopics,
        judgedPairs(peopleGraded),
        this.#judge.models,
      ),
      peopleGraded,
    );
    return held
      .entries()
      .flatMap(([query, documents]) =>
        documents.entries().flatMap(([document, { grade }]) => {
          const human = qrels.case(query).expected.get(document);
          return human === undefined
            ? []
            : [{ query, document, human, judge: grade }];
        }),
      )
      .toArray();
  }

  #rankingAgreement(
    collection: TestCollection<JudgedQuery>,
    pairs: readonly CheckedPair[],
    scale: GradeScale,
    ranking: Ranking,
  ): RankingAgreement {
    if (ranking.kind === 'too-few')
      return { systems: ranking.systems, tooFew: true };
    const systems = ranking.runs.map(({ name }) => name);
    return {
      systems,
      measures: measureTaus(
        systems,
        ranking.measures.map(({ name }) => name),
        rankedMeans(collection, pairs, { scale, ...ranking }),
      ),
    };
  }
}

// The grades of the checks of the pairs that count, in the order of the
// checks, then of their pairs.
function judgedGrades(
  checks: readonly Judgments<number>[],
  counts: (query: string, document: string) => boolean,
): JudgedGrade[] {
  return checks.flatMap(({ id, qrels }) =>
    qrels
      .entries()
      .flatMap(([query, documents]) =>
        documents
          .entries()
          .filter(([document]) => counts(query, document))
          .map(([document, graded]) => ({
            judgments: id,
            query,
            document,
            graded,
          })),
      )
      .toArray(),
  );
}

function refuseRanking(ranking: Ranking): void {
  switch (ranking.kind) {
    case 'too-few':
      if (ranking.systems.length >= rankingFloor)
        throw new RangeError(
          `A ranking of ${ranking.systems.length} systems is not too few: ${rankingFloor} or more rank with their runs and measures`,
        );
      return;
    case 'ranked':
      if (ranking.runs.length < rankingFloor)
        throw new RangeError(
          `A ranking of ${ranking.runs.length} ${plur('run', ranking.runs.length)} is too few: fewer than ${rankingFloor} systems give no tau`,
        );
      return;
  }
}

// Each system's mean score under the people's grades of the checked pairs and
// under the judge's grades of the same pairs, put on the collection's scale
// as the filled qrels put them.
function rankedMeans(
  collection: TestCollection<JudgedQuery>,
  pairs: readonly CheckedPair[],
  {
    scale,
    measures,
    runs,
  }: {
    readonly scale: GradeScale;
    readonly measures: readonly Measure[];
    readonly runs: readonly Run[];
  },
): RankedMeans {
  const qrels = (
    grade: (pair: CheckedPair) => number,
  ): ReadonlyMap<string, ReadonlyMap<string, number>> => {
    const grades = new Map<string, Map<string, number>>();
    for (const pair of pairs)
      grades
        .getOrInsertComputed(pair.query, () => new Map())
        .set(pair.document, grade(pair));
    return grades;
  };
  const means = (grades: ReadonlyMap<string, ReadonlyMap<string, number>>) => {
    const evaluator = new RetrievalEvaluator(
      gradedCollection(collection, grades),
      measures,
    );
    return new Map(
      runs.map((run) => [run.name, evaluator.evaluate(run).meanScores]),
    );
  };
  return {
    human: means(qrels((pair) => pair.human)),
    judge: means(qrels((pair) => gradeOnScale(pair.judge, scale))),
  };
}
