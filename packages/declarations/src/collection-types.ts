// The types that the declarations of every entry use: a collection's loader,
// here as a type alone, and what its grades part reads and gives.
export type {
  CollectionLoader,
  RootedFileSystem,
} from './collection-loader.ts';
export type {
  CollectionGrades,
  FilledSplit,
  GradesName,
  LoadedSplit,
  SplitContents,
  SplitFiles,
  SplitForJudge,
} from './grades.ts';
export type { Splits } from './splits.ts';
