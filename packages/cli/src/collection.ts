// The entry that a collection declaration imports: the loader, its grades
// parts and their errors only, apart from the declaration loaders of the
// barrel, whose import() of a declared file would put untracked code into
// every stage that reads the collection.
export {
  CollectionLoader,
  HumanGrades,
  NoGrades,
  TestCollectionError,
  UnknownSplitError,
} from '@capricious/declarations/collection';
export type {
  CollectionGrades,
  FilledSplit,
  GradesName,
  LoadedCollection,
  LoadedSplit,
  LoadedTopics,
  RootedFileSystem,
  SplitContents,
  SplitFiles,
} from '@capricious/declarations/collection';
