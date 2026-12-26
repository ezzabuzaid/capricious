import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { test } from '@zukhruf/parameterized-test';

import { exit } from './exit.ts';

const recipe = new URL(
  '../../../docs/recipes/run-a-declared-evaluation.md',
  import.meta.url,
);

// The lines of the recipe's section under a heading, up to the next one.
async function section(heading: string): Promise<string[]> {
  const lines = (await readFile(recipe, 'utf8')).split('\n');
  const start = lines.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `the recipe has no section "${heading}"`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  );
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

void test("the recipe's exit-code table lists the codes of exit, in order", async () => {
  // Arrange
  const lines = await section('Exit codes');

  // Act
  const codes = lines.flatMap((line) => {
    const [, code] = /^\| (\d+) +\|/.exec(line) ?? [];
    return code === undefined ? [] : [Number(code)];
  });

  // Assert
  assert.deepEqual(codes, Object.values(exit));
});
