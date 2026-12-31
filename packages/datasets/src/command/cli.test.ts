import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  access,
  appendFile,
  chmod,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import { DirFileSystem } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { MtebLayout } from '@capricious/collections';

import { lockFile } from '../release/release-lock.ts';
import {
  bin,
  capriciousDatasets,
  datasetProject,
  faqProject,
  goldFolder,
  viewFile,
} from '../testing/dataset-project.ts';

async function lockIn(root: string, dataset: string) {
  return lockFile.parse(
    JSON.parse(
      await readFile(
        join(root, 'output', dataset, 'release.lock.json'),
        'utf8',
      ),
    ),
  );
}

function questionArticles(up: string): string {
  return viewFile(
    'silver_question_articles',
    ['query_id', 'group_key'],
    'SELECT id AS query_id, article AS group_key FROM questions',
    up,
  );
}

function questionLinks(articles: string): string {
  return `
    import { LinkedGroups } from '@capricious/datasets/linked-groups';

    import articles from '${articles}';

    export default new LinkedGroups({
      name: 'silver_linked',
      description: 'Questions that share an article.',
      from: [articles],
    });
  `;
}

function sampleFile(
  name: string,
  { from, draw }: { readonly from: string; readonly draw: string },
): string {
  return `
    import { Sample, SampleRate, SampleSize } from '@capricious/datasets/sample';

    import view from '${from}';

    export default new Sample({
      name: '${name}',
      from: view,
      salt: 'help-desk',
      draw: ${draw},
    });
  `;
}

const candidates = viewFile(
  'silver_candidates',
  ['_id', 'text', 'reason'],
  `SELECT id AS _id, text, CASE WHEN text = '' THEN 'empty' END AS reason
    FROM questions`,
);

/** The file of a dataset of `goldFolder`, with one text replaced. */
function datasetFile(name: string, old: string, text: string) {
  const path = `src/gold/${name}/${name}.ts`;
  const file = String(goldFolder(name)[path]);
  assert.ok(file.includes(old));
  return { [path]: file.replace(old, text) };
}

function missing(path: string) {
  return assert.rejects(access(path), { code: 'ENOENT' });
}

void test('build refreshes the tables and writes each dataset of the project that --root names', async () => {
  await using project = await datasetProject(faqProject);

  const run = await capriciousDatasets(
    dirname(project.path),
    'build',
    '--root',
    project.path,
  ).run();

  assert.equal(run.stderr, '');
  assert.equal(run.exitCode, 0);
  const lock = await lockIn(project.path, 'help-desk-faq');
  assert.partialDeepStrictEqual(lock, {
    splits: { asked: { dev: 2, test: 1 } },
    funnel: { gold_faq_queries: { empty: 1 } },
  });
  assert.deepEqual(run.stdout.split('\n'), [
    '1 connection, 4 derived datasets, 1 dataset to build',
    'articles: 2 written, 0 deleted',
    'questions: 4 written, 0 deleted',
    'help-desk-faq',
    '  asked: dev 2, test 1',
    '  warn group-holds-most-queries: 1',
    '    - The group ann of silver_question_groups has 2 of the 3 queries of the subset asked, so it alone decides the side of most of them.',
    '  left out of gold_faq_queries: empty 1',
    `  digest ${lock.digest}`,
    '  output/help-desk-faq',
    '1 built, 0 failed',
    '',
  ]);
});

void test('a dataset whose queries are all published prints no line of what was left out', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/gold/faq/queries.ts': viewFile(
      'gold_faq_queries',
      ['_id', 'text', 'at', 'reason'],
      `SELECT id AS _id, text, '2026-12-01T09:00:00Z' AS at, NULL AS reason
        FROM questions WHERE text <> ''`,
      '../..',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  const lock = await lockIn(project.path, 'help-desk-faq');
  assert.deepEqual(run.stdout.split('\n').slice(3), [
    'help-desk-faq',
    '  asked: dev 2, test 1',
    '  warn group-holds-most-queries: 1',
    '    - The group ann of silver_question_groups has 2 of the 3 queries of the subset asked, so it alone decides the side of most of them.',
    `  digest ${lock.digest}`,
    '  output/help-desk-faq',
    '1 built, 0 failed',
    '',
  ]);
});

void test('a build in which no warning has a row prints no line of a warning', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/question-groups.ts': viewFile(
      'silver_question_groups',
      ['query_id', 'group_key'],
      'SELECT id AS query_id, id AS group_key FROM questions',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /\n {2}asked: .*\n {2}left out of /);
  assert.doesNotMatch(run.stdout, /warn/);
});

void test('a declaration that gives a View as the corpus of a subset is refused with one line that says what to write, and nothing is refreshed', async () => {
  await using project = await datasetProject(faqProject);
  const faq = join(project.path, 'src/gold/faq/faq.ts');
  await writeFile(
    faq,
    (await readFile(faq, 'utf8')).replace(
      'new Corpus({ view: corpus })',
      'corpus',
    ),
  );

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      'src/gold/faq/faq.ts has 1 problem:\n- does not load: Subset asked has a corpus that is not a Corpus: write new Corpus({ view }).\n',
    ),
    run.stderr,
  );
  await missing(join(project.path, 'output'));
});

void test('the folder of the warehouse is closed to other users, also one that was open', async () => {
  await using project = await datasetProject(faqProject);
  const folder = join(project.path, 'output');
  await mkdir(folder);
  await chmod(folder, 0o755);

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
});

void test('--no-refresh builds again from the same tables, with the same digest and no read of a source', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'down.env': 'HELP_DESK=down\n',
  });
  const first = await capriciousDatasets(project.path, 'build').run();
  assert.equal(first.exitCode, 0, first.stderr);
  const lock = await lockIn(project.path, 'help-desk-faq');
  await rm(join(project.path, 'output', 'help-desk-faq'), { recursive: true });

  const second = await capriciousDatasets(
    project.path,
    'build',
    '--no-refresh',
    '--env-file',
    'down.env',
  ).run();

  assert.equal(second.exitCode, 0, second.stderr);
  assert.deepEqual(await lockIn(project.path, 'help-desk-faq'), lock);
});

void test('--no-refresh refuses the tables of a refresh that did not finish, or that is not on record', async () => {
  await using project = await datasetProject({
    ...faqProject,
    // One table copies, and the other fails.
    'src/bronze/help-desk.ts': faqProject['src/bronze/help-desk.ts'].replace(
      "=== 'down'",
      "=== 'down' && 'customer' in rows[0]",
    ),
    'down.env': 'HELP_DESK=down\n',
  });
  const command = (...args: string[]) =>
    capriciousDatasets(project.path, 'build', ...args).run();
  const refused = {
    exitCode: 1,
    stdout: '',
    stderr:
      'capricious-datasets: the last refresh did not finish, or another tool made the warehouse: run without --no-refresh\n',
  };

  assert.partialDeepStrictEqual(await command('--no-refresh'), refused);
  const complete = await command();
  assert.equal(complete.exitCode, 0, complete.stderr);
  const half = await command('--env-file', 'down.env');
  assert.equal(half.exitCode, 1);
  assert.partialDeepStrictEqual(await command('--no-refresh'), refused);
});

void test('--no-refresh refuses the tables of a refresh that a signal stopped', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/loud.ts': `
      import { RowRule } from '@eltjs/elt';
      import { ComputedDataset } from '@eltjs/elt-sqlite';

      import { destination } from '../destination.ts';
      import view from './titles.ts';

      export default new ComputedDataset({
        into: destination,
        name: 'silver_loud',
        description: 'The titles.',
        from: [view],
        compute: new RowRule({
          madeBy: 'loud',
          key: { name: 'article', description: 'The article.', columns: ['id'] },
          reads: { id: 'text', title: 'text' },
          output: { loud: { type: 'text', description: 'The title.' } },
          compute: ({ title }) => {
            if (process.env.STOP) process.emit('SIGINT', 'SIGINT');
            return { value: { loud: title } };
          },
        }),
      });
    `,
    'src/silver/titles.ts': viewFile(
      'silver_titles',
      ['id', 'title'],
      'SELECT id, title FROM articles',
    ),
    'stop.env': 'STOP=1\n',
  });

  const stopped = await capriciousDatasets(
    project.path,
    'build',
    '--env-file',
    'stop.env',
  ).run();
  const run = await capriciousDatasets(
    project.path,
    'build',
    '--no-refresh',
  ).run();

  assert.equal(
    stopped.stderr,
    'capricious-datasets: The process received SIGINT\n',
  );
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /: the last refresh did not finish, /);
});

void test('--no-refresh refuses the tables when a file of src changed since the refresh, and builds when only card.md did', async () => {
  await using project = await datasetProject(faqProject);
  const command = (...args: string[]) =>
    capriciousDatasets(project.path, 'build', ...args).run();
  const complete = await command();
  assert.equal(complete.exitCode, 0, complete.stderr);

  await appendFile(join(project.path, 'src/gold/faq/card.md'), 'More.\n');
  const card = await command('--no-refresh');
  await appendFile(join(project.path, 'src/gold/faq/corpus.ts'), '// new\n');
  await writeFile(
    join(project.path, 'src/silver/added.ts'),
    viewFile('silver_added', ['id'], 'SELECT id FROM articles'),
  );
  const source = await command('--no-refresh');

  assert.equal(card.exitCode, 0, card.stderr);
  assert.equal(source.exitCode, 1);
  assert.equal(source.stdout, '');
  assert.equal(
    source.stderr,
    'capricious-datasets: 2 files of src changed since the last refresh: run without --no-refresh\nsrc/gold/faq/corpus.ts\nsrc/silver/added.ts\n',
  );
});

void test('each file that does not declare what its layer holds is named, and nothing is refreshed', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/bronze/view.ts':
      "export { default } from '../silver/question-groups.ts';",
    'src/silver/forgotten.ts': 'export const view = 1;',
    'src/silver/throws.ts': "throw new Error('no key');",
    'src/gold/faq/helper.ts': 'export default () => 1;',
    'src/gold/faq/parts/deeper.ts': "throw new Error('never loaded');",
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 4 wrong declarations, so nothing is refreshed or built',
    'src/bronze/view.ts has 1 problem:',
    '- the default export is [View]; it must be a Connection of @eltjs/elt',
    'src/silver/forgotten.ts has 1 problem:',
    '- the default export is missing; it must be a derived dataset of @eltjs/elt, such as a View',
    'src/silver/throws.ts has 1 problem:',
    '- does not load: Error: no key',
    'src/gold/faq/helper.ts has 1 problem:',
    '- the default export is [Function: default]; it must be a DatasetBuilder, or a derived dataset of @eltjs/elt, such as a View',
    '',
  ]);
  await missing(join(project.path, 'output'));
});

void test('two declarations of one name are refused, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/again.ts': viewFile(
      'silver_question_groups',
      ['id'],
      'SELECT id FROM questions',
    ),
    'src/silver/corpus.ts': viewFile(
      'gold_faq_corpus',
      ['id'],
      'SELECT id FROM questions',
    ),
    'src/silver/loud.ts': viewFile(
      'GOLD_FAQ_QRELS',
      ['id'],
      'SELECT id FROM questions',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 3 wrong declarations, so nothing is refreshed or built',
    'src/silver/question-groups.ts has 1 problem:',
    '- the name "silver_question_groups" is the name of src/silver/again.ts too',
    'src/gold/faq/corpus.ts has 1 problem:',
    '- the name "gold_faq_corpus" is the name of src/silver/corpus.ts too',
    'src/gold/faq/qrels.ts has 1 problem:',
    '- the name "gold_faq_qrels" is the name of src/silver/loud.ts too, which writes it "GOLD_FAQ_QRELS": names that differ only in case are one name',
    '',
  ]);
  await missing(join(project.path, 'output'));
});

void test('two datasets of one name are refused, also in another case, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
    ...datasetFile(
      'second',
      "name: 'help-desk-second'",
      "name: 'help-desk-faq'",
    ),
    ...goldFolder('third'),
    ...datasetFile('third', "name: 'help-desk-third'", "name: 'Help-Desk-FAQ'"),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 2 wrong declarations, so nothing is refreshed or built',
    'src/gold/second/second.ts has 1 problem:',
    '- the name "help-desk-faq" is the name of src/gold/faq/faq.ts too',
    'src/gold/third/third.ts has 1 problem:',
    '- the name "Help-Desk-FAQ" is the name of src/gold/faq/faq.ts too, which writes it "help-desk-faq": names that differ only in case are one name',
    '',
  ]);
  await missing(join(project.path, 'output'));
});

void test('a dataset can have the name of a view that it reads', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...datasetFile('faq', "name: 'help-desk-faq'", "name: 'gold_faq_queries'"),
    'releases/gold_faq_queries/.gitkeep': '',
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  const { splits } = await lockIn(project.path, 'gold_faq_queries');
  assert.deepEqual(splits, { asked: { dev: 2, test: 1 } });
});

void test('two datasets that import one corpus are both built from it, and the view is refreshed once', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
    ...datasetFile('second', "'./corpus.ts'", "'../faq/corpus.ts'"),
  });
  await rm(join(project.path, 'src/gold/second/corpus.ts'));

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(
    run.stdout,
    /^1 connection, 6 derived datasets, 2 datasets to build\n/,
  );
  const locks = await Promise.all(
    ['help-desk-faq', 'help-desk-second'].map((name) =>
      lockIn(project.path, name),
    ),
  );
  const [first, other] = locks.map(
    ({ fingerprints }) => fingerprints['gold_faq_corpus'],
  );
  assert.match(String(first), /^[0-9a-f]{64}$/);
  assert.equal(other, first);
});

void test('two datasets of one repo are refused, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
  });
  const second = join(project.path, 'src/gold/second/second.ts');
  const text = await readFile(second, 'utf8');
  await writeFile(
    second,
    text.replace(
      "repo: 'example/help-desk-second'",
      "repo: 'example/help-desk-faq'",
    ),
  );

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.match(
    run.stderr,
    /src\/gold\/second\/second\.ts has 1 problem:\n- the repo "example\/help-desk-faq" is the repo of src\/gold\/faq\/faq\.ts too/,
  );
  await missing(join(project.path, 'output'));
});

void test('each view of a dataset that no file declares is refused by name, before a refresh, though the warehouse has an old copy of it', async () => {
  await using project = await datasetProject(faqProject);
  const declared = await capriciousDatasets(project.path, 'build').run();
  const parts = join(project.path, 'src/gold/faq/parts');
  await mkdir(parts);
  // A file one folder deeper is a helper, which the command does not load.
  for (const file of [
    'src/gold/faq/corpus.ts',
    'src/gold/faq/queries.ts',
    'src/gold/faq/qrels.ts',
    'src/silver/question-groups.ts',
  ]) {
    const view = await readFile(join(project.path, file), 'utf8');
    await rm(join(project.path, file));
    await writeFile(
      join(parts, basename(file)),
      view.replace(/'[./]+destination\.ts'/, "'../../../destination.ts'"),
    );
  }
  const faq = join(project.path, 'src/gold/faq/faq.ts');
  await writeFile(
    faq,
    (await readFile(faq, 'utf8'))
      .replaceAll("'./", "'./parts/")
      .replace('../../silver/', './parts/'),
  );

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(declared.exitCode, 0, declared.stderr);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  const undeclared = (view: string) =>
    `- it reads the view "${view}", which no file of src/silver or src/gold default-exports, so no refresh makes it: default-export it, or the dataset that it is a member of, from a file of src/silver or of a folder of src/gold`;
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 1 wrong declaration, so nothing is refreshed or built',
    'src/gold/faq/faq.ts has 4 problems:',
    undeclared('gold_faq_corpus'),
    undeclared('gold_faq_queries'),
    undeclared('gold_faq_qrels'),
    undeclared('silver_question_groups'),
    '',
  ]);
});

void test('linked groups refresh with the project and give a dataset its groups', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/question-articles.ts': questionArticles('..'),
    'src/silver/a-question.ts': questionLinks('./question-articles.ts'),
  });
  const faq = join(project.path, 'src/gold/faq/faq.ts');
  await writeFile(
    faq,
    (await readFile(faq, 'utf8'))
      .replace('import groups from', 'import linked from')
      .replace('question-groups.ts', 'a-question.ts')
      .replace('groups }),', 'groups: linked.groups }),'),
  );

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /^silver_linked_components: 1 computed, /m);
  const { fingerprints } = await lockIn(project.path, 'help-desk-faq');
  assert.ok('silver_linked_groups' in fingerprints);
});

void test('a battery that a project wrote gives a dataset its groups, and its own error refuses a wrong option', async () => {
  const silver = (separator: string) => `
    import { destination } from '../destination.ts';
    import { FirstWordGroups } from '../lib/first-word-groups.ts';

    export default new FirstWordGroups({
      into: destination,
      name: 'silver_first_words',
      separator: '${separator}',
    });
  `;
  await using project = await datasetProject({
    ...faqProject,
    // Two customers begin with one word, so their groups are not these.
    'src/bronze/help-desk.ts': faqProject['src/bronze/help-desk.ts'].replace(
      'cheaper plan',
      'forgot plan',
    ),
    'src/lib/first-word-groups.ts': `
      import { View } from '@eltjs/elt-sqlite';

      export class FirstWordGroups extends View {
        constructor({ into, name, separator }) {
          if (separator === '')
            throw new RangeError(\`The groups \${name} have an empty separator: give the text that ends a word.\`);
          super({
            into,
            name,
            description: 'Questions that begin with one word.',
            columns: { query_id: 'The question.', group_key: 'Its first word.' },
            sql: \`SELECT id AS query_id, substr(text, 1, instr(text || '\${separator}', '\${separator}') - 1) AS group_key FROM questions WHERE text <> ''\`,
          });
        }
      }
    `,
    'src/silver/question-groups.ts': silver(' '),
  });
  const build = () => capriciousDatasets(project.path, 'build').run();

  const built = await build();
  const sides = await Promise.all(
    ['dev', 'test'].map(async (split) => {
      const { queries } = await new MtebLayout({ subset: 'asked', split }).read(
        new DirFileSystem(join(project.path, 'output/help-desk-faq')),
      );
      return [...queries.keys()].toSorted();
    }),
  );
  await writeFile(
    join(project.path, 'src/silver/question-groups.ts'),
    silver(''),
  );
  const refused = await build();

  assert.equal(built.exitCode, 0, built.stderr);
  assert.deepEqual(sides, [['10', '12'], ['11']]);
  assert.equal(refused.exitCode, 1);
  assert.ok(
    refused.stderr.includes(
      'src/silver/question-groups.ts has 1 problem:\n- does not load: RangeError: The groups silver_first_words have an empty separator: give the text that ends a word.\n',
    ),
    refused.stderr,
  );
});

void test('a subset takes the view of a sample as it is, publishes the drawn queries and counts the others, and a sample with the salt of the roles has queries on both sides', async () => {
  // The ids decide the draw and the sides, so they are fixed: a sample whose
  // numbers were the hash of the roles would lie on dev alone.
  await using project = await datasetProject({
    ...faqProject,
    'src/bronze/help-desk.ts': faqProject['src/bronze/help-desk.ts'].replace(
      'questions: stream([',
      `questions: stream([
        ...Array.from({ length: 200 }, (_, index) => (
          { id: 'q' + index, customer: 'c' + index, text: 'question ' + index, article: '1' }
        )),`,
    ),
    'src/silver/question-groups.ts': viewFile(
      'silver_question_groups',
      ['query_id', 'group_key'],
      'SELECT id AS query_id, id AS group_key FROM questions',
    ),
    'src/gold/faq/sample.ts': sampleFile('gold_faq_sample', {
      from: './queries.ts',
      draw: 'new SampleSize({ rows: 20 })',
    }),
    ...datasetFile(
      'faq',
      "import queries from './queries.ts';",
      "import sample from './sample.ts';\nconst queries = sample.rows;",
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  const { splits, funnel } = await lockIn(project.path, 'help-desk-faq');
  const sides = await Promise.all(
    ['dev', 'test'].map(async (split) => {
      const { queries } = await new MtebLayout({ subset: 'asked', split }).read(
        new DirFileSystem(join(project.path, 'output/help-desk-faq')),
      );
      return [...queries.keys()];
    }),
  );
  using database = open(join(project.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  const drawn = database
    .prepare('SELECT _id FROM gold_faq_sample_rows WHERE reason IS NULL')
    .all()
    .map(({ _id }) => String(_id));
  assert.deepEqual(funnel, {
    gold_faq_sample_rows: { empty: 1, not_drawn: 183 },
  });
  assert.deepEqual(sides.flat().toSorted(), drawn.toSorted());
  assert.deepEqual(splits, {
    asked: { dev: sides[0]?.length, test: sides[1]?.length },
  });
  assert.ok(sides.every((side) => side.length > 0));
});

void test('a size over a cap builds on a new warehouse, though its file and the file of its reader sort before the cap', async () => {
  const total = sampleFile('silver_total', {
    from: './c-cap.ts',
    draw: 'new SampleSize({ rows: 1 })',
  })
    .replace('from: view', 'from: view.rows')
    .replace("salt: 'help-desk'", "salt: 'help-desk-total'");
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/a-reader.ts': viewFile(
      'silver_reader',
      ['_id', 'reason'],
      'SELECT _id, reason FROM silver_total_rows',
    ),
    'src/silver/b-total.ts': total,
    'src/silver/c-cap.ts': sampleFile('silver_cap', {
      from: './candidates.ts',
      draw: 'new SampleSize({ rows: 2 })',
    }),
    'src/silver/candidates.ts': candidates,
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 0, run.stderr);
  using database = open(join(project.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  assert.deepEqual(
    database
      .prepare(
        'SELECT count(*) AS drawn FROM silver_reader WHERE reason IS NULL',
      )
      .all()
      .map((row) => ({ ...row })),
    [{ drawn: 1 }],
  );
});

void test('a dataset that reads another view than the one that a file declares under its name is told which file', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...datasetFile('faq', "'./corpus.ts'", "'./parts/corpus.ts'"),
    'src/gold/faq/parts/corpus.ts': String(
      goldFolder('faq')['src/gold/faq/corpus.ts'],
    ).replace(/'[./]+destination\.ts'/, "'../../../destination.ts'"),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      'src/gold/faq/faq.ts has 1 problem:\n- it reads a view "gold_faq_corpus" that is not the one of src/gold/faq/corpus.ts: import it from there, or give one of the two another name\n',
    ),
    run.stderr,
  );
});

void test('two samples with one salt are refused, also with a view between them, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/candidates.ts': candidates,
    'src/silver/first.ts': sampleFile('silver_first', {
      from: './candidates.ts',
      draw: 'new SampleRate({ share: 0.5 })',
    }),
    'src/silver/between.ts': viewFile(
      'silver_between',
      ['_id', 'text', 'reason'],
      'SELECT _id, text, reason FROM silver_first_rows',
    ),
    'src/silver/second.ts': sampleFile('silver_second', {
      from: './between.ts',
      draw: 'new SampleSize({ rows: 1 })',
    }),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      'src/silver/second.ts has 1 problem:\n- the name "help-desk_numbers" is the name of src/silver/first.ts too\n',
    ),
    run.stderr,
  );
  await missing(join(project.path, 'output'));
});

void test('a view of linked groups that no file declares is refused by name', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/parts/question-articles.ts': questionArticles('../..'),
    'src/silver/a-question.ts': questionLinks('./parts/question-articles.ts'),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /: no such table: silver_question_articles/);
  await missing(join(project.path, 'output', 'help-desk-faq'));
});

void test('a view that is still read, and that no file declares any more, is refused with its reader, and so is --no-refresh after it', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/question-articles.ts': questionArticles('..'),
    'src/silver/article-sizes.ts': viewFile(
      'silver_article_sizes',
      ['group_key', 'size'],
      'SELECT group_key, count(*) AS size FROM Silver_Question_Articles GROUP BY group_key',
    ),
  });
  const command = (...args: string[]) =>
    capriciousDatasets(project.path, 'build', ...args).run();
  const declared = await command();
  await rm(join(project.path, 'src/silver/question-articles.ts'));

  const undeclared = await command();
  const again = await command('--no-refresh');

  assert.equal(declared.exitCode, 0, declared.stderr);
  assert.equal(undeclared.exitCode, 1);
  assert.equal(
    undeclared.stderr,
    'capricious-datasets: no file of src/silver or src/gold declares what the project reads, so no refresh makes it, and a build would read old rows:\n- "silver_question_articles", read by "silver_article_sizes"\ndefault-export each, or the dataset that it is a member of, from a file of src/silver, or stop reading it\n',
  );
  assert.equal(again.exitCode, 1);
  assert.match(again.stderr, /: the last refresh did not finish, /);
});

void test('a view of linked groups that no file declares any more is refused, though the warehouse has an old copy', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/question-articles.ts': questionArticles('..'),
    'src/silver/a-question.ts': questionLinks('./question-articles.ts'),
  });
  const declared = await capriciousDatasets(project.path, 'build').run();
  await rm(join(project.path, 'src/silver/question-articles.ts'));
  await mkdir(join(project.path, 'src/silver/parts'));
  await writeFile(
    join(project.path, 'src/silver/parts/question-articles.ts'),
    questionArticles('../..'),
  );
  await writeFile(
    join(project.path, 'src/silver/a-question.ts'),
    questionLinks('./parts/question-articles.ts'),
  );

  const undeclared = await capriciousDatasets(project.path, 'build').run();

  assert.equal(declared.exitCode, 0, declared.stderr);
  assert.equal(undeclared.exitCode, 1);
  assert.match(
    undeclared.stderr,
    /\n- "silver_question_articles", read by "silver_linked_links"\n/,
  );
});

void test('a file of gold in no folder of its own is refused, with the place to move it to', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/gold/lonely.ts': "export { default } from './faq/faq.ts';",
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      'src/gold/lonely.ts has 1 problem:\n- it is in no folder of its own: move it to src/gold/lonely/lonely.ts, or out of src/gold when it is a helper\n',
    ),
    run.stderr,
  );
  await missing(join(project.path, 'output'));
});

void test('a folder of gold that is a symbolic link is a folder of gold', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
  });
  const real = join(project.path, 'shared', 'gold', 'second');
  await mkdir(dirname(real), { recursive: true });
  await rename(join(project.path, 'src/gold/second'), real);
  await symlink(real, join(project.path, 'src/gold/second'), 'junction');
  await symlink(
    join(project.path, 'src/silver'),
    join(project.path, 'shared/silver'),
    'junction',
  );
  await symlink(
    join(project.path, 'src/destination.ts'),
    join(project.path, 'shared/destination.ts'),
  );

  const built = await capriciousDatasets(project.path, 'build').run();
  await appendFile(join(real, 'corpus.ts'), '// new\n');
  const changed = await capriciousDatasets(
    project.path,
    'build',
    '--no-refresh',
  ).run();

  assert.equal(built.exitCode, 0, built.stderr);
  assert.match(built.stdout, /\n2 built, 0 failed\n$/);
  assert.equal(changed.exitCode, 1);
  assert.match(changed.stderr, /\nsrc\/gold\/second\/corpus\.ts\n$/);
});

void test('one view that two files bring is refused, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
    'src/gold/second/corpus.ts': "export { default } from '../faq/corpus.ts';",
    'src/silver/again.ts': "export { default } from './question-groups.ts';",
    'src/silver/own.ts': viewFile(
      'silver_own',
      ['id'],
      'SELECT id FROM articles',
    ),
    'src/silver/pair.ts': `
      import { CompositeDataset } from '@eltjs/elt';

      import own from './own.ts';

      class Pair extends CompositeDataset {
        name = 'silver_pair';
        members = [own];
      }
      export default new Pair();
    `,
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 3 wrong declarations, so nothing is refreshed or built',
    'src/silver/pair.ts has 1 problem:',
    '- it brings "silver_own", which src/silver/own.ts brings too: keep it in one of the two',
    'src/silver/question-groups.ts has 1 problem:',
    '- it brings "silver_question_groups", which src/silver/again.ts brings too: keep it in one of the two',
    'src/gold/second/corpus.ts has 1 problem:',
    '- it brings "gold_faq_corpus", which src/gold/faq/corpus.ts brings too: keep it in one of the two',
    '',
  ]);
  await missing(join(project.path, 'output'));
});

void test('a declaration made with another copy of a package is refused, and the text names npm ls', async () => {
  const elt = '../../elt-copy/node_modules/@eltjs/elt-sqlite/dist/index.js';
  await using project = await datasetProject({
    ...faqProject,
    'src/copied/destination.ts': faqProject['src/destination.ts'].replace(
      '@eltjs/elt-sqlite',
      elt,
    ),
    'src/silver/copied.ts': viewFile(
      'silver_copied',
      ['id'],
      'SELECT id FROM articles',
      '../copied',
    ).replace('@eltjs/elt-sqlite', elt),
  });
  const faq = join(project.path, 'src/gold/faq/faq.ts');
  await writeFile(
    faq,
    (await readFile(faq, 'utf8')).replace(
      '@capricious/datasets',
      '../../../datasets-copy/dist/index.js',
    ),
  );
  for (const [name, folder] of [
    ['@eltjs/elt', 'elt-copy/node_modules/@eltjs/elt'],
    ['@eltjs/elt-sqlite', 'elt-copy/node_modules/@eltjs/elt-sqlite'],
    ['@capricious/datasets', 'datasets-copy'],
  ] as const)
    await cp(
      dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`))),
      join(project.path, folder),
      {
        recursive: true,
        filter: (path) => !/\/(?:src|docs|node_modules)$/.test(path),
      },
    );

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.stderr.split('\n'), [
    'capricious-datasets: the project has 2 wrong declarations, so nothing is refreshed or built',
    'src/silver/copied.ts has 1 problem:',
    '- the default export is [View] of another copy of @eltjs/elt than the one that this command uses: npm ls @eltjs/elt lists the copies, and only one can stay',
    'src/gold/faq/faq.ts has 1 problem:',
    '- the default export is [DatasetBuilder] of another copy of @capricious/datasets than the one that this command uses: npm ls @capricious/datasets lists the copies, and only one can stay',
    '',
  ]);
  await missing(join(project.path, 'output'));
});

void test('declarations that write two warehouses are refused, and both files are named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/other/destination.ts': `
      import { SQLiteDestination } from '@eltjs/elt-sqlite';
      export const destination = new SQLiteDestination({ path: 'output/other.sqlite' });`,
    'src/silver/stray.ts': viewFile(
      'silver_stray',
      ['id'],
      'SELECT id FROM questions',
      '../other',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      `src/silver/stray.ts has 1 problem:\n- it writes ${join(project.path, 'output/other.sqlite')}, and src/bronze/help-desk.ts writes ${join(project.path, 'output/warehouse.sqlite')}`,
    ),
    run.stderr,
  );
  await missing(join(project.path, 'output'));
});

void test('linked groups of a view of another warehouse are refused, and the file of the view is named', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/other/destination.ts': `
      import { SQLiteDestination } from '@eltjs/elt-sqlite';
      export const destination = new SQLiteDestination({ path: 'output/other.sqlite' });`,
    'src/silver/question-articles.ts': questionArticles('..'),
    'src/silver/question-tickets.ts': viewFile(
      'silver_question_tickets',
      ['query_id', 'group_key'],
      "SELECT 'q1' AS query_id, 't1' AS group_key",
      '../other',
    ),
    'src/silver/linked.ts': `
      import { LinkedGroups } from '@capricious/datasets/linked-groups';

      import articles from './question-articles.ts';
      import tickets from './question-tickets.ts';

      export default new LinkedGroups({
        name: 'silver_linked',
        description: 'Questions that share an article or a ticket.',
        from: [articles, tickets],
      });
    `,
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.ok(
    run.stderr.includes(
      `src/silver/question-tickets.ts has 1 problem:\n- it writes ${join(project.path, 'output/other.sqlite')}, and src/bronze/help-desk.ts writes ${join(project.path, 'output/warehouse.sqlite')}`,
    ),
    run.stderr,
  );
  await missing(join(project.path, 'output'));
});

void test('a failed copy builds nothing, also when the tables of an earlier run are there', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'down.env': 'HELP_DESK=down\n',
  });
  const first = await capriciousDatasets(project.path, 'build').run();
  assert.equal(first.exitCode, 0, first.stderr);
  await rm(join(project.path, 'output', 'help-desk-faq'), { recursive: true });

  const run = await capriciousDatasets(
    project.path,
    'build',
    '--env-file',
    'down.env',
  ).run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    'capricious-datasets: the refresh failed, so no dataset is built: The following copies did not load completely: articles, questions: the help desk is down\n',
  );
  await missing(join(project.path, 'output', 'help-desk-faq'));
});

void test('a dataset that is refused does not stop the next one, and the command exits 1', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('broken', "'no-article'"),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.match(
    run.stderr,
    /^capricious-datasets: help-desk-broken: Dataset help-desk-broken is refused, and nothing is written\.\nmissing-or-doubled-row: 3\n/,
  );
  assert.doesNotMatch(run.stderr, /^ +at /m);
  assert.match(run.stdout, /\n1 built, 1 failed\n$/);
  assert.deepEqual(
    (await readdir(join(project.path, 'output'))).filter((name) =>
      name.startsWith('help-desk-'),
    ),
    ['help-desk-faq'],
  );
});

void test('a name builds only its dataset', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
  });

  const run = await capriciousDatasets(
    project.path,
    'build',
    'help-desk-second',
  ).run();

  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /\n1 built, 0 failed\n$/);
  await lockIn(project.path, 'help-desk-second');
  await missing(join(project.path, 'output', 'help-desk-faq'));
});

void test('a name that no dataset has is a wrong command line, which says the names there are', async () => {
  await using project = await datasetProject({
    ...faqProject,
    ...goldFolder('second'),
  });

  const run = await capriciousDatasets(project.path, 'build', 'faq').run();

  assert.equal(run.exitCode, 2);
  assert.match(
    run.stderr,
    /^capricious-datasets: the project has no dataset faq; it has: help-desk-faq, help-desk-second\n\nUsage: /,
  );
  await missing(join(project.path, 'output'));
});

void test.each(
  [
    { args: [], message: 'give a command' },
    { args: ['draft'], message: 'unknown command "draft"' },
    { args: ['build', '--json'], message: "Unknown option '--json'" },
    {
      args: ['build', '--root', 'nowhere'],
      message: '--root nowhere does not exist',
    },
    {
      args: ['build', '--root', 'a-file'],
      message: '--root a-file is not a folder',
    },
  ],
  ({ args, message }) =>
    test(`a wrong command line exits 2: ${message}`, async () => {
      await using project = await datasetProject({ 'a-file': '' });

      const run = await capriciousDatasets(project.path, ...args).run();

      assert.equal(run.exitCode, 2);
      assert.ok(
        run.stderr.startsWith(`capricious-datasets: ${message}`),
        run.stderr,
      );
    }),
);

void test('a server that a declaration leaves open does not hang the command, which names it and keeps the exit code of the work', async (t) => {
  const open = `
    import { createServer } from 'node:net';
    createServer().listen(0, '127.0.0.1');
  `;
  await using built = await datasetProject({
    ...faqProject,
    'src/destination.ts': `${open}${faqProject['src/destination.ts']}`,
  });
  await using refused = await datasetProject({
    ...faqProject,
    'src/silver/throws.ts': `${open} throw new Error('no key');`,
  });

  const command = (root: string) =>
    capriciousDatasets(root, 'build').run({
      signal: t.signal,
    });
  const [done, failed] = await Promise.all([
    command(built.path),
    command(refused.path),
  ]);

  const left =
    'capricious-datasets: the work is done, and the process ends with this still open: TCPServerWrap\n';
  assert.equal(done.stderr, left);
  assert.equal(done.exitCode, 0);
  assert.ok(failed.stderr.endsWith(`no key\n${left}`), failed.stderr);
  assert.equal(failed.exitCode, 1);
});

void test('a declaration that ends the process does not end the command with 0', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/ends.ts': 'process.exit(0);',
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.exitCode, 1);
  assert.equal(
    run.stderr,
    'capricious-datasets: the process ended before the work did: a declaration calls process.exit, or awaits what never comes\n',
  );
});

void test('a closed stdout ends the command quietly, and not with 0', async () => {
  await using project = await datasetProject(faqProject);
  const command = spawn(process.execPath, [bin, 'build'], {
    cwd: project.path,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  command.stdout.destroy();

  const [stderr] = await Promise.all([
    text(command.stderr),
    once(command, 'exit'),
  ]);

  assert.equal(stderr, '');
  assert.equal(command.exitCode, 1);
});

void test('SIGINT ends the command while the declarations load', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/slow.ts': `
      import { writeFile } from 'node:fs/promises';
      import { setTimeout } from 'node:timers/promises';

      console.log('loading');
      await setTimeout(5000);
      await writeFile('loaded', '');
    `,
  });
  await using command = await capriciousDatasets(project.path, 'build').start({
    ready: { line: 'loading' },
  });

  command.signal('SIGINT');
  const end = await command.ended;

  assert.deepEqual(end, { signal: 'SIGINT' });
  assert.equal(
    command.stderrTail().trim(),
    'capricious-datasets: The process received SIGINT',
  );
  await missing(join(project.path, 'loaded'));
});

void test('SIGINT stops a copy that runs, builds nothing and ends the command by the signal', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/bronze/slow.ts': `
      import { writeFile } from 'node:fs/promises';
      import { setTimeout } from 'node:timers/promises';

      import { Connection, Copy, IterableSource } from '@eltjs/elt';

      import { destination } from '../destination.ts';

      const source = new IterableSource({
        identity: 'slow',
        streams: {
          rows: {
            description: 'Rows.',
            jsonSchema: {
              type: 'object',
              description: 'A row.',
              properties: { id: { type: 'string', description: 'The id.' } },
              required: ['id'],
            },
            primaryKey: ['id'],
            snapshot: async function* ({ signal }) {
              console.log('copying');
              await setTimeout(5000, undefined, { signal });
              await writeFile('copied', '');
              yield { id: '1' };
            },
          },
        },
      });

      export default new Connection({
        name: 'slow',
        source,
        destination,
        steps: [
          new Copy(source.streams.rows, destination.table('slow'), {
            id: 'slow',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      });
    `,
  });
  await using command = await capriciousDatasets(project.path, 'build').start({
    ready: { line: 'copying' },
  });

  command.signal('SIGINT');
  const end = await command.ended;

  assert.deepEqual(end, { signal: 'SIGINT' });
  assert.equal(
    command.stderrTail().trim(),
    'capricious-datasets: The process received SIGINT',
  );
  await missing(join(project.path, 'copied'));
  await missing(join(project.path, 'output', 'help-desk-faq'));
});

void test('a table refreshes after what it reads, whatever the names of the files are', async () => {
  const loud = (name: string, view: string) => `
    import { RowRule } from '@eltjs/elt';
    import { ComputedDataset } from '@eltjs/elt-sqlite';

    import { destination } from '../destination.ts';
    import view from './${view}';

    export default new ComputedDataset({
      into: destination,
      name: '${name}',
      description: 'The titles.',
      from: [view],
      compute: new RowRule({
        madeBy: '${name}',
        key: { name: 'article', description: 'The article.', columns: ['id'] },
        reads: { id: 'text', title: 'text' },
        output: { loud: { type: 'text', description: 'The title.' } },
        compute: ({ title }) => ({ value: { loud: title.toUpperCase() } }),
      }),
    });
  `;
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/a-second.ts': loud('silver_second', 'b-view.ts'),
    'src/silver/b-view.ts': viewFile(
      'silver_view',
      ['id', 'title'],
      'SELECT article AS id, loud AS title FROM silver_first',
    ),
    'src/silver/c-first.ts': loud('silver_first', 'd-titles.ts'),
    'src/silver/d-titles.ts': viewFile(
      'silver_titles',
      ['id', 'title'],
      'SELECT id, title FROM articles',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.stderr, '');
  assert.equal(run.exitCode, 0);
  assert.match(run.stdout, /^silver_second: 2 computed, 0 empty, 0 failed$/m);
});

void test('a composite dataset in silver refreshes with its members, and a gold view reads one of them', async () => {
  await using project = await datasetProject({
    ...faqProject,
    'src/silver/pair.ts': `
      import { CompositeDataset } from '@eltjs/elt';
      import { View } from '@eltjs/elt-sqlite';

      import { destination } from '../destination.ts';

      const view = (name, from) =>
        new View({
          into: destination,
          name,
          description: 'The titles.',
          columns: { id: 'The article.', title: 'The title.' },
          sql: \`SELECT id, title FROM \${from}\`,
        });

      class Pair extends CompositeDataset {
        name = 'silver_pair';
        members = [view('silver_left', 'articles'), view('silver_right', 'silver_left')];
      }
      export default new Pair();
    `,
    'src/gold/faq/corpus.ts': viewFile(
      'gold_faq_corpus',
      ['_id', 'title', 'text'],
      'SELECT id AS _id, NULL AS title, title AS text FROM silver_right',
      '../..',
    ),
  });

  const run = await capriciousDatasets(project.path, 'build').run();

  assert.equal(run.stderr, '');
  assert.equal(run.exitCode, 0);
  assert.match(
    run.stdout,
    /^1 connection, 6 derived datasets, 1 dataset to build$/m,
  );
});
