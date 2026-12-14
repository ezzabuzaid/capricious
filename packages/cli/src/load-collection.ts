import { Topics } from '@zukhruf/evals/ranking';

import type {
  CollectionLoader,
  LoadedCollection,
} from './collection-loader.ts';
import type { LoadedTopics, TopicsLoader } from './topics-loader.ts';

// How one command loads a split of a collection: each split parses at most
// once, however many of the command's stages read it, as snapshotKey keys it
// once. The next command parses again.
export type LoadCollection = {
  <Q>(collection: TopicsLoader<Q>, split: string): Promise<LoadedTopics<Q>>;
  <Q>(
    collection: CollectionLoader<Q>,
    split: string,
  ): Promise<LoadedCollection<Q>>;
};

export function loadEachCollectionOnce(): LoadCollection {
  // A loader parses its own Q, so each value is the one its key loads.
  const parsed = new Map<
    CollectionLoader<unknown> | TopicsLoader<unknown>,
    Map<string, Promise<LoadedCollection<unknown> | LoadedTopics<unknown>>>
  >();
  function load<Q>(
    collection: TopicsLoader<Q>,
    split: string,
  ): Promise<LoadedTopics<Q>>;
  function load<Q>(
    collection: CollectionLoader<Q>,
    split: string,
  ): Promise<LoadedCollection<Q>>;
  function load(
    collection: CollectionLoader<unknown> | TopicsLoader<unknown>,
    split: string,
  ): Promise<LoadedCollection<unknown> | LoadedTopics<unknown>> {
    return parsed
      .getOrInsertComputed(collection, () => new Map())
      .getOrInsertComputed(split, () => collection.load(split));
  }
  return load;
}

// What a system gets: the topics of the split alone, so it reads no grade, of
// a graded collection too, whose TestCollection is Topics with its qrels.
export async function systemTopics<Q>(
  collection: CollectionLoader<Q> | TopicsLoader<Q>,
  split: string,
  loadCollection: LoadCollection,
): Promise<LoadedTopics<Q>> {
  switch (collection.kind) {
    case 'judged': {
      const { snapshot, collection: graded } = await loadCollection(
        collection,
        split,
      );
      return { snapshot, topics: new Topics(graded) };
    }
    case 'topics':
      return loadCollection(collection, split);
  }
}
