// The entry that a collection declaration imports: the loaders and their
// errors only, apart from the declaration loaders of the barrel, whose import()
// of a declared file would put untracked code into every stage that reads the
// collection.
export { CollectionLoader } from './collection-loader.ts';
export type { LoadedCollection } from './collection-loader.ts';
export { TopicsLoader } from './topics-loader.ts';
export type { LoadedTopics } from './topics-loader.ts';
export { TestCollectionError, UnknownSplitError } from './errors.ts';
