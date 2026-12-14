import type { Grades, JudgeModel } from '../umbrela/umbrela-judge.ts';

// The snapshot names the collection that the judge was sent, as provenance:
// a grade holds for a collection by the request it keeps (Prompt).
export type Judgments = {
  readonly id: string;
  readonly snapshot: string;
  readonly judge: JudgeModel & { readonly prompt: string };
  readonly qrels: Grades['qrels'];
  readonly failed: Grades['failed'];
  // Only the calls that answered; cost in US dollars.
  readonly usage: Grades['usage'];
};
