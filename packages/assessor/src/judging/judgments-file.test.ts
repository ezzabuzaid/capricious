import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { report } from '@zukhruf/errors';
import { TemporaryFiles } from '@zukhruf/fs';

import { JudgmentsFileError } from './judgments-file-error.ts';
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

test('report gives the message of the refusal of a damaged file, as a person can fix it', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const path = join(folder.path, 'damaged.json');
  await writeFile(path, JSON.stringify({ id: 'j1' }));

  // Act
  const read = new JudgmentsFile(path).read();

  // Assert
  await assert.rejects(read, (error) => {
    assert.deepEqual(report(error), {
      kind: 'operational',
      message: `${path} is not a judgments file: judge: Invalid input: expected object, received undefined`,
    });
    return true;
  });
});

test('a file cut short is refused as not JSON, and the refusal names the file, never says to delete it, and keeps the error of the parser', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const path = join(folder.path, 'cut-short.json');
  const whole = JSON.stringify({
    id: 'j1',
    judge: {
      model: 'a model',
      sampling: { kind: 'fixed' },
      settings: {},
      prompt: 'a prompt',
    },
    qrels: {
      q1: {
        d1: {
          grade: 2,
          request: `sha256:${'a'.repeat(64)}`,
          rationale: 'a rationale',
        },
      },
    },
    failed: [],
    usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
  });
  await writeFile(path, whole.slice(0, whole.length / 2));

  // Act
  const read = new JudgmentsFile(path).read();

  // Assert
  await assert.rejects(read, (error) => {
    assert.ok(error instanceof JudgmentsFileError);
    assert.ok(
      error.message.startsWith(
        `${path} is not a judgments file: it is not JSON`,
      ),
      error.message,
    );
    assert.doesNotMatch(error.message, /delete/i);
    assert.ok(error.cause instanceof SyntaxError);
    return true;
  });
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

test('a file whose usage lacks a part of some calls or of all of them reads as it is, and is the same bytes when it is written again', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const path = join(folder.path, 'j1.json');
  const again = join(folder.path, 'again.json');
  const usage = {
    calls: 3,
    outputTokens: 4,
    cost: 0.5,
    unknown: { inputTokens: 3, cost: 1 },
  };
  const text = `${JSON.stringify(
    {
      id: 'j1',
      judge: {
        model: 'a model',
        sampling: { kind: 'fixed' },
        settings: {},
        prompt: 'a prompt',
      },
      qrels: {
        q1: {
          d1: {
            grade: 2,
            request: `sha256:${'a'.repeat(64)}`,
            rationale: 'because',
          },
        },
      },
      failed: [],
      usage,
    },
    undefined,
    2,
  )}\n`;
  await writeFile(path, text);

  // Act
  const read = await new JudgmentsFile(path).read();
  await new JudgmentsFile(again).write(read);

  // Assert
  assert.deepEqual(read.usage, usage);
  assert.equal(await readFile(again, 'utf8'), text);
});

test('a file whose cost does not fit the calls that lack one is refused, and the refusal names the cost', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const tokens = { calls: 3, inputTokens: 30, outputTokens: 3 };
  const wrong = {
    'absent, and no call is said to lack it': tokens,
    'a sum of 0 that every call lacks': {
      ...tokens,
      cost: 0,
      unknown: { cost: 3 },
    },
    'absent, though a call has it': { ...tokens, unknown: { cost: 2 } },
    'lacked by more calls than there are': {
      ...tokens,
      cost: 1,
      unknown: { cost: 4 },
    },
    'lacked by 0 calls': { ...tokens, cost: 1, unknown: { cost: 0 } },
  };
  for (const [name, usage] of Object.entries(wrong))
    await writeFile(
      join(folder.path, `${name}.json`),
      JSON.stringify({
        id: 'j1',
        judge: {
          model: 'a model',
          sampling: { kind: 'fixed' },
          settings: {},
          prompt: 'a prompt',
        },
        qrels: {},
        failed: [],
        usage,
      }),
    );

  // Act
  const reads = await Promise.allSettled(
    Object.keys(wrong).map((name) =>
      new JudgmentsFile(join(folder.path, `${name}.json`)).read(),
    ),
  );

  // Assert
  assert.deepEqual(
    reads.map((read) =>
      read.status === 'rejected'
        ? /^JudgmentsFileError: .*: (usage\.[a-z.]+): /.exec(
            String(read.reason),
          )?.[1]
        : read.value.usage,
    ),
    [
      'usage.cost',
      'usage.cost',
      'usage.cost',
      'usage.cost',
      'usage.unknown.cost',
    ],
  );
});

test('the same judgments written twice, over a file or at another path, are the same bytes, and read as they were given', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judgments-file-');
  const request = `sha256:${'a'.repeat(64)}`;
  const judgments = {
    id: 'j1',
    judge: {
      model: 'a model',
      sampling: { kind: 'fixed' },
      settings: { maxOutputTokens: 512 },
      prompt: 'a prompt',
    },
    qrels: new Map([
      ['q1', new Map([['d1', { grade: 2, request, rationale: 'because' }]])],
    ]),
    failed: [{ query: 'q1', document: 'd2', request, reason: 'expired' }],
    usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
  } as const;
  const path = join(folder.path, 'judge', 'j1.json');
  const other = join(folder.path, 'j1.json');
  await new JudgmentsFile(path).write(judgments);
  const once = await readFile(path);

  // Act
  await new JudgmentsFile(path).write(judgments);
  await new JudgmentsFile(other).write(judgments);

  // Assert
  assert.deepEqual(await readFile(path), once);
  assert.deepEqual(await readFile(other), once);
  assert.deepEqual(await new JudgmentsFile(path).read(), judgments);
});
