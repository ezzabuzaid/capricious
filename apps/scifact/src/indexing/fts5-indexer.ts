import { join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { SqliteDeclaration } from '@zukhruf/schema-drift/sqlite';
import { open } from '@zukhruf/sqlite-open';
import { transaction } from '@zukhruf/sqlite-transaction';

import type { Topics } from '@capricious/collections';

import { Fts5Index } from './fts5-index.ts';

export class Fts5Indexer {
  readonly #passages: SqliteDeclaration;

  constructor({
    tokenize,
  }: {
    readonly tokenize: 'porter unicode61' | 'unicode61';
  }) {
    this.#passages = new SqliteDeclaration(
      [
        'CREATE TABLE passages (rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, source TEXT NOT NULL, seq INTEGER NOT NULL, start INTEGER NOT NULL, "end" INTEGER NOT NULL, text TEXT NOT NULL)',
        `CREATE VIRTUAL TABLE passages_fts USING fts5(text, content = 'passages', content_rowid = 'rowid', tokenize = '${tokenize}')`,
      ],
      { name: '@retrieval-eval/scifact/passages' },
    );
  }

  async index(collection: Topics): Promise<Fts5Index> {
    const folder = await new TemporaryFiles().directory('fts5-index-');
    // SqliteKeywordIndex loads @zukhruf/retrieval's native scoring into this
    // connection, so it must allow extensions.
    const database = open(join(folder.path, 'passages.sqlite'), {
      allowExtension: true,
    });
    this.#passages.apply(database, { rows: 'replace' });
    // Read before the transaction: a corpus gives its documents from disk,
    // one await at a time, and the transaction runs in one synchronous call.
    const documents = await Array.fromAsync(collection.corpus);
    const insert = database.prepare(
      'INSERT INTO passages (id, source, seq, start, "end", text) VALUES (?, ?, 0, 0, ?, ?)',
    );
    transaction(
      database,
      () => {
        for (const [id, { title, text }] of documents) {
          const body = [title, text].filter(Boolean).join(' ');
          insert.run(id, id, body.length, body);
        }
      },
      { mode: 'immediate' },
    );
    database.exec("INSERT INTO passages_fts (passages_fts) VALUES ('rebuild')");
    return new Fts5Index({ database, folder });
  }
}
