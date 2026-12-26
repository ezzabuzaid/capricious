import assert from 'node:assert/strict';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command } from '@zukhruf/process';

async function repository(path: string): Promise<string> {
  const init = await new Command('git', ['init', '--quiet', path], {
    env: { PATH: process.env.PATH },
    clock: globalThis,
  }).run();
  assert.equal(init.exitCode, 0, init.output);
  return join(await realpath(path), '.git');
}

const moving = (file: string) =>
  `DeclarationError: ${file} has 1 problem:\n- design.baseline: words@feature is at the branch feature, which moves with each commit: name a commit sha or a tag, or compare words as it runs now with feature by capricious diff <comparison> --at feature, of a comparison that names words\n`;

void test.each(
  [
    {
      scene: 'GIT_REFERENCE_BACKEND of another repository',
      environment: (_: string, other: string) => ({
        GIT_REFERENCE_BACKEND: `files://${other}`,
      }),
      refusal: moving,
    },
    {
      scene: 'GIT_DIR of its own repository',
      environment: (own: string) => ({ GIT_DIR: own }),
      refusal: moving,
    },
    {
      scene: 'GIT_DIR of another repository',
      environment: (_: string, other: string) => ({ GIT_DIR: other }),
      refusal: (_: string, own: string, other: string) =>
        `OtherRepositoryError: capricious reads the repository that the root's folder is in, which is ${own}, and GIT_DIR names the repository ${other}: unset GIT_DIR, or keep the root in the repository that holds its records\n`,
    },
    {
      scene: 'GIT_DIR of no repository',
      environment: () => ({ GIT_DIR: 'gone/.git' }),
      refusal: () =>
        `MissingRepositoryError: GIT_DIR is "gone/.git", which leads to no repository from the folder ${process.cwd()}: unset GIT_DIR, or set it to the repository that the root's folder is in\n`,
    },
  ],
  ({ scene, environment, refusal }) =>
    test(`load refuses a comparison with a system at a branch of the repository that its file is in, with ${scene}`, async () => {
      // Arrange
      await using root = await new TemporaryFiles().directory('moving-', {
        files: {
          'package.json': '{ "type": "module" }',
          'collections/tiny.ts': `export default {
  load() {},
  peopleGraded() { return [this]; },
  splits: ['test'],
  grades: { name: 'HumanGrades', scale: { relevance: 'graded' }, judgeProblems() { return []; } },
};
`,
          'evaluations/tiny-eval.ts': `import collection from '../collections/tiny.ts';
export default {
  collection,
  systems: { words() {} },
  depth: 10,
  measures: [{ name: 'nDCG@10', higherIsBetter: true, score() {} }],
};
`,
          'comparisons/then.ts': `import evaluation from '../evaluations/tiny-eval.ts';
export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: { system: 'words', at: 'feature' },
    changes: ['words'],
    primary: 'nDCG@10',
    secondaries: [],
  },
  test: { resamples: 100, seed: 1 },
};
`,
        },
      });
      await using store = await new TemporaryFiles().directory('store-');
      const own = await repository(root.path);
      const other = await repository(store.path);
      await writeFile(join(own, 'refs/heads/feature'), `${'1'.repeat(40)}\n`);
      // A host of its own, as the environment is that of the whole process.
      const host = `const { ComparisonLoader, EvaluationLoader } = await import(${JSON.stringify(import.meta.resolve('./loaders.ts'))});
const evaluations = new EvaluationLoader({ srcDir: ${JSON.stringify(root.path)} });
try {
  await new ComparisonLoader({ evaluations }).load('then');
} catch (error) {
  console.log(error.name + ': ' + error.message);
}
`;

      // Act
      const loaded = await new Command(
        process.execPath,
        ['--input-type=module', '--eval', host],
        {
          env: { ...process.env, ...environment(own, other) },
          clock: globalThis,
        },
      ).run();

      // Assert
      assert.equal(
        loaded.stdout,
        refusal(join(root.path, 'comparisons/then.ts'), own, other),
        loaded.output,
      );
    }),
);
