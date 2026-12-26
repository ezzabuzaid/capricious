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
  SplitForJudge,
  Splits,
} from '@capricious/declarations/collection';
export type {
  ChangedPair,
  Filled,
  FilledTopics,
  GradeScale,
  Graded,
  Grades,
  GradesByQuery,
  HoleFilling,
  Judge,
  JudgeGrades,
  JudgeModel,
  JudgedCollection,
  JudgedQuery,
  JudgedReply,
  Judgments,
  OutsidePair,
  Prompt,
  ReplyOutcome,
  ReplyUsage,
  RoutedJudge,
  RubricJudge,
  Sampling,
  UnfilledPairs,
  UngradedTopics,
} from '@capricious/assessor';
