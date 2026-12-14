import { Topics } from '@zukhruf/evals/ranking';

import type {
  CollectionLoader,
  LoadedCollection,
} from './collection-loader.ts';
import type { LoadedTopics, TopicsLoader } from './topics-loader.ts';

// How one command loads a collection: each collection parses at most once,
// however many of the command's stages read it, as snapshotKey keys it once. The
// next command parses again.
export type LoadCollection = {
  <Q>(collection: TopicsLoader<Q>): Promise<LoadedTopics<Q>>;
  <Q>(collection: CollectionLoader<Q>): Promise<LoadedCollection<Q>>;
};

export function loadEachCollectionOnce(): LoadCollection {
  // A loader parses its own Q, so each value is the one its key loads.
  const parsed = new Map<
    CollectionLoader<unknown> | TopicsLoader<unknown>,
    Promise<LoadedCollection<unknown> | LoadedTopics<unknown>>
  >();
  function load<Q>(collection: TopicsLoader<Q>): Promise<LoadedTopics<Q>>;
  function load<Q>(
    collection: CollectionLoader<Q>,
  ): Promise<LoadedCollection<Q>>;
  function load(
    collection: CollectionLoader<unknown> | TopicsLoader<unknown>,
  ): Promise<LoadedCollection<unknown> | LoadedTopics<unknown>> {
    return parsed.getOrInsertComputed(collection, () => collection.load());
  }
  return load;
}

// What a system gets: the topics alone, so it reads no grade, of a graded
// collection too, whose TestCollection is Topics with its qrels.
export async function systemTopics<Q>(
  collection: CollectionLoader<Q> | TopicsLoader<Q>,
  loadCollection: LoadCollection,
): Promise<LoadedTopics<Q>> {
  switch (collection.kind) {
    case 'judged': {
      const { snapshot, collection: graded } = await loadCollection(collection);
      return { snapshot, topics: new Topics(graded) };
    }
    case 'topics':
      return loadCollection(collection);
  }
}
