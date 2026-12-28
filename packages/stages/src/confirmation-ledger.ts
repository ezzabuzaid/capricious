import { hash } from 'node:crypto';
import { type Dirent, type Stats, constants } from 'node:fs';
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';

import type { DecisionResult } from '@zukhruf/evals/ranking';
import {
  createExclusive,
  durableWrite,
  isErrno,
  isMissingFileError,
} from '@zukhruf/fs';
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
    queryIds: z.array(z.string()).min(1),
    queryColumns: z.array(z.string()).nullable(),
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
  // The folders on disk that can hold more records and that cannot be read.
  readonly hidden: readonly HiddenFolder[];
  readonly misplaced: readonly Misplaced[];
};

// What hides records at a path: a folder above that the user has no permission
// to enter; a link that leads to itself, or through too many links; a link that
// leads to nothing; a name or a path that is too long; a disk that does not
// answer, or a network folder that is gone; another entry than the one that was
// there a moment ago; and any other error of the system, by its code.
type Hiding = Unwritten | 'link-to-nothing' | 'replaced' | `E${string}`;

export type HiddenFolder = { readonly path: string; readonly why: Hiding };

// Something that is no folder, where a folder of the root's own records goes. It
// blocks the decision whose folder it is; with no decision, each one: it is above
// all their folders, or it is a link, which can have led to a record.
export type Misplaced = {
  readonly path: string;
  readonly decision: string | undefined;
};

type Unwritten = 'no-permission' | 'link-loop' | 'too-long' | 'no-answer';

// Why a record cannot be written, and what puts it right.
const unwritten: Readonly<Record<Unwritten, string>> = {
  'no-permission':
    'you have no permission to write in its folder or in one above it: give yourself the permission',
  'link-loop':
    'a link that leads to itself, or through too many links, is on its path: correct the link',
  'too-long':
    'its name or its path is too long for the system: make the name of the decision or of its split shorter',
  'no-answer': 'the disk does not answer: connect or repair it',
};

// An entry with the name of a record, and the key in that name. Undefined text:
// it cannot be read, or it is no file, a link that leads to none, or a link in a
// commit.
type RecordFile = CutKey & { readonly text: string | undefined };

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
      hidden: onDisk.hidden,
      misplaced: onDisk.misplaced,
    };
  }

  // Durable, as this record alone says that the split is spent until it is
  // committed: a lost one would let another declaration confirm the split. For
  // the same reason it writes over nothing, such as a whole record of other data
  // that was renamed to this path.
  async add(record: UnsignedRecord): Promise<string> {
    const { confirmation } = record;
    const paths = DecisionPaths.from(this.#outDir, record);
    const path = paths.record(
      confirmation.split,
      confirmationKey(confirmation.snapshot),
    );
    const there = await this.#entry(path).read();
    if (there.kind === 'blocked')
      throw there.why === 'no-permission' || isErrno(there.error, 'ENOENT')
        ? this.#refusal(
            path,
            "something that cannot be read is at the path of this split's record or above it: move it away",
            there.error,
          )
        : this.#unwritten(path, there.error);
    if (there.kind === 'done') {
      const other = wholeRecord(there.got)?.confirmation;
      throw this.#refusal(
        path,
        other === undefined
          ? "a file that does not read as a decision record is at the path of this split's record: restore it from git or a backup, or move it away"
          : `holds the record of other data at the path of this split's record: rename it to ${basename(paths.record(other.split, confirmationKey(other.snapshot)))}`,
      );
    }
    const signed: ConfirmationRecord = {
      ...record,
      confirmation: { ...confirmation, digest: digest(record) },
    };
    await this.#write(path, () =>
      durableWrite(path, `${JSON.stringify(signed, null, 2)}\n`, {
        clock: globalThis,
      }),
    );
    return path;
  }

  // Writes the text of a whole record at the path of its key when no whole file
  // is there: the same bytes, so no new confirmation. Whether it wrote.
  async restore(path: string, text: string): Promise<boolean> {
    const isMade = await this.#write(path, () =>
      createExclusive(path, text, { clock: globalThis }),
    );
    return isMade || this.repair(path, text);
  }

  // Writes the text of a whole record over the file at the path of its key when
  // that file is cut. A file that is not there stays away, and so does one in a
  // folder that the user has no permission to write in: the record stands where
  // it was found. What cannot be read for another cause than a link that leads to
  // nothing can be a whole record of other data, or a file that the user closed
  // on purpose, so nothing is written over it.
  async repair(path: string, text: string): Promise<boolean> {
    const there = await this.#entry(path).read();
    if (there.kind === 'absent') return false;
    if (there.kind === 'done' && wholeRecord(there.got) !== undefined)
      return false;
    if (there.kind === 'blocked' && there.why === 'no-permission') {
      // The read fails alike for a closed file and for one in a closed folder;
      // only the entry of the first can be looked at.
      const entry = await this.#entry(path).itself();
      if (entry.kind !== 'done') return false;
      throw this.#refusal(
        path,
        "this split's record cannot be read, as you have no permission to read it: give yourself the permission, or move it away",
        there.error,
      );
    }
    if (there.kind === 'blocked' && there.why !== 'link-to-nothing')
      throw this.#unwritten(path, there.error);
    try {
      await durableWrite(path, text, { clock: globalThis });
    } catch (error) {
      if (isErrno(error, 'EACCES')) return false;
      throw this.#unwritten(path, error);
    }
    return true;
  }

  #entry(path: string): DiskEntry {
    return new DiskEntry(DiskPath.of(this.#root), DiskPath.of(path));
  }

  // Makes the folder of a record and writes the record.
  async #write<Written>(
    path: string,
    write: () => Promise<Written>,
  ): Promise<Written> {
    try {
      await makeDurableFolder(dirname(path));
      return await write();
    } catch (error) {
      throw this.#unwritten(path, error);
    }
  }

  // The error of a record that cannot be written: in one line when the user can
  // put its cause right, else as it is.
  #unwritten(path: string, error: unknown): Error {
    if (isErrno(error, 'EISDIR'))
      return this.#refusal(
        path,
        "a folder is at the path of this split's record: move it away",
        error,
      );
    if (isMissingFileError(error) || isErrno(error, 'EEXIST'))
      return this.#refusal(
        dirname(path),
        "the folder of this split's record cannot be made, as something that is no folder is in its place or above it: move it away",
        error,
      );
    const why = whyUnwritten(error);
    if (why !== undefined)
      return this.#refusal(
        path,
        `this split's record cannot be written, as ${unwritten[why]}`,
        error,
      );
    if (Error.isError(error)) return error;
    throw error;
  }

  // Names the path from the root.
  #refusal(path: string, reason: string, cause?: unknown): FileContentError {
    return new FileContentError(posixPath(this.#root, path), {
      cause: new Error(reason, { cause }),
    });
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
    // -z: each path as it is, with no quoting of a byte outside ASCII. The
    // first commit, each path from the top and the bare hash of a signed commit,
    // whatever log.showRoot, diff.relative and log.showSignature of the user's
    // config say (git-config(1), git-log(1)).
    const log = await git(this.#root, [
      '-c',
      'log.showRoot=true',
      'log',
      '--no-relative',
      '--no-show-signature',
      '--all',
      '--reflog',
      '--full-history',
      '--diff-merges=separate',
      '--no-renames',
      '-z',
      '--format=%H',
      '--raw',
      '--no-abbrev',
      '--',
      `:(top,glob)${DecisionPaths.anyRecord}`,
    ]);
    if (log.exitCode !== 0) throw new ExitError('git log', log);
    const files: RecordFile[] = [];
    // Newest first: each commit's hash, then, for each record that it changed,
    // the modes and the objects before and after, and the record's path from
    // the top, each ended by NUL.
    let commit = '';
    let entry: { readonly mode: string; readonly object: string } | undefined;
    for (const token of log.stdout.split('\0')) {
      if (entry === undefined) {
        const [, mode, object] =
          /^\n?:\d+ (\d+) [\da-f]+ ([\da-f]+) [A-Z]$/.exec(token) ?? [];
        if (mode === undefined || object === undefined) commit = token;
        else entry = { mode, object };
        continue;
      }
      const key = DecisionPaths.key(token);
      const content = key === undefined ? undefined : await this.#blob(entry);
      entry = undefined;
      if (key === undefined || content === undefined) continue;
      const place: Place = { kind: 'commit', commit, path: token };
      files.push({ key, place, ...content });
    }
    return files.toReversed();
  }

  // What a commit holds at a record's path, by its mode in git's tree; undefined
  // when it holds no file there.
  async #blob({
    mode,
    object,
  }: {
    readonly mode: string;
    readonly object: string;
  }): Promise<Pick<RecordFile, 'text'> | undefined> {
    switch (mode) {
      case '100644':
      case '100755': {
        const blob = await git(this.#root, ['cat-file', 'blob', object]);
        if (blob.exitCode !== 0) throw new ExitError('git cat-file', blob);
        return { text: blob.stdout };
      }
      // A commit holds the path that the link names, and not what is there.
      case '120000':
        return { text: undefined };
      // A submodule, and a file that the commit deleted.
      case '160000':
      case '000000':
        return undefined;
      default:
        throw new TypeError(`git log gave the unknown mode ${mode}`);
    }
  }

  // The root's own outDir first, listed from the folder itself, so one that is a
  // link or is in node_modules shows its records; then the tree under the top.
  // Only a file with a record's name is opened.
  async #onDisk(
    prefix: string,
    top: string,
  ): Promise<
    Pick<Records, 'hidden' | 'misplaced'> & {
      readonly files: readonly RecordFile[];
    }
  > {
    const root = DiskPath.of(this.#root);
    const own = await ownWalk(
      root,
      DiskPath.of(DecisionPaths.folder(this.#outDir)),
    );
    const tree = await treeWalk(DiskPath.of(top));
    // Each path from the top, and first as the own walk gives it.
    const shown = (path: string) =>
      posix.join(DiskPath.of(prefix), posixPath(root, path));
    const under = (path: string) => posixPath(DiskPath.of(top), path) || '.';
    const listed = new Map(own.files.map((each) => [shown(each.path), each]));
    for (const each of tree.files) listed.getOrInsert(under(each.path), each);
    const files: RecordFile[] = [];
    for (const [path, each] of listed) {
      const key = DecisionPaths.key(each.path);
      if (key === undefined) continue;
      const is = await each.kindFor('file');
      if (is.kind === 'absent') continue;
      // A pipe is not even opened, as its writer would go on.
      const read =
        is.kind === 'done' && is.got === 'file' ? await each.read() : undefined;
      if (read?.kind === 'absent') continue;
      files.push({
        key,
        place: { kind: 'file', path: DiskPath.text(path) },
        text: read?.kind === 'done' ? read.got : undefined,
      });
    }
    const hidden = new Map(
      own.hidden.map(({ path, why }) => [shown(path), why]),
    );
    for (const { path, why } of tree.hidden)
      hidden.getOrInsert(under(path), why);
    return {
      files,
      hidden: [...hidden].map(([path, why]) => ({
        path: DiskPath.text(path),
        why,
      })),
      misplaced: own.misplaced.map(({ path, decision }) => ({
        path: DiskPath.text(shown(path)),
        decision,
      })),
    };
  }
}

// A path that a walk of the disk makes, with one character for each byte: a name
// on disk can be no UTF-8 text, and then only its bytes lead back to it.
const DiskPath = {
  of: (path: string) => Buffer.from(path).toString('latin1'),
  bytes: (path: string) => Buffer.from(path, 'latin1'),
  text: (path: string) => DiskPath.bytes(path).toString(),
};

// The entries from the one right below a folder to a path under it.
function entriesTo(base: string, path: string): string[] {
  const names = posixPath(base, path).split('/');
  return names.map((_, at) => join(base, ...names.slice(0, at + 1)));
}

type Kind = 'file' | 'folder' | 'other';

function entryKind(entry: Dirent<Buffer> | Stats): Kind {
  if (entry.isFile()) return 'file';
  return entry.isDirectory() ? 'folder' : 'other';
}

// What an act on an entry says of it: the list of a folder, the read of a
// record, or the question what a link leads to.
type Outcome<Got> =
  | { readonly kind: 'done'; readonly got: Got }
  | { readonly kind: 'absent' }
  | Blocked;

type Blocked = Obstacle & { readonly kind: 'blocked'; readonly error: unknown };

// An entry on the way to a path that hides what is there.
type Obstacle = { readonly path: string; readonly why: Hiding | 'no-folder' };

// Both paths are a DiskPath: a folder, and one under it.
class DiskEntry {
  readonly #base: string;
  readonly path: string;

  constructor(base: string, path: string) {
    this.#base = base;
    this.path = path;
  }

  // Each name in bytes, as the path is: on a disk that lists an entry without
  // its type, Node joins the two to look at the entry.
  list(): Promise<Outcome<readonly Dirent<Buffer>[]>> {
    return this.#act((path) =>
      readdir(path, { withFileTypes: true, encoding: 'buffer' }),
    );
  }

  // O_NONBLOCK: the open of a pipe that took the place of the file waits for no
  // writer.
  read(): Promise<Outcome<string>> {
    return this.#act((path) =>
      readFile(path, {
        encoding: 'utf8',
        flag: constants.O_RDONLY | constants.O_NONBLOCK,
      }),
    );
  }

  // What the entry is; for a link, what it leads to.
  target(): Promise<Outcome<Kind>> {
    return this.#act(async (path) => entryKind(await stat(path)));
  }

  // What the entry itself is: a link counts as other.
  itself(): Promise<Outcome<Kind>> {
    return this.#act(async (path) => entryKind(await lstat(path)));
  }

  // The one place that says whether an entry is gone, read or blocked. A
  // held-out split is confirmed once, so it fails closed: the act alone decides,
  // with no look before it, and only its ENOENT says that nothing is there. Any
  // other outcome blocks with its cause. The look after a failed act makes the
  // cause exact, or finds what stands behind an ENOENT, such as a link that
  // leads to nothing; it never turns a cause into silence.
  async #act<Got>(act: (path: Buffer) => Promise<Got>): Promise<Outcome<Got>> {
    try {
      return { kind: 'done', got: await act(DiskPath.bytes(this.path)) };
    } catch (error) {
      const why = whyHidden(error);
      const now = await this.#onTheWay();
      if (isErrno(error, 'ENOENT') && now === 'nothing')
        return { kind: 'absent' };
      const isExact =
        typeof now === 'object' && (why === 'replaced' || why === now.why);
      return {
        kind: 'blocked',
        error,
        ...(isExact ? now : { path: this.path, why }),
      };
    }
  }

  // What is on the way to the entry now: the first obstacle, nothing from some
  // point on, or an entry at its path.
  async #onTheWay(): Promise<Obstacle | 'nothing' | 'an-entry'> {
    for (const path of entriesTo(this.#base, this.path)) {
      const bytes = DiskPath.bytes(path);
      let entry: Stats;
      try {
        entry = await lstat(bytes);
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return 'nothing';
        return { path, why: whyHidden(error) };
      }
      if (entry.isSymbolicLink())
        try {
          entry = await stat(bytes);
        } catch (error) {
          const why = isMissingFileError(error)
            ? 'link-to-nothing'
            : whyHidden(error);
          return { path, why };
        }
      if (!entry.isDirectory()) return { path, why: 'no-folder' };
    }
    return 'an-entry';
  }
}

// An entry with the type that the list of its folder gave. That type can be old,
// so it only chooses the act to try next, and never says that the entry holds no
// record.
class ListedEntry extends DiskEntry {
  readonly #listed: Kind;

  constructor(base: string, folder: string, listed: Dirent<Buffer>) {
    super(base, join(folder, listed.name.toString('latin1')));
    this.#listed = entryKind(listed);
  }

  get isFolder(): boolean {
    return this.#listed === 'folder';
  }

  // What the entry is, for an act on this kind. An entry that is listed as this
  // kind needs no look, as the act itself finds out when the list is old; the
  // disk is asked about any other, and a link counts as what it leads to.
  async kindFor(act: 'file' | 'folder'): Promise<Outcome<Kind>> {
    return this.#listed === act ? { kind: 'done', got: act } : this.target();
  }
}

// What a walk of the disk finds, each path a DiskPath.
class Walk {
  readonly files: ListedEntry[] = [];
  readonly hidden: HiddenFolder[] = [];
  readonly misplaced: Misplaced[] = [];

  // Not a folder any more: the list of the folder above it gave it as one.
  hide({ path, why }: Obstacle): void {
    this.hidden.push({ path, why: why === 'no-folder' ? 'replaced' : why });
  }

  // The entries of a folder that the list of the folder above it gave.
  async enter(folder: DiskEntry): Promise<readonly Dirent<Buffer>[]> {
    const listed = await folder.list();
    if (listed.kind === 'blocked') this.hide(listed);
    return listed.kind === 'done' ? listed.got : [];
  }
}

// Each entry of the folder of each decision, links followed.
async function ownWalk(root: string, decisions: string): Promise<Walk> {
  const walk = new Walk();
  const all = await new DiskEntry(root, decisions).list();
  if (all.kind === 'blocked') {
    if (all.why === 'no-folder')
      walk.misplaced.push({ path: all.path, decision: undefined });
    else walk.hide(all);
  }
  if (all.kind !== 'done') return walk;
  for (const listed of byName(all.got)) {
    const folder = new ListedEntry(root, decisions, listed);
    const is = await folder.kindFor('folder');
    if (is.kind === 'blocked') walk.hide(is);
    if (is.kind !== 'done') continue;
    if (is.got === 'folder')
      for (const each of byName(await walk.enter(folder)))
        walk.files.push(new ListedEntry(root, folder.path, each));
    else
      walk.misplaced.push({
        path: folder.path,
        // What a link leads to can have been a folder with a record a moment ago.
        decision: listed.isSymbolicLink() ? undefined : listed.name.toString(),
      });
  }
  return walk;
}

function byName(entries: readonly Dirent<Buffer>[]): Dirent<Buffer>[] {
  return entries.toSorted((one, other) => Buffer.compare(one.name, other.name));
}

// Each entry under the top with a record's name, dot folders included. It enters
// no node_modules, no .git and no linked folder, so a record that another root
// keeps in one of these is not found.
async function treeWalk(top: string): Promise<Walk> {
  const walk = new Walk();
  const folders = [new DiskEntry(top, top)];
  for (const folder of folders)
    for (const listed of await walk.enter(folder)) {
      const entry = new ListedEntry(top, folder.path, listed);
      const name = basename(entry.path);
      const isRecord = DecisionPaths.key(entry.path) !== undefined;
      if (isRecord) walk.files.push(entry);
      if (entry.isFolder) {
        if (name !== 'node_modules' && name !== '.git') folders.push(entry);
      }
      // In place of the folder of all decisions, or of one of a decision.
      else if (
        !isRecord &&
        (name === 'decisions' || basename(folder.path) === 'decisions')
      ) {
        const is = await entry.itself();
        if (is.kind === 'blocked') walk.hide(is);
        if (is.kind === 'done' && is.got === 'folder') folders.push(entry);
      }
    }
  const byPath = (one: { path: string }, other: { path: string }) =>
    one.path < other.path ? -1 : 1;
  walk.files.sort(byPath);
  walk.hidden.sort(byPath);
  return walk;
}

// The errors of the file system that a write can meet and that the user can put
// right.
const unwrittenCodes: ReadonlyMap<string, Unwritten> = new Map([
  ['EACCES', 'no-permission'],
  ['EPERM', 'no-permission'],
  ['ELOOP', 'link-loop'],
  ['ENAMETOOLONG', 'too-long'],
  ['EIO', 'no-answer'],
  ['ESTALE', 'no-answer'],
  ['ENOTCONN', 'no-answer'],
  ['ETIMEDOUT', 'no-answer'],
  ['EHOSTDOWN', 'no-answer'],
]);

function whyUnwritten(error: unknown): Unwritten | undefined {
  for (const [code, why] of unwrittenCodes)
    if (isErrno(error, code)) return why;
  return undefined;
}

// Why an error of the file system leaves open what is at its path. ENOENT,
// ENOTDIR and EISDIR say that it is not what it was listed as.
function whyHidden(error: unknown): Hiding {
  if (isMissingFileError(error) || isErrno(error, 'EISDIR')) return 'replaced';
  const why = whyUnwritten(error) ?? systemCode(error);
  if (why === undefined) throw error;
  return why;
}

function systemCode(error: unknown): `E${string}` | undefined {
  if (!Error.isError(error) || !('syscall' in error) || !('code' in error))
    return undefined;
  const { code } = error;
  return typeof code === 'string' && isSystemCode(code) ? code : undefined;
}

function isSystemCode(code: string): code is `E${string}` {
  return code.startsWith('E');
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
