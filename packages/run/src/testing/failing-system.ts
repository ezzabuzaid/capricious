// A system module for the tests of what crosses from a worker thread: its
// retrieve of the query "fail" ends as its data names, and any other query
// answers as the word system does.
import type { QueryType } from '@zukhruf/retrieval';
import { APICallError } from 'ai';

import type {
  SystemFactory,
  SystemModule,
  WorkerSystem,
} from '../on-workers.ts';
import { type Words, wordBuild, wordTopics } from './word-system.ts';

export type Failing = Words & {
  readonly end:
    | 'aggregate error'
    | 'exit'
    | 'function field'
    | 'named error'
    | 'object message'
    | 'refused call'
    | 'suppressed error';
};

class QuotaError extends Error {
  override readonly name = 'QuotaError';
  readonly code = 'E_QUOTA';
  readonly limit = 3;
}

function fail(end: Failing['end']): never {
  switch (end) {
    case 'aggregate error':
      throw new AggregateError(
        [
          new Error('the first host refused'),
          new Error('the second host refused'),
        ],
        'no host answered',
      );
    case 'exit':
      return process.exit(3);
    case 'function field':
      throw Object.assign(new Error('the index is closed'), {
        code: 'E_CLOSED',
        reopen: () => {},
      });
    case 'named error':
      throw new QuotaError('the quota is spent');
    case 'object message':
      throw Object.assign(new Error('refused'), {
        message: { detail: 'refused by the server' },
        code: 'E_REFUSED',
      });
    case 'refused call':
      throw new APICallError({
        message: 'Incorrect API key provided',
        url: 'https://example.com',
        requestBodyValues: { input: 'the request body' },
        statusCode: 401,
      });
    case 'suppressed error':
      throw new SuppressedError(
        new Error('the index did not close'),
        new Error('the query failed'),
        'two failures',
      );
  }
}

export async function failingSystem({
  end,
  ...words
}: Failing): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async () => {
      const inner = await wordBuild(words)();
      return {
        unavailable: inner.unavailable,
        retrieve: async (query, options) =>
          query === 'fail' ? fail(end) : await inner.retrieve(query, options),
      };
    },
  };
}
failingSystem satisfies SystemFactory<Failing>;

export function failingSystemModule(data: Failing): SystemModule {
  return { url: new URL(import.meta.url), factory: failingSystem.name, data };
}
