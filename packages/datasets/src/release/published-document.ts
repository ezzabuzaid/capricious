import type z from 'zod';

import {
  type Document,
  type RowFormat,
  TitledDocument,
} from '@capricious/collections';

import type {
  DeclaredFeatures,
  FeatureValues,
} from '../declaration/features.ts';

export type PublishedDocument = Document & { readonly features: FeatureValues };

export class PublishedDocumentFormat implements RowFormat<PublishedDocument> {
  readonly fields: RowFormat<PublishedDocument>['fields'];
  readonly #titled = new TitledDocument();
  readonly #features: z.ZodType<FeatureValues>;

  constructor(features: DeclaredFeatures) {
    this.fields = [...this.#titled.fields, ...features.fields];
    this.#features = features.published;
  }

  parse(row: Readonly<Record<string, unknown>>): PublishedDocument {
    return { ...this.#titled.parse(row), features: this.#features.parse(row) };
  }

  stringify(document: PublishedDocument): Readonly<Record<string, unknown>> {
    return { ...this.#titled.stringify(document), ...document.features };
  }
}
