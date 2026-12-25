import {
  CohenKappa,
  KrippendorffAlpha,
  OrdinalMetric,
  QuadraticWeights,
  Unweighted,
  kendallTauB,
} from '@zukhruf/statistics';

import { type GradeScale, gradeOnScale } from '../filling/grade-scale.ts';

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
export type ConfusionMatrix = {
  readonly human: readonly number[];
  readonly judge: readonly number[];
  readonly counts: readonly (readonly number[])[];
};

// Keyed by each grade of the judge above its least: TREC DL and UMBRELA
// binarise at a level, and the levels a reader would pick all show.
export type ByRelevanceLevel<V> = { readonly [level: string]: V };

// The judge at one relevance level, where people found pairs of both classes.
// Each rate is of one class of the people, as scikit-learn's roc_curve takes
// them: the share that the judge graded the level or more, of the pairs that
// people found relevant there and of those that they did not.
export type BothClassesRates = {
  readonly people: 'both';
  readonly truePositiveRate: number;
  readonly falsePositiveRate: number;
  readonly kappa: number;
};

// The judge at one relevance level, where people found every pair relevant or
// none. The rate of the class that people did not give is 0/0, and kappa is 0
// or has no value whatever the judge does (statistics ADR 0008), so neither is
// there.
export type OneClassRate =
  | { readonly people: 'all-relevant'; readonly truePositiveRate: number }
  | { readonly people: 'none-relevant'; readonly falsePositiveRate: number };

// The agreement of the judge with people, by what the people's grades allow.
// People who grade on the judge's grades (a graded collection) give a
// quadratic kappa and an ordinal alpha; people who grade 0 or 1 (a binary
// collection) are not on the judge's grades, so only each level compares them.
// People who gave every pair one grade are one class at every level.
export type HumanAgreement =
  | {
      readonly kind: 'graded';
      readonly pairs: number;
      readonly matrix: ConfusionMatrix;
      readonly kappa: { readonly quadratic: number };
      readonly alpha: number;
      readonly atRelevanceLevel: ByRelevanceLevel<
        BothClassesRates | OneClassRate
      >;
    }
  | {
      readonly kind: 'binary';
      readonly pairs: number;
      // The level that the filled qrels binarise the judge's grades at.
      readonly relevanceLevel: number;
      readonly matrix: ConfusionMatrix;
      readonly atRelevanceLevel: ByRelevanceLevel<BothClassesRates>;
    }
  | {
      readonly kind: 'one-class';
      readonly pairs: number;
      readonly humanGrade: number;
      readonly judgeGrades: { readonly [grade: string]: number };
      readonly atRelevanceLevel: ByRelevanceLevel<OneClassRate>;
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
// judge sends now: there is no check yet, or every check is of another
// request.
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
  // The people of a binary collection grade 0 or 1 already, so a level is
  // never put on their grades.
  const byLevel = <V>(of: (sides: AtLevel) => V): ByRelevanceLevel<V> =>
    Object.fromEntries(
      grades.slice(1).map((level) => [
        level,
        of({
          human: scale.relevance === 'binary' ? human : atLevel(level, human),
          judge: atLevel(level, judge),
        }),
      ]),
    );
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
      atRelevanceLevel: byLevel(oneClassRate),
    };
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
        },
        alpha: valued(
          new KrippendorffAlpha({
            domain: grades,
            metric: new OrdinalMetric(),
          }).of([human, judge]),
          'ordinal alpha',
        ),
        atRelevanceLevel: byLevel((sides) =>
          new Set(sides.human).size === 1
            ? oneClassRate(sides)
            : bothClassesRates(sides),
        ),
      };
    case 'binary':
      return {
        kind: 'binary',
        pairs: pairs.length,
        relevanceLevel: scale.relevanceLevel,
        matrix: matrix(pairs, [0, 1], grades),
        atRelevanceLevel: byLevel(bothClassesRates),
      };
  }
}

// The wrong answers of the judge, of the pairs of one class of the people.
export type WrongAnswers = { readonly wrong: number; readonly of: number };

// The two mistakes of a judge on pairs that people graded 0 or 1: a pair of
// grade 0 that it graded the level or more, and one of grade 1 that it graded
// below. The counts behind the rates at that level, but with a value for a
// class that people did not give: 0 of 0.
export type Mistakes = {
  readonly falsePositives: WrongAnswers;
  readonly falseNegatives: WrongAnswers;
};

export function mistakes(
  pairs: readonly CheckedPair[],
  relevanceLevel: number,
): Mistakes {
  const sides: AtLevel = {
    human: pairs.map((pair) => pair.human),
    judge: atLevel(
      relevanceLevel,
      pairs.map((pair) => pair.judge),
    ),
  };
  const graded0 = judgedRelevant(sides, 0);
  const graded1 = judgedRelevant(sides, 1);
  return {
    falsePositives: { wrong: graded0.relevant, of: graded0.of },
    falseNegatives: {
      wrong: graded1.of - graded1.relevant,
      of: graded1.of,
    },
  };
}

// The same pairs on both sides, each 1 (relevant) or 0 at one level.
type AtLevel = {
  readonly human: readonly number[];
  readonly judge: readonly number[];
};

// Each grade made 0 or 1 at the level, as a binary collection's scale makes a
// judge's grade.
function atLevel(level: number, given: readonly number[]): number[] {
  return given.map((grade) =>
    gradeOnScale(grade, { relevance: 'binary', relevanceLevel: level }),
  );
}

// How many the judge found relevant, of the pairs of one class of the people.
function judgedRelevant(
  { human, judge }: AtLevel,
  people: 0 | 1,
): { readonly relevant: number; readonly of: number } {
  const given = judge.filter((_, pair) => human[pair] === people);
  return {
    relevant: given.filter((grade) => grade === 1).length,
    of: given.length,
  };
}

function relevantRate(sides: AtLevel, people: 0 | 1): number {
  const { relevant, of } = judgedRelevant(sides, people);
  return relevant / of;
}

function oneClassRate(sides: AtLevel): OneClassRate {
  return sides.human.includes(1)
    ? { people: 'all-relevant', truePositiveRate: relevantRate(sides, 1) }
    : { people: 'none-relevant', falsePositiveRate: relevantRate(sides, 0) };
}

function bothClassesRates(sides: AtLevel): BothClassesRates {
  return {
    people: 'both',
    truePositiveRate: relevantRate(sides, 1),
    falsePositiveRate: relevantRate(sides, 0),
    kappa: valued(
      new CohenKappa({ labels: [0, 1], weights: new Unweighted() }).of(
        sides.human,
        sides.judge,
      ),
      'kappa at a relevance level',
    ),
  };
}

function matrix(
  pairs: readonly CheckedPair[],
  human: readonly number[],
  judge: readonly number[],
): ConfusionMatrix {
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
