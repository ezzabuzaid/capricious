import {
  CohenKappa,
  KrippendorffAlpha,
  OrdinalMetric,
  QuadraticWeights,
  Unweighted,
  kendallTauB,
} from '@zukhruf/statistics';

import { type GradeScale, gradeOnScale } from '@capricious/assessor';

// A pair that people graded, with their grade and the grade that a check
// gave it with the request the judge sends now.
export type CheckedPair = {
  readonly query: string;
  readonly document: string;
  readonly human: number;
  readonly judge: number;
};

// The count of the pairs of each human grade (a row) and judge grade (a
// column), as scikit-learn's confusion_matrix puts the first rater in rows.
type Matrix = {
  readonly human: readonly number[];
  readonly judge: readonly number[];
  readonly counts: readonly (readonly number[])[];
};

// Keyed by each grade of the judge above its least: TREC DL and UMBRELA
// binarise at a level, and the levels a reader would pick all show.
type ByLevel<V> = { readonly [level: string]: V };

// The agreement of the judge with people, by what the people's grades allow.
// People who grade on the judge's grades (a graded collection) give a
// quadratic kappa and an ordinal alpha; people who grade 0 or 1 (a binary
// collection) are not on the judge's grades, so only a kappa at each level
// compares them. People who gave every pair one grade leave kappa at 0 by
// construction (statistics ADR 0008), so only the share of the pairs that the
// judge gave each grade or more is reported.
export type HumanAgreement =
  | {
      readonly kind: 'graded';
      readonly pairs: number;
      readonly matrix: Matrix;
      // null where both sides give one class at the level: kappa has no value.
      readonly kappa: {
        readonly quadratic: number;
        readonly atRelevanceLevel: ByLevel<number | null>;
      };
      readonly alpha: number;
    }
  | {
      readonly kind: 'binary';
      readonly pairs: number;
      // The level that the filled qrels binarise the judge's grades at.
      readonly relevanceLevel: number;
      readonly matrix: Matrix;
      readonly kappa: { readonly atRelevanceLevel: ByLevel<number> };
    }
  | {
      readonly kind: 'one-class';
      readonly pairs: number;
      readonly humanGrade: number;
      readonly judgeGrades: { readonly [grade: string]: number };
      readonly recallAt: ByLevel<number>;
    };

// Kendall's tau-b between the systems' mean scores under the people's grades
// and under the judge's grades of the same pairs, for one measure. null where
// tau-b has no value: the means of one side are all one.
export type MeasureTau =
  | { readonly measure: string; readonly tau: number; readonly p: number }
  | { readonly measure: string; readonly tau: null };

// A tau of fewer than five systems is not reported. The floor is this
// package's, not a standard: tau-b of 3 or 4 systems takes few values, and
// LLMJudge and Thomas et al. rank tens of runs.
export const rankingFloor = 5;

export type RankingAgreement =
  | { readonly systems: readonly string[]; readonly tooFew: true }
  | {
      readonly systems: readonly string[];
      readonly measures: readonly MeasureTau[];
    };

// No check holds a grade of a pair that people graded with the request the
// judge sends now: the pool of the runs may hold no pair that people graded,
// or every check is of another request.
export type Agreement =
  | (HumanAgreement & { readonly ranking: RankingAgreement })
  | { readonly kind: 'no-pairs' };

// grades: the judge's, least first. Two or more pairs that people graded in
// more than one class give kappa and alpha a value (statistics ADR 0008).
export function humanAgreement(
  pairs: readonly [CheckedPair, ...CheckedPair[]],
  scale: GradeScale,
  grades: readonly number[],
): HumanAgreement {
  const human = pairs.map((pair) => pair.human);
  const judge = pairs.map((pair) => pair.judge);
  const [, ...levels] = grades;
  const classes = [...new Set(human)].toSorted((one, other) => one - other);
  const [humanGrade] = classes;
  if (classes.length === 1 && humanGrade !== undefined)
    return {
      kind: 'one-class',
      pairs: pairs.length,
      humanGrade,
      judgeGrades: Object.fromEntries(
        grades.map((grade) => [
          grade,
          judge.filter((given) => given === grade).length,
        ]),
      ),
      recallAt: Object.fromEntries(
        levels.map((level) => [
          level,
          judge.filter((given) => given >= level).length / pairs.length,
        ]),
      ),
    };
  const binaryKappa = new CohenKappa({
    labels: [0, 1],
    weights: new Unweighted(),
  });
  // Each grade made 0 or 1 at the level, as a binary collection's scale
  // makes a judge's grade.
  const atLevel = (level: number, given: readonly number[]) =>
    given.map((grade) =>
      gradeOnScale(grade, { relevance: 'binary', relevanceLevel: level }),
    );
  switch (scale.relevance) {
    case 'graded':
      return {
        kind: 'graded',
        pairs: pairs.length,
        matrix: matrix(pairs, grades, grades),
        kappa: {
          quadratic: valued(
            new CohenKappa({
              labels: grades,
              weights: new QuadraticWeights(),
            }).of(human, judge),
            'quadratic kappa',
          ),
          atRelevanceLevel: Object.fromEntries(
            levels.map((level) => [
              level,
              binaryKappa.of(atLevel(level, human), atLevel(level, judge)) ??
                null,
            ]),
          ),
        },
        alpha: valued(
          new KrippendorffAlpha({
            domain: grades,
            metric: new OrdinalMetric(),
          }).of([human, judge]),
          'ordinal alpha',
        ),
      };
    case 'binary':
      return {
        kind: 'binary',
        pairs: pairs.length,
        relevanceLevel: scale.relevanceLevel,
        matrix: matrix(pairs, [0, 1], grades),
        kappa: {
          atRelevanceLevel: Object.fromEntries(
            levels.map((level) => [
              level,
              valued(
                binaryKappa.of(human, atLevel(level, judge)),
                `kappa at level ${level}`,
              ),
            ]),
          ),
        },
      };
  }
}

function matrix(
  pairs: readonly CheckedPair[],
  human: readonly number[],
  judge: readonly number[],
): Matrix {
  return {
    human,
    judge,
    counts: human.map((row) =>
      judge.map(
        (column) =>
          pairs.filter((pair) => pair.human === row && pair.judge === column)
            .length,
      ),
    ),
  };
}

// People who gave more than one grade give kappa and alpha a value, so an
// undefined one is a bug.
function valued(value: number | undefined, statistic: string): number {
  if (value === undefined)
    throw new TypeError(
      `The ${statistic} of people who gave more than one grade has a value`,
    );
  return value;
}

// The mean score of each system for each measure, under the people's grades
// and under the judge's.
export type RankedMeans = {
  readonly human: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly judge: ReadonlyMap<string, ReadonlyMap<string, number>>;
};

export function measureTaus(
  systems: readonly string[],
  measures: readonly string[],
  means: RankedMeans,
): MeasureTau[] {
  const of = (
    side: ReadonlyMap<string, ReadonlyMap<string, number>>,
    measure: string,
  ) =>
    systems.map((system) => {
      const mean = side.get(system)?.get(measure);
      if (mean === undefined)
        throw new TypeError(`The scores of ${system} hold no ${measure}`);
      return mean;
    });
  return measures.map((measure) => {
    const tau = kendallTauB(of(means.human, measure), of(means.judge, measure));
    return tau === undefined
      ? { measure, tau: null }
      : { measure, tau: tau.statistic, p: tau.p };
  });
}

// What the stage prints: one line for the pairs, one for the ranking.
export function agreementLines(agreement: Agreement): string[] {
  if (agreement.kind === 'no-pairs')
    return [
      'no pair: no check holds a grade of a pair that people graded with the request the judge sends now',
    ];
  return [humanLine(agreement), rankingLine(agreement.ranking)];
}

function humanLine(agreement: HumanAgreement): string {
  switch (agreement.kind) {
    case 'graded':
      return `${agreement.pairs} pairs: quadratic kappa ${fixed(agreement.kappa.quadratic)}, ordinal alpha ${fixed(agreement.alpha)}; kappa at relevance level ${levelList(agreement.kappa.atRelevanceLevel)}`;
    case 'binary':
      return `${agreement.pairs} pairs, relevance level ${agreement.relevanceLevel}: kappa at relevance level ${levelList(agreement.kappa.atRelevanceLevel)}`;
    case 'one-class':
      return `${agreement.pairs} pairs, people graded each ${agreement.humanGrade}: the judge graded ${Object.entries(
        agreement.judgeGrades,
      )
        .map(([grade, count]) => `${grade} ${count}`)
        .join(', ')}; ${Object.entries(agreement.recallAt)
        .map(([level, share]) => `${level} or more ${percent(share)}`)
        .join(', ')}`;
  }
}

function rankingLine(ranking: RankingAgreement): string {
  if ('tooFew' in ranking)
    return `ranking: ${ranking.systems.length} systems, fewer than ${rankingFloor}: no tau`;
  return `ranking of ${ranking.systems.length} systems: ${ranking.measures
    .map((each) =>
      each.tau === null
        ? `${each.measure} tau none`
        : `${each.measure} tau ${fixed(each.tau)} (p ${fixed(each.p)})`,
    )
    .join(', ')}`;
}

function levelList(byLevel: ByLevel<number | null>): string {
  return Object.entries(byLevel)
    .map(
      ([level, kappa]) => `${level} ${kappa === null ? 'none' : fixed(kappa)}`,
    )
    .join(', ');
}

function fixed(value: number): string {
  return value.toFixed(4);
}

function percent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}
