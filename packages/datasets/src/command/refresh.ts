import { chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  DerivedDatasetError,
  DerivedDatasetsError,
  Pipeline,
  PipelineError,
} from '@eltjs/elt';
import {
  SQLiteSyncHistory,
  type SQLiteTable,
  readDerivedStatus,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';

import type { Project } from './project.ts';
import { RefreshError } from './refresh-error.ts';
import { RefreshMark, type SourceHashes } from './refresh-mark.ts';

/**
 * Copies every source and refreshes every table, or rejects. The sources are
 * those of the project, as they were before it was loaded.
 */
export async function refresh(
  project: Project,
  sources: SourceHashes,
  signal: AbortSignal,
): Promise<void> {
  const pipeline = new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: project.connections,
    derived: project.derived,
    admission: new SemaphoreSlim(1),
  });
  const mark = new RefreshMark(project.warehouse);
  await mark.remove();
  await prepare(project.warehouse);
  const copied = await run(pipeline, signal);
  // A run that a signal stopped can resolve, with tables that it left out.
  signal.throwIfAborted();
  await mark.write(sources);
  for (const { copy, count, deleted } of copied)
    console.log(`${copy.from.name}: ${count} written, ${deleted} deleted`);

  const statuses = new Map(
    readDerivedStatus(project.warehouse).datasets.map((status) => [
      status.dataset,
      status,
    ]),
  );
  for (const { name } of pipeline.derived) {
    const status = statuses.get(name);
    if (status !== undefined && 'inputs' in status)
      console.log(
        `${name}: ${status.computed} computed, ${status.empty} empty, ${status.failed} failed`,
      );
  }
}

// Bronze can hold private rows. mkdir sets the mode only on a folder that it
// makes, so chmod closes one that is there.
async function prepare(path: string): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  using database = open(path);
  warehouse.apply(database, { rows: 'keep' });
}

async function run(pipeline: Pipeline<SQLiteTable>, signal: AbortSignal) {
  try {
    return await pipeline.run({ signal });
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof PipelineError ||
      error instanceof DerivedDatasetError ||
      error instanceof DerivedDatasetsError
    )
      throw new RefreshError(
        `the refresh failed, so no dataset is built: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
}
