import { isDeepStrictEqual } from 'node:util';

import type { QueryType } from '@zukhruf/retrieval';

import type { Evaluation } from '@capricious/declarations';
import type { LoadedDecision } from '@capricious/declarations/loaders';

type Collection = Evaluation<QueryType>['collection'];

// A split as each stage's definition keys it: the snapshot of the collection's
// files and the declared layout of the split. Two collection files over the
// same data and layout give the same key, whatever their names.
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
  collections: Iterable<Collection>,
): Promise<HeldOut> {
  if (decisions.length === 0) return new HeldOut(new Map(), new Map());
  const keys: {
    readonly collection: Collection;
    readonly split: string;
    readonly key: SplitKey;
  }[] = [];
  for (const collection of new Set([
    ...collections,
    ...decisions.map(({ evaluation }) => evaluation.evaluation.collection),
  ])) {
    const snapshot = await collection.snapshot();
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
