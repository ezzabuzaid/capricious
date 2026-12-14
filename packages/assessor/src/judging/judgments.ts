import type { Grades, JudgeModel } from './rubric-judge.ts';

// The snapshot names the collection that the judge was sent, as provenance:
// a grade holds for a collection by the request it keeps (Prompt). G is the
// grades of the judge that gave them; a judgments file does not name them, so
// the judgments it reads are Judgments<number>.
export type Judgments<G extends number> = {
  readonly id: string;
  readonly snapshot: string;
  readonly judge: JudgeModel & { readonly prompt: string };
  readonly qrels: Grades<G>['qrels'];
  readonly failed: Grades<G>['failed'];
  // Only the calls that answered; cost in US dollars.
  readonly usage: Grades<G>['usage'];
};
