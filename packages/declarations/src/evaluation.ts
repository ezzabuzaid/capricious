import type { Measure } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import type { PairSlice } from '@capricious/collections';

import type {
  Evaluation,
  JudgedEvaluation,
  System,
  UnjudgedEvaluation,
} from './declarations.ts';
import { type DeclaredFile, loadedFiles, repeated } from './declared-files.ts';
import type { Kind, Resolved, Source } from './kind.ts';
import {
  collection,
  counted,
  findOwner,
  judge,
  members,
  uncountedBudget,
} from './owned-pieces.ts';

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

async function resolve({
  srcDir,
  name,
  file,
  declared,
  parsed,
}: Source<Evaluation<QueryType>>): Promise<Resolved<LoadedEvaluation>> {
  const owners = {
    collection: await findOwner(srcDir, declared, 'collection'),
    judge: await findOwner(srcDir, declared, 'judge'),
  };
  const problems = Object.values(owners).flatMap((owner) =>
    owner.kind === 'not-owned' ? [owner.problem] : [],
  );
  if (
    !parsed.success ||
    problems.length > 0 ||
    owners.collection.kind !== 'owned'
  )
    return { kind: 'refused', problems };
  const { data } = parsed;
  const exporters = await systemExporters(srcDir);
  const systemFiles: Record<string, string> = {};
  for (const [key, system] of Object.entries(data.systems))
    systemFiles[key] = exporters.get(system) ?? file;
  const loaded = {
    name,
    file,
    collection: owners.collection.file,
    systemFiles,
  };
  if (data.judge === undefined)
    return { kind: 'loaded', loaded: { ...loaded, evaluation: data } };
  // The parse and the owner read the one declared judge: a parsed judge is
  // owned, else its problem refused the file above.
  if (owners.judge.kind !== 'owned')
    throw new TypeError(`${file}: its judge parsed with no owner`);
  return {
    kind: 'loaded',
    loaded: { ...loaded, evaluation: data, judge: owners.judge.file },
  };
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

export const evaluationKind: Kind<Evaluation<QueryType>, LoadedEvaluation> = {
  schema: evaluation,
  resolve,
};
