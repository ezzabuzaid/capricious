import assert from 'node:assert/strict';
import { appendFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { type Outcome, type Process, RunJournals } from './index.ts';

const fingerprint = `sha256:${'a'.repeat(64)}`;

const process: Process = {
  build: { replayed: false, latencyMs: 40, calls: [] },
  workers: 2,
  concurrency: 4,
};

const answered: Outcome = {
  query: 'q1',
  latencyMs: 5,
  retries: 1,
  documents: [{ id: 'd1', score: 1 }],
};

const call = {
  replayed: false,
  latencyMs: 3,
  requestModel: 'text-embedding-3-small',
  responseModel: undefined,
  usage: { input: 7, output: 0, cachedInput: 0, cost: undefined },
} as const;

void test('a run opened again under its fingerprint gets each query it answered with its calls, and the process that answered them with the longest wall time of its answers; a failed query is not kept', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  const first = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);
  await first.began(process);
  await first.answered(answered, [call], 9);
  await first.answered(
    { query: 'q2', latencyMs: 1, retries: 2, failure: 'unavailable' },
    [],
    12,
  );
  // On workers, an answer can end before one that came first.
  await first.answered({ ...answered, query: 'q3' }, [], 7);

  const again = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);

  assert.deepEqual(await again.earlier(), {
    answers: new Map([
      ['q1', { outcome: answered, calls: [call] }],
      ['q3', { outcome: { ...answered, query: 'q3' }, calls: [] }],
    ]),
    segments: [{ ...process, wallMs: 9, queries: 2 }],
  });
});

void test('a process that began and answered no query is no segment of the run', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  const journals = new RunJournals({ folder: folder.path, system: 'bm25' });
  const died = await journals.open(fingerprint);
  await died.began({ ...process, workers: 1 });
  const next = await journals.open(fingerprint);
  await next.began(process);
  await next.answered(answered, [], 9);

  const earlier = await (await journals.open(fingerprint)).earlier();

  assert.deepEqual(earlier.segments, [{ ...process, wallMs: 9, queries: 1 }]);
});

void test('a run under another fingerprint starts with no answer, and the journal of the other is deleted', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  const before = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);
  await before.began(process);
  await before.answered(answered, [], 9);

  const changed = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(`sha256:${'b'.repeat(64)}`);

  assert.deepEqual(await changed.earlier(), {
    answers: new Map(),
    segments: [],
  });
  assert.deepEqual(await readdir(folder.path), []);
});

void test('a torn last line, as a process that dies mid-write leaves, is dropped and the run goes on after it', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  const died = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);
  await died.began(process);
  await died.answered(answered, [], 9);
  // No operation of the package writes part of a line; a crash does.
  const [file] = await readdir(folder.path);
  if (file === undefined) throw new Error('the run left no journal');
  await appendFile(join(folder.path, file), '{"kind":"answer","query":"q');

  const resumed = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);
  const earlier = await resumed.earlier();
  await resumed.began(process);
  await resumed.answered({ ...answered, query: 'q2' }, [], 4);

  assert.deepEqual([...earlier.answers.keys()], ['q1']);
  assert.deepEqual([...(await resumed.earlier()).answers.keys()], ['q1', 'q2']);
});

void test('an ended run leaves no journal, so the next run starts with no answer', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  const run = await new RunJournals({
    folder: folder.path,
    system: 'bm25',
  }).open(fingerprint);
  await run.began(process);
  await run.answered(answered, [], 9);

  await run.ended();

  assert.deepEqual(await readdir(folder.path), []);
});

void test("discarding a system's journals deletes each of its keys and leaves those of a system whose name it begins", async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');
  for (const system of ['bm25', 'bm25.dense']) {
    const run = await new RunJournals({ folder: folder.path, system }).open(
      fingerprint,
    );
    await run.began(process);
  }

  await new RunJournals({ folder: folder.path, system: 'bm25' }).prune();

  assert.deepEqual(await readdir(folder.path), [
    'bm25.dense.aaaaaaaaaaaa.jsonl',
  ]);
});

void test('a fingerprint that is not "sha256:" and hex digits is refused', async () => {
  await using folder = await new TemporaryFiles().directory('run-journal-');

  await assert.rejects(
    new RunJournals({ folder: folder.path, system: 'bm25' }).open('md5:1'),
    TypeError,
  );
});
