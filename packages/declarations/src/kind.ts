import type { z } from 'zod';

import type { DeclarationLoader } from './declaration-loader.ts';
import type { DeclaredFile } from './declared-files.ts';
import type { DeclarationError } from './errors.ts';

// The Strategy of DeclarationLoader, its context: what one kind of declaration
// has of its own.
export interface Kind<Declared, Loaded> {
  readonly schema: z.ZodType<Declared>;
  resolve(
    source: Source<Declared>,
    loader: DeclarationLoader,
  ): Promise<Resolved<Loaded>>;
}

export type Source<Declared> = DeclaredFile & {
  readonly srcDir: string;
  // The default export itself, as an owner is found by identity and a parse
  // can give a new object.
  readonly declared: unknown;
  // A refused parse too, so a kind can name its other problems beside those of
  // the schema, which the loader reports.
  readonly parsed: z.ZodSafeParseResult<Declared>;
};

export type Resolved<Loaded> =
  | { readonly kind: 'loaded'; readonly loaded: Loaded }
  | {
      readonly kind: 'refused';
      readonly problems: readonly string[];
      // Of a declaration refused for the problems of another one.
      readonly through?: { readonly cause: DeclarationError };
    };
