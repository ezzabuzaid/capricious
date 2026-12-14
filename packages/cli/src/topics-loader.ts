import { type Layout, Topics, type TopicsData } from '@zukhruf/evals/ranking';
import { FileNotFoundError } from '@zukhruf/fs';

import type { RootedFileSystem } from './collection-loader.ts';
import { TestCollectionError } from './errors.ts';
import { type Splits, pickSplit } from './splits.ts';

// The topics of a collection as a stage reads them: evals' Topics, which hold
// the corpus, the queries and whether the queries are documents of the
// corpus, and the snapshot of the files they were read from, which a system
// gets to key the index it keeps between runs. Q is each query, as the
// layout reads it.
export type LoadedTopics<Q = string> = {
  readonly snapshot: string;
  readonly topics: Topics<Q>;
};

// A collection that no one graded yet, pooled first and then judged, as TREC
// pools its runs before any judgment: the layout of each split reads its
// corpus and every query and opens no qrels file. It has no scale: no person
// gave a grade for a judge's grade to be put beside, so each judge's grade
// stays as given.
export class TopicsLoader<Q = string, const T extends Splits = Splits> {
  // Each stage switches on it, apart from a CollectionLoader's 'judged': a
  // tag, not a class, since a declared file can resolve another copy of this
  // package.
  readonly kind = 'topics';
  // Each names its own stages and folders, which the evaluation's loader
  // checks. Their literal type lets a comparison's split type-check.
  readonly splits: T;
  // The queries are documents of the corpus, so a ranked document whose id
  // is the query's id is not scored (BEIR's ignore_identical_ids).
  readonly ignoreIdenticalIds: boolean;
  readonly #fileSystem: RootedFileSystem;
  // A method's type, as CollectionLoader's.
  readonly #layout: { of(split: T[number]): Layout<Q> };

  constructor(
    fileSystem: RootedFileSystem,
    layout: (split: T[number]) => Layout<Q>,
    {
      ignoreIdenticalIds,
      splits,
    }: { readonly ignoreIdenticalIds: boolean; readonly splits: T },
  ) {
    this.#fileSystem = fileSystem;
    this.#layout = { of: layout };
    this.splits = splits;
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
  async load(split: T[number]): Promise<LoadedTopics<Q>> {
    // A declaration that skips the types can name any split.
    const picked = pickSplit(this.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const [data, snapshot] = await Promise.all([
      this.#read(this.layout(split)),
      this.snapshot(),
    ]);
    // Topics stop at their first problem with a RangeError.
    try {
      return {
        snapshot,
        topics: new Topics({
          ...data,
          ignoreIdenticalIds: this.ignoreIdenticalIds,
        }),
      };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new TestCollectionError(this.#fileSystem.root, [error.message], {
        cause: error,
      });
    }
  }

  // A layout stops at the first missing file, or at the first problem of a
  // text with a RangeError, a TypeError or a SyntaxError. A copy of
  // CollectionLoader's #read (docs/copied-code.md).
  async #read(layout: Layout<Q>): Promise<TopicsData<Q>> {
    try {
      return await layout.readTopics(this.#fileSystem);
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
}
