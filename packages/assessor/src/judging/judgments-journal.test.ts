import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import {
  type JudgedReply,
  type Judgments,
  JudgmentsJournal,
  type Prompt,
} from '../index.ts';

type Judge = Judgments<number>['judge'];

const first: Judge = {
  model: 'a-model',
  sampling: { kind: 'fixed' },
  settings: { maxOutputTokens: 512 },
  prompt: 'a rubric',
};
const second: Judge = { ...first, model: 'b-model' };

// A pair that a judge on the routes of first and second is asked about: the
// same text is the same request.
class Asked {
  readonly prompt: Prompt;
  readonly #requests: readonly [string, string];

  constructor(query: string, document: string, text: string) {
    const requestOn = ({ model }: Judge) =>
      `sha256:${hash('sha256', JSON.stringify([text, model]), 'hex')}`;
    this.#requests = [requestOn(first), requestOn(second)];
    this.prompt = {
      id: `${query}-${document}`,
      query,
      document,
      prompt: text,
      requests: this.#requests,
    };
  }

  gradedOn(route: 0 | 1, grade = 2): JudgedReply<number> {
    const { query, document } = this.prompt;
    return {
      kind: 'graded',
      route,
      query,
      document,
      request: this.#requests[route],
      grade,
      rationale: 'because',
      usage: { inputTokens: 10, outputTokens: 4, cost: 0.5 },
    };
  }
}

async function* arriving(
  ...replies: readonly JudgedReply<number>[]
): AsyncGenerator<JudgedReply<number>> {
  yield* replies;
}

// The pairs that judgments grade, as query/document.
function gradedPairs({ qrels }: Judgments<number>): string[] {
  return qrels
    .entries()
    .flatMap(([query, grades]) =>
      grades.keys().map((document) => `${query}/${document}`),
    )
    .toArray();
}

test('a judging that dies before its last reply leaves each reply it got, counted against the requests it had to send', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const one = new Asked('q1', 'd1', 'one');
  const [request] = one.prompt.requests;
  const failed = { query: 'q1', document: 'd2', request, reason: 'overloaded' };
  async function* dying(): AsyncGenerator<JudgedReply<number>> {
    yield one.gradedOn(0);
    yield { kind: 'failed', route: 0, ...failed };
    throw new Error('the process died');
  }

  // Act
  const judging = new JudgmentsJournal(path).keep({
    prompts: [
      one.prompt,
      new Asked('q1', 'd2', 'two').prompt,
      new Asked('q1', 'd3', 'three').prompt,
    ],
    judges: [first, second],
    replies: dying(),
  });
  await assert.rejects(judging, { message: 'the process died' });
  const earlier = await new JudgmentsJournal(path).earlier();

  // Assert
  assert.equal(earlier?.requests, 3);
  assert.equal(earlier.answered, 2);
  assert.deepEqual(
    earlier.judgments.map(({ id: _, ...judgments }) => judgments),
    [
      {
        judge: first,
        qrels: new Map([
          [
            'q1',
            new Map([['d1', { grade: 2, request, rationale: 'because' }]]),
          ],
        ]),
        failed: [failed],
        usage: { calls: 1, inputTokens: 10, outputTokens: 4, cost: 0.5 },
      },
    ],
  );
});

test('a judging asks for its next reply only once the one before it is in the file, so a batch that forgets itself after its last result loses none', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const pairs = [new Asked('q1', 'd1', 'one'), new Asked('q1', 'd2', 'two')];
  const inFile: (number | undefined)[] = [];
  async function* watching(): AsyncGenerator<JudgedReply<number>> {
    for (const pair of pairs) {
      yield pair.gradedOn(0);
      inFile.push((await new JudgmentsJournal(path).earlier())?.answered);
    }
  }

  // Act
  await new JudgmentsJournal(path).keep({
    prompts: pairs.map(({ prompt }) => prompt),
    judges: [first, second],
    replies: watching(),
  });

  // Assert
  assert.deepEqual(inFile, [1, 2]);
});

test('a send that is refused before its first reply leaves no journal', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const journal = new JudgmentsJournal(join(folder.path, 'judge.jsonl'));
  async function* refused(): AsyncGenerator<JudgedReply<number>> {
    yield await Promise.reject(new Error('the provider refused the batch'));
  }

  // Act
  const judging = journal.keep({
    prompts: [new Asked('q1', 'd1', 'one').prompt],
    judges: [first],
    replies: refused(),
  });

  // Assert
  await assert.rejects(judging, { message: 'the provider refused the batch' });
  assert.deepEqual(await readdir(folder.path), []);
  assert.equal(await journal.earlier(), undefined);
});

test('a judging whose process died before its first reply was in the file left nothing to resume, and the next one goes on under its ids', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const one = new Asked('q1', 'd1', 'one');
  const judging = {
    kind: 'judging',
    requests: 1,
    routes: [{ id: 'j1', judge: first }],
  };
  await writeFile(path, `${JSON.stringify(judging)}\n`);

  // Act
  const before = await new JudgmentsJournal(path).earlier();
  await new JudgmentsJournal(path).keep({
    prompts: [one.prompt],
    judges: [first],
    replies: arriving(one.gradedOn(0)),
  });

  // Assert
  const after = await new JudgmentsJournal(path).earlier();
  assert.equal(before, undefined);
  assert.deepEqual(
    after?.judgments.map(({ id }) => id),
    ['j1'],
  );
});

test('a judge that declares a setting as undefined, which the file does not hold, is the same judge when it goes on', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const pairs = [new Asked('q1', 'd1', 'one'), new Asked('q1', 'd2', 'two')];
  const judge: Judge = {
    ...first,
    settings: { providerOptions: { anthropic: { effort: undefined } } },
  };

  // Act
  for (const pair of pairs)
    await new JudgmentsJournal(path).keep({
      prompts: pairs.map(({ prompt }) => prompt),
      judges: [judge],
      replies: arriving(pair.gradedOn(0)),
    });

  // Assert
  const earlier = await new JudgmentsJournal(path).earlier();
  assert.deepEqual(earlier?.judgments.map(gradedPairs), [['q1/d1', 'q1/d2']]);
});

test('a reply of a route that the judge does not have is refused before anything is written', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const journal = new JudgmentsJournal(join(folder.path, 'judge.jsonl'));
  const one = new Asked('q1', 'd1', 'one');
  const prompts = [one.prompt];

  // Act
  const outside = () =>
    journal.keep({
      prompts,
      judges: [first],
      replies: arriving(one.gradedOn(1)),
    });
  const none = () =>
    journal.keep({
      prompts,
      // @ts-expect-error a judge has a route or more
      judges: [],
      replies: arriving(one.gradedOn(0)),
    });

  // Assert
  await assert.rejects(outside, {
    name: 'TypeError',
    message: 'A reply names route 1, and the judge has 1',
  });
  await assert.rejects(none, {
    name: 'TypeError',
    message: 'A reply names route 0, and the judge has 0',
  });
  assert.deepEqual(await readdir(folder.path), []);
});

test('a batch attached to again gives every result again, failed ones too and on any route, and the journal keeps the reply it has under the same id', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const one = new Asked('q1', 'd1', 'one');
  const two = new Asked('q1', 'd2', 'two');
  const three = new Asked('q1', 'd3', 'three');
  const [request] = three.prompt.requests;
  const failed = { query: 'q1', document: 'd3', request, reason: 'overloaded' };
  const failedReply = { kind: 'failed', route: 0, ...failed } as const;
  const judging = {
    prompts: [one.prompt, two.prompt, three.prompt],
    judges: [first, second],
  } as const;
  await new JudgmentsJournal(path).keep({
    ...judging,
    replies: arriving(one.gradedOn(0, 3), failedReply),
  });
  const before = await new JudgmentsJournal(path).earlier();

  // Act
  await new JudgmentsJournal(path).keep({
    ...judging,
    replies: arriving(one.gradedOn(1, 0), failedReply, two.gradedOn(0)),
  });

  // Assert
  const after = await new JudgmentsJournal(path).earlier();
  assert.equal(after?.answered, 3);
  assert.deepEqual(
    after.judgments.map(({ id }) => id),
    before?.judgments.map(({ id }) => id),
  );
  assert.deepEqual(after.judgments.map(gradedPairs), [['q1/d1', 'q1/d2']]);
  assert.equal(after.judgments[0]?.qrels.get('q1')?.get('d1')?.grade, 3);
  assert.deepEqual(after.judgments[0].failed, [failed]);
});

test('a reply of the same request for another document or another query is kept, and so is one whose pair was answered by a request that its prompt does not have', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const held = [
    new Asked('q1', 'd1', 'one'),
    new Asked('q2', 'd1', 'an old text'),
  ];
  const others = [
    new Asked('q1', 'd2', 'one'),
    new Asked('q3', 'd1', 'one'),
    new Asked('q2', 'd1', 'a new text'),
  ];
  await new JudgmentsJournal(path).keep({
    prompts: held.map(({ prompt }) => prompt),
    judges: [first],
    replies: arriving(...held.map((pair) => pair.gradedOn(0))),
  });

  // Act
  await new JudgmentsJournal(path).keep({
    prompts: others.map(({ prompt }) => prompt),
    judges: [first],
    replies: arriving(...others.map((pair) => pair.gradedOn(0))),
  });

  // Assert
  assert.equal((await new JudgmentsJournal(path).earlier())?.answered, 5);
});

test('a judge whose route changed starts judgments of its own, and those of the judge before it stay under its settings', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const one = new Asked('q1', 'd1', 'one');
  const two = new Asked('q1', 'd2', 'two');
  await new JudgmentsJournal(path).keep({
    prompts: [one.prompt, two.prompt],
    judges: [first],
    replies: arriving(one.gradedOn(0)),
  });
  const changed: Judge = { ...first, settings: { maxOutputTokens: 1024 } };

  // Act
  await new JudgmentsJournal(path).keep({
    prompts: [one.prompt, two.prompt],
    judges: [changed],
    replies: arriving(two.gradedOn(0)),
  });

  // Assert
  const earlier = await new JudgmentsJournal(path).earlier();
  assert.deepEqual(
    earlier?.judgments.map((judgments) => [
      judgments.judge,
      gradedPairs(judgments),
    ]),
    [
      [first, ['q1/d1']],
      [changed, ['q1/d2']],
    ],
  );
});

test('a line that is no entry, or whose route its judging does not have, is refused by the path and the number of the line', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const request = `sha256:${'a'.repeat(64)}`;
  const judging = JSON.stringify({
    kind: 'judging',
    requests: 2,
    routes: [{ id: 'j1', judge: first }],
  });
  const failed = (route: number) =>
    JSON.stringify({
      kind: 'failed',
      route,
      query: 'q1',
      document: 'd1',
      request,
      reason: 'expired',
    });
  const graded = JSON.stringify({
    kind: 'graded',
    route: 0,
    query: 'q1',
    document: 'd2',
    request,
    grade: 1,
    rationale: 'because',
  });
  const journal = async (name: string, lines: readonly string[]) => {
    const path = join(folder.path, name);
    await writeFile(path, lines.map((line) => `${line}\n`).join(''));
    return new JudgmentsJournal(path);
  };
  const notJson = await journal('not-json', [judging, failed(0), '{"kind":']);
  const noUsage = await journal('no-usage', [judging, graded]);
  const noRoute = await journal('no-route', [judging, failed(0), failed(1)]);
  const noJudging = await journal('no-judging', [failed(0)]);

  const refused = (name: string, line: number) => ({
    name: 'CorruptJournalError',
    path: join(folder.path, name),
    line,
  });

  // Act, assert
  await assert.rejects(notJson.earlier(), refused('not-json', 3));
  await assert.rejects(noUsage.earlier(), refused('no-usage', 2));
  await assert.rejects(noRoute.earlier(), refused('no-route', 3));
  await assert.rejects(noJudging.earlier(), refused('no-judging', 1));
});

test('a journal whose replies all have a cost goes on with one that has none: it keeps every grade, and the cost is that of the calls that have one', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const path = join(folder.path, 'judge.jsonl');
  const one = new Asked('q1', 'd1', 'one');
  const two = new Asked('q1', 'd2', 'two');
  const three = new Asked('q1', 'd3', 'three');
  const judging = {
    prompts: [one.prompt, two.prompt, three.prompt],
    judges: [first],
  } as const;
  await new JudgmentsJournal(path).keep({
    ...judging,
    replies: arriving(one.gradedOn(0), two.gradedOn(0)),
  });
  const before = await new JudgmentsJournal(path).earlier();

  // Act
  await new JudgmentsJournal(path).keep({
    ...judging,
    replies: arriving({
      ...three.gradedOn(0),
      usage: { inputTokens: 10, outputTokens: 4 },
    }),
  });

  // Assert
  const after = await new JudgmentsJournal(path).earlier();
  assert.deepEqual(before?.judgments[0]?.usage, {
    calls: 2,
    inputTokens: 20,
    outputTokens: 8,
    cost: 1,
  });
  assert.deepEqual(after?.judgments.map(gradedPairs), [
    ['q1/d1', 'q1/d2', 'q1/d3'],
  ]);
  assert.deepEqual(after.judgments[0]?.usage, {
    calls: 3,
    inputTokens: 30,
    outputTokens: 12,
    cost: 1,
    unknown: { cost: 1 },
  });
});

test('an ended judging leaves no journal', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('judge-journal-');
  const journal = new JudgmentsJournal(join(folder.path, 'judge.jsonl'));
  const one = new Asked('q1', 'd1', 'one');
  await journal.keep({
    prompts: [one.prompt],
    judges: [first],
    replies: arriving(one.gradedOn(0)),
  });

  // Act
  await journal.ended();

  // Assert
  assert.deepEqual(await readdir(folder.path), []);
  assert.equal(await journal.earlier(), undefined);
});

test('a failed reply has no grade, and a graded one has its usage', () => {
  // Arrange
  const pair = {
    route: 0,
    query: 'q1',
    document: 'd1',
    request: `sha256:${'a'.repeat(64)}`,
  };

  // Act
  const replies: JudgedReply<number>[] = [
    // @ts-expect-error a failed reply gave no grade
    { kind: 'failed', ...pair, reason: 'expired', grade: 2 },
    // @ts-expect-error a grade comes of a reply that was paid for
    { kind: 'graded', ...pair, grade: 2, rationale: 'because' },
  ];

  // Assert
  assert.equal(replies.length, 2);
});
