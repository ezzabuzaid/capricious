// System modules for the tests of how a worker thread ends: each answers as
// the word system does, and its build does what can keep the thread alive or
// come after the run's end.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BroadcastChannel, parentPort, threadId } from 'node:worker_threads';

import type { QueryType } from '@zukhruf/retrieval';

import type {
  SystemFactory,
  SystemModule,
  WorkerSystem,
} from '../on-workers.ts';
import { type Words, wordBuild, wordTopics } from './word-system.ts';

// Listens on the port of its thread, as a library that a system loads may.
export async function listeningSystem(
  words: Words,
): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async () => {
      parentPort?.on('message', () => {});
      return await wordBuild(words)();
    },
  };
}
listeningSystem satisfies SystemFactory<Words>;

export function listeningSystemModule(data: Words): SystemModule {
  return {
    url: new URL(import.meta.url),
    factory: listeningSystem.name,
    data,
  };
}

export type HeldBuild = Words & {
  // The BroadcastChannel where each build says that it runs, then waits for a
  // message "finish".
  readonly channel: string;
  // The folder that gets a file from each scope that is disposed.
  readonly disposed: string;
};

// Gives its scope what to dispose only once the test lets the build finish.
export async function heldBuildSystem({
  channel,
  disposed,
  ...words
}: HeldBuild): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async (scope) => {
      const finish: PromiseWithResolvers<void> = Promise.withResolvers();
      const held = new BroadcastChannel(channel);
      try {
        held.addEventListener('message', ({ data }) => {
          if (data === 'finish') finish.resolve();
        });
        held.postMessage('building');
        await finish.promise;
      } finally {
        held.close();
      }
      scope.defer(() => writeFile(join(disposed, `${threadId}`), ''));
      return await wordBuild(words)();
    },
  };
}
heldBuildSystem satisfies SystemFactory<HeldBuild>;

export function heldBuildSystemModule(data: HeldBuild): SystemModule {
  return {
    url: new URL(import.meta.url),
    factory: heldBuildSystem.name,
    data,
  };
}
