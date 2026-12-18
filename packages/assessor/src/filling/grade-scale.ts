import type { Qrels } from '@zukhruf/evals/ranking';

import { GradesOffJudgeError } from './grades-off-judge-error.ts';

// What the grades of a collection's people mean beside the grades of the
// evaluation's judge. A binary collection maps the judge's grade onto its 0
// and 1 at relevanceLevel, a grade of the judge above its least; a graded one
// is on the judge's grades already, so the judge's grade stays as given.
export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: number }
  | { readonly relevance: 'graded' };

// A judge's grade on the scale: of a binary collection 1 at relevanceLevel
// or more, else 0, as trec_eval's -l reads a grade; of a graded one as given.
export function gradeOnScale(grade: number, scale: GradeScale): number {
  if (scale.relevance === 'graded') return grade;
  return grade >= scale.relevanceLevel ? 1 : 0;
}

// One problem for each grade of the qrels that is not on the scale: 0 or 1 in
// a binary collection, 0 or more in a graded one. The collection names no
// judge: HoleFilling refuses a graded collection's grade that its judge
// cannot give.
export function gradesOffScale(qrels: Qrels, scale: GradeScale): string[] {
  const [onScale, scaleText] =
    scale.relevance === 'binary'
      ? [(grade: number) => grade === 0 || grade === 1, '0 or 1 in a binary']
      : [(grade: number) => grade >= 0, '0 or more in a graded'];
  const problems: string[] = [];
  for (const query of qrels.queries)
    for (const [document, grade] of qrels.case(query).expected)
      if (!onScale(grade))
        problems.push(
          `the grade of "${document}" for query "${query}" is ${scaleText} collection, not ${grade}`,
        );
  return problems;
}

// One problem for each grade of a graded collection's qrels that the judge
// cannot give: its people grade on the judge's grades, so one qrels holds one
// scale. A binary collection's 0 and 1 are not the judge's grades.
export function gradesOffJudge(
  qrels: Qrels,
  grades: readonly number[],
): string[] {
  const problems: string[] = [];
  for (const query of qrels.queries)
    for (const [document, grade] of qrels.case(query).expected)
      if (!grades.includes(grade))
        problems.push(
          `the grade of "${document}" for query "${query}" is ${grade}`,
        );
  return problems;
}

// A graded collection whose people gave a grade that the judge cannot give is
// refused: one qrels holds one scale, so the grade has no place on it.
// HoleFilling.fill and JudgeCheck.agreement refuse it alike.
export function refuseOffJudge(qrels: Qrels, grades: readonly number[]): void {
  const problems = gradesOffJudge(qrels, grades);
  if (problems.length > 0) throw new GradesOffJudgeError(grades, problems);
}
