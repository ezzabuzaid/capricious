// The loaders of the declared files, apart from the main entry: each imports
// a declared file by an import() of its path, which @zukhruf/incremental
// cannot follow, so a stage whose code imported them would be untracked.
export type * from './collection-types.ts';
export type * from './evaluation-types.ts';
export type { LoadedCheck, LoadedCheckPart, LoadedMark } from './check.ts';
export type { LoadedComparison } from './comparison.ts';
export { loadConfig } from './config.ts';
export type { ResolvedConfig } from './config.ts';
export type { LoadedDecision } from './decision.ts';
export type { DeclarationKind } from './declaration-kinds.ts';
export { DeclarationLoader } from './declaration-loader.ts';
export type { LoadedDeclarations } from './declaration-loader.ts';
export type {
  JudgedLoadedEvaluation,
  LoadedEvaluation,
  LoadedEvaluationOf,
  UnjudgedLoadedEvaluation,
} from './evaluation.ts';
