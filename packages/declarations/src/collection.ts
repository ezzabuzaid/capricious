// The entry that a collection declaration imports: the loader, its grades
// parts and their errors only, apart from the declaration loaders of the
// barrel, whose import() of a declared file would put untracked code into
// every stage that reads the collection.
export { CollectionLoader } from './collection-loader.ts';
export type { RootedFileSystem } from './collection-loader.ts';
export { HumanGrades, NoGrades } from './grades.ts';
export type {
  CollectionGrades,
  FilledSplit,
  GradesName,
  LoadedCollection,
  LoadedSplit,
  LoadedTopics,
  SplitContents,
  SplitFiles,
} from './grades.ts';
export { TestCollectionError, UnknownSplitError } from './errors.ts';
