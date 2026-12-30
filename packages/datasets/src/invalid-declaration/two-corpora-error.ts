import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** Two corpora over one view have other features: declare one `Corpus`, and give it to each subset. */
export class TwoCorporaError extends InvalidDeclaration {
  override readonly name = 'TwoCorporaError';
  static {
    errors.brandOperational(this, 'TwoCorporaError');
  }

  /** `feature` is the first one on which the two differ. */
  constructor({
    dataset,
    view,
    feature,
  }: {
    readonly dataset: string;
    readonly view: string;
    readonly feature: string;
  }) {
    super(
      `Dataset ${dataset} has two corpora over the view ${view} that differ on the feature ${feature}: declare one Corpus, and give it to each subset.`,
    );
  }
}
