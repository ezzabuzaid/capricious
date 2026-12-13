import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { atomicWrite } from '@zukhruf/fs';
import { z } from 'zod';

import type { Judgments } from './judgments.ts';

export class JudgmentsFile {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  // The grades were paid for and the batch's reference is gone once they are
  // read, so a write that stops halfway must leave no truncated file: one
  // rename puts the whole file at the path, or nothing.
  async write(judgments: Judgments): Promise<void> {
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
              .map(([query, grades]) => [query, Object.fromEntries(grades)]),
          ),
          failed: judgments.failed,
          usage: judgments.usage,
        },
        undefined,
        2,
      )}\n`,
      { clock: globalThis },
    );
  }

  async read(): Promise<Judgments> {
    const parsed = judgments.safeParse(
      JSON.parse(await readFile(this.#path, 'utf8')),
    );
    if (!parsed.success)
      throw new SyntaxError(
        `${this.#path} is not a judgments file:\n${z.prettifyError(parsed.error)}`,
      );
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

const pair = { query: z.string(), document: z.string() };

const judgments = z.object({
  id: z.string(),
  snapshot: z.string(),
  judge: z.object({
    model: z.string(),
    settings: z.record(z.string(), z.json()),
    prompt: z.string(),
  }),
  qrels: z.record(z.string(), z.record(z.string(), z.literal([0, 1, 2, 3]))),
  failed: z.array(z.object({ ...pair, reason: z.string() })),
  usage: z.object({
    calls: z.int().min(0),
    inputTokens: z.int().min(0),
    outputTokens: z.int().min(0),
    cost: z.number().min(0),
  }),
});
