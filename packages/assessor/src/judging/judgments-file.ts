import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { atomicWrite } from '@zukhruf/fs';
import { z } from 'zod';

import { JudgmentsFileError } from './judgments-file-error.ts';
import type { Judgments } from './judgments.ts';

export class JudgmentsFile {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  // The grades were paid for and the batch's reference is gone once they are
  // read, so a write that stops halfway must leave no truncated file: one
  // rename puts the whole file at the path, or nothing.
  async write(judgments: Judgments<number>): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    await atomicWrite(
      this.#path,
      `${JSON.stringify(
        {
          id: judgments.id,
          snapshot: judgments.snapshot,
          judge: judgments.judge,
          qrels: Object.fromEntries(
            judgments.qrels
              .entries()
              .map(([query, grades]) => [
                query,
                Object.fromEntries(
                  grades
                    .entries()
                    .map(([document, { grade, request }]) => [
                      document,
                      { grade, request },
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
    const parsed = judgments.safeParse(
      JSON.parse(await readFile(this.#path, 'utf8')),
    );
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

const pair = { query: z.string(), document: z.string(), request };

// Any judge's grade: the file does not name its judge's grades, and a grade
// that the evaluation's judge cannot give is a hole again (HoleFilling). A
// file of the format before each grade kept its request holds a bare grade.
const graded = z.object(
  { grade: z.int().min(0), request },
  {
    error: ({ code, input }) =>
      code === 'invalid_type' && typeof input === 'number'
        ? `the bare grade ${input} of a file written before each grade kept the SHA-256 of its request; migrate the file, or move it out of its folder and judge its pairs again`
        : undefined,
  },
);

const judgments = z.object({
  id: z.string(),
  snapshot: z.string(),
  judge: z.object({
    model: z.string(),
    settings: z.record(z.string(), z.json()),
    prompt: z.string(),
  }),
  qrels: z.record(z.string(), z.record(z.string(), graded)),
  failed: z.array(z.object({ ...pair, reason: z.string() })),
  usage: z.object({
    calls: z.int().min(0),
    inputTokens: z.int().min(0),
    outputTokens: z.int().min(0),
    cost: z.number().min(0),
  }),
});
