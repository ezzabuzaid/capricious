import type { QueryFormat } from '@zukhruf/evals/ranking';
import z from 'zod';

export type FeatureType = 'string' | 'bool';

export const featureType: z.ZodEnum<{ [Type in FeatureType]: Type }> = z.enum([
  'string',
  'bool',
]);

// `published` reads a missing field as null: HfDatasetLayout gives a row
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

export function storedFeatures(features: Features): z.ZodType<FeatureValues> {
  return z.object(
    Object.fromEntries(
      Object.entries(features).map(([name, type]) => [
        name,
        types[type].stored,
      ]),
    ),
  );
}

export function publishedFeatures(
  features: Features,
): z.ZodType<FeatureValues> {
  return z.object(
    Object.fromEntries(
      Object.entries(features).map(([name, type]) => [
        name,
        types[type].published,
      ]),
    ),
  );
}

export function featureFields(
  features: Features,
): QueryFormat<unknown>['fields'] {
  return Object.entries(features).map(([name, type]) => [
    { name, ...types[type].element, repetition_type: 'OPTIONAL' },
  ]);
}
