import type { View } from '@eltjs/elt-sqlite';

import { DeclaredFeatures, type Features } from './features.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

const documentColumns: ReadonlySet<string> = new Set(['title', 'text']);

/** The documents that subsets search, and the facts of each one that a build publishes. */
export class Corpus {
  readonly view: View;
  // Private, so that the types refuse a plain object of the same shape.
  readonly #features: Features;

  constructor({ view, features }: { view: View; features?: Features }) {
    this.view = view;
    this.#features = Object.freeze({ ...features });
    Object.freeze(this);
  }

  get features(): Features {
    return this.#features;
  }
}

/** The one corpus of a View, as a build reads and publishes it. */
export type DeclaredCorpus = {
  readonly view: View;
  readonly features: DeclaredFeatures;
};

/** The corpora of a dataset, one for each View. */
export class DeclaredCorpora {
  readonly #dataset: string;
  readonly #corpora = new Map<View, DeclaredCorpus>();

  constructor(dataset: string) {
    this.#dataset = dataset;
  }

  /** The corpus of the View. Refuses a taken feature name, and a corpus whose features are not those of the View's first, in the same order. */
  take({ view, features: types }: Corpus): DeclaredCorpus {
    const features = new DeclaredFeatures(types);
    features.checkNames(
      `Dataset ${this.#dataset}: the corpus ${view.name}`,
      documentColumns,
    );
    const corpus = this.#corpora.getOrInsert(view, { view, features });
    const other = corpus.features.findDifference(features);
    if (other !== undefined)
      throw new InvalidDeclaration(
        `Dataset ${this.#dataset} has two corpora over the view ${view.name} that differ on the feature ${other}: declare one Corpus, and give it to each subset.`,
      );
    return corpus;
  }
}
