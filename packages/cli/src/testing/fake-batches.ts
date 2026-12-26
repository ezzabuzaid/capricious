import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { BatchApi } from '@zukhruf/batch';
import { z } from 'zod';

type Gives<
  Method extends 'doStartBatch' | 'doGetBatchStatus' | 'doGetBatchResults',
> = Awaited<ReturnType<BatchApi[Method]>>;
type Item =
  Gives<'doGetBatchResults'> extends ReadableStream<infer Result>
    ? Result
    : never;

const answer = z.union([
  z.number(),
  z.strictObject({
    score: z.number(),
    usage: z.literal([
      'refused',
      'uncounted',
      'negativeInput',
      'negativeOutput',
      'fraction',
      'notANumber',
    ]),
  }),
  z.literal(['failed', 'expired']),
]);
const requests = z.array(z.strictObject({ id: z.string(), answer }));

// What the provider gives for a request: a reply of that score, one whose
// tokens or cost are not known, an error, or nothing before the batch expires.
export type Answer = z.infer<typeof answer>;

const usages = {
  counted: tokens(10, 1),
  // More cached tokens than input tokens, which genai-prices refuses.
  refused: tokens(10, 1, 50),
  uncounted: tokens(undefined, 1),
  // Numbers that count nothing; genai-prices gives the fraction a price.
  negativeInput: tokens(-5, 1),
  negativeOutput: tokens(10, -1),
  fraction: tokens(10.5, 1),
  notANumber: tokens(Number.NaN, 1),
};

function tokens(input: number | undefined, output: number, cacheRead = 0) {
  return {
    inputTokens: { total: input, noCache: input, cacheRead, cacheWrite: 0 },
    outputTokens: { total: output, text: output, reasoning: 0 },
  };
}

export type FakeBatchesOptions = {
  // Where the batches are, a file for each.
  readonly folder: string;
  // The answers of the first batch that starts, of the second, and so on, in
  // the order of its requests and taken in turns. No batch starts after them.
  readonly batches: readonly (readonly Answer[])[];
  // Ends the process with SIGKILL when it is asked for the result after this
  // many replies, of all its batches.
  readonly killedAfter?: number;
};

// A batch API whose batches are files, so they outlive the bin as those of a
// provider do. A test writes this module into its root, where the declared
// judge imports it.
export class FakeBatches implements BatchApi {
  readonly specificationVersion = 'v4';
  readonly provider = 'anthropic.batch';
  readonly supportedUrls = {};
  readonly #options: FakeBatchesOptions;
  #replies = 0;

  constructor(options: FakeBatchesOptions) {
    this.#options = options;
  }

  async doStartBatch(
    options: Parameters<BatchApi['doStartBatch']>[0],
  ): Promise<Gives<'doStartBatch'>> {
    const { folder, batches } = this.#options;
    await mkdir(folder, { recursive: true });
    const started = (await readdir(folder)).length;
    const answers = batches[started];
    if (answers === undefined)
      throw new Error(`the test has no batch ${started + 1}`);
    const batchId = `batch-${started + 1}`;
    await writeFile(
      join(folder, `${batchId}.json`),
      JSON.stringify(
        options.requests.map(({ id }, at) => ({
          id,
          answer: answers[at % answers.length],
        })),
      ),
    );
    return { batchId, status: 'pending', warnings: [] };
  }

  async doGetBatchStatus(): Promise<Gives<'doGetBatchStatus'>> {
    return { status: 'completed' };
  }

  async doGetBatchResults({
    batchId,
  }: Parameters<BatchApi['doGetBatchResults']>[0]): Promise<
    Gives<'doGetBatchResults'>
  > {
    return ReadableStream.from(this.#results(batchId));
  }

  async *#results(batchId: string): AsyncGenerator<Item, void, undefined> {
    const batch = requests.parse(
      JSON.parse(
        await readFile(join(this.#options.folder, `${batchId}.json`), 'utf8'),
      ),
    );
    for (const { id, answer } of batch) {
      if (this.#replies === this.#options.killedAfter) yield kill;
      if (answer !== 'expired') this.#replies += 1;
      yield result(id, answer);
    }
    if (this.#replies === this.#options.killedAfter) yield kill;
  }
}

// Ends the process when it is read. The AI SDK takes a result from its
// provider before the reader asks for it, and reads it only then.
const kill: Item = {
  get type() {
    process.kill(process.pid, 'SIGKILL');
    return 'text' as const;
  },
  id: 'kill',
  status: 'expired',
};

function result(id: string, answer: Answer): Item {
  if (answer === 'expired') return { type: 'text', id, status: 'expired' };
  if (answer === 'failed')
    return {
      type: 'text',
      id,
      status: 'failed',
      error: { message: 'overloaded' },
    };
  const { score, usage } =
    typeof answer === 'number'
      ? { score: answer, usage: 'counted' as const }
      : answer;
  return {
    type: 'text',
    id,
    status: 'succeeded',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            rationale: 'The passage answers the query.',
            score,
          }),
        },
      ],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: usages[usage],
      warnings: [],
    },
  };
}
