import type { Qrels } from '@zukhruf/evals/ranking';

// What the grades of a collection's people mean beside the grades of the
// evaluation's judge. A binary collection maps the judge's grade onto its 0
// and 1 at relevanceLevel, a grade of the judge above its least; a graded one
// is on the judge's grades already, so the judge's grade stays as given.
export type GradeScale =
  | { readonly relevance: 'binary'; readonly relevanceLevel: number }
  | { readonly relevance: 'graded' };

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
