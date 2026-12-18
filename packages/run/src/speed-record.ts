// The speed record of a run (ADR 0003), beside its TREC run file, and the
// parts of it that the run's journal keeps (ADR 0009).
import type { ModelCall } from '@zukhruf/evals';
import { z } from 'zod';

// A model call as @zukhruf/evals' ModelCall keeps it. JSON drops a key whose
// value is undefined, so a missing responseModel, usage or cost reads back as
// undefined: an unknown response model, usage or price.
const modelCallFields = {
  requestModel: z.string(),
  responseModel: z.string().optional(),
  usage: z
    .strictObject({
      input: z.number(),
      output: z.number(),
      cachedInput: z.number(),
      cost: z.number().optional(),
    })
    .optional(),
};
export const modelCall = z
  .discriminatedUnion('replayed', [
    z.strictObject({
      replayed: z.literal(false),
      latencyMs: z.number(),
      ...modelCallFields,
    }),
    z.strictObject({ replayed: z.literal(true), ...modelCallFields }),
  ])
  .transform(({ responseModel, usage, ...call }): ModelCall => ({
    ...call,
    responseModel,
    usage: usage === undefined ? undefined : { ...usage, cost: usage.cost },
  }));

// The build of a system: the ms of its factory and the model calls it made.
export type Built = {
  readonly replayed: false;
  readonly latencyMs: number;
  readonly calls: readonly ModelCall[];
};

// A record written before #8119 holds no calls; see unkinded.
export const built = z.strictObject({
  replayed: z.literal(false),
  latencyMs: z.number(),
  calls: z.array(modelCall).readonly().default([]),
});

// What one process of a run did: the build of its system, its workers, the
// concurrency of each, and the wall time of the queries it answered.
const processFields = {
  build: z.discriminatedUnion('replayed', [
    built,
    z.strictObject({ replayed: z.literal(true) }),
  ]),
  workers: z.int().positive(),
  concurrency: z.int().positive(),
  wallMs: z.number().positive(),
};

// One process of a resumed run: the build of its system, its workers, the
// concurrency of each, the wall time and the number of the queries it
// answered.
export type Segment = {
  readonly build: Built;
  readonly workers: number;
  readonly concurrency: number;
  readonly wallMs: number;
  readonly queries: number;
};

const segment = z.strictObject({
  ...processFields,
  build: built,
  queries: z.int().positive(),
});

// Each query's time of retrieve, how many times it was asked again (ADR
// 0008) and its model calls, by query id, in the order of the topics'
// queries: of the process that answered it.
const queries = {
  latencyMs: z.record(z.string(), z.number()),
  retries: z.record(z.string(), z.int().nonnegative()),
  calls: z.record(z.string(), z.array(modelCall).readonly()),
};

// A record written before #8429 has no kind and no retries, and one written
// before #8119 no calls. A past operand reads its record from a git blob at
// its revision, which no rerun rewrites, so such a record reads as a whole
// run of no retry, and of no call when it holds none: each record committed
// then is of one process, no run asked a query again before c42b290 and none
// recorded it after, and before #8119 the system called no model.
const unkinded = z
  .strictObject({
    ...processFields,
    latencyMs: queries.latencyMs,
    calls: queries.calls.optional(),
  })
  .transform(({ calls, ...record }) => {
    const each = <T>(value: T): Record<string, T> =>
      Object.fromEntries(
        Object.keys(record.latencyMs).map((query) => [query, value]),
      );
    return {
      kind: 'whole' as const,
      ...record,
      retries: each(0),
      calls: calls ?? each<readonly ModelCall[]>([]),
    };
  });

const runSpeed = z.union([
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('whole'), ...processFields, ...queries }),
    z.strictObject({
      kind: z.literal('resumed'),
      segments: z.tuple([segment, segment], segment).readonly(),
      ...queries,
    }),
  ]),
  unkinded,
]);

// What each process of a run measured and each query's time of retrieve,
// retries and model calls, all in ms as @zukhruf/evals' Call keeps them.
// Nothing derived is stored: a report derives the percentiles, the queries
// per second, the tokens and the cost. A whole run is of one process, whose
// build a cache may have replayed; a resumed run of each process that
// answered a share of its queries, two or more, in the order they ran (ADR
// 0009).
export type RunSpeed = {
  // Each query's time of retrieve, retries and model calls, by query id.
  readonly latencyMs: Readonly<Record<string, number>>;
  readonly retries: Readonly<Record<string, number>>;
  readonly calls: Readonly<Record<string, readonly ModelCall[]>>;
} & (
  | {
      readonly kind: 'whole';
      readonly build: Built | { readonly replayed: true };
      readonly workers: number;
      readonly concurrency: number;
      readonly wallMs: number;
    }
  | {
      readonly kind: 'resumed';
      readonly segments: readonly [Segment, Segment, ...Segment[]];
    }
);

// The speed record's JSON file (ADR 0003), as TrecRun of @zukhruf/evals is
// the run file's lines.
export class SpeedRecord {
  // Text that is no JSON, or JSON of another shape, is a SyntaxError.
  parse(text: string): RunSpeed {
    const parsed = runSpeed.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new SyntaxError(parsed.error.message, { cause: parsed.error });
    return parsed.data;
  }

  // Two-space indented JSON that ends with a newline.
  stringify(speed: RunSpeed): string {
    return `${JSON.stringify(speed, null, 2)}\n`;
  }
}
