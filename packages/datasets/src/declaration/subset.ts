import type { View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from './invalid-declaration.ts';
import type { Features } from './query-features.ts';
import type { Split } from './split.ts';

// Hugging Face datasets refuses a config name with any of <>:/\|?*
// (datasets/builder.py:128, naming.py:31); the name also becomes the configs
// `<subset>-corpus` and the folder `qrels/<subset>/` of HfDatasetLayout, so
// only characters safe in a config name, a glob and a path segment pass.
const configName = /^[\w-]+$/;

const featureName = /^[a-z_]\w*$/i;
// HfDatasetLayout reads a column id as the id of the row and drops its value.
const reservedNames: ReadonlySet<string> = new Set([
  '_id',
  'id',
  'text',
  'at',
  'release',
  'role',
  'group',
  'kept',
  'reason',
]);

function checkFeatures(subset: string, features: Features): void {
  const seen = new Set<string>();
  for (const name of Object.keys(features)) {
    if (!featureName.test(name))
      throw new InvalidDeclaration(
        `Subset ${subset} has the feature ${JSON.stringify(name)}; a feature name is letters, digits and '_', and starts with no digit.`,
      );
    // SQLite ignores the case of a column name.
    const column = name.toLowerCase();
    if (reservedNames.has(column))
      throw new InvalidDeclaration(
        `Subset ${subset} has the feature ${name}, but a build gives the column ${column} its own meaning.`,
      );
    if (seen.has(column))
      throw new InvalidDeclaration(
        `Subset ${subset} names the feature ${name} more than once, since SQLite ignores the case of a column name.`,
      );
    seen.add(column);
  }
}

export class Subset {
  readonly name: string;
  readonly corpus: View;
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
    features = {},
    splits,
  }: {
    name: string;
    corpus: View;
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
    if (splits.length === 0)
      throw new InvalidDeclaration(`Subset ${name} needs at least one split.`);
    const splitNames = splits.map((split) => split.name);
    if (new Set(splitNames).size !== splitNames.length)
      throw new InvalidDeclaration(
        `Subset ${name} names a split more than once: ${splitNames.join(', ')}.`,
      );
    checkFeatures(name, features);
    this.name = name;
    this.corpus = corpus;
    this.queries = queries;
    this.qrels = qrels;
    this.features = Object.freeze({ ...features });
    this.splits = Object.freeze([...splits]);
    Object.freeze(this);
  }
}
