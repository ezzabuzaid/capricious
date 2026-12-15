import { join } from 'node:path';

import type { DecisionRule } from '@zukhruf/evals';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import type { Decision, Evaluation } from './declarations.ts';
import {
  declaredFiles,
  findOwners,
  importDeclared,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownDecisionError } from './errors.ts';
import {
  EvaluationLoader,
  type LoadedEvaluation,
} from './evaluation-loader.ts';
import { pickSplit } from './splits.ts';

export type LoadedDecision = {
  readonly name: string;
  readonly file: string;
  readonly decision: Decision;
  readonly evaluation: LoadedEvaluation;
};

export class DecisionLoader {
  readonly #srcDir: string;
  readonly #evaluations: EvaluationLoader;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.#srcDir = srcDir;
    this.#evaluations = new EvaluationLoader({ srcDir });
  }

  async list(): Promise<string[]> {
    return (await declaredFiles(this.#srcDir, 'decisions')).map(
      ({ name }) => name,
    );
  }

  async load(name: string): Promise<LoadedDecision> {
    const imported = await importDeclared(this.#srcDir, 'decisions', name);
    if (imported.kind === 'missing')
      throw new UnknownDecisionError(imported.folder, name, imported.known);
    const { file, declared } = imported;
    const parsed = decision.safeParse(declared);
    const problems = schemaProblems(parsed.error?.issues ?? []);
    // plan and dag look a name up in the three folders.
    for (const other of ['evaluations', 'comparisons'] as const) {
      const clash = (await declaredFiles(this.#srcDir, other)).find(
        (each) => each.name === name,
      );
      if (clash !== undefined)
        problems.push(
          `the file's name: is the name of ${other === 'evaluations' ? 'an evaluation' : 'a comparison'} too, ${clash.file}`,
        );
    }
    if (!parsed.success) throw new DeclarationError(file, problems);

    const [owner] = (
      await findOwners(this.#srcDir, 'evaluations', parsed.data.evaluation)
    ).map(({ name }) => name);
    if (owner === undefined) {
      problems.push(
        `evaluation: is not the default export of a file in ${join(this.#srcDir, 'evaluations')}`,
      );
      throw new DeclarationError(file, problems);
    }
    let evaluation: LoadedEvaluation;
    try {
      evaluation = await this.#evaluations.load(owner);
    } catch (error) {
      if (!(error instanceof DeclarationError)) throw error;
      throw new DeclarationError(file, [
        ...problems,
        ...error.problems.map((problem) => `evaluation (${owner}): ${problem}`),
      ]);
    }
    problems.push(...fitProblems(parsed.data, evaluation.evaluation));
    if (problems.length > 0) throw new DeclarationError(file, problems);
    return { name, file, decision: parsed.data, evaluation };
  }
}

// What the type cannot refuse (a file can skip satisfies), refused before any
// stage runs rather than after a held-out score exists.
function fitProblems(
  { selection, confirm }: Decision,
  { collection, systems, measures }: Evaluation<QueryType>,
): string[] {
  const problems: string[] = [];
  const picked = pickSplit(collection.splits, selection);
  if (picked.kind === 'refused')
    problems.push(`selection: ${picked.error.message}`);
  for (const split of confirm.splits) {
    const each = pickSplit(collection.splits, split);
    if (each.kind === 'refused')
      problems.push(`confirm.splits: ${each.error.message}`);
  }
  if (confirm.splits.includes(selection))
    problems.push(
      `confirm.splits: holds the selection split ${selection}: a change picked on a split is confirmed on another`,
    );
  for (const split of repeated(confirm.splits))
    problems.push(`confirm.splits: names ${split} twice`);
  for (const [path, system] of [
    ['confirm.baseline', confirm.baseline],
    ['confirm.change', confirm.change],
  ] as const)
    if (system !== undefined && !Object.hasOwn(systems, system))
      problems.push(`${path}: ${system} is not a system of the evaluation`);
  if (confirm.change === confirm.baseline)
    problems.push(
      `confirm.change: is the baseline ${confirm.baseline}: a change is confirmed against the baseline`,
    );
  const { success, guardrails, secondaries } = confirm.rule;
  const named = [
    ...success.map((measure) => ['confirm.rule.success', measure] as const),
    ...guardrails.map(
      ({ measure }) => ['confirm.rule.guardrails', measure] as const,
    ),
    ...secondaries.map(
      (measure) => ['confirm.rule.secondaries', measure] as const,
    ),
  ];
  for (const [path, measure] of named)
    if (!Object.hasOwn(measures, measure))
      problems.push(`${path}: ${measure} is not a measure of the evaluation`);
  // evals' RiskAwareDecision refuses it too, but only once the held-out
  // scores exist.
  for (const measure of repeated(named.map(([, measure]) => measure)))
    problems.push(
      `confirm.rule: names ${measure} twice: a measure has one role`,
    );
  return problems;
}

function repeated(names: readonly string[]): Set<string> {
  return new Set(names.filter((name, at) => names.indexOf(name) !== at));
}

const name = z.string().min(1);

// evals' Margin: one finite number above 0, in the measure's units or as a
// share of the baseline's mean.
const amount = z
  .number()
  .positive()
  .refine(Number.isFinite, 'is not a finite number');
const margin = z.union([
  z.strictObject({ absolute: amount }),
  z.strictObject({ relative: amount }),
]);

// evals' DecisionRule, built: a success measure or a guardrail, or both.
const rule = z
  .strictObject({
    success: z.array(name),
    guardrails: z.array(z.strictObject({ measure: name, margin })),
    secondaries: z.array(name),
  })
  .transform(({ success, guardrails, secondaries }, context): DecisionRule => {
    const [first, ...more] = success;
    if (first !== undefined)
      return { success: [first, ...more], guardrails, secondaries };
    const [guardrail, ...others] = guardrails;
    if (guardrail !== undefined)
      return { success, guardrails: [guardrail, ...others], secondaries };
    context.addIssue({
      code: 'custom',
      message:
        'declares no success measure and no guardrail: a decision needs a measure that the change must win or must not lose',
    });
    return z.NEVER;
  });

const decision: z.ZodType<Decision> = z.strictObject({
  // Which file declares it is checked by identity after.
  evaluation: z.custom<Evaluation<QueryType>>(
    (value) => typeof value === 'object' && value !== null,
    'is not an evaluation',
  ),
  // Checked against the evaluation's collection after.
  selection: name,
  confirm: z.strictObject({
    splits: z.tuple([name], name),
    baseline: name,
    change: name.optional(),
    rule,
  }),
  test: z.strictObject({ resamples: z.int().min(1), seed: z.int() }),
});
