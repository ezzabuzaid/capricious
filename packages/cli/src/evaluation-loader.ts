import type { TokenCounter } from '@zukhruf/batch';
import type { Measure } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import type { RubricJudge } from '@capricious/assessor';

import type {
  Evaluation,
  Judge,
  JudgedEvaluation,
  System,
  UnjudgedEvaluation,
} from './declarations.ts';
import {
  type DeclaredFile,
  declaredFiles,
  findOwners,
  importDeclared,
  repeated,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownEvaluationError } from './errors.ts';

type Loaded<E extends Evaluation<QueryType>> = {
  readonly name: string;
  readonly file: string;
  // Its query is the bin's to pass on, not to read: a system gets each query
  // of its collection as the collection's layout read it.
  readonly evaluation: E;
  readonly collection: DeclaredFile;
  // The file of systems/ that default-exports each, else this evaluation's
  // own file.
  readonly systemFiles: Readonly<Record<string, string>>;
};

export type JudgedLoadedEvaluation = Loaded<JudgedEvaluation<QueryType>> & {
  readonly judge: DeclaredFile;
};

export type UnjudgedLoadedEvaluation = Loaded<UnjudgedEvaluation<QueryType>> & {
  readonly judge?: never;
};

// Its judge's file tells the two apart, as its evaluation's judge does.
export type LoadedEvaluation =
  JudgedLoadedEvaluation | UnjudgedLoadedEvaluation;

export class EvaluationLoader {
  readonly #srcDir: string;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.#srcDir = srcDir;
  }

  async list(): Promise<string[]> {
    return (await declaredFiles(this.#srcDir, 'evaluations')).map(
      ({ name }) => name,
    );
  }

  async load(name: string): Promise<LoadedEvaluation> {
    const imported = await importDeclared(this.#srcDir, 'evaluations', name);
    if (imported.kind === 'missing')
      throw new UnknownEvaluationError(imported.folder, name, imported.known);
    const { file, declared } = imported;
    const parsed = evaluation.safeParse(declared);
    const problems = schemaProblems(parsed.error?.issues ?? []);
    const owners = {
      collection: await findOwner(this.#srcDir, declared, 'collection'),
      judge: await findOwner(this.#srcDir, declared, 'judge'),
    };
    for (const owner of Object.values(owners))
      if (owner.kind === 'not-owned') problems.push(owner.problem);
    if (
      !parsed.success ||
      problems.length > 0 ||
      owners.collection.kind !== 'owned'
    )
      throw new DeclarationError(file, problems);
    const systemFiles: Record<string, string> = {};
    for (const [system, declared] of Object.entries(parsed.data.systems)) {
      const [first] = await findOwners(this.#srcDir, 'systems', declared);
      systemFiles[system] = first?.file ?? file;
    }
    const loaded = {
      name,
      file,
      collection: owners.collection.file,
      systemFiles,
    };
    const { data } = parsed;
    if (data.judge === undefined) return { ...loaded, evaluation: data };
    // The parse and the owner read the one declared judge: a parsed judge is
    // owned, else its problem refused the file above.
    if (owners.judge.kind !== 'owned')
      throw new TypeError(`${file}: its judge parsed with no owner`);
    return { ...loaded, evaluation: data, judge: owners.judge.file };
  }
}

// A TREC run line holds the run name as one field, split on white space.
const runName = /^(?!\.{1,2}$)[\w.-]+$/;

// A scores file holds trec_eval -q lines, "measure query value" split on
// white space, so a measure is one field; it names no file, so "@" is fine.
const measureName = /^\S+$/;

function measureNameProblem(name: string): string | undefined {
  // trec_eval prints the run's name as its measure runid (m_runid.c,
  // "runid all <run>"), ir_measures' parse_trec_measure skips runid as
  // "not really a measure", and TrecRes.parse takes that line for the run.
  if (name === 'runid')
    return 'is the line of a trec_eval -q file that names the run, not a measure';
  if (!measureName.test(name))
    return 'names a measure of a trec_eval -q line: not empty, no white space';
  return undefined;
}

// The name of a declared measure, or undefined when it has none: members'
// check names that problem.
function declaredName(measure: unknown): string | undefined {
  const name: unknown = Reflect.get(Object(measure), 'name');
  return typeof name === 'string' ? name : undefined;
}

// Not by class: a declared file and this package can resolve two copies of a
// package, whose classes differ.
function members<T>(
  piece: string,
  wanted: Readonly<
    Record<string, 'function' | 'string' | 'object' | 'boolean'>
  >,
) {
  return z.custom<T>().superRefine((value, context) => {
    const missing = Object.entries(wanted)
      .filter(
        ([member, type]) =>
          typeof value !== 'object' ||
          value === null ||
          typeof Reflect.get(value, member) !== type,
      )
      .map(([member, type]) =>
        type === 'function' ? `${member} method` : `${member} ${type}`,
      );
    if (missing.length > 0)
      context.addIssue({
        code: 'custom',
        message: `is not ${piece}: it has no ${missing.join(' and no ')}`,
      });
  });
}

// One pass, so a wrong key and a wrong value are both problems of one load.
// problemOf gives the problem of a key, or undefined for a good key.
function record<T>(
  problemOf: (key: string) => string | undefined,
  value: z.ZodType<T>,
) {
  return z.record(z.string(), z.custom<T>()).superRefine((entries, context) => {
    for (const [name, entry] of Object.entries(entries)) {
      const problem = problemOf(name);
      if (problem !== undefined)
        context.addIssue({
          code: 'custom',
          path: [name],
          message: problem,
        });
      for (const issue of value.safeParse(entry).error?.issues ?? [])
        context.addIssue({
          code: 'custom',
          path: [name, ...issue.path],
          message: issue.message,
        });
    }
  });
}

const scale = z.discriminatedUnion('relevance', [
  z.strictObject({
    relevance: z.literal('binary'),
    // A grade of the evaluation's judge: the evaluation checks which.
    relevanceLevel: z.int(),
  }),
  z.strictObject({ relevance: z.literal('graded') }),
]);

// A split names a stage, <collection>@<split>, as DVC names a stage of a
// foreach <stage>@<item>, a folder of each output, and a part of the glob of
// its judgments files, so it takes the system key's characters: none is "@",
// a path separator or a glob character (ADR 0006).
const splitName = z
  .string()
  .regex(
    /^(?!\.{1,2}$)[\w.-]+$/,
    'names a stage, a folder and a glob: letters, digits, "_", "." and "-", not "." or ".."',
  );

const splits = z.tuple([splitName], splitName).superRefine((names, context) => {
  for (const name of repeated(names))
    context.addIssue({ code: 'custom', message: `names ${name} twice` });
});

// The splits of each loader are checked. A TopicsLoader declares no scale; a
// CollectionLoader's scale is checked.
const collection = members<Evaluation<QueryType>['collection']>(
  'a CollectionLoader or a TopicsLoader',
  { load: 'function', kind: 'string', splits: 'object' },
).superRefine((loader, context) => {
  const declaredSplits: unknown = Reflect.get(Object(loader), 'splits');
  if (typeof declaredSplits === 'object' && declaredSplits !== null)
    for (const issue of splits.safeParse(declaredSplits).error?.issues ?? [])
      context.addIssue({
        code: 'custom',
        path: ['splits', ...issue.path],
        message: issue.message,
      });
  const kind: unknown = Reflect.get(Object(loader), 'kind');
  if (kind === 'topics' || typeof kind !== 'string') return;
  if (kind !== 'judged') {
    context.addIssue({
      code: 'custom',
      path: ['kind'],
      message: `is "${kind}", not "judged" (a CollectionLoader) or "topics" (a TopicsLoader)`,
    });
    return;
  }
  const declared: unknown = Reflect.get(Object(loader), 'scale');
  if (typeof declared !== 'object' || declared === null) {
    context.addIssue({
      code: 'custom',
      message: 'is not a CollectionLoader: it has no scale object',
    });
    return;
  }
  for (const issue of scale.safeParse(declared).error?.issues ?? [])
    context.addIssue({
      code: 'custom',
      path: ['scale', ...issue.path],
      message: issue.message,
    });
});

const judge = z.strictObject({
  prompt: members<RubricJudge<number>>('a RubricJudge', {
    prompt: 'string',
    grades: 'object',
    output: 'object',
    prompts: 'function',
    read: 'function',
  }),
  // @zukhruf/batch prices by the provider string; the AI SDK checks the rest
  // when the judge sends its batch.
  provider: members<Judge['provider']>(
    'a batch API, such as anthropic.experimental_batch()',
    { provider: 'string', doStartBatch: 'function' },
  ),
  model: z.string().min(1),
  // Required: a model's default temperature is the provider's to change, and
  // a change no request holds would keep every grade (ADR 0003 of
  // @capricious/assessor).
  sampling: z.discriminatedUnion(
    'kind',
    [
      z.strictObject({
        kind: z.literal('temperature'),
        temperature: z.number().min(0),
        seed: z.int().optional(),
      }),
      z.strictObject({ kind: z.literal('fixed') }),
    ],
    {
      error: ({ input }) =>
        input === undefined
          ? "is missing: declare { kind: 'temperature', temperature } for a model that takes one, with a seed where its provider takes one, or { kind: 'fixed' } for a model that refuses a temperature"
          : undefined,
    },
  ),
  providerOptions: z
    .record(z.string(), z.record(z.string(), z.json()))
    .optional(),
  maxOutputTokens: z.int().min(1).optional(),
  counter: members<TokenCounter>(
    'a token counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic',
    { count: 'function' },
  ).optional(),
});

// A collection and a judge each name a folder of outputs
// (runs/<collection>/<split>/, judgments/<collection>/<split>/<judge>/), so
// each is the default export of one file of its folder, whose stem is its
// name. The declared value, not the parsed one: strictObject parses a judge
// into a new object, which no file of judges/ default-exports. Each field
// apart, so its file is found when another field has a problem too.
type Owner =
  // No such field: the evaluation's parse says whether it needs one.
  | { readonly kind: 'absent' }
  | { readonly kind: 'owned'; readonly file: DeclaredFile }
  | { readonly kind: 'not-owned'; readonly problem: string }
  // The field's own schema refuses it, and the evaluation's parse names why.
  | { readonly kind: 'invalid' };

const ownedPieces = {
  collection: { folder: 'collections', schema: collection },
  judge: { folder: 'judges', schema: judge },
} as const;

async function findOwner(
  srcDir: string,
  declared: unknown,
  field: keyof typeof ownedPieces,
): Promise<Owner> {
  const { folder, schema } = ownedPieces[field];
  const value: unknown = Reflect.get(Object(declared), field);
  if (value === undefined) return { kind: 'absent' };
  if (!schema.safeParse(value).success) return { kind: 'invalid' };
  const owners = await findOwners(srcDir, folder, value);
  const [owner, ...others] = owners;
  if (owner === undefined)
    return {
      kind: 'not-owned',
      problem: `${field}: is not the default export of a file in ${folder}/`,
    };
  if (others.length > 0)
    return {
      kind: 'not-owned',
      problem: `${field}: is the default export of ${owners.map((each) => each.file).join(' and ')}`,
    };
  return { kind: 'owned', file: owner };
}

const evaluation: z.ZodType<Evaluation<QueryType>> = z
  .strictObject({
    collection,
    systems: record(
      (name) =>
        runName.test(name)
          ? undefined
          : 'names a run file and a TREC run: letters, digits, "_", "." and "-"',
      z.custom<System<QueryType>>(
        (value) => typeof value === 'function',
        'is not a system: a function from the collection to a retriever',
      ),
    ),
    depth: z.int().min(1),
    pool: z.strictObject({ depth: z.int().min(1) }).optional(),
    judge: judge.optional(),
    budget: z.number().positive().optional(),
    measures: z
      .array(
        members<Measure>('a Measure', {
          name: 'string',
          score: 'function',
          higherIsBetter: 'boolean',
        }).superRefine((measure, context) => {
          const name = declaredName(measure);
          if (name === undefined) return;
          const problem = measureNameProblem(name);
          if (problem !== undefined)
            context.addIssue({
              code: 'custom',
              path: ['name'],
              message: problem,
            });
        }),
      )
      // A measure's checks above are continuable, so a measure with no name
      // reaches this one too.
      .superRefine((measures, context) => {
        const names = measures.flatMap(
          (measure) => declaredName(measure) ?? [],
        );
        for (const name of repeated(names))
          context.addIssue({
            code: 'custom',
            message: `names ${name} twice: each measure keys its own lines of a scores file`,
          });
      }),
  })
  .refine(({ depth, pool }) => pool === undefined || pool.depth <= depth, {
    path: ['pool', 'depth'],
    error:
      'is more than depth: a pool takes the top documents of runs that hold depth documents',
    // Compare the two only when both are whole numbers.
    when: ({ issues }) =>
      issues.every(({ path }) => path?.[0] !== 'depth' && path?.[0] !== 'pool'),
  })
  // A binary collection's level is a grade of its judge above the least, so
  // a judge grade can fall on each side of it. The collection and the judge
  // are declared apart, so only their evaluation can check it.
  .superRefine(
    ({ collection, judge }, context) => {
      if (judge === undefined || collection.kind === 'topics') return;
      const { scale } = collection;
      if (scale.relevance !== 'binary') return;
      const [, ...levels] = judge.prompt.grades;
      if (!levels.includes(scale.relevanceLevel))
        context.addIssue({
          code: 'custom',
          path: ['collection', 'scale', 'relevanceLevel'],
          message: `is ${scale.relevanceLevel}, not a grade of the judge above its least: ${levels.join(', ')}`,
        });
    },
    {
      // Check the two only when both parse.
      when: ({ issues }) =>
        issues.every(
          ({ path }) => path?.[0] !== 'collection' && path?.[0] !== 'judge',
        ),
    },
  )
  // Evaluation's union, built: a pool and a judge together or neither (ADR
  // 0011), of a graded collection when there is no judge, and a budget only
  // beside a judge that counts.
  .transform(
    (
      { collection, pool, judge, budget, ...rest },
      context,
    ): Evaluation<QueryType> => {
      const refused = (field: string, message: string) => {
        context.addIssue({ code: 'custom', path: [field], message });
        return z.NEVER;
      };
      if (judge === undefined) {
        if (pool !== undefined)
          return refused(
            'judge',
            'is missing: a pool feeds only a judge, so an evaluation with a pool declares its judge; one whose qrels are complete declares neither',
          );
        if (budget !== undefined)
          return refused(
            'budget',
            'is the most that a judge batch may cost, and the evaluation declares no judge',
          );
        if (collection.kind === 'topics')
          return refused(
            'collection',
            'is a TopicsLoader, which holds no grades: an evaluation with no judge scores the qrels of a CollectionLoader; declare a pool and a judge to grade its topics',
          );
        return { ...rest, collection };
      }
      if (pool === undefined)
        return refused(
          'pool',
          'is missing: a judge grades the pool of the runs, so an evaluation with a judge declares its pool, as { depth }',
        );
      if (budget === undefined) return { ...rest, collection, pool, judge };
      const { counter } = judge;
      if (counter !== undefined)
        return {
          ...rest,
          collection,
          pool,
          judge: { ...judge, counter },
          budget,
        };
      return refused(
        'budget',
        'needs a judge with a counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: without one the cost of a batch is not known before it is paid, so the budget cannot be kept',
      );
    },
  );
