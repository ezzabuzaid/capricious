import {
  type Layout,
  type SplitData,
  TestCollection,
} from '@zukhruf/evals/ranking';
import { FileNotFoundError, type FileSystem } from '@zukhruf/fs';

import { type GradeScale, gradesOffScale } from '@capricious/assessor';

import { TestCollectionError } from './errors.ts';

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

export class CollectionLoader<Q = string> {
  // Each stage switches on it, apart from a TopicsLoader's 'topics': a tag,
  // not a class, since a declared file can resolve another copy of this
  // package.
  readonly kind = 'judged';
  // A stage keys its result by the snapshot and this layout's toJSON().
  readonly layout: Layout<Q>;
  readonly scale: GradeScale;
  // The queries are documents of the corpus, so a ranked document whose id
  // is the query's id is not scored (BEIR's ignore_identical_ids).
  readonly ignoreIdenticalIds: boolean;
  readonly #fileSystem: RootedFileSystem;

  constructor(
    fileSystem: RootedFileSystem,
    layout: Layout<Q>,
    scale: GradeScale,
    { ignoreIdenticalIds }: { readonly ignoreIdenticalIds: boolean },
  ) {
    this.#fileSystem = fileSystem;
    this.layout = layout;
    this.scale = scale;
    this.ignoreIdenticalIds = ignoreIdenticalIds;
  }

  // The identity of the collection's files, read with no parse: the commit of
  // a Hub repo, the hash of a folder. load() returns the same snapshot.
  snapshot(): Promise<string> {
    return this.#fileSystem.snapshot();
  }

  async load(): Promise<LoadedCollection<Q>> {
    const [split, snapshot] = await Promise.all([
      this.#read(),
      this.snapshot(),
    ]);
    return {
      snapshot,
      scale: this.scale,
      collection: this.#testCollection(split),
    };
  }

  // A layout stops at the first missing file, or at the first problem of a
  // text with a RangeError, a TypeError or a SyntaxError.
  async #read(): Promise<SplitData<Q>> {
    try {
      return await this.layout.read(this.#fileSystem);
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
  #testCollection(split: SplitData<Q>): TestCollection<Q> {
    const offScale = gradesOffScale(split.qrels, this.scale);
    let collection: TestCollection<Q>;
    try {
      collection = new TestCollection({
        ...split,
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
