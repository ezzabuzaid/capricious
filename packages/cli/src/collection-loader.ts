import {
  type Layout,
  type SplitData,
  TestCollection,
} from '@zukhruf/evals/ranking';
import { FileNotFoundError, type FileSystem } from '@zukhruf/fs';

import { type GradeScale, gradesOffScale } from '@capricious/assessor';

import { TestCollectionError } from './errors.ts';
import { type Splits, pickSplit } from './splits.ts';

// DirFileSystem and HfFileSystem name their root, which an error names.
export type RootedFileSystem = FileSystem & { readonly root: string };

// A test collection as a stage reads it: evals' TestCollection, which holds
// the parts and whether the queries are documents of the corpus; the snapshot
// of the files it was read from, which a system gets to key the index it keeps
// between runs; and the scale its grades were checked on, which a judge's
// grade is put on. Q is each query, as the layout reads it.
export type LoadedCollection<Q = string> = {
  readonly snapshot: string;
  readonly scale: GradeScale;
  readonly collection: TestCollection<Q>;
};

// One collection of one or more splits, as MTEB's eval_splits: the splits
// share the file system and the scale, and the layout of each reads its own
// queries and qrels (ADR 0006).
export class CollectionLoader<Q = string, const T extends Splits = Splits> {
  // Each stage switches on it, apart from a TopicsLoader's 'topics': a tag,
  // not a class, since a declared file can resolve another copy of this
  // package.
  readonly kind = 'judged';
  // Each names its own stages and folders, which the evaluation's loader
  // checks. Their literal type lets a comparison's split type-check.
  readonly splits: T;
  readonly scale: GradeScale;
  // The queries are documents of the corpus, so a ranked document whose id
  // is the query's id is not scored (BEIR's ignore_identical_ids).
  readonly ignoreIdenticalIds: boolean;
  readonly #fileSystem: RootedFileSystem;
  // A method's type, whose parameter is bivariant, so a loader of literal
  // splits is a CollectionLoader of any splits, as Evaluation declares it.
  readonly #layout: { of(split: T[number]): Layout<Q> };

  constructor(
    fileSystem: RootedFileSystem,
    layout: (split: T[number]) => Layout<Q>,
    scale: GradeScale,
    {
      ignoreIdenticalIds,
      splits,
    }: { readonly ignoreIdenticalIds: boolean; readonly splits: T },
  ) {
    this.#fileSystem = fileSystem;
    this.#layout = { of: layout };
    this.splits = splits;
    this.scale = scale;
    this.ignoreIdenticalIds = ignoreIdenticalIds;
  }

  // A stage keys its result by the snapshot and the toJSON() of its split's
  // layout.
  layout(split: T[number]): Layout<Q> {
    return this.#layout.of(split);
  }

  // The identity of the collection's files, read with no parse: the commit of
  // a Hub repo, the hash of a folder. The load() of each split returns it.
  snapshot(): Promise<string> {
    return this.#fileSystem.snapshot();
  }

  // A split that the collection does not declare is refused with an
  // UnknownSplitError.
  async load(split: T[number]): Promise<LoadedCollection<Q>> {
    // A declaration that skips the types can name any split.
    const picked = pickSplit(this.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const [data, snapshot] = await Promise.all([
      this.#read(this.layout(split)),
      this.snapshot(),
    ]);
    return {
      snapshot,
      scale: this.scale,
      collection: this.#testCollection(data),
    };
  }

  // A layout stops at the first missing file, or at the first problem of a
  // text with a RangeError, a TypeError or a SyntaxError.
  async #read(layout: Layout<Q>): Promise<SplitData<Q>> {
    try {
      return await layout.read(this.#fileSystem);
    } catch (error) {
      if (error instanceof FileNotFoundError)
        throw new TestCollectionError(
          this.#fileSystem.root,
          [`${error.path} is missing`],
          { cause: error },
        );
      if (
        error instanceof RangeError ||
        error instanceof TypeError ||
        error instanceof SyntaxError
      )
        throw new TestCollectionError(this.#fileSystem.root, [error.message], {
          cause: error,
        });
      throw error;
    }
  }

  // TestCollection stops at its first problem with a RangeError; each grade
  // off the scale is a problem of the same error.
  #testCollection(data: SplitData<Q>): TestCollection<Q> {
    const offScale = gradesOffScale(data.qrels, this.scale);
    let collection: TestCollection<Q>;
    try {
      collection = new TestCollection({
        ...data,
        ignoreIdenticalIds: this.ignoreIdenticalIds,
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new TestCollectionError(
        this.#fileSystem.root,
        [error.message, ...offScale],
        { cause: error },
      );
    }
    if (offScale.length > 0)
      throw new TestCollectionError(this.#fileSystem.root, offScale);
    return collection;
  }
}
