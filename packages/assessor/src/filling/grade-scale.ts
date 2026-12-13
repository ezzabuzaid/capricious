import type { Qrels } from '@zukhruf/evals/ranking';

// A judge grades on UMBRELA's 0 to 3. A binary collection maps the judge's
// grade onto its 0 and 1 at relevanceLevel; a graded one is on that 0 to 3
// already, so the judge's grade stays as given.
export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: 1 | 2 | 3 }
  | { readonly relevance: 'graded' };

// One problem for each grade of the qrels that is not on the scale: 0 or 1 in
// a binary collection, 0 to 3 in a graded one.
export function gradesOffScale(qrels: Qrels, scale: GradeScale): string[] {
  const [topGrade, scaleText] =
    scale.relevance === 'binary'
      ? [1, '0 or 1 in a binary collection']
      : [3, 'from 0 to 3 in a graded collection'];
  const problems: string[] = [];
  for (const query of qrels.queries)
    for (const [document, grade] of qrels.case(query).expected)
      if (grade < 0 || grade > topGrade)
        problems.push(
          `the grade of "${document}" for query "${query}" is ${scaleText}, not ${grade}`,
        );
  return problems;
}
