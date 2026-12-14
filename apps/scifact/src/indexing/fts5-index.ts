import type { DatabaseSync } from 'node:sqlite';

import type { TemporaryDirectory } from '@zukhruf/fs';
import {
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

export class Fts5Index implements AsyncDisposable {
  readonly keywordIndex: SqliteKeywordIndex;
  readonly #database: DatabaseSync;
  readonly #folder: TemporaryDirectory;

  constructor({
    database,
    folder,
  }: {
    readonly database: DatabaseSync;
    readonly folder: TemporaryDirectory;
  }) {
    this.#database = database;
    this.#folder = folder;
    this.keywordIndex = new SqliteKeywordIndex({
      store: new SqlitePassageStore({
        database,
        passages: 'passages',
        metadata: (columns) => columns,
      }),
      table: 'passages_fts',
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#database.close();
    await this.#folder[Symbol.asyncDispose]();
  }
}
