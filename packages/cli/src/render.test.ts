import assert from 'node:assert/strict';
import { resolve } from 'node:path';

import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';

import type { StagesEvent } from '@capricious/stages';

// Prints the event of its first argument in a process of its own, so its stdout
// holds that event's lines only.
const printEvent = `import { renderer } from ${JSON.stringify(import.meta.resolve('./render.ts'))};
renderer()(JSON.parse(process.argv[1]));`;

void test('the counts of a judge that sends one call for each request print once in 20 statuses, every 10 minutes', async () => {
  // Arrange
  const status = {
    type: 'calls',
    model: 'claude-haiku-5-5',
    progress: {
      kind: 'status',
      counts: { total: 845, pending: 430, completed: 412, failed: 3 },
      sinceProgress: 150_000,
    },
  } satisfies StagesEvent;
  const printEvery = `import { renderer } from ${JSON.stringify(import.meta.resolve('./render.ts'))};
const print = renderer();
for (const event of JSON.parse(process.argv[1])) print(event);`;

  // Act
  const result = await new Command(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      printEvery,
      JSON.stringify(Array.from({ length: 39 }, () => status)),
    ],
    { env: process.env, clock: globalThis },
  ).run();

  // Assert
  assert.equal(result.stderr, '');
  assert.equal(
    result.stdout,
    'one call each to claude-haiku-5-5: 412 of 845 completed, 3 failed, no new answer for 3 min\n',
  );
});

// 9,996 characters that print nothing, so the next four are the last of the
// first 10,000.
const codes = '\u001B[0m'.repeat(2499);

void test('a reason that a person can fix prints whole on one line, with no control code and with its lines joined', async () => {
  // Arrange
  const event = {
    type: 'estimated',
    estimate: {
      status: 'not-counted',
      pairs: 6,
      reason: `\u001B[31mNo key was read\u001B[0m\r\n\n  one\thelper\u0007is \u202Emissing\n\u0007\n${'w'.repeat(201)}\n`,
    },
  } satisfies StagesEvent;

  // Act
  const result = await new Command(
    process.execPath,
    ['--input-type=module', '--eval', printEvent, JSON.stringify(event)],
    { env: process.env, clock: globalThis },
  ).run();

  // Assert
  assert.equal(result.stderr, '');
  assert.equal(
    result.stdout,
    `6 pairs, not counted: No key was read; one helper is missing; ${'w'.repeat(201)}\n`,
  );
});

void test.each(
  [
    ...[
      '\u202A',
      '\u202B',
      '\u202C',
      '\u202D',
      '\u202E',
      '\u2066',
      '\u2067',
      '\u2068',
      '\u2069',
    ].map((control) => ({
      name: `the direction control U+${control.charCodeAt(0).toString(16).toUpperCase()}, which goes`,
      words: `The quota is ${control}spent`,
      printed: 'The quota is spent',
    })),
    {
      name: 'the direction marks, the joiner and the narrow space that real text needs, which stay',
      words: 'The \u200Equota\u200F of 👩\u200D💻 is 5\u202F%',
      printed: 'The \u200Equota\u200F of 👩\u200D💻 is 5\u202F%',
    },
    {
      name: 'a direction control alone on the first line, which is no line',
      words: '\u202E\nThe quota is spent',
      printed: 'The quota is spent',
    },
    {
      name: 'a direction control alone on the last line, which cuts nothing',
      words: 'The quota is spent\n\u202C',
      printed: 'The quota is spent',
    },
    {
      name: 'a bell alone on the first line, which is no line',
      words: '\u0007\nThe quota is spent',
      printed: 'The quota is spent',
    },
    {
      name: 'a bell alone on the last line, which cuts nothing',
      words: 'The quota is spent\n\u0007',
      printed: 'The quota is spent',
    },
    {
      name: 'a bell at the end, which leaves no space',
      words: 'The quota is spent\u0007',
      printed: 'The quota is spent',
    },
    {
      name: 'control characters alone, which print nothing',
      words: '\u0007\u0000\u001B',
      printed: '',
    },
    {
      name: '10,000 characters, which are all read',
      words: `${codes}abcd`,
      printed: 'abcd',
    },
    {
      name: '10,001 characters, of which the last is not read',
      words: `${codes}abcde`,
      printed: 'abcd',
    },
    {
      name: 'a colour, a tab and a bell, of which the last two become a space',
      words: '\u001B[31mout of\tcredit\u001B[0m\u0007now',
      printed: 'out of credit now',
    },
    {
      name: 'a tab and a bell side by side, which become one space',
      words: 'out of\t\u0007credit',
      printed: 'out of credit',
    },
    {
      name: 'two lines, of which the first is kept',
      words: 'The quota is spent\r\nrequest 7',
      printed: 'The quota is spent…',
    },
    {
      name: 'two lines that a line feed parts, of which the first is kept',
      words: 'The quota is spent\nrequest 7',
      printed: 'The quota is spent…',
    },
    {
      name: 'two lines that a carriage return parts, of which the first is kept',
      words: 'The quota is spent\rrequest 7',
      printed: 'The quota is spent…',
    },
    {
      name: '200 characters, which are kept',
      words: 'w'.repeat(200),
      printed: 'w'.repeat(200),
    },
    {
      name: '200 characters and a bell, which counts for no character',
      words: `${'w'.repeat(200)}\u0007`,
      printed: 'w'.repeat(200),
    },
    {
      name: '201 characters, each in a 24-bit colour, which are cut to 200',
      words: '\u001B[38;2;255;255;255m😀\u001B[0m'.repeat(201),
      printed: `${'😀'.repeat(199)}…`,
    },
  ],
  ({ name, words, printed }) =>
    test(`the words of a provider print on one line, in the order they were written: ${name}`, async () => {
      // Arrange
      const event = {
        type: 'estimated',
        estimate: { status: 'sdk-error', pairs: 6, reason: words },
      } satisfies StagesEvent;

      // Act
      const result = await new Command(
        process.execPath,
        ['--input-type=module', '--eval', printEvent, JSON.stringify(event)],
        { env: process.env, clock: globalThis },
      ).run();

      // Assert
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, `6 pairs, not counted: ${printed}\n`);
    }),
);

void test.each(
  [1, 2].flatMap((pairs) => [
    {
      pairs,
      type: 'pairs-outside' as const,
      printed: `judged pairs not in the collection, so not scored: ${pairs}; the first is query q1 and document d1`,
    },
    {
      pairs,
      type: 'holes-again' as const,
      printed: `judged pairs that are holes again: ${pairs}, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query q1 and document d1; capricious judge tiny-eval grades them`,
    },
  ]),
  ({ pairs, type, printed }) =>
    test(`a warning ${type} reads right at a count of ${pairs}`, async () => {
      // Arrange
      const file = resolve('judgments.json');
      const found = { file, pairs, first: { query: 'q1', document: 'd1' } };
      const event: StagesEvent =
        type === 'pairs-outside'
          ? { type, ...found }
          : { type, ...found, evaluation: 'tiny-eval' };

      // Act
      const result = await new Command(
        process.execPath,
        ['--input-type=module', '--eval', printEvent, JSON.stringify(event)],
        { env: process.env, clock: globalThis },
      ).run();

      // Assert
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `judgments.json: ${printed}\n`);
    }),
);
