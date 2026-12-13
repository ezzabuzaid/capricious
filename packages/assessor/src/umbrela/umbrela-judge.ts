import { hash } from 'node:crypto';

import type { BatchResult } from '@zukhruf/batch';
import type { Pair, TestCollection } from '@zukhruf/evals/ranking';
import { Output, tokenUsage } from 'ai';
import { z } from 'zod';

const answer = z.object({ score: z.literal([0, 1, 2, 3]) });

export type Grade = z.infer<typeof answer>['score'];

export type Grades = {
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, Grade>>;
  readonly failed: readonly {
    readonly query: string;
    readonly document: string;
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
  ): { readonly id: string; readonly prompt: string }[] {
    return pairs.map(({ query, document }, index) => {
      const queryText = collection.queries.get(query);
      const found = collection.corpus.get(document);
      if (queryText === undefined || found === undefined)
        throw new TypeError(
          `The pair of query ${query} and document ${document} is not in the collection's queries and corpus`,
        );
      const passage = [found.title, found.text].filter(Boolean).join(' ');
      return { id: String(index), prompt: this.#render(queryText, passage) };
    });
  }

  async grades(
    pairs: readonly Pair[],
    results: AsyncIterable<BatchResult>,
  ): Promise<Grades> {
    const qrels = new Map<string, Map<string, Grade>>();
    const failed: { query: string; document: string; reason: string }[] = [];
    const tokens = tokenUsage();
    let cost = 0;
    for await (const result of results) {
      const pair = pairs[Number(result.id)];
      if (pair === undefined)
        throw new TypeError(`No pair has the request id ${result.id}`);
      if (result.status !== 'succeeded') {
        failed.push({
          ...pair,
          reason:
            result.status === 'failed' ? result.error.message : result.status,
        });
        continue;
      }
      tokens.record(result.usage);
      cost += result.cost.total_price;
      if (result.outputError !== undefined) {
        failed.push({ ...pair, reason: result.outputError.message });
        continue;
      }
      const { score } = answer.parse(result.output);
      qrels
        .getOrInsertComputed(pair.query, () => new Map())
        .set(pair.document, score);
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
