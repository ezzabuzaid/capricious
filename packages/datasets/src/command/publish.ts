import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  DirFileSystem,
  type TemporaryDirectory,
  TemporaryFiles,
  createExclusive,
  isMissingFileError,
} from '@zukhruf/fs';
import { ExitError } from '@zukhruf/process';

import type { DatasetBuilder } from '../dataset-builder.ts';
import { type Draft, lockPath, readDraft } from '../release/draft.ts';
import {
  type HfDatasetInfo,
  hfDatasetInfo,
} from '../release/hf-dataset-info.ts';
import { hfDownload } from '../release/hf-download.ts';
import { hfUpload } from '../release/hf-upload.ts';
import {
  card,
  findDifferences,
  hashFile,
  lockedFiles,
} from '../release/published-copy.ts';
import {
  type ReleaseRecord,
  compareReleases,
  readRecords,
} from '../release/release-record.ts';
import { countsText } from './counts-text.ts';
import { PublishError } from './publish-error.ts';

/**
 * Prints the plan of the upload of the draft to huggingface.co. With `yes` it
 * uploads the draft, reads it back and writes its record.
 */
export async function publish(
  { name, repo }: DatasetBuilder,
  { yes }: { yes: boolean },
  signal: AbortSignal,
): Promise<void> {
  // An upload cannot be taken back, so everything that can refuse it is asked
  // before it.
  refuseOtherServer();
  const folder = join('output', name);
  const releases = join('releases', name);
  const draft = await readBuiltDraft(folder);
  // A build can replace the folder at any time, so the check, the plan and the
  // upload are of one copy.
  await using copy = await copyDraft(folder, draft);
  await checkCopy(copy.path, draft, folder);
  const { release, digest } = draft.lock;
  const records = await readRecords(releases);
  const published = records.find(({ lock }) => lock.digest === digest);
  if (published !== undefined) {
    console.log(`${name} ${release} is published: ${repo}@${published.commit}`);
    return;
  }
  const newest = records.at(-1);
  checkFollows(draft, newest, releases);

  const head = await readHead(repo, signal);
  const replaces = await checkHead(
    repo,
    head,
    { draft, newest, releases },
    signal,
  );

  const deletes = droppedFiles(draft, newest, head);
  console.log(planText(name, repo, { draft, head, deletes, replaces }));
  if (!yes) {
    console.log('Nothing is uploaded. Run it again with --yes to publish.');
    return;
  }
  await hfUpload(
    { repo, folder: copy.path, message: release, deletes },
    process.env,
    signal,
  );
  const commit = await readBack(repo, draft, signal);
  const record = join(releases, `${release}.json`);
  await writeRecord(record, { commit, lock: draft.lock }, repo);
  console.log(
    [
      `  published https://huggingface.co/datasets/${repo}/commit/${commit}`,
      `  wrote ${record}: commit it to git`,
      `  a consumer reads ${repo}@${commit}`,
    ].join('\n'),
  );
}

function refuseOtherServer(): void {
  const { HF_ENDPOINT: endpoint, HUGGINGFACE_CO_STAGING: staging } =
    process.env;
  if (
    endpoint !== undefined &&
    !/^https:\/\/huggingface\.co\/?$/.test(endpoint)
  )
    throw otherServer(`HF_ENDPOINT is ${JSON.stringify(endpoint)}`);
  if (staging !== undefined && staging !== '0')
    throw otherServer(`HUGGINGFACE_CO_STAGING is ${JSON.stringify(staging)}`);
}

function otherServer(setting: string): PublishError {
  return new PublishError(
    `${setting}, and publish uploads to https://huggingface.co alone: unset it, or run capricious-datasets stage for a trial`,
  );
}

async function readBuiltDraft(folder: string): Promise<Draft> {
  const draft = await readDraft(folder);
  if (typeof draft === 'string')
    throw new PublishError(`${draft}: run capricious-datasets build first`);
  return draft;
}

/** A folder with the files that the lock names, but those that are missing. */
async function copyDraft(
  folder: string,
  { lock, lockText }: Draft,
): Promise<TemporaryDirectory> {
  const files: Record<string, string | Uint8Array> = { [lockPath]: lockText };
  for (const path of lockedFiles(lock).keys())
    try {
      files[path] = await readFile(join(folder, path));
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
  return await new TemporaryFiles().directory('capricious-datasets-publish-', {
    files,
  });
}

async function checkCopy(
  copy: string,
  draft: Draft,
  folder: string,
): Promise<void> {
  const differences = await findDifferences(
    new DirFileSystem(copy),
    draft.files,
  );
  if (differences.length === 0) return;
  const changes = differences.map(({ path, found }) =>
    found === undefined ? `${path} is missing` : `${path} is changed`,
  );
  throw new PublishError(
    `${folder} is not as the build wrote it (${changes.join(', ')}): run capricious-datasets build first`,
  );
}

/** Refuses a draft that was built without the newest frozen release, or of older data. */
function checkFollows(
  { lock: { release, previous } }: Draft,
  newest: ReleaseRecord | undefined,
  releases: string,
): void {
  if (newest === undefined) {
    if (previous !== null)
      throw new PublishError(
        `the draft was built after a release that ${releases} does not have: take its record from git, or run capricious-datasets build first`,
      );
    return;
  }
  if (previous !== newest.lock.digest)
    throw new PublishError(
      `the draft was built without ${newest.lock.release}, the newest release of ${releases}: run capricious-datasets build first`,
    );
  // The newest record is the last by its name, so an older name would hide
  // this release from every later run.
  if (compareReleases(release, newest.lock.release) <= 0)
    throw new PublishError(
      `the draft ${release} is of older data than ${newest.lock.release}, the newest release of ${releases}: run capricious-datasets build with a refresh first`,
    );
}

async function readRepository(
  repo: string,
  signal: AbortSignal,
): Promise<HfDatasetInfo> {
  const info = await hfDatasetInfo(repo, signal);
  if (info.id !== repo)
    throw new PublishError(
      `${repo} is ${info.id} on Hugging Face now: name that repo in the declaration`,
    );
  return info;
}

async function readHead(
  repo: string,
  signal: AbortSignal,
): Promise<HfDatasetInfo> {
  try {
    return await readRepository(repo, signal);
  } catch (error) {
    if (!(error instanceof ExitError)) throw error;
    throw new PublishError(
      `${error.message}\nif the repository is not there, make a private one first: hf repos create ${repo} --repo-type dataset --private`,
      { cause: error },
    );
  }
}

/**
 * Refuses a repository whose release at the head is not the newest one of the
 * records. Gives a line for each file that the upload replaces and that is not
 * of that release.
 */
async function checkHead(
  repo: string,
  { sha, files }: HfDatasetInfo,
  {
    draft,
    newest,
    releases,
  }: {
    draft: Draft;
    newest: ReleaseRecord | undefined;
    releases: string;
  },
  signal: AbortSignal,
): Promise<string[]> {
  if (!files.has(lockPath)) {
    if (newest === undefined)
      return [...draft.files.keys()]
        .filter((path) => files.has(path))
        .map((path) => `replace ${path}`);
    throw new PublishError(
      `${repo}@${sha} has no ${lockPath}, and ${releases} has the release ${newest.lock.release}: put the files of ${repo}@${newest.commit} back first`,
    );
  }
  const head = await hfDownload(repo, sha, [lockPath, card], { signal });
  const found = await hashFile(head, lockPath);
  // The upload of a run that stopped before it wrote the record.
  if (found === draft.lockHash) return [];
  // By its bytes: the format of a published lock can be an older one.
  if (
    newest === undefined ||
    found !== (await hashRecordedLock(repo, newest.commit, signal))
  )
    throw new PublishError(
      `${repo}@${sha} holds a release that ${releases} has no record of: take the record from git, and run capricious-datasets build again; when no machine has it, see 'A release that no record names' in the README of @capricious/datasets`,
    );
  const { release, card: released } = newest.lock;
  return files.has(card) && (await hashFile(head, card)) !== released
    ? [`replace ${card}, which was changed after ${release}`]
    : [];
}

async function hashRecordedLock(
  repo: string,
  commit: string,
  signal: AbortSignal,
): Promise<string> {
  const files = await hfDownload(repo, commit, [lockPath], { signal });
  const found = await hashFile(files, lockPath);
  if (found === undefined)
    throw new PublishError(
      `${repo}@${commit} has no ${lockPath}, so it is no release: correct the commit of its record`,
    );
  return found;
}

/** The files of the newest release that the draft does not have, and the head still has. */
function droppedFiles(
  draft: Draft,
  newest: ReleaseRecord | undefined,
  head: HfDatasetInfo,
): string[] {
  if (newest === undefined) return [];
  return [...lockedFiles(newest.lock).keys()].filter(
    (path) => !draft.files.has(path) && head.files.has(path),
  );
}

function planText(
  name: string,
  repo: string,
  {
    draft: { lock, files },
    head,
    deletes,
    replaces,
  }: {
    draft: Draft;
    head: HfDatasetInfo;
    deletes: readonly string[];
    replaces: readonly string[];
  },
): string {
  const lines = [
    ...Object.entries(lock.splits).map(
      ([subset, queries]) => `${subset}: ${countsText(queries)}`,
    ),
    `digest ${lock.digest}`,
    `${files.size} files to upload, ${deletes.length} to delete`,
    ...deletes.map((path) => `delete ${path}`),
    ...replaces,
  ];
  return [
    `${name} ${lock.release} -> ${repo} (${head.private ? 'private' : 'public'})`,
    ...lines.map((line) => `  ${line}`),
  ].join('\n');
}

/** The commit at the head, which holds each file of the draft. */
async function readBack(
  repo: string,
  { files }: Draft,
  signal: AbortSignal,
): Promise<string> {
  const { sha, differences } = await compareHead(repo, files, signal);
  if (differences.length > 0)
    throw new PublishError(
      `${repo}@${sha} does not hold what was uploaded (${differences.map(({ path }) => path).join(', ')}), so no record is written: run the same command again, before another build`,
    );
  return sha;
}

async function compareHead(
  repo: string,
  uploaded: Draft['files'],
  signal: AbortSignal,
) {
  try {
    const { sha } = await readRepository(repo, signal);
    const files = await hfDownload(repo, sha, [lockPath, ...uploaded.keys()], {
      signal,
    });
    return { sha, differences: await findDifferences(files, uploaded) };
  } catch (error) {
    if (!Error.isError(error)) throw error;
    throw new PublishError(
      `the upload is done but cannot be read back, so no record is written: run the same command again, before another build: ${error.message}`,
      { cause: error },
    );
  }
}

async function writeRecord(
  path: string,
  record: ReleaseRecord,
  repo: string,
): Promise<void> {
  const uploaded = `${repo}@${record.commit}`;
  if (!(await createRecord(path, record, uploaded)))
    throw new PublishError(
      `the upload is done, and another run wrote ${path} in the meantime, which stays: compare it with ${uploaded}`,
    );
}

async function createRecord(
  path: string,
  record: ReleaseRecord,
  uploaded: string,
): Promise<boolean> {
  try {
    // It leaves no half of a record, which would stop the next run.
    return await createExclusive(path, `${JSON.stringify(record, null, 2)}\n`, {
      clock: globalThis,
    });
  } catch (error) {
    if (!Error.isError(error)) throw error;
    throw new PublishError(
      `the upload is done at ${uploaded}, but no record is written: run the same command again, before another build: ${error.message}`,
      { cause: error },
    );
  }
}
