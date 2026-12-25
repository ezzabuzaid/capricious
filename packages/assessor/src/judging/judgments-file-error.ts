import { errors } from '../errors.ts';

// A file that JudgmentsFile does not read as judgments, with its first
// problem: a file of an earlier format is refused at each of its grades, so
// the one line names the first.
export class JudgmentsFileError extends Error {
  override readonly name = 'JudgmentsFileError';
  static {
    errors.brandOperational(this, 'JudgmentsFileError');
  }
  readonly file: string;

  constructor(file: string, problem: string, options?: ErrorOptions) {
    super(`${file} is not a judgments file: ${problem}`, options);
    this.file = file;
  }
}
