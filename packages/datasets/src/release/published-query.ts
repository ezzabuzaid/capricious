import z from 'zod';

import type { QueryFormat } from '@capricious/collections';

import {
  type FeatureValues,
  type Features,
  featureFields,
  publishedFeatures,
} from '../declaration/query-features.ts';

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

export class PublishedQueryFormat implements QueryFormat<PublishedQuery> {
  readonly fields: QueryFormat<PublishedQuery>['fields'];
  readonly #features: z.ZodType<FeatureValues>;

  constructor(features: Features) {
    this.fields = [...ownFields, ...featureFields(features)];
    this.#features = publishedFeatures(features);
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
