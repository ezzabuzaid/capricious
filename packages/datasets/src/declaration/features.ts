import z from 'zod';

import type { RowFormat } from '@capricious/collections';

import { InvalidDeclaration } from './invalid-declaration.ts';

export type FeatureType = 'string' | 'bool';

export const featureType: z.ZodEnum<{ [Type in FeatureType]: Type }> = z.enum([
  'string',
  'bool',
]);

// `published` reads a missing field as null: MtebLayout gives a row
// without its null fields, and a frozen release can be older than a feature.
const types = {
  string: {
    element: { type: 'BYTE_ARRAY', converted_type: 'UTF8' },
    stored: z.string().nullable(),
    published: z.string().nullable().default(null),
  },
  bool: {
    element: { type: 'BOOLEAN' },
    // SQLite has no boolean.
    stored: z
      .literal([0, 1])
      .transform((value) => value === 1)
      .nullable(),
    published: z.boolean().nullable().default(null),
  },
} as const satisfies Record<FeatureType, unknown>;

/** The type of each feature by its name, as Hugging Face `Value` names it. */
export type Features = Readonly<Record<string, FeatureType>>;

/** The value of each feature by its name; null is "not known". */
export type FeatureValues = Readonly<Record<string, string | boolean | null>>;

const featureName = /^[a-z_]\w*$/i;
// MtebLayout reads a column id as the id of the row and drops its value.
const idNames: ReadonlySet<string> = new Set(['_id', 'id']);

/** The columns that a corpus or a subset declares beside those that a build reads itself. */
export class DeclaredFeatures {
  /** The record of the declaration, which a lock holds. */
  readonly types: Features;

  constructor(types: Features = {}) {
    this.types = Object.freeze({ ...types });
    Object.freeze(this);
  }

  get names(): readonly string[] {
    return Object.keys(this.types);
  }

  /** The parquet schema of each feature. */
  get fields(): RowFormat<unknown>['fields'] {
    return Object.entries(this.types).map(([name, type]) => [
      { name, ...types[type].element, repetition_type: 'OPTIONAL' },
    ]);
  }

  /** The values in a row of a published file. */
  get published(): z.ZodType<FeatureValues> {
    return this.#values('published');
  }

  /** A row of a View, with its values under `features`. */
  extend<Shape extends z.ZodRawShape>(row: z.ZodObject<Shape>) {
    return z.preprocess(
      (fields: object) => ({ ...fields, features: fields }),
      row.extend({ features: this.#values('stored') }),
    );
  }

  /** Refuses a name that no column can have, or that is in `taken`: the columns of the row that a build reads itself. */
  checkNames(owner: string, taken: ReadonlySet<string>): void {
    const seen = new Set<string>();
    for (const name of this.names) {
      if (!featureName.test(name))
        throw new InvalidDeclaration(
          `${owner} has the feature ${JSON.stringify(name)}; a feature name is letters, digits and '_', and starts with no digit.`,
        );
      if (name === '__proto__')
        throw new InvalidDeclaration(
          `${owner} has the feature ${name}, a name that the object of a row cannot hold.`,
        );
      // SQLite ignores the case of a column name.
      const column = name.toLowerCase();
      if (idNames.has(column) || taken.has(column))
        throw new InvalidDeclaration(
          `${owner} has the feature ${name}, but a build gives the column ${column} its own meaning.`,
        );
      if (seen.has(column))
        throw new InvalidDeclaration(
          `${owner} names the feature ${name} more than once, since SQLite ignores the case of a column name.`,
        );
      seen.add(column);
    }
  }

  /** Refuses a feature that is not in `columns`, the names of the View in lower case. */
  checkColumns(
    dataset: string,
    view: string,
    columns: ReadonlySet<string>,
  ): void {
    const missing = this.names.filter(
      (name) => !columns.has(name.toLowerCase()),
    );
    if (missing.length > 0)
      throw new InvalidDeclaration(
        `Dataset ${dataset} declares features that the view ${view} has no column for: ${missing.join(', ')}.`,
      );
  }

  /** The first feature that has another type or place in `other`, or that one of the two lacks. */
  findDifference({ types: other }: DeclaredFeatures): string | undefined {
    const names = Object.keys(this.types);
    const others = Object.keys(other);
    const differs = (name: string, place: number) =>
      names[place] !== others[place] || this.types[name] !== other[name];
    return others.find(differs) ?? names.find(differs);
  }

  /** One sentence for each feature of a frozen release that has another type or spelling here. */
  findChanges(owner: string, frozen: Features): string[] {
    // SQLite ignores the case of a column name, and a read of a release does not.
    const columns = new Map(
      Object.entries(this.types).map(
        ([name, type]) => [name.toLowerCase(), { name, type }] as const,
      ),
    );
    return Object.entries(frozen).flatMap(([feature, type]) => {
      const now = columns.get(feature.toLowerCase());
      if (now === undefined || (now.name === feature && now.type === type))
        return [];
      const spelled = now.name === feature ? '' : `, spelled ${now.name}`;
      return [
        `${owner} has the feature ${feature} as ${type}, and the declaration has it as ${now.type}${spelled}.`,
      ];
    });
  }

  #values(side: 'stored' | 'published'): z.ZodType<FeatureValues> {
    return z.object(
      Object.fromEntries(
        Object.entries(this.types).map(([name, type]) => [
          name,
          types[type][side],
        ]),
      ),
    );
  }
}
