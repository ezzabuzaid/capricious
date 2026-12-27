import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

const repo = new URL('../../../../', import.meta.url);
export const bin = fileURLToPath(
  new URL('packages/datasets/bin/capricious-datasets.js', repo),
);

const destination = `
import { SQLiteDestination } from '@eltjs/elt-sqlite';

export const destination = new SQLiteDestination({ path: 'output/warehouse.sqlite' });
`;

const helpDesk = `
import { Connection, Copy, IterableSource } from '@eltjs/elt';

import { destination } from '../destination.ts';

const text = { type: 'string', description: 'A text.' };
const stream = (rows) => ({
  description: 'Rows of the help desk.',
  jsonSchema: {
    type: 'object',
    description: 'A row.',
    properties: Object.fromEntries(Object.keys(rows[0]).map((name) => [name, text])),
    required: Object.keys(rows[0]),
  },
  primaryKey: ['id'],
  snapshot: () => {
    if (process.env.HELP_DESK === 'down') throw new Error('the help desk is down');
    return rows;
  },
});
const source = new IterableSource({
  identity: 'help-desk',
  streams: {
    articles: stream([
      { id: '1', title: 'Reset your password' },
      { id: '2', title: 'Change your plan' },
    ]),
    questions: stream([
      { id: '10', customer: 'ann', text: 'forgot password', article: '1' },
      { id: '11', customer: 'ann', text: 'cannot log in', article: '1' },
      { id: '12', customer: 'gus', text: 'cheaper plan', article: '2' },
      { id: '13', customer: 'hana', text: '', article: '2' },
    ]),
  },
});
const mode = { syncMode: 'incremental', destinationSyncMode: 'append_dedup' };

export default new Connection({
  name: 'help-desk',
  source,
  destination,
  steps: ['articles', 'questions'].map(
    (id) => new Copy(source.streams[id], destination.table(id), { id, ...mode }),
  ),
});
`;

/** A file that default-exports a View. */
export function viewFile(
  name: string,
  columns: readonly string[],
  sql: string,
  up = '..',
): string {
  return `
import { View } from '@eltjs/elt-sqlite';

import { destination } from '${up}/destination.ts';

export default new View({
  into: destination,
  name: '${name}',
  description: 'A view.',
  columns: ${JSON.stringify(Object.fromEntries(columns.map((column) => [column, 'A column.'])))},
  sql: ${JSON.stringify(sql)},
});
`;
}

/** The folder of one dataset in gold, whose answers name the given article. */
export function goldFolder(
  name: string,
  article = 'article',
): Record<string, string> {
  const view = (table: string, columns: readonly string[], sql: string) =>
    viewFile(`gold_${name}_${table}`, columns, sql, '../..');
  return {
    [`src/gold/${name}/corpus.ts`]: view(
      'corpus',
      ['_id', 'title', 'text'],
      'SELECT id AS _id, NULL AS title, title AS text FROM articles',
    ),
    [`src/gold/${name}/queries.ts`]: view(
      'queries',
      ['_id', 'text', 'at', 'reason'],
      `SELECT id AS _id, text, '2026-12-01T09:00:00Z' AS at,
        CASE WHEN text = '' THEN 'empty' END AS reason FROM questions`,
    ),
    [`src/gold/${name}/qrels.ts`]: view(
      'qrels',
      ['query-id', 'corpus-id', 'score'],
      `SELECT id AS "query-id", ${article} AS "corpus-id", 1 AS score
        FROM questions WHERE text <> ''`,
    ),
    [`src/gold/${name}/${name}.ts`]: `
import { Corpus, DatasetBuilder, GroupRoles, Split, Subset } from '@capricious/datasets';

import groups from '../../silver/question-groups.ts';
import corpus from './corpus.ts';
import qrels from './qrels.ts';
import queries from './queries.ts';

export default new DatasetBuilder({
  name: 'help-desk-${name}',
  roles: new GroupRoles({ salt: 'help-desk', devShare: 0.5, groups }),
  subsets: [
    new Subset({
      name: 'asked',
      corpus: new Corpus({ view: corpus }),
      queries,
      qrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'example/help-desk-${name}',
});
`,
    [`src/gold/${name}/card.md`]: `# ${name}\n`,
    [`releases/help-desk-${name}/.gitkeep`]: '',
  };
}

export const faqProject = {
  'src/destination.ts': destination,
  'src/bronze/help-desk.ts': helpDesk,
  'src/silver/question-groups.ts': viewFile(
    'silver_question_groups',
    ['query_id', 'group_key'],
    'SELECT id AS query_id, customer AS group_key FROM questions',
  ),
  ...goldFolder('faq'),
};

/**
 * A folder with the files of a project, removed on disposal. Its declarations
 * import the packages of this repo, which Node finds through node_modules.
 */
export async function datasetProject(files: Readonly<Record<string, string>>) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await new TemporaryFiles().directory('capricious-datasets-', { files }),
  );
  await symlink(
    fileURLToPath(new URL('node_modules', repo)),
    join(folder.path, 'node_modules'),
    'junction',
  );
  resources.move();
  return folder;
}

/** The command as its bin runs it, in a process of its own. */
export function capriciousDatasets(cwd: string, ...args: readonly string[]) {
  return new Command(process.execPath, [bin, ...args], {
    cwd,
    env: process.env,
    clock: globalThis,
  });
}
