import { join } from 'node:path';

import { ExitError } from '@zukhruf/process';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import type { Comparison, Evaluation, SystemRef } from './declarations.ts';
import {
  declaredFiles,
  findOwners,
  importDeclared,
  repeated,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownComparisonError } from './errors.ts';
import {
  EvaluationLoader,
  type LoadedEvaluation,
} from './evaluation-loader.ts';
import { git } from './git.ts';
import { pickSplit } from './splits.ts';
import { operandLabel, systemName } from './system-ref.ts';

export type LoadedComparison = {
  readonly name: string;
  readonly file: string;
  readonly comparison: Comparison;
  readonly evaluation: LoadedEvaluation;
  // The split of the evaluation's collection whose scores it compares: the
  // one it names, or the collection's only split.
  readonly split: string;
};

export class ComparisonLoader {
  readonly #srcDir: string;
  readonly #evaluations: EvaluationLoader;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.#srcDir = srcDir;
    this.#evaluations = new EvaluationLoader({ srcDir });
  }

  async list(): Promise<string[]> {
    return (await declaredFiles(this.#srcDir, 'comparisons')).map(
      ({ name }) => name,
    );
  }

  async load(name: string): Promise<LoadedComparison> {
    const imported = await importDeclared(this.#srcDir, 'comparisons', name);
    if (imported.kind === 'missing')
      throw new UnknownComparisonError(imported.folder, name, imported.known);
    const { file, declared } = imported;
    const parsed = comparison.safeParse(declared);
    const problems = schemaProblems(parsed.error?.issues ?? []);
    // plan and dag look a name up in the three folders.
    const evaluations = await this.#evaluations.list();
    if (evaluations.includes(name))
      problems.push(
        `the file's name: is the name of an evaluation too, ${join(this.#srcDir, 'evaluations', `${name}.ts`)}`,
      );
    const decision = (await declaredFiles(this.#srcDir, 'decisions')).find(
      (each) => each.name === name,
    );
    if (decision !== undefined)
      problems.push(
        `the file's name: is the name of a decision too, ${decision.file}`,
      );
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
    problems.push(...(await movingRevisionProblems(this.#srcDir, parsed.data)));
    const picked = pickSplit(
      evaluation.evaluation.collection.splits,
      parsed.data.split,
    );
    if (picked.kind === 'refused')
      problems.push(`split: ${picked.error.message}`);
    if (problems.length > 0 || picked.kind === 'refused')
      throw new DeclarationError(file, problems);
    return {
      name,
      file,
      comparison: parsed.data,
      evaluation,
      split: picked.split,
    };
  }
}

// What the type cannot refuse (a file can skip satisfies), refused before any
// stage runs rather than after the scores exist. Operands by label, so a
// system and its past version are two.
function fitProblems(
  { design }: Comparison,
  { systems, measures }: Evaluation<QueryType>,
): string[] {
  const problems: string[] = [];
  const systemNames = new Set(Object.keys(systems));
  const measureNames = new Set(measures.map(({ name }) => name));
  const check = (
    path: string,
    names: readonly string[],
    declared: ReadonlySet<string>,
    noun: string,
  ) => {
    for (const name of names)
      if (!declared.has(name))
        problems.push(`${path}: ${name} is not a ${noun} of the evaluation`);
  };
  const twice = (path: string, names: readonly string[]) => {
    for (const name of repeated(names))
      problems.push(`${path}: names ${name} twice`);
  };
  if (design.kind === 'many-to-one') {
    const baseline = operandLabel(design.baseline);
    const changes = design.changes.map(operandLabel);
    check(
      'design.baseline',
      [systemName(design.baseline)],
      systemNames,
      'system',
    );
    check(
      'design.changes',
      design.changes.map(systemName),
      systemNames,
      'system',
    );
    check('design.primary', [design.primary], measureNames, 'measure');
    check('design.secondaries', design.secondaries, measureNames, 'measure');
    if (changes.includes(baseline))
      problems.push(
        `design.changes: holds the baseline ${baseline}: a change is compared with the baseline`,
      );
    twice('design.changes', changes);
    if (design.secondaries.includes(design.primary))
      problems.push(
        `design.secondaries: holds the primary measure ${design.primary}`,
      );
    twice('design.secondaries', design.secondaries);
  } else {
    check(
      'design.systems',
      design.systems.map(systemName),
      systemNames,
      'system',
    );
    check('design.measures', design.measures, measureNames, 'measure');
    twice('design.systems', design.systems.map(operandLabel));
    twice('design.measures', design.measures);
  }
  return problems;
}

// A past operand names a commit that never moves: a sha, full or abbreviated,
// or a tag, each with a ~ or ^ suffix too. A stage keyed on a revision that
// moves with each commit (HEAD, @, a branch, a reflog entry) would be stale
// in the lock that the commit records, so a refresh would need a second
// commit (#8777); as DVC compares with HEAD by dvc metrics diff, outside
// dvc.lock, capricious diff compares with one. A name that git does not know
// is no branch either: the revision is checked when its stages run.
async function movingRevisionProblems(
  srcDir: string,
  { design }: Comparison,
): Promise<string[]> {
  const operands: (readonly [string, SystemRef])[] =
    design.kind === 'many-to-one'
      ? [
          ['design.baseline', design.baseline],
          ...design.changes.map((ref) => ['design.changes', ref] as const),
        ]
      : design.systems.map((ref) => ['design.systems', ref] as const);
  const problems: string[] = [];
  for (const [path, ref] of operands) {
    if (typeof ref === 'string') continue;
    const moving = await movingRef(srcDir, ref.at);
    if (moving !== undefined)
      problems.push(
        `${path}: ${operandLabel(ref)} is at ${moving}, which moves with each commit: name a commit sha or a tag, or compare ${ref.system} as it runs now with ${ref.at} by capricious diff <comparison> --at ${ref.at}, of a comparison that names ${ref.system}`,
      );
  }
  return problems;
}

// What moves in a revision, or undefined for a fixed one. Its name is what
// precedes the first ~, ^, : or @{.
async function movingRef(
  cwd: string,
  revision: string,
): Promise<string | undefined> {
  if (revision.includes('@{')) return 'a reflog entry';
  const [base = ''] = revision.split(/[~^:]/, 1);
  if (base === '' || base === '@' || /^[A-Z_]*HEAD$/.test(base))
    return base === '' ? revision : base;
  const resolved = await git(cwd, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--symbolic-full-name',
    '--end-of-options',
    base,
  ]);
  if (resolved.exitCode === 1) return undefined;
  if (resolved.exitCode !== 0) throw new ExitError('git rev-parse', resolved);
  const ref = resolved.stdout.trim();
  // A sha resolves to no ref.
  if (ref === '' || ref.startsWith('refs/tags/')) return undefined;
  return ref.startsWith('refs/heads/')
    ? `the branch ${ref.slice('refs/heads/'.length)}`
    : ref;
}

const name = z.string().min(1);

// A revision is one argument of git rev-parse; movingRevisionProblems keeps
// it fixed.
const systemRef = z.union([
  name,
  z.strictObject({
    system: name,
    at: z.string().regex(/^\S+$/, 'is a git revision: not empty, no space'),
  }),
]);

const comparison: z.ZodType<Comparison> = z.strictObject({
  // Which file declares it is checked by identity after.
  evaluation: z.custom<Evaluation<QueryType>>(
    (value) => typeof value === 'object' && value !== null,
    'is not an evaluation',
  ),
  design: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('many-to-one'),
      baseline: systemRef,
      changes: z.tuple([systemRef], systemRef),
      primary: name,
      secondaries: z.array(name),
    }),
    z.strictObject({
      kind: z.literal('all-pairs'),
      systems: z.tuple([systemRef, systemRef], systemRef),
      measures: z.tuple([name], name),
    }),
  ]),
  test: z.strictObject({ resamples: z.int().min(1), seed: z.int() }),
  // Checked against the evaluation's collection after.
  split: z.string().optional(),
});
