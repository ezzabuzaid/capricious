// A system module for the tests of InThread and OnWorkers: its documents and
// its queries are words, and a document ranks first when its word holds the
// query. Its build and each query's retrieve make one model call each, on
// the AI SDK's mock embedding model, so no call leaves the process. The query
// "hang" answers only an abort, with the abort's reason.
import { MemoryCorpus, Topics } from '@zukhruf/evals/ranking';
import {
  type Passage,
  type QueryType,
  type RankedPassage,
  type Retriever,
} from '@zukhruf/retrieval';
import { embed } from 'ai';
import { MockEmbeddingModelV4 } from 'ai/test';

import type {
  SystemFactory,
  SystemModule,
  WorkerSystem,
} from '../on-workers.ts';

export type Words = {
  readonly documents: readonly string[];
  readonly queries: readonly string[];
};

const model = new MockEmbeddingModelV4({
  provider: 'mock',
  modelId: 'mock-words',
  maxEmbeddingsPerCall: 10,
  doEmbed: async ({ values }) => ({
    embeddings: values.map(() => [1, 0]),
    usage: { tokens: 1 },
    warnings: [],
  }),
});

// Each query by its own word as its id.
export function wordTopics({ documents, queries }: Words): Topics<QueryType> {
  return new Topics({
    corpus: new MemoryCorpus(
      new Map(documents.map((word) => [word, { title: '', text: word }])),
    ),
    queries: new Map(queries.map((query) => [query, query])),
    ignoreIdenticalIds: false,
  });
}

export function wordBuild(
  words: Words,
): () => Promise<Retriever<QueryType, Passage, RankedPassage<Passage>>> {
  return async () => {
    await embed({ model, value: 'build' });
    return {
      retrieve: async (asked, { signal } = {}) => {
        const query = typeof asked === 'string' ? asked : asked.query;
        if (query === 'hang')
          await new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            }),
          );
        await embed({ model, value: query });
        return {
          passages: words.documents
            .toSorted(
              (a, b) =>
                Number(b.includes(query)) - Number(a.includes(query)) ||
                a.localeCompare(b),
            )
            .map((word) => ({
              passage: { id: word, source: word, text: word, metadata: {} },
            })),
          failures: new Map(),
        };
      },
    };
  };
}

export async function wordSystem(
  words: Words,
): Promise<WorkerSystem<QueryType>> {
  return { topics: wordTopics(words), build: wordBuild(words) };
}
wordSystem satisfies SystemFactory<Words>;

export function wordSystemModule(words: Words): SystemModule {
  return {
    url: new URL(import.meta.url),
    factory: wordSystem.name,
    data: words,
  };
}
