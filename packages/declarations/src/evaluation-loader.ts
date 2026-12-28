import type { BatchApi, Sending, TokenCounter } from '@zukhruf/batch';
import type { Measure } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import {
  type Judge,
  RoutedJudge,
  type RubricJudge,
} from '@capricious/assessor';
import type { PairSlice } from '@capricious/collections';

import { folders } from './declaration-kinds.ts';
import type {
  CountedJudge,
  Evaluation,
  JudgedEvaluation,
  System,
  UnjudgedEvaluation,
} from './declarations.ts';
import {
  type DeclaredFile,
  declaredFiles,
  findOwners,
  importDeclared,
  loadedFiles,
  repeated,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownNameError } from './errors.ts';

export type LoadedEvaluationOf<E extends Evaluation<QueryType>> = {
  readonly name: string;
  readonly file: string;
  // Its query is the bin's to pass on, not to read: a system gets each query
  // of its collection as the collection's layout read it.
  readonly evaluation: E;
  readonly collection: DeclaredFile;
  // The file of systems/ that exports each, by any name or in an exported
  // object, else this evaluation's own file.
  readonly systemFiles: Readonly<Record<string, string>>;
};

export type JudgedLoadedEvaluation = LoadedEvaluationOf<
  JudgedEvaluation<QueryType>
> & {
  readonly judge: DeclaredFile;
};

export type UnjudgedLoadedEvaluation = LoadedEvaluationOf<
  UnjudgedEvaluation<QueryType>
> & {
  readonly judge?: never;
};

// Its judge's file tells the two apart, as its evaluation's judge does.
export type LoadedEvaluation =
  JudgedLoadedEvaluation | UnjudgedLoadedEvaluation;

// Loads each evaluation once in its life, so all that share a loader hold one
// object for one name. A failure is kept as a load is: Node evaluates a module
// once, so a second import of a file that throws gives the same error.
export class EvaluationLoader {
  readonly srcDir: string;
  readonly #loadOnce: (name: string) => Promise<LoadedEvaluation>;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.srcDir = srcDir;
    const loads = new Map<string, Promise<LoadedEvaluation>>();
    this.#loadOnce = (name) =>
      loads.getOrInsertComputed(name, () => this.#load(name));
  }

  async list(): Promise<string[]> {
    return (await declaredFiles(this.srcDir, folders.evaluation)).map(
      ({ name }) => name,
    );
  }

  load(name: string): Promise<LoadedEvaluation> {
    return this.#loadOnce(name);
  }

  async #load(name: string): Promise<LoadedEvaluation> {
    const imported = await importDeclared(
      this.srcDir,
      folders.evaluation,
      name,
    );
    if (imported.kind === 'missing')
      throw new UnknownNameError(
        this.srcDir,
        ['evaluation'],
        name,
        imported.known,
      );
    const { file, declared } = imported;
    const parsed = evaluation.safeParse(declared);
    const problems = schemaProblems(parsed.error?.issues ?? []);
    const owners = {
      collection: await findOwner(this.srcDir, declared, 'collection'),
      judge: await findOwner(this.srcDir, declared, 'judge'),
    };
    for (const owner of Object.values(owners))
      if (owner.kind === 'not-owned') problems.push(owner.problem);
    if (
      !parsed.success ||
      problems.length > 0 ||
      owners.collection.kind !== 'owned'
    )
      throw new DeclarationError(file, problems);
    const exporters = await systemExporters(this.srcDir);
    const systemFiles: Record<string, string> = {};
    for (const [system, declared] of Object.entries(parsed.data.systems))
      systemFiles[system] = exporters.get(declared) ?? file;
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

// A file that only passes on the system of another file does not take it from
// the file whose default it is.
async function systemExporters(
  srcDir: string,
): Promise<ReadonlyMap<unknown, string>> {
  const byDefault = new Map<unknown, string>();
  const byAnyExport = new Map<unknown, string>();
  for await (const { declared, exports } of loadedFiles(srcDir, 'systems')) {
    byDefault.getOrInsert(exports.get('default'), declared.file);
    for (const exported of exports.values()) {
      for (const value of [exported, ...plainValues(exported)])
        byAnyExport.getOrInsert(value, declared.file);
    }
  }
  return new Map([...byAnyExport, ...byDefault]);
}

// Through the descriptors, as a read of a property runs its getter or the trap
// of a Proxy: a lazy client that throws with no key would fail the load of
// every evaluation.
function plainValues(exported: unknown): readonly unknown[] {
  if (typeof exported !== 'object' || exported === null) return [];
  const prototype: unknown = Object.getPrototypeOf(exported);
  if (prototype !== Object.prototype && prototype !== null) return [];
  return Object.values(Object.getOwnPropertyDescriptors(exported)).map(
    ({ value }): unknown => value,
  );
}

// A TREC run line holds the run name as one field, split on white space. A slice
// names the folder of its scores files beside those of the runs, so it takes the
// same characters.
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

// The name of a declared measure or slice, or undefined when it has none:
// members' check names that problem.
function declaredName(declared: unknown): string | undefined {
  const name: unknown = Reflect.get(Object(declared), 'name');
  return typeof name === 'string' ? name : undefined;
}

// Not by class: a declared file and this package can resolve two copies of a
// package, whose classes differ.
function members<T>(
  piece: string,
  wanted: Readonly<
    Record<string, 'function' | 'string' | 'number' | 'object' | 'boolean'>
  >,
) {
  return z.custom<T>().superRefine((value, context) => {
    const missing = Object.entries(wanted)
      .filter(([member, type]) => {
        if (typeof value !== 'object' || value === null) return true;
        const declared: unknown = Reflect.get(value, member);
        return typeof declared !== type || declared === null;
      })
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

// The parts that each grades part declares, by its name: a HumanGrades
// declares its scale, a NoGrades nothing.
export const grades = z.discriminatedUnion(
  'name',
  [
    z.object({ name: z.literal('HumanGrades'), scale }),
    z.object({ name: z.literal('NoGrades') }),
  ],
  {
    error: ({ input }) => {
      const name: unknown = Reflect.get(Object(input), 'name');
      return `is not a grades part: its name is ${JSON.stringify(name)}, not "HumanGrades" or "NoGrades"`;
    },
  },
);

// The splits and the grades part of each loader are checked: by their
// members, not by class, as the grades part declares its name.
export const collection = members<Evaluation<QueryType>['collection']>(
  'a CollectionLoader',
  {
    load: 'function',
    peopleGraded: 'function',
    splits: 'object',
    grades: 'object',
  },
).superRefine((loader, context) => {
  const declaredSplits: unknown = Reflect.get(Object(loader), 'splits');
  if (typeof declaredSplits === 'object' && declaredSplits !== null)
    for (const issue of splits.safeParse(declaredSplits).error?.issues ?? [])
      context.addIssue({
        code: 'custom',
        path: ['splits', ...issue.path],
        message: issue.message,
      });
  const declaredGrades: unknown = Reflect.get(Object(loader), 'grades');
  if (typeof declaredGrades !== 'object' || declaredGrades === null) return;
  for (const issue of grades.safeParse(declaredGrades).error?.issues ?? [])
    context.addIssue({
      code: 'custom',
      path: ['grades', ...issue.path],
      message: issue.message,
    });
});

const counter = members<TokenCounter>(
  'a token counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic',
  { count: 'function' },
).optional();

// A Route of @zukhruf/batch, by its members as a collection loader is: a
// declaration may load its own install of the package. @zukhruf/batch prices
// by the batch API's provider string; the AI SDK checks the rest when the
// judge sends its batch.
const route = z.object({
  api: members<BatchApi>(
    'a batch API, such as anthropic.experimental_batch()',
    { provider: 'string', doStartBatch: 'function' },
  ),
  model: z.string().min(1),
  request: z.custom<unknown>((value) => typeof value === 'function', {
    error: 'is missing: a route renders each request with its request method',
  }),
  counter,
});

const batchSending = members<Sending>(
  'a sending of @zukhruf/batch, such as new WaitForEnd(route) or new Failover([route, route], new NoNewCompletedFor(ms))',
  { routes: 'object', stalled: 'function', refused: 'function' },
).superRefine((declared, context) => {
  const routes: unknown = Reflect.get(Object(declared), 'routes');
  if (typeof routes !== 'object' || routes === null) return;
  const parsed = z.tuple([route], route).safeParse(routes);
  for (const issue of parsed.error?.issues ?? [])
    context.addIssue({
      code: 'custom',
      path: ['routes', ...issue.path],
      message: issue.message,
    });
});

const localBatch = members<{ model: string; counter?: TokenCounter }>(
  'a LocalBatch of @zukhruf/batch, such as new LocalBatch({ provider, model, concurrency })',
  {
    model: 'string',
    concurrency: 'number',
    send: 'function',
    estimate: 'function',
  },
).pipe(z.object({ model: z.string().min(1), counter }));

// The declared sending itself, not a parse of it: each result names the route
// that answered it, and the judge finds the route's request by that same
// object. RoutedJudge tells the two kinds apart by their routes too.
const sending = z
  .custom<Judge['sending']>()
  .superRefine((declared: unknown, context) => {
    const isLocalBatch =
      typeof declared === 'object' &&
      declared !== null &&
      'send' in declared &&
      !('routes' in declared);
    const kind = isLocalBatch ? localBatch : batchSending;
    const issues = kind.safeParse(declared).error?.issues ?? [];
    for (const { path, message } of issues)
      context.addIssue({ code: 'custom', path, message });
  });

export const judge = z.strictObject({
  prompt: members<RubricJudge<number>>('a RubricJudge', {
    prompt: 'string',
    grades: 'object',
    output: 'object',
    prompts: 'function',
    judged: 'function',
  }),
  sending,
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
  maxOutputTokens: z.int().min(1).optional(),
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

export async function findOwner(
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

const slices = z
  .array(
    members<PairSlice>(
      'a PairSlice of @capricious/collections, such as new PairSlice({ name, query, document })',
      {
        name: 'string',
        columns: 'function',
        of: 'function',
        membership: 'function',
        toJSON: 'function',
      },
    ).superRefine((slice, context) => {
      const name = declaredName(slice);
      if (name !== undefined && !runName.test(name))
        context.addIssue({
          code: 'custom',
          path: ['name'],
          message: `is ${JSON.stringify(name)}, and a slice names a folder of scores files: letters, digits, "_", "." and "-", not "." or ".."`,
        });
    }),
  )
  .superRefine((declared, context) => {
    for (const name of repeated(
      declared.flatMap((slice) => declaredName(slice) ?? []),
    ))
      context.addIssue({
        code: 'custom',
        message: `names ${name} twice: each slice has a folder of scores files of its own`,
      });
  });

const fields = z.strictObject({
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
      const names = measures.flatMap((measure) => declaredName(measure) ?? []);
      for (const name of repeated(names))
        context.addIssue({
          code: 'custom',
          message: `names ${name} twice: each measure keys its own lines of a scores file`,
        });
    }),
  slices: slices.optional(),
});

// zod runs a check that has a `when` on a value its schema refused too, so
// each `when` below parses the fields that its check reads. strip: fields is
// strict, and to a pick of it each other field of the evaluation is an unknown
// key, so without strip neither check would ever run.
const depths = fields.pick({ depth: true, pool: true }).strip();
const graders = fields.pick({ collection: true, judge: true }).strip();

const evaluation: z.ZodType<Evaluation<QueryType>> = fields
  .refine(({ depth, pool }) => pool === undefined || pool.depth <= depth, {
    path: ['pool', 'depth'],
    error:
      'is more than depth: a pool takes the top documents of runs that hold depth documents',
    // Compare the two only when both are whole numbers.
    when: ({ value }) => depths.safeParse(value).success,
  })
  // A binary collection's level is a grade of its judge above the least, so
  // a judge grade can fall on each side of it. The collection and the judge
  // are declared apart, so only their evaluation can check it.
  .superRefine(
    ({ collection, judge }, context) => {
      if (judge === undefined) return;
      for (const { path, message } of collection.grades.judgeProblems(
        judge.prompt.grades,
      ))
        context.addIssue({
          code: 'custom',
          path: ['collection', 'grades', ...path],
          message,
        });
    },
    {
      // Check the two only when both parse.
      when: ({ value }) => graders.safeParse(value).success,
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
        const [graded] = collection.peopleGraded();
        if (graded === undefined)
          return refused(
            'collection',
            'has NoGrades, so it holds no grades: an evaluation with no judge scores the qrels of a collection with HumanGrades; declare a pool and a judge to grade its topics',
          );
        return { ...rest, collection: graded };
      }
      if (pool === undefined)
        return refused(
          'pool',
          'is missing: a judge grades the pool of the runs, so an evaluation with a judge declares its pool, as { depth }',
        );
      if (budget === undefined) return { ...rest, collection, pool, judge };
      if (counted(judge)) return { ...rest, collection, pool, judge, budget };
      return refused('budget', uncountedBudget(judge));
    },
  );

export function uncountedBudget({ sending }: Judge): string {
  const counts = 'routes' in sending ? 'every route has' : 'LocalBatch has';
  return `needs a judge whose ${counts} a counter, such as AnthropicTokenCounter of @zukhruf/batch/anthropic: without one the cost of a batch is not known before it is paid, so the budget cannot be kept`;
}

// A send can fail over to any route, so its cost is counted only when every
// route counts.
export function counted(judge: Judge): judge is CountedJudge {
  return new RoutedJudge(judge).routes.every(
    ({ counter }) => counter !== undefined,
  );
}
