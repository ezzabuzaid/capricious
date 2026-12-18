import { Topics } from '@zukhruf/evals/ranking';

import type { CollectionLoader } from './collection-loader.ts';
import type { GradesName, LoadedSplit, LoadedTopics } from './grades.ts';
import type { Splits } from './splits.ts';

// How one command loads a split of a collection: each split parses at most
// once, however many of the command's stages read it, as snapshotKey keys it
// once. The next command parses again.
export type LoadCollection = <Q, G extends GradesName>(
  collection: CollectionLoader<Q, Splits, G>,
  split: string,
) => Promise<LoadedSplit<Q, G>>;

export function loadEachCollectionOnce(): LoadCollection {
  // A loader parses its own Q and its own grades part's split, so each value
  // is the one its key loads.
  const parsed = new Map<
    CollectionLoader<unknown>,
    Map<string, Promise<LoadedSplit<unknown, GradesName>>>
  >();
  function load<Q, G extends GradesName>(
    collection: CollectionLoader<Q, Splits, G>,
    split: string,
  ): Promise<LoadedSplit<Q, G>>;
  function load(
    collection: CollectionLoader<unknown>,
    split: string,
  ): Promise<LoadedSplit<unknown, GradesName>> {
    return parsed
      .getOrInsertComputed(collection, () => new Map())
      .getOrInsertComputed(split, () => collection.load(split));
  }
  return load;
}

// What a system gets: the topics of the split alone, so it reads no grade, of
// a graded collection too, whose TestCollection is Topics with its qrels.
export async function systemTopics<Q>(
  collection: CollectionLoader<Q>,
  split: string,
  loadCollection: LoadCollection,
): Promise<LoadedTopics<Q>> {
  const loaded = await loadCollection(collection, split);
  return {
    snapshot: loaded.snapshot,
    topics: new Topics(collection.grades.topics(loaded)),
  };
}
