// What a run stage keeps of a run that has not ended (ADR 0009): each query
// it answered and each process that answered them, so a run that fails, or
// whose process dies, asks only the rest of its queries when it runs again.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ModelCall } from '@zukhruf/evals';
import type { StageIdentity } from '@zukhruf/incremental';
import { CorruptJournalError, Journal } from '@zukhruf/journal';
import { z } from 'zod';

import type { Outcome } from '@capricious/run';

import type { JournalPaths } from './paths.ts';
import { type Segment, built, modelCall } from './speed-record.ts';

// A query that a run answered, and what it cost.
export type Answered = {
  readonly outcome: Extract<Outcome, { readonly documents: unknown }>;
  readonly calls: readonly ModelCall[];
};

// What a process of a run is before its first query: the build of its system,
// its workers and the concurrency of each.
export type Process = Omit<Segment, 'wallMs' | 'queries'>;

// What the earlier processes of a run left: each query they answered, by
// query id, and each of them that answered one, in the order they ran.
export type Earlier = {
  readonly answers: ReadonlyMap<string, Answered>;
  readonly segments: readonly Segment[];
};

// The progress of a run: a journal when the stage has a fingerprint to key it
// by, and none when its code is untracked, which runs whole each time.
export interface RunProgress {
  earlier(): Promise<Earlier>;
  began(process: Process): Promise<void>;
  // wallMs runs from the process's first query to the end of this one. A
  // failed outcome is kept nowhere, so the next run asks it again.
  answered(
    outcome: Outcome,
    calls: readonly ModelCall[],
    wallMs: number,
  ): Promise<void>;
  // Called once the run file and the speed record are written.
  ended(): Promise<void>;
}

export const RunProgress = {
  // The progress of system's run in journals, keyed by the stage's identity.
  // A journal of another key is of another system, collection or code: it is
  // deleted, so a changed run starts with no answer. An untracked stage keeps
  // none and deletes each, so no later run of the same code resumes from an
  // answer older than the runs between.
  async of(
    identity: StageIdentity,
    journals: JournalPaths,
    system: string,
  ): Promise<RunProgress> {
    const files = new SystemJournals(journals.folder, system);
    if (identity.kind === 'untracked') {
      await files.prune();
      return new NoJournal();
    }
    const [, key] = /^sha256:([0-9a-f]{12})/.exec(identity.fingerprint) ?? [];
    if (key === undefined)
      throw new TypeError(
        `The fingerprint of a stage is "sha256:" and hex digits, not ${identity.fingerprint}`,
      );
    const path = files.path(key);
    await files.prune(path);
    await ignored(journals.ignore);
    return new JournalProgress(new Journal(path, entry.parse));
  },
};

// A process starts its share of a run with a segment line, before its first
// answer; each answer line is of the segment line before it.
const began = z.strictObject({
  kind: z.literal('segment'),
  build: built,
  workers: z.int().positive(),
  concurrency: z.int().positive(),
});
const answer = z.strictObject({
  kind: z.literal('answer'),
  query: z.string(),
  latencyMs: z.number(),
  retries: z.int().nonnegative(),
  documents: z
    .array(z.strictObject({ id: z.string(), score: z.number() }))
    .readonly(),
  calls: z.array(modelCall).readonly(),
  wallMs: z.number(),
});
const entry = z.discriminatedUnion('kind', [began, answer]);
type Entry = z.infer<typeof entry>;

class JournalProgress implements RunProgress {
  readonly #journal: Journal<Entry>;

  constructor(journal: Journal<Entry>) {
    this.#journal = journal;
  }

  async earlier(): Promise<Earlier> {
    const answers = new Map<string, Answered>();
    const segments: Segment[] = [];
    let current:
      | { readonly started: Process; queries: number; wallMs: number }
      | undefined;
    // A process that died before its first answer answered nothing.
    const close = () => {
      if (current === undefined || current.queries === 0) return;
      const { started, queries, wallMs } = current;
      segments.push({ ...started, wallMs, queries });
    };
    for (const [at, line] of (await this.#journal.read()).entries()) {
      if (line.kind === 'segment') {
        close();
        const { kind: _, ...started } = line;
        current = { started, queries: 0, wallMs: 0 };
        continue;
      }
      if (current === undefined)
        throw new CorruptJournalError(this.#journal.path, at + 1, {
          cause: new Error(
            `the answer of query ${line.query} comes before the segment of its process`,
          ),
        });
      const { kind: _, calls, wallMs, ...outcome } = line;
      answers.set(outcome.query, { outcome, calls });
      current.queries += 1;
      current.wallMs = Math.max(current.wallMs, wallMs);
    }
    close();
    return { answers, segments };
  }

  began(process: Process): Promise<void> {
    return this.#journal.append({ kind: 'segment', ...process });
  }

  async answered(
    outcome: Outcome,
    calls: readonly ModelCall[],
    wallMs: number,
  ): Promise<void> {
    if ('failure' in outcome) return;
    const { query, latencyMs, retries, documents } = outcome;
    await this.#journal.append({
      kind: 'answer',
      query,
      latencyMs,
      retries,
      documents,
      calls,
      wallMs,
    });
  }

  ended(): Promise<void> {
    return this.#journal.remove();
  }
}

class NoJournal implements RunProgress {
  earlier(): Promise<Earlier> {
    return Promise.resolve({ answers: new Map(), segments: [] });
  }

  began(): Promise<void> {
    return Promise.resolve();
  }

  answered(): Promise<void> {
    return Promise.resolve();
  }

  ended(): Promise<void> {
    return Promise.resolve();
  }
}

// The journals of one system in the folder of its split, each
// <system>.<12 hex>.jsonl.
class SystemJournals {
  readonly #folder: string;
  readonly #system: string;

  constructor(folder: string, system: string) {
    this.#folder = folder;
    this.#system = system;
  }

  path(key: string): string {
    return join(this.#folder, `${this.#system}.${key}.jsonl`);
  }

  // Deletes each journal of the system but the one at keep. Another system
  // whose key starts with this one and a dot shares the prefix, so the rest
  // of a name must be a key alone.
  async prune(keep?: string): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#folder);
    } catch (error) {
      if (code(error) === 'ENOENT') return;
      throw error;
    }
    await Promise.all(
      names
        .filter(
          (name) =>
            name.startsWith(`${this.#system}.`) &&
            /^[0-9a-f]{12}\.jsonl$/.test(name.slice(this.#system.length + 1)),
        )
        .map((name) => join(this.#folder, name))
        .filter((path) => path !== keep)
        .map((path) => rm(path, { force: true })),
    );
  }
}

// The root of the journals ignores itself in git, as pytest's cache folder
// does, so no root needs a line of its own for it.
async function ignored(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, '*\n', { flag: 'wx' });
  } catch (error) {
    if (code(error) !== 'EEXIST') throw error;
  }
}

function code(error: unknown): unknown {
  return Error.isError(error) && 'code' in error ? error.code : undefined;
}
