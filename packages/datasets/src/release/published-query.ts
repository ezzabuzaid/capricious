import z from 'zod';

import type { RowFormat } from '@capricious/collections';

import type {
  DeclaredFeatures,
  FeatureValues,
} from '../declaration/features.ts';

const publishedQuery = z.object({
  text: z.string(),
  at: z.string(),
  release: z.string(),
  role: z.enum(['dev', 'test']),
  group: z.string(),
});

export type PublishedQuery = Readonly<z.infer<typeof publishedQuery>> & {
  readonly features: FeatureValues;
};

const ownFields = publishedQuery.keyof().options.map(
  (name) =>
    [
      {
        name,
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
    ] as const,
);

export class PublishedQueryFormat implements RowFormat<PublishedQuery> {
  readonly fields: RowFormat<PublishedQuery>['fields'];
  readonly #features: z.ZodType<FeatureValues>;

  constructor(features: DeclaredFeatures) {
    this.fields = [...ownFields, ...features.fields];
    this.#features = features.published;
  }

  parse(row: Readonly<Record<string, unknown>>): PublishedQuery {
    return {
      ...publishedQuery.parse(row),
      features: this.#features.parse(row),
    };
  }

  stringify({ text, at, release, role, group, features }: PublishedQuery) {
    return { text, at, release, role, group, ...features };
  }
}
