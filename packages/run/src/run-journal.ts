// What a run keeps of itself before it ends (ADR 0009): each query it
// answered and each process that answered them, so a run that fails, or
// whose process dies, asks only the rest of its queries when it runs again.
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { ModelCall } from '@zukhruf/evals';
import { isErrno } from '@zukhruf/fs';
import { CorruptJournalError, Journal } from '@zukhruf/journal';
import { z } from 'zod';

import type { Process, Progress } from './answering.ts';
import type { Outcome } from './runner.ts';
import { type Segment, built, modelCall } from './speed-record.ts';

// A query that a run answered, and what it cost.
export type Answered = {
  readonly outcome: Extract<Outcome, { readonly documents: unknown }>;
  readonly calls: readonly ModelCall[];
};

// What the earlier processes of a run left: each query they answered, by
// query id, and each of them that answered one, in the order they ran.
export type Earlier = {
  readonly answers: ReadonlyMap<string, Answered>;
  readonly segments: readonly Segment[];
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

// The journal of one system's run in a folder, keyed by a fingerprint of
// what the run is (its system, collection and code): <system>.<key>.jsonl,
// the key the first 12 hex digits of the fingerprint. As the Progress of the
// run's Answering it writes each process and each query it answered; a
// failed outcome is kept nowhere, so the next run asks it again. A journal
// is a Journal of @zukhruf/journal, so a torn last line is dropped.
export class RunJournal implements Progress {
  readonly #journal: Journal<Entry>;

  // RunJournals' open gives one.
  constructor(path: string) {
    this.#journal = new Journal(path, (line) => entry.parse(line));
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

  // Deletes the journal, once the run's files are written.
  ended(): Promise<void> {
    return this.#journal.remove();
  }
}

// The journals of one system's runs in a folder, each
// <system>.<key>.jsonl, the key the first 12 hex digits of the run's
// fingerprint.
export class RunJournals {
  readonly #folder: string;
  readonly #system: string;

  constructor({
    folder,
    system,
  }: {
    readonly folder: string;
    readonly system: string;
  }) {
    this.#folder = folder;
    this.#system = system;
  }

  // The journal of the run under fingerprint, "sha256:" and hex digits. A
  // journal of another key is of another system, collection or code: it is
  // deleted, so a changed run starts with no answer.
  async open(fingerprint: string): Promise<RunJournal> {
    const [, key] = /^sha256:([0-9a-f]{12})/.exec(fingerprint) ?? [];
    if (key === undefined)
      throw new TypeError(
        `The fingerprint of a run is "sha256:" and hex digits, not ${fingerprint}`,
      );
    const path = join(this.#folder, `${this.#system}.${key}.jsonl`);
    await this.#delete(path);
    return new RunJournal(path);
  }

  // Deletes each journal of the system, for a run that keeps none, as one
  // with no fingerprint to key it by: no later run resumes from an answer
  // older than the runs between.
  prune(): Promise<void> {
    return this.#delete(undefined);
  }

  // Deletes each journal of the system but the one at keep. Another system
  // whose key starts with this one and a dot shares the prefix, so the rest
  // of a name must be a key alone.
  async #delete(keep: string | undefined): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#folder);
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return;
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
