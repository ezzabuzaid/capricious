// The entry that a collection declaration imports: the loader and its error
// only, apart from the declaration loaders of the barrel, whose import() of a
// declared file would put untracked code into every stage that reads the
// collection.
export { CollectionLoader } from './collection-loader.ts';
export type { LoadedCollection } from './collection-loader.ts';
export { TestCollectionError } from './errors.ts';
