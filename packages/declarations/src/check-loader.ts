import { z } from 'zod';

import { folders } from './declaration-kinds.ts';
import type { Check, CheckPart, PassMark } from './declarations.ts';
import {
  type DeclaredFile,
  declaredFiles,
  importDeclared,
  nameProblems,
  repeated,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownNameError } from './errors.ts';
import {
  collection,
  counted,
  findOwner,
  grades,
  judge,
  uncountedBudget,
} from './evaluation-loader.ts';
import { pickSplit } from './splits.ts';

// A mark on one of the two mistakes of a judge.
export type LoadedMark = {
  readonly mistake: 'falsePositives' | 'falseNegatives';
  readonly atMost: number;
  readonly of: number;
};

export type LoadedCheckPart = {
  readonly collection: DeclaredFile;
  readonly split: string;
  readonly graded: CheckPart['collection'];
  // The marks, and the level of the collection's scale that says which answers
  // are wrong; undefined for a part that is reported and decides nothing.
  readonly pass:
    | {
        readonly relevanceLevel: number;
        readonly marks: readonly LoadedMark[];
      }
    | undefined;
};

export type LoadedCheck = {
  readonly name: string;
  readonly file: string;
  readonly check: Check;
  readonly judge: DeclaredFile;
  // In the order of the check's own.
  readonly parts: readonly LoadedCheckPart[];
};

export class CheckLoader {
  readonly #srcDir: string;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.#srcDir = srcDir;
  }

  async list(): Promise<string[]> {
    return (await declaredFiles(this.#srcDir, folders.check)).map(
      ({ name }) => name,
    );
  }

  async load(name: string): Promise<LoadedCheck> {
    const imported = await importDeclared(this.#srcDir, folders.check, name);
    if (imported.kind === 'missing')
      throw new UnknownNameError(this.#srcDir, ['check'], name, imported.known);
    const { file, declared } = imported;
    const parsed = check.safeParse(declared);
    const problems = schemaProblems(parsed.error?.issues ?? []);
    problems.push(...(await nameProblems(this.#srcDir, 'check', name)));
    const judgeOwner = await findOwner(this.#srcDir, declared, 'judge');
    if (judgeOwner.kind === 'not-owned') problems.push(judgeOwner.problem);
    if (!parsed.success || judgeOwner.kind !== 'owned')
      throw new DeclarationError(file, problems);

    const { data } = parsed;
    const parts: LoadedCheckPart[] = [];
    for (const [at, part] of data.parts.entries()) {
      const { collection: graded, split } = part;
      const refuse = (problem: string) => {
        problems.push(`parts.${at}.${problem}`);
      };
      const owner = await findOwner(this.#srcDir, part, 'collection');
      if (owner.kind === 'not-owned') refuse(owner.problem);
      for (const { path, message } of graded.grades.judgeProblems(
        data.judge.prompt.grades,
      ))
        refuse(`collection.grades.${path.join('.')}: ${message}`);
      const picked = pickSplit(graded.splits, split);
      if (picked.kind === 'refused') refuse(`split: ${picked.error.message}`);
      const pass = loadedPass(part, refuse);
      if (owner.kind === 'owned')
        parts.push({ collection: owner.file, split, graded, pass });
    }
    for (const twice of repeated(
      parts.map(({ collection, split }) => `${collection.name}@${split}`),
    ))
      problems.push(`parts: names ${twice} twice`);
    if (data.parts.every(({ pass }) => pass === undefined))
      problems.push(
        'parts: none has a pass mark, so the check could never fail: capricious judge-check <evaluation> reports on a judge with no mark',
      );
    if (problems.length > 0) throw new DeclarationError(file, problems);
    return { name, file, check: data, judge: judgeOwner.file, parts };
  }
}

// "Wrong" needs one level that splits the judge's grades, which only the scale
// of a binary collection names.
function loadedPass(
  { collection, pass }: CheckPart,
  refuse: (problem: string) => void,
): LoadedCheckPart['pass'] {
  if (pass === undefined) return undefined;
  const { data } = grades.safeParse(collection.grades);
  if (data?.name !== 'HumanGrades' || data.scale.relevance !== 'binary') {
    refuse(
      'pass: counts wrong answers, and the collection is graded, so no one level says which answers are wrong: a mark needs a binary collection',
    );
    return undefined;
  }
  return {
    relevanceLevel: data.scale.relevanceLevel,
    marks: (['falsePositives', 'falseNegatives'] as const).flatMap(
      (mistake) => {
        const mark = pass[mistake];
        return mark === undefined ? [] : [{ mistake, ...mark }];
      },
    ),
  };
}

const atMost = z
  .strictObject({ atMost: z.int().min(0), of: z.int().min(1) })
  .refine(({ atMost, of }) => atMost < of, {
    path: ['atMost'],
    error: 'is not below of, so the judge could never fail it',
  });

const passMark = z
  .strictObject({
    falsePositives: atMost.optional(),
    falseNegatives: atMost.optional(),
  })
  .transform(({ falsePositives, falseNegatives }, context): PassMark => {
    if (falsePositives !== undefined)
      return falseNegatives === undefined
        ? { falsePositives }
        : { falsePositives, falseNegatives };
    if (falseNegatives !== undefined) return { falseNegatives };
    context.addIssue({
      code: 'custom',
      message:
        'names no mark: declare falsePositives, falseNegatives or both, or leave pass out of a part that is only reported',
    });
    return z.NEVER;
  });

const part = z.strictObject({
  collection: collection.transform(
    (declared, context): CheckPart['collection'] => {
      const [graded] = declared.peopleGraded();
      if (graded !== undefined) return graded;
      context.addIssue({
        code: 'custom',
        message:
          'has NoGrades, so it holds no known answer to check a judge on',
      });
      return z.NEVER;
    },
  ),
  // Checked against the part's collection after.
  split: z.string().min(1),
  pass: passMark.optional(),
});

const check: z.ZodType<Check> = z
  .strictObject({
    judge,
    budget: z.number().positive().optional(),
    parts: z.tuple([part], part),
  })
  .transform(({ judge, budget, parts }, context): Check => {
    if (budget === undefined) return { judge, parts };
    if (counted(judge)) return { judge, budget, parts };
    context.addIssue({
      code: 'custom',
      path: ['budget'],
      message: uncountedBudget(judge),
    });
    return z.NEVER;
  });
