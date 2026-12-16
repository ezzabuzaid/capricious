import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { JudgmentsFile } from './judgments-file.ts';

test('a file written with the snapshot of its collection reads as the same judgments', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const request = `sha256:${'a'.repeat(64)}`;
  const judge = {
    model: 'a model',
    sampling: { kind: 'fixed' },
    settings: {},
    prompt: 'a prompt',
  };
  const rest = {
    qrels: { q1: { d1: { grade: 2, request, rationale: 'a rationale' } } },
    failed: [{ query: 'q1', document: 'd2', request, reason: 'no grade' }],
    usage: { calls: 2, inputTokens: 10, outputTokens: 4, cost: 0.5 },
  };
  const withSnapshot = join(folder.path, 'with-snapshot.json');
  const without = join(folder.path, 'without.json');
  await writeFile(
    withSnapshot,
    JSON.stringify({ id: 'j1', snapshot: 'a snapshot', judge, ...rest }),
  );
  await writeFile(without, JSON.stringify({ id: 'j1', judge, ...rest }));

  // Act
  const read = await new JudgmentsFile(withSnapshot).read();

  // Assert
  assert.deepEqual(read, await new JudgmentsFile(without).read());
  assert.equal('snapshot' in read, false);
});

test('a file written before a judge declared its sampling is refused, and the refusal names the file and the fix', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const path = join(folder.path, 'before-sampling.json');
  await writeFile(
    path,
    JSON.stringify({
      id: 'j1',
      judge: { model: 'a model', settings: {}, prompt: 'a prompt' },
      qrels: { q1: { d1: { grade: 2, request: `sha256:${'a'.repeat(64)}` } } },
      failed: [],
      usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
    }),
  );

  // Act
  const read = new JudgmentsFile(path).read();

  // Assert
  await assert.rejects(read, {
    name: 'JudgmentsFileError',
    message: `${path} is not a judgments file: judge.sampling: missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again`,
  });
});

test('a grade with a blank rationale is refused', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const path = join(folder.path, 'blank.json');
  await writeFile(
    path,
    JSON.stringify({
      id: 'j1',
      judge: {
        model: 'a model',
        sampling: { kind: 'temperature', temperature: 0, seed: 7 },
        settings: {},
        prompt: 'a prompt',
      },
      qrels: {
        q1: {
          d1: { grade: 2, request: `sha256:${'a'.repeat(64)}`, rationale: '' },
        },
      },
      failed: [],
      usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
    }),
  );

  // Act
  const read = new JudgmentsFile(path).read();

  // Assert
  await assert.rejects(read, {
    name: 'JudgmentsFileError',
    message: /: qrels\.q1\.d1\.rationale: /,
  });
});
