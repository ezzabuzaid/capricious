import { type Layout, Topics, type TopicsData } from '@zukhruf/evals/ranking';
import { FileNotFoundError } from '@zukhruf/fs';

import type { RootedFileSystem } from './collection-loader.ts';
import { TestCollectionError } from './errors.ts';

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
// pools its runs before any judgment: the layout reads its corpus and every
// query and opens no qrels file. It has no scale: no person gave a grade for
// a judge's grade to be put beside, so each judge's grade stays as given.
export class TopicsLoader<Q = string> {
  // Each stage switches on it, apart from a CollectionLoader's 'judged': a
  // tag, not a class, since a declared file can resolve another copy of this
  // package.
  readonly kind = 'topics';
  // A stage keys its result by the snapshot and this layout's toJSON().
  readonly layout: Layout<Q>;
  // The queries are documents of the corpus, so a ranked document whose id
  // is the query's id is not scored (BEIR's ignore_identical_ids).
  readonly ignoreIdenticalIds: boolean;
  readonly #fileSystem: RootedFileSystem;

  constructor(
    fileSystem: RootedFileSystem,
    layout: Layout<Q>,
    { ignoreIdenticalIds }: { readonly ignoreIdenticalIds: boolean },
  ) {
    this.#fileSystem = fileSystem;
    this.layout = layout;
    this.ignoreIdenticalIds = ignoreIdenticalIds;
  }

  // The identity of the collection's files, read with no parse: the commit of
  // a Hub repo, the hash of a folder. load() returns the same snapshot.
  snapshot(): Promise<string> {
    return this.#fileSystem.snapshot();
  }

  async load(): Promise<LoadedTopics<Q>> {
    const [data, snapshot] = await Promise.all([this.#read(), this.snapshot()]);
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
  async #read(): Promise<TopicsData<Q>> {
    try {
      return await this.layout.readTopics(this.#fileSystem);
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
