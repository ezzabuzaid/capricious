import type { ChangedPair } from '../filling/hole-filling.ts';
import type { Graded, JudgeGrades, Prompt } from './rubric-judge.ts';

// A grade of a judgments file, of one pair.
export type JudgedGrade = {
  readonly judgments: string;
  readonly query: string;
  readonly document: string;
  readonly graded: Graded<number>;
};

export type HeldGrade<G extends number> = {
  readonly grade: G;
  readonly judgments: string;
};

// A grade holds for its pair, not for a version of the collection, while the
// judge sends the pair as the request the grade keeps, on a route it declares
// now, and can give the grade (ADR 0002, 0003): autoqrels caches a grade by
// its pair alone; the request also holds the judge's model, settings and
// prompt, and not its grades. One grade holds for a pair, as each hole takes
// the grade of one judge and each checked pair the grade of one check, so two
// that hold one pair are refused with a TypeError. prompts: one for each pair
// of judged, as the judge sends it now. HoleFilling, JudgeCheck.unchecked and
// JudgeCheck.agreement keep a grade by this one rule.
export function heldGrades<G extends number>(
  grades: JudgeGrades<G>,
  prompts: readonly Prompt[],
  judged: readonly JudgedGrade[],
): {
  readonly held: ReadonlyMap<string, ReadonlyMap<string, HeldGrade<G>>>;
  // In the order of judged.
  readonly changed: readonly ChangedPair[];
} {
  const sent = new Map<string, Map<string, Prompt>>();
  for (const prompt of prompts)
    sent
      .getOrInsertComputed(prompt.query, () => new Map())
      .set(prompt.document, prompt);
  const held = new Map<string, Map<string, HeldGrade<G>>>();
  const changed: ChangedPair[] = [];
  for (const { judgments, query, document, graded } of judged) {
    const grade = grades.find((given) => given === graded.grade);
    const prompt = sent.get(query)?.get(document);
    if (
      prompt?.requests.includes(graded.request) !== true ||
      grade === undefined
    ) {
      changed.push({ judgments, query, document });
      continue;
    }
    const earlier = held.get(query)?.get(document);
    if (earlier !== undefined)
      throw new TypeError(
        `The pair of query ${query} and document ${document} is graded with the request the judge sends now by both judgments ${earlier.judgments} and ${judgments}; a pair takes one grade`,
      );
    held
      .getOrInsertComputed(query, () => new Map())
      .set(document, { grade, judgments });
  }
  return { held, changed };
}

// The pairs of judged, each once, in the order of judged: the pairs the judge
// renders for heldGrades.
export function judgedPairs(
  judged: readonly JudgedGrade[],
): { readonly query: string; readonly document: string }[] {
  const pairs = new Map<string, Set<string>>();
  for (const { query, document } of judged)
    pairs.getOrInsertComputed(query, () => new Set()).add(document);
  return pairs
    .entries()
    .flatMap(([query, documents]) =>
      documents.values().map((document) => ({ query, document })),
    )
    .toArray();
}
