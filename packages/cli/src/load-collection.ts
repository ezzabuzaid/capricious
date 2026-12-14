import { Topics } from '@zukhruf/evals/ranking';

import type {
  CollectionLoader,
  LoadedCollection,
} from './collection-loader.ts';
import type { Evaluation } from './declarations.ts';
import type { LoadedTopics, TopicsLoader } from './topics-loader.ts';

// How one command loads a collection: each collection parses at most once,
// however many of the command's stages read it, as snapshotKey keys it once. The
// next command parses again.
export type LoadCollection = {
  (collection: TopicsLoader): Promise<LoadedTopics>;
  (collection: CollectionLoader): Promise<LoadedCollection>;
};

export function loadEachCollectionOnce(): LoadCollection {
  const parsed = new Map<
    Evaluation['collection'],
    Promise<LoadedCollection | LoadedTopics>
  >();
  function load(collection: TopicsLoader): Promise<LoadedTopics>;
  function load(collection: CollectionLoader): Promise<LoadedCollection>;
  function load(
    collection: Evaluation['collection'],
  ): Promise<LoadedCollection | LoadedTopics> {
    return parsed.getOrInsertComputed(collection, () => collection.load());
  }
  return load;
}

// What a system gets: the topics alone, so it reads no grade, of a graded
// collection too, whose TestCollection is Topics with its qrels.
export async function systemTopics(
  collection: Evaluation['collection'],
  loadCollection: LoadCollection,
): Promise<LoadedTopics> {
  switch (collection.kind) {
    case 'judged': {
      const { snapshot, collection: graded } = await loadCollection(collection);
      return { snapshot, topics: new Topics(graded) };
    }
    case 'topics':
      return loadCollection(collection);
  }
}
