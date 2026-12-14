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
  const judge = { model: 'a model', settings: {}, prompt: 'a prompt' };
  const rest = {
    qrels: { q1: { d1: { grade: 2, request } } },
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
