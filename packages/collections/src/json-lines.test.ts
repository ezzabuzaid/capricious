import assert from 'node:assert/strict';

import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import { BeirLayout } from './index.ts';

test('beirLayout.readTopics reads the last line of corpus.jsonl and of queries.jsonl that no newline ends', async () => {
  await using folder = await new TemporaryFiles().directory('unterminated-', {
    files: {
      'corpus.jsonl':
        '{"_id": "d1", "text": "first"}\n{"_id": "d2", "text": "second"}',
      'queries.jsonl':
        '{"_id": "q1", "text": "one"}\n{"_id": "q2", "text": "two"}',
    },
  });

  const { corpus, queries } = await new BeirLayout({
    split: 'test',
  }).readTopics(new DirFileSystem(folder.path));

  assert.deepEqual(await Array.fromAsync(corpus), [
    ['d1', { title: undefined, text: 'first' }],
    ['d2', { title: undefined, text: 'second' }],
  ]);
  assert.deepEqual(
    queries,
    new Map([
      ['q1', 'one'],
      ['q2', 'two'],
    ]),
  );
});
