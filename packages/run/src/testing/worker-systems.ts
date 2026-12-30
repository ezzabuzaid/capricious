// System modules for the tests of how a run and its worker threads end: each
// answers as the word system does, and its build does what can keep a thread
// alive or come after the run's end.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BroadcastChannel, parentPort, threadId } from 'node:worker_threads';

import { untilAborted } from '@zukhruf/async';
import { isErrno } from '@zukhruf/fs';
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

// Builds what a declared system may, since no typecheck reads it: a retriever
// with no list `unavailable`.
export async function unlistedSystem(
  words: Words,
): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async () => {
      const retriever = await wordBuild(words)();
      Reflect.deleteProperty(retriever, 'unavailable');
      return retriever;
    },
  };
}
unlistedSystem satisfies SystemFactory<Words>;

export function unlistedSystemModule(data: Words): SystemModule {
  return { url: new URL(import.meta.url), factory: unlistedSystem.name, data };
}

// The scope's dispose waits for the exit of a child process that does not keep
// the thread alive, then writes a file in the folder.
export async function unrefDisposeSystem({
  folder,
  ...words
}: Words & { readonly folder: string }): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async (scope) => {
      scope.defer(async () => {
        const child = spawn(process.execPath, ['--eval', ''], {
          stdio: 'ignore',
        });
        child.unref();
        await once(child, 'exit');
        await writeFile(join(folder, `disposed-${threadId}`), 'after a wait');
      });
      return await wordBuild(words)();
    },
  };
}
unrefDisposeSystem satisfies SystemFactory<Words & { readonly folder: string }>;

export function unrefDisposeSystemModule(
  data: Words & { readonly folder: string },
): SystemModule {
  return {
    url: new URL(import.meta.url),
    factory: unrefDisposeSystem.name,
    data,
  };
}

// How a build ends. "on finish" waits for the test, whatever its signal does.
export type Ending =
  | 'at once'
  | 'on finish'
  | 'on finish, with an error'
  | 'on the abort'
  | 'never';

export type HeldBuild = Words & {
  // The folder that gets a file from each scope that is disposed of, and one
  // from each signal that aborts after its system is built. Its path
  // names the BroadcastChannel where a build says that it is "building", that
  // it is "built" and that its scope is "disposed", and hears "finish".
  readonly folder: string;
  // How the first build to start ends, and how each other one does.
  readonly first: Ending;
  readonly others: Ending;
};

export async function heldBuildSystem({
  folder,
  first,
  others,
  ...words
}: HeldBuild): Promise<WorkerSystem<QueryType>> {
  return {
    topics: wordTopics(words),
    build: async (scope, signal) => {
      scope.defer(async () => {
        await writeFile(
          join(folder, `disposed-${threadId}`),
          signal.aborted ? 'after an abort' : 'after no abort',
        );
        say(folder, 'disposed');
      });
      const ending =
        first === others || (await startsFirst(folder)) ? first : others;
      await hold(ending, folder, signal);
      signal.addEventListener('abort', () =>
        writeFileSync(join(folder, `aborted-${threadId}`), ''),
      );
      const retriever = await wordBuild(words)();
      // In a later turn, so a worker has sent its build to the main thread.
      setImmediate(() => say(folder, 'built'));
      return retriever;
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

async function hold(
  ending: Ending,
  folder: string,
  signal: AbortSignal,
): Promise<void> {
  const never = new Promise<never>(() => {});
  switch (ending) {
    case 'at once':
      say(folder, 'building');
      return;
    case 'on finish':
      await finish(folder);
      return;
    case 'on finish, with an error':
      await finish(folder);
      throw new Error('the index is corrupt');
    case 'on the abort':
      say(folder, 'building');
      await untilAborted(never, signal);
      return;
    case 'never':
      say(folder, 'building');
      await never;
  }
}

// Listens before it says "building", so the test's "finish" is not missed.
async function finish(folder: string): Promise<void> {
  const finished: PromiseWithResolvers<void> = Promise.withResolvers();
  const channel = new BroadcastChannel(folder);
  try {
    channel.addEventListener('message', ({ data }) => {
      if (data === 'finish') finished.resolve();
    });
    channel.postMessage('building');
    await finished.promise;
  } finally {
    channel.close();
  }
}

function say(folder: string, word: string): void {
  const channel = new BroadcastChannel(folder);
  channel.postMessage(word);
  channel.close();
}

async function startsFirst(folder: string): Promise<boolean> {
  try {
    await mkdir(join(folder, 'first'));
    return true;
  } catch (error) {
    if (isErrno(error, 'EEXIST')) return false;
    throw error;
  }
}
