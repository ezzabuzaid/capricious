import { hash } from 'node:crypto';

import type { BatchResult } from '@zukhruf/batch';
import type { Pair, TestCollection } from '@zukhruf/evals/ranking';
import { Output, tokenUsage } from 'ai';
import { z } from 'zod';

const answer = z.object({ score: z.literal([0, 1, 2, 3]) });

export type Grade = z.infer<typeof answer>['score'];

// The model that a judge's prompts are sent to, and the settings it is sent
// them with, as a judgments file records them.
export type JudgeModel = {
  readonly model: string;
  readonly settings: Readonly<Record<string, unknown>>;
};

// The prompt of one pair as the judge sends it. request is the SHA-256 of the
// whole batch request, "sha256:<hex>": the model, its settings and the prompt,
// UMBRELA's template, which the judge's prompt id names, with the query's text
// and the passage's text in it. A grade keeps it, so it holds for a collection
// only while the collection and the judge send the same request for its pair.
export type Prompt = {
  readonly id: string;
  readonly query: string;
  readonly document: string;
  readonly prompt: string;
  readonly request: string;
};

// A grade and the request of the prompt it answers.
export type Graded = { readonly grade: Grade; readonly request: string };

export type Grades = {
  // query → document → graded
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, Graded>>;
  readonly failed: readonly {
    readonly query: string;
    readonly document: string;
    readonly request: string;
    readonly reason: string;
  }[];
  // The calls that answered; cost in US dollars, the sum of the cost that
  // @zukhruf/batch gives each answered result.
  readonly usage: {
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cost: number;
  };
};

// One string per line, so the trailing spaces of upstream's prompt survive
// an editor that trims them.
const template = [
  'Given a query and a passage, you must provide a score on an integer scale of 0 to 3 with the following meanings:',
  '0 = represent that the passage has nothing to do with the query, ',
  '1 = represents that the passage seems related to the query but does not answer it, ',
  '2 = represents that the passage has some answer for the query, but the answer may be a bit unclear, or hidden amongst extraneous information and ',
  '3 = represents that the passage is dedicated to the query and contains the exact answer.',
  '',
  'Important Instruction: Assign category 1 if the passage is somewhat related to the topic but not completely, category 2 if passage presents something very important related to the entire topic but also has some extra information and category 3 if the passage only and entirely refers to the topic. If none of the above satisfies give it category 0.',
  '',
  'Query: {query}',
  'Passage: {passage}',
  '',
  'Split this problem into steps:',
  'Consider the underlying intent of the search.',
  'Measure how well the content matches a likely intent of the query (M).',
  'Measure how trustworthy the passage is (T).',
  'Consider the aspects above and the relative importance of each, and decide on a final score (O). Final score must be an integer value only.',
].join('\n');

export class UmbrelaJudge {
  readonly prompt = `umbrela qrel_zeroshot_bing sha256:${hash('sha256', template, 'hex')}`;
  readonly output = Output.object({ schema: answer });

  // Title and text join with a space, as the indexer joins them. The id is
  // the pair's index: Anthropic request ids take only letters, digits, "_"
  // and "-".
  prompts(
    collection: TestCollection,
    pairs: readonly Pair[],
    { model, settings }: JudgeModel,
  ): Prompt[] {
    return pairs.map(({ query, document }, index) => {
      const queryText = collection.queries.get(query);
      const found = collection.corpus.get(document);
      if (queryText === undefined || found === undefined)
        throw new TypeError(
          `The pair of query ${query} and document ${document} is not in the collection's queries and corpus`,
        );
      const passage = [found.title, found.text].filter(Boolean).join(' ');
      const prompt = this.#render(queryText, passage);
      return {
        id: String(index),
        query,
        document,
        prompt,
        request: `sha256:${hash('sha256', canonical({ model, settings, prompt }), 'hex')}`,
      };
    });
  }

  // The prompts that the batch was sent, so each grade keeps the request of
  // the prompt that was paid for.
  async grades(
    prompts: readonly Prompt[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades> {
    const sent = new Map(prompts.map((prompt) => [prompt.id, prompt]));
    const qrels = new Map<string, Map<string, Graded>>();
    const failed: Grades['failed'][number][] = [];
    const tokens = tokenUsage();
    let cost = 0;
    for await (const result of results) {
      const prompt = sent.get(result.id);
      if (prompt === undefined)
        throw new TypeError(`No pair has the request id ${result.id}`);
      const { query, document, request } = prompt;
      if (result.status !== 'succeeded') {
        failed.push({
          query,
          document,
          request,
          reason:
            result.status === 'failed' ? result.error.message : result.status,
        });
        continue;
      }
      tokens.record(result.usage);
      cost += result.cost.total_price;
      if (result.outputError !== undefined) {
        failed.push({
          query,
          document,
          request,
          reason: result.outputError.message,
        });
        continue;
      }
      const { score } = answer.parse(result.output);
      qrels
        .getOrInsertComputed(query, () => new Map())
        .set(document, { grade: score, request });
    }
    const { inputTokens, outputTokens } = tokens.totals;
    return {
      qrels,
      failed,
      usage: { calls: tokens.records.length, inputTokens, outputTokens, cost },
    };
  }

  // One pass, so a placeholder inside an inserted text stays as it is; a
  // function replacement, so a "$" in the text is not a replacement pattern.
  #render(query: string, passage: string): string {
    const slots = { query, passage };
    return template.replace(
      /\{(query|passage)\}/g,
      (_, slot: keyof typeof slots) => slots[slot],
    );
  }
}

// JSON as a judgments file writes it, with the keys of each object sorted, so
// a request hashes the same whatever order a declaration or a file gives the
// settings in.
function canonical(request: {
  readonly model: string;
  readonly settings: JudgeModel['settings'];
  readonly prompt: string;
}): string {
  return JSON.stringify(request, (_, value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
}
