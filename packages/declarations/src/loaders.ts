// The loaders of the declared files, apart from the main entry: each imports
// a declared file by an import() of its path, which @zukhruf/incremental
// cannot follow, so a stage whose code imported them would be untracked.
export type * from './collection-types.ts';
export type * from './evaluation-types.ts';
export { CheckLoader } from './check-loader.ts';
export type {
  LoadedCheck,
  LoadedCheckPart,
  LoadedMark,
} from './check-loader.ts';
export { ComparisonLoader } from './comparison-loader.ts';
export type { LoadedComparison } from './comparison-loader.ts';
export { loadConfig } from './config.ts';
export type { ResolvedConfig } from './config.ts';
export { DecisionLoader } from './decision-loader.ts';
export type { LoadedDecision } from './decision-loader.ts';
export { EvaluationLoader } from './evaluation-loader.ts';
export type {
  JudgedLoadedEvaluation,
  LoadedEvaluation,
  LoadedEvaluationOf,
  UnjudgedLoadedEvaluation,
} from './evaluation-loader.ts';
