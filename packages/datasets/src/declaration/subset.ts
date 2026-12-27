import type { View } from '@eltjs/elt-sqlite';

import { Corpus, type DeclaredCorpora, type DeclaredCorpus } from './corpus.ts';
import { DeclaredFeatures, type Features } from './features.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';
import type { Split } from './split.ts';

// Hugging Face datasets refuses a config name with any of <>:/\|?*
// (datasets/builder.py:128, naming.py:31); the name also becomes the configs
// `<subset>-corpus` and the folder `qrels/<subset>/` of MtebLayout, so
// only characters safe in a config name, a glob and a path segment pass.
const configName = /^[\w-]+$/;

const queryColumns: ReadonlySet<string> = new Set([
  'text',
  'at',
  'release',
  'role',
  'group',
  'reason',
]);

export class Subset {
  readonly name: string;
  readonly corpus: Corpus;
  readonly queries: View;
  // Absent when the dataset ships no answers and its evaluation judges them.
  readonly qrels: View | undefined;
  readonly features: Features;
  readonly splits: readonly Split[];

  constructor({
    name,
    corpus,
    queries,
    qrels,
    features,
    splits,
  }: {
    name: string;
    corpus: Corpus;
    queries: View;
    qrels?: View;
    features?: Features;
    splits: readonly Split[];
  }) {
    if (name.trim() === '')
      throw new InvalidDeclaration('A subset needs a name.');
    if (!configName.test(name))
      throw new InvalidDeclaration(
        `Subset ${name} is not a Hugging Face config name: letters, digits, '-' and '_' only.`,
      );
    // A declaration runs with no typecheck, so it can give a View here.
    if (!(corpus instanceof Corpus))
      throw new InvalidDeclaration(
        `Subset ${name} has a corpus that is not a Corpus: write new Corpus({ view }).`,
      );
    if (splits.length === 0)
      throw new InvalidDeclaration(`Subset ${name} needs at least one split.`);
    const splitNames = splits.map((split) => split.name);
    if (new Set(splitNames).size !== splitNames.length)
      throw new InvalidDeclaration(
        `Subset ${name} names a split more than once: ${splitNames.join(', ')}.`,
      );
    const declared = new DeclaredFeatures(features);
    declared.checkNames(`Subset ${name}`, queryColumns);
    this.name = name;
    this.corpus = corpus;
    this.queries = queries;
    this.qrels = qrels;
    this.features = declared.types;
    this.splits = Object.freeze([...splits]);
    Object.freeze(this);
  }
}

/** A subset as a build reads and publishes it. */
export class DeclaredSubset {
  readonly name: string;
  readonly corpus: DeclaredCorpus;
  readonly queries: View;
  readonly qrels: View | undefined;
  readonly features: DeclaredFeatures;
  readonly splits: readonly Split[];

  constructor(
    { name, corpus, queries, qrels, features, splits }: Subset,
    corpora: DeclaredCorpora,
  ) {
    this.name = name;
    this.corpus = corpora.take(corpus);
    this.queries = queries;
    this.qrels = qrels;
    this.features = new DeclaredFeatures(features);
    this.splits = splits;
  }
}
