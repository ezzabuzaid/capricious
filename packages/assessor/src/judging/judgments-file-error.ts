import { z } from 'zod';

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

  constructor(file: string, refusal: SyntaxError | z.ZodError) {
    if (refusal instanceof SyntaxError) {
      // The message of JSON.parse can quote lines of the file, and a refusal is
      // one line.
      super(
        `${file} is not a judgments file: it is not JSON, as when it is cut short or holds merge conflict marks; its grades may be paid for: keep a copy of it, then repair it or take it back from git`,
        { cause: refusal },
      );
    } else {
      const [first] = refusal.issues;
      super(
        `${file} is not a judgments file: ${
          first === undefined
            ? z.prettifyError(refusal)
            : `${first.path.join('.')}: ${first.message}`
        }`,
      );
    }
    this.file = file;
  }
}
