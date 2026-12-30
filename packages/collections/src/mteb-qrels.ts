import {
  type Qrels,
  QrelsBuilder,
  RefusedDataError,
} from '@zukhruf/evals/ranking';
import type { FileSystem } from '@zukhruf/fs';

import { RefusedQrelsError } from './errors.ts';
import type { RowFile } from './row-file.ts';

/** The qrels of a Hugging Face retrieval dataset from the rows of their files. */
export async function readQrels(
  fileSystem: FileSystem,
  files: readonly RowFile[],
): Promise<Qrels> {
  const qrels = new QrelsBuilder();
  for (const file of files)
    for await (const { row } of file.rows(fileSystem)) qrels.add(row);
  // A refused row names its file, and the builder knows none.
  try {
    return qrels.build();
  } catch (error) {
    if (!(error instanceof RefusedDataError)) throw error;
    throw new RefusedQrelsError(
      files.map(({ name }) => name),
      error,
    );
  }
}
