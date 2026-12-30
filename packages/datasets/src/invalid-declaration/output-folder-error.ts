import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** The output of a build is or holds a path that the build needs: choose another output. */
export class OutputFolderError extends InvalidDeclaration {
  override readonly name = 'OutputFolderError';
  static {
    errors.brandOperational(this, 'OutputFolderError');
  }

  constructor({
    dataset,
    output,
    holds,
  }: {
    readonly dataset: string;
    readonly output: string;
    readonly holds:
      | 'the working directory'
      | 'its warehouse'
      | 'its releases folder'
      | 'its prose file';
  }) {
    super(
      `Dataset ${dataset} has the output ${output}, which is or holds ${holds}, and a build replaces its output.`,
    );
  }
}
