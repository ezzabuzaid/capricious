import { isDeepStrictEqual } from 'node:util';

import { FileNotFoundError } from '@zukhruf/fs';
import type { QueryType } from '@zukhruf/retrieval';

import {
  DeclarationError,
  type DeclaredFile,
  type Evaluation,
  type LoadCollection,
  loadEachCollectionOnce,
} from '@capricious/declarations';
import { TestCollectionError } from '@capricious/declarations/collection';
import type { LoadedDecision } from '@capricious/declarations/loaders';

import { confirmationKey } from './confirmation-ledger.ts';

type Collection = Evaluation<QueryType>['collection'];

// A collection with the file that declares it, which its loader does not know:
// a folder that is not there is a problem of that file.
export class DeclaredCollection {
  readonly loader: Collection;
  readonly #file: string;

  constructor({ file }: DeclaredFile, loader: Collection) {
    this.#file = file;
    this.loader = loader;
  }

  async snapshot(): Promise<string> {
    try {
      return await this.loader.snapshot();
    } catch (error) {
      if (error instanceof FileNotFoundError)
        throw new DeclarationError(this.#file, [error.message], {
          cause: error,
        });
      throw error;
    }
  }

  // The loads of a command that builds no stage, so nothing read the snapshot
  // before them: a load that misses a file asks the snapshot whether the
  // folder itself is not there.
  loadOnce(): LoadCollection {
    const loadCollection = loadEachCollectionOnce();
    return async (collection, split) => {
      try {
        return await loadCollection(collection, split);
      } catch (error) {
        const missing =
          error instanceof TestCollectionError ? error.cause : error;
        if (missing instanceof FileNotFoundError) await this.snapshot();
        throw error;
      }
    };
  }
}

// The data of a split: the snapshot of the collection's files and the declared
// layout of the split. Two collection files over the same data and layout give
// the same key, whatever their names and whichever columns of a row they read:
// a key with the columns would hold a split out, and spend it, for one reader
// of the data only (ADR 0007). A stage's definition adds the columns.
export type SplitKey = {
  readonly snapshot: string;
  readonly layout: { readonly format: string };
};

export function splitKey(
  snapshot: string,
  collection: Collection,
  split: string,
): SplitKey {
  return { snapshot, layout: collection.layout(split).toJSON() };
}

// A split under the name that a decision's own collection gives it.
export type DecisionSplit = {
  readonly decision: LoadedDecision;
  readonly split: string;
};

// The decisions that hold out each split of the collections a root declares,
// by the split's key, not by the collection file's name: a held-out split is
// the data's, so no evaluation of any collection file over it runs it, and no
// comparison compares it (ADR 0007). Apart from the loader, whose import() of
// a declared file would put untracked code into every stage that the stages
// module declares.
export class HeldOut {
  readonly #by: ReadonlyMap<Collection, ReadonlyMap<string, DecisionSplit[]>>;
  readonly #keys: ReadonlyMap<Collection, ReadonlyMap<string, SplitKey>>;

  constructor(
    by: ReadonlyMap<Collection, ReadonlyMap<string, DecisionSplit[]>>,
    keys: ReadonlyMap<Collection, ReadonlyMap<string, SplitKey>>,
  ) {
    this.#by = by;
    this.#keys = keys;
  }

  // The key of a split of a collection that a decision's collection or a
  // declaration's is, as read to hold splits out; none with no decision.
  key(collection: Collection, split: string): SplitKey | undefined {
    return this.#keys.get(collection)?.get(split);
  }

  // The key in the name of the record of a split of a decision's collection.
  recordKey(collection: Collection, split: string): string {
    const key = this.key(collection, split);
    if (key === undefined)
      throw new TypeError(`The split ${split} was not read to hold it out`);
    return confirmationKey(key);
  }

  // The first declared split whose record has the key in its name: each other
  // one is the same data. Undefined when no declaration reads that data.
  withRecordKey(
    key: string,
  ): { readonly collection: Collection; readonly split: string } | undefined {
    for (const [collection, splits] of this.#keys)
      for (const split of splits.keys())
        if (this.recordKey(collection, split) === key)
          return { collection, split };
    return undefined;
  }

  // The decisions that hold out the split of the collection.
  by(collection: Collection, split: string): readonly LoadedDecision[] {
    return this.same(collection, split)
      .filter((each) =>
        each.decision.decision.confirm.splits.includes(each.split),
      )
      .map(({ decision }) => decision);
  }

  // Each split of a decision's own collection that is the split of the
  // collection, held out now or not: a record outlives an edit of the
  // decision's held-out splits.
  same(collection: Collection, split: string): readonly DecisionSplit[] {
    return this.#by.get(collection)?.get(split) ?? [];
  }

  // The same keys, held out by the decisions given only.
  only(decisions: readonly LoadedDecision[]): HeldOut {
    return new HeldOut(
      new Map(
        this.#by
          .entries()
          .map(([collection, splits]) => [
            collection,
            new Map(
              splits
                .entries()
                .map(([split, by]) => [
                  split,
                  by.filter(({ decision }) => decisions.includes(decision)),
                ]),
            ),
          ]),
      ),
      this.#keys,
    );
  }
}

// Reads the snapshot of each collection once, and none when no decision holds
// a split out.
export async function findHeldOut(
  decisions: readonly LoadedDecision[],
  collections: readonly DeclaredCollection[],
): Promise<HeldOut> {
  if (decisions.length === 0) return new HeldOut(new Map(), new Map());
  const keys: {
    readonly collection: Collection;
    readonly split: string;
    readonly key: SplitKey;
  }[] = [];
  const byLoader = new Map(
    [
      ...collections,
      ...decisions.map(
        ({ evaluation: { collection, evaluation } }) =>
          new DeclaredCollection(collection, evaluation.collection),
      ),
    ].map((each) => [each.loader, each]),
  );
  for (const [collection, declared] of byLoader) {
    const snapshot = await declared.snapshot();
    for (const split of collection.splits)
      keys.push({
        collection,
        split,
        key: splitKey(snapshot, collection, split),
      });
  }
  const own = decisions.flatMap((decision) =>
    keys
      .filter(
        ({ collection }) =>
          collection === decision.evaluation.evaluation.collection,
      )
      .map(({ key, split }) => ({ key, by: { decision, split } })),
  );
  const by = new Map<Collection, Map<string, DecisionSplit[]>>();
  const keyed = new Map<Collection, Map<string, SplitKey>>();
  for (const { collection, split, key } of keys) {
    by.getOrInsertComputed(collection, () => new Map()).set(
      split,
      own
        .filter((each) => isDeepStrictEqual(each.key, key))
        .map((each) => each.by),
    );
    keyed.getOrInsertComputed(collection, () => new Map()).set(split, key);
  }
  return new HeldOut(by, keyed);
}
