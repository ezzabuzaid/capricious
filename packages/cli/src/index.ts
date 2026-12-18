export type {
  AllPairs,
  Comparison,
  Config,
  Decision,
  Evaluation,
  Judge,
  JudgedEvaluation,
  ManyToOne,
  System,
  SystemRef,
  UnjudgedEvaluation,
} from '@capricious/declarations';
export {
  DeclarationError,
  UnknownComparisonError,
  UnknownDecisionError,
  UnknownEvaluationError,
} from '@capricious/declarations';
export {
  ComparisonLoader,
  DecisionLoader,
  EvaluationLoader,
} from '@capricious/declarations/loaders';
export type {
  JudgedLoadedEvaluation,
  LoadedComparison,
  LoadedDecision,
  LoadedEvaluation,
  UnjudgedLoadedEvaluation,
} from '@capricious/declarations/loaders';
export { ChangeNotSetError, SpentSplitError } from './errors.ts';
