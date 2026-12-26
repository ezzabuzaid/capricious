import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { durableWrite } from '@zukhruf/fs';
import { z } from 'zod';

import { makeDurableFolder } from './durable-folder.ts';
import { usageParts } from './judged-reply.ts';
import { JudgmentsFileError } from './judgments-file-error.ts';
import type { Judgments } from './judgments.ts';

export class JudgmentsFile {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  // The grades were paid for, and once this resolves nothing else has to hold
  // them: the batch's reference is gone and the judging's journal can go. So
  // one rename puts the whole file at the path, or nothing, and a power loss
  // after it does not take the file back.
  async write(judgments: Judgments<number>): Promise<void> {
    await makeDurableFolder(dirname(this.#path));
    await durableWrite(
      this.#path,
      `${JSON.stringify(
        {
          id: judgments.id,
          judge: judgments.judge,
          qrels: Object.fromEntries(
            judgments.qrels
              .entries()
              .map(([query, grades]) => [
                query,
                Object.fromEntries(
                  grades
                    .entries()
                    .map(([document, { grade, request, rationale }]) => [
                      document,
                      { grade, request, rationale },
                    ]),
                ),
              ]),
          ),
          failed: judgments.failed.map(
            ({ query, document, request, reason }) => ({
              query,
              document,
              request,
              reason,
            }),
          ),
          usage: judgments.usage,
        },
        undefined,
        2,
      )}\n`,
      { clock: globalThis },
    );
  }

  async read(): Promise<Judgments<number>> {
    const text = await readFile(this.#path, 'utf8');
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      // The message of JSON.parse can quote lines of the file, and a refusal is
      // one line.
      throw new JudgmentsFileError(
        this.#path,
        'it is not JSON, as when it is cut short or holds merge conflict marks; its grades may be paid for: keep a copy of it, then repair it or take it back from git',
        { cause: error },
      );
    }
    const parsed = judgments.safeParse(value);
    if (!parsed.success) {
      const [first] = parsed.error.issues;
      throw new JudgmentsFileError(
        this.#path,
        first === undefined
          ? z.prettifyError(parsed.error)
          : `${first.path.join('.')}: ${first.message}`,
      );
    }
    const { qrels, ...rest } = parsed.data;
    return {
      ...rest,
      qrels: new Map(
        Object.entries(qrels).map(([query, grades]) => [
          query,
          new Map(Object.entries(grades)),
        ]),
      ),
    };
  }
}

const request = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const pair = { query: z.string(), document: z.string(), request };

// A file written before a judge declared its sampling and each grade kept its
// rationale (ADR 0003) has no judge.sampling, the first field that the parse
// reads of it, so the one line of its refusal names that and the fix: its
// grades answer requests that no judge sends now, and none has a rationale.
const before =
  'missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again';

const sampling = z.discriminatedUnion(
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
    error: ({ input }) => (input === undefined ? before : undefined),
  },
);

// Any judge's grade: the file does not name its judge's grades, and a grade
// that the evaluation's judge cannot give is a hole again (HoleFilling).
export const graded = z.object({
  grade: z.int().min(0),
  request,
  rationale: z.string().min(1),
});

export const judge = z.object({
  model: z.string(),
  sampling,
  settings: z.record(z.string(), z.json()),
  prompt: z.string(),
});

// Each absent when it is not known (ReplyUsage).
export const tokensAndCost = z.object({
  inputTokens: z.int().min(0).optional(),
  outputTokens: z.int().min(0).optional(),
  cost: z.number().min(0).optional(),
});

// A sum is absent when no call has its part, and only then, so a sum of 0 was
// never a sum of nothing known.
const usage = z
  .object({
    calls: z.int().min(0),
    ...tokensAndCost.shape,
    unknown: z.partialRecord(z.enum(usageParts), z.int().positive()).optional(),
  })
  .superRefine(({ calls, unknown, ...sums }, context) => {
    for (const part of usageParts) {
      const lacking = unknown?.[part];
      const known = sums[part] !== undefined;
      const fits =
        lacking === undefined
          ? known
          : lacking <= calls && known === lacking < calls;
      if (!fits)
        context.addIssue({
          code: 'custom',
          path: [part],
          message: `the sum and unknown.${part} do not fit calls: ${calls}; a sum is absent when every call lacks its part, and only then`,
        });
    }
  });

const judgments = z.object({
  id: z.string(),
  judge,
  qrels: z.record(z.string(), z.record(z.string(), graded)),
  failed: z.array(z.object({ ...pair, reason: z.string() })),
  usage,
});
