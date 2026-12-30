import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

const sentences = {
  subset: (dataset: string) => `Dataset ${dataset} needs at least one subset.`,
  output: (dataset: string) => `Dataset ${dataset} needs an output folder.`,
  split: (subset: string) => `Subset ${subset} needs at least one split.`,
  release: (split: string) =>
    `Split ${split} names no release; omit releases to take them all.`,
  view: (groups: string) =>
    `The linked groups ${groups} need at least one view in from.`,
};

/** A declaration, or a build, lacks a part that it needs: give the part. */
export class MissingPartError extends InvalidDeclaration {
  override readonly name = 'MissingPartError';
  static {
    errors.brandOperational(this, 'MissingPartError');
  }

  /** `owner` is the name of the dataset, subset, split or linked groups that lacks the part. */
  constructor(
    part: 'subset' | 'output' | 'split' | 'release' | 'view',
    owner: string,
  ) {
    super(sentences[part](owner));
  }
}
