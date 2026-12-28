import type { BatchApi, Sending, TokenCounter } from '@zukhruf/batch';
import type { QueryType } from '@zukhruf/retrieval';
import { z } from 'zod';

import {
  type Judge,
  RoutedJudge,
  type RubricJudge,
} from '@capricious/assessor';

import type { CountedJudge, Evaluation } from './declarations.ts';
import { type DeclaredFile, findOwners, repeated } from './declared-files.ts';

// Not by class: a declared file and this package can resolve two copies of a
// package, whose classes differ.
export function members<T>(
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
