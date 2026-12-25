import { hash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';

import type { DecisionResult } from '@zukhruf/evals/ranking';
import { durableWrite, isErrno, isMissingFileError } from '@zukhruf/fs';
import { ExitError } from '@zukhruf/process';
import canonicalize from 'canonicalize';
import { z } from 'zod';

import { makeDurableFolder } from '@capricious/assessor';

import { FileContentError } from './errors.ts';
import type { ConfirmationRecord } from './files.ts';
import { git } from './git.ts';
import { DecisionPaths, posixPath } from './paths.ts';

// Where a record is: a commit and its path from the repository's top, or a
// file on disk, by its path from the top (from the root outside git).
export type Place =
  | { readonly kind: 'commit'; readonly commit: string; readonly path: string }
  | { readonly kind: 'file'; readonly path: string };

// The fields that finality and spent need, read loosely, so a record with a
// field this version does not know still counts.
const recorded = z.looseObject({
  name: z.string(),
  confirmation: z.looseObject({
    collection: z.string(),
    split: z.string(),
    snapshot: z.looseObject({ snapshot: z.string() }),
    declaration: z.string(),
    queries: z.array(z.string()).min(1),
    digest: z.string(),
  }),
});

// A record whose content is all there, and the key of the data that it
// confirmed, by its content: a file that was renamed keeps it.
export type WholeRecord = z.infer<typeof recorded> & {
  readonly key: string;
  readonly place: Place;
  readonly text: string;
};

// The key of a record that is whole nowhere: its name says which data was
// confirmed, and nothing says which queries. The place is one of its files: on
// disk when there is one, and there in the root's own outDir first.
export type CutKey = { readonly key: string; readonly place: Place };

export type Records = {
  // The oldest commit first, then the files on disk.
  readonly whole: readonly WholeRecord[];
  readonly cut: readonly CutKey[];
  // A shallow clone lacks the commits that can hold more records.
  readonly shallow: boolean;
  // The folders on disk that can hold more records and that the user has no
  // permission to read.
  readonly unreadable: readonly string[];
};

// A file with the name of a record, and the key in that name.
type RecordFile = CutKey & RecordContent;

// Undefined text: the user has no permission to read the file, or it is a link
// that leads to no file.
type RecordContent = { readonly text: string | undefined };

export type UnsignedRecord = DecisionResult & {
  readonly confirmation: Omit<ConfirmationRecord['confirmation'], 'digest'>;
};

// The records of the confirmations that a repository holds (ADR 0007), whatever
// the root or the outDir: in each commit that git reaches or that a reflog
// still holds, and on disk in the root's own outDir and in the working tree;
// outside git, in the root's folder. A record is found by its name and trusted
// by its digest, so neither needs a declaration.
export class ConfirmationLedger {
  readonly #root: string;
  readonly #outDir: string;

  constructor({
    root,
    outDir,
  }: {
    readonly root: string;
    readonly outDir: string;
  }) {
    this.#root = root;
    this.#outDir = outDir;
  }

  async read(): Promise<Records> {
    const repository = await this.#repository();
    const onDisk = await this.#onDisk(
      repository?.prefix ?? '',
      repository?.top ?? this.#root,
    );
    const files = [
      ...(repository === undefined ? [] : await this.#committed()),
      ...onDisk.files,
    ];
    const whole: WholeRecord[] = [];
    const unverified: CutKey[] = [];
    for (const { key, place, text } of files) {
      const record = wholeRecord(text);
      if (record === undefined || text === undefined)
        unverified.push({ key, place });
      else
        whole.push({
          ...record,
          key: confirmationKey(record.confirmation.snapshot),
          place,
          text,
        });
    }
    const held = new Set(whole.map(({ key }) => key));
    const cut = new Map<string, CutKey>();
    for (const { key, place } of unverified)
      if (!held.has(key) && cut.get(key)?.place.kind !== 'file')
        cut.set(key, { key, place });
    return {
      whole,
      cut: [...cut.values()],
      shallow: repository?.shallow ?? false,
      unreadable: onDisk.unreadable,
    };
  }

  // Durable, as this record alone says that the split is spent until it is
  // committed: a lost one would let another declaration confirm the split. For
  // the same reason it writes over no whole record, such as one of other data
  // that was renamed to this path.
  async add(record: UnsignedRecord): Promise<string> {
    const { confirmation } = record;
    const paths = DecisionPaths.from(this.#outDir, record);
    const path = paths.record(
      confirmation.split,
      confirmationKey(confirmation.snapshot),
    );
    const other = wholeRecord((await contentAt(path))?.text)?.confirmation;
    if (other !== undefined) {
      const own = paths.record(other.split, confirmationKey(other.snapshot));
      throw new FileContentError(posixPath(this.#root, path), {
        cause: new Error(
          `holds the record of other data at the path of this split's record: rename it to ${basename(own)}`,
        ),
      });
    }
    const signed: ConfirmationRecord = {
      ...record,
      confirmation: { ...confirmation, digest: digest(record) },
    };
    await makeDurableFolder(dirname(path));
    try {
      await durableWrite(path, `${JSON.stringify(signed, null, 2)}\n`, {
        clock: globalThis,
      });
    } catch (error) {
      if (!isErrno(error, 'EISDIR')) throw error;
      throw new FileContentError(posixPath(this.#root, path), {
        cause: new Error(
          "a folder is at the path of this split's record: move it away",
          { cause: error },
        ),
      });
    }
    return path;
  }

  // Writes the text of a whole record over the file at the path of its key when
  // that file is cut. A file that is not there stays away, and so does one in a
  // folder that the user has no permission to write in: the record stands
  // where it was found.
  async repair(path: string, text: string): Promise<boolean> {
    const file = await contentAt(path);
    if (file === undefined || wholeRecord(file.text) !== undefined)
      return false;
    try {
      await durableWrite(path, text, { clock: globalThis });
    } catch (error) {
      if (isErrno(error, 'EACCES')) return false;
      throw error;
    }
    return true;
  }

  // The repository's top and the root's folder in it, undefined outside git. In
  // English whatever the locale, so the one failure it expects reads the same
  // everywhere.
  async #repository(): Promise<
    | {
        readonly top: string;
        readonly prefix: string;
        readonly shallow: boolean;
      }
    | undefined
  > {
    const read = await git(
      this.#root,
      [
        'rev-parse',
        '--show-toplevel',
        '--show-prefix',
        '--is-shallow-repository',
      ],
      { LC_ALL: 'C' },
    );
    if (read.exitCode === 128 && read.stderr.includes('not a git repository'))
      return undefined;
    if (read.exitCode !== 0) throw new ExitError('git rev-parse', read);
    const [top = '', prefix = '', shallow] = read.stdout.split('\n');
    return { top, prefix, shallow: shallow === 'true' };
  }

  // The oldest commit first, so a renamed, deleted or reset record counts too.
  // --full-history: with a path, git log follows only one parent of a merge
  // that left the record out. --diff-merges=separate: it lists no file that a
  // merge commit itself added.
  async #committed(): Promise<RecordFile[]> {
    // -z: each path as it is, with no quoting of a byte outside ASCII.
    const log = await git(this.#root, [
      'log',
      '--all',
      '--reflog',
      '--full-history',
      '--diff-merges=separate',
      '--no-renames',
      '-z',
      '--format=%H',
      '--name-only',
      '--',
      `:(top,glob)${DecisionPaths.anyRecord}`,
    ]);
    if (log.exitCode !== 0) throw new ExitError('git log', log);
    const files: RecordFile[] = [];
    // Newest first: each commit's hash, then a newline and the records it
    // changed, by their path from the top, each ended by NUL. No record's path
    // is a hash, as each ends in .json.
    let commit: string | undefined;
    let first = false;
    for (const token of log.stdout.split('\0')) {
      if (/^(?:[\da-f]{40}|[\da-f]{64})$/.test(token)) {
        commit = token;
        first = true;
        continue;
      }
      if (token === '' || commit === undefined) continue;
      const path = first && token.startsWith('\n') ? token.slice(1) : token;
      first = false;
      const key = DecisionPaths.key(path);
      if (key === undefined) continue;
      const blob = await git(this.#root, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${commit}:${path}`,
      ]);
      // The commit that deleted the record holds none.
      if (blob.exitCode === 1) continue;
      if (blob.exitCode !== 0) throw new ExitError('git rev-parse', blob);
      const read = await git(this.#root, [
        'cat-file',
        'blob',
        blob.stdout.trim(),
      ]);
      if (read.exitCode !== 0) throw new ExitError('git cat-file', read);
      files.push({
        key,
        place: { kind: 'commit', commit, path },
        text: read.stdout,
      });
    }
    return files.toReversed();
  }

  // The root's own outDir first, listed from the folder itself, so one that is a
  // link or is in node_modules shows its records; then the tree under the top.
  // Only a file with a record's name is opened.
  async #onDisk(prefix: string, top: string): Promise<Listed<RecordFile>> {
    const own = await recordsIn(DecisionPaths.folder(this.#outDir));
    const tree = await recordsUnder(top);
    const shown = (path: string) =>
      posix.join(prefix, posixPath(this.#root, path));
    const paths = new Map(own.files.map((path) => [shown(path), path]));
    for (const path of tree.files) paths.getOrInsert(path, join(top, path));
    const files: RecordFile[] = [];
    for (const [path, file] of paths) {
      const key = DecisionPaths.key(file);
      if (key === undefined) continue;
      const content = await contentAt(file);
      if (content === undefined) continue;
      files.push({ key, place: { kind: 'file', path }, ...content });
    }
    return {
      files,
      unreadable: [
        ...new Set([...own.unreadable.map(shown), ...tree.unreadable]),
      ],
    };
  }
}

type Listed<File> = {
  readonly files: readonly File[];
  readonly unreadable: readonly string[];
};

// The path of each entry of the folder of each decision, links followed.
async function recordsIn(decisions: string): Promise<Listed<string>> {
  const files: string[] = [];
  const unreadable: string[] = [];
  const list = async (folder: string) => {
    try {
      return (await readdir(folder))
        .toSorted()
        .map((name) => join(folder, name));
    } catch (error) {
      if (isErrno(error, 'EACCES')) unreadable.push(folder);
      // A file among the folders of the decisions, or no folder.
      else if (!isErrno(error, 'ENOTDIR') && !isErrno(error, 'ENOENT'))
        throw error;
      return [];
    }
  };
  for (const decision of await list(decisions))
    files.push(...(await list(decision)));
  return { files, unreadable };
}

// The path from the folder of each file under it with a record's name, dot
// folders included. It enters no node_modules, no .git and no linked folder, so
// a record that another root keeps in one of these is not found.
async function recordsUnder(top: string): Promise<Listed<string>> {
  const files: string[] = [];
  const unreadable: string[] = [];
  const folders = [''];
  for (const folder of folders) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(top, folder), { withFileTypes: true });
    } catch (error) {
      // Deleted since its parent was listed.
      if (isErrno(error, 'ENOENT')) continue;
      if (!isErrno(error, 'EACCES')) throw error;
      unreadable.push(folder === '' ? '.' : folder.slice(0, -1));
      continue;
    }
    for (const entry of entries) {
      const path = `${folder}${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git')
          folders.push(`${path}/`);
      } else if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        DecisionPaths.key(path) !== undefined
      )
        files.push(path);
    }
  }
  return { files: files.toSorted(), unreadable: unreadable.toSorted() };
}

// Undefined when no regular file is there: a folder, a pipe, a socket or a
// device, or a file that was deleted since its folder was listed. The kind is
// read first, as opening a pipe waits for a writer.
async function contentAt(path: string): Promise<RecordContent | undefined> {
  try {
    if (!(await stat(path)).isFile()) return undefined;
    return { text: await readFile(path, 'utf8') };
  } catch (error) {
    if (isErrno(error, 'EACCES')) return { text: undefined };
    // A link in a loop is no missing file: it is ELOOP.
    if (!isMissingFileError(error) && !isErrno(error, 'ELOOP')) throw error;
  }
  try {
    // A link that leads to no file is an entry of its folder, which only lstat
    // sees.
    await lstat(path);
    return { text: undefined };
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return undefined;
    throw error;
  }
}

// Whole: it parses, and its digest is that of its content.
function wholeRecord(
  text: string | undefined,
): z.infer<typeof recorded> | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const record = recorded.safeParse(parsed).data;
  if (record === undefined) return undefined;
  const { digest: signed, ...confirmation } = record.confirmation;
  return signed === digest({ ...record, confirmation }) ? record : undefined;
}

// The key of a split's data in the name of its record.
export function confirmationKey(snapshot: unknown): string {
  return shortDigest(snapshot);
}

// The SHA-256 of the canonical JSON of a value, cut to 16 hex digits, so a
// name or a list of them stays small.
export function shortDigest(value: unknown): string {
  return sha256(value).slice(0, 16);
}

export function digest(value: unknown): string {
  return `sha256:${sha256(value)}`;
}

// RFC 8785, as the engine hashes a definition: a comment, a reflow or another
// order of keys is the same value.
function sha256(value: unknown): string {
  const text = canonicalize(wellFormed(value));
  if (text === undefined)
    throw new TypeError('canonicalize got undefined, which has no JSON');
  return hash('sha256', text, 'hex');
}

// canonicalize refuses a lone surrogate, which a cut emoji leaves in a text;
// toWellFormed puts U+FFFD in its place, as a UTF-8 file of the text would.
function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (typeof value !== 'object' || value === null) return value;
  if ('toJSON' in value && typeof value.toJSON === 'function')
    return wellFormed(Reflect.apply(value.toJSON, value, []));
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key.toWellFormed(),
      wellFormed(each),
    ]),
  );
}
