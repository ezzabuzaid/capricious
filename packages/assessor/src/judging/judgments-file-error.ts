// A file that JudgmentsFile does not read as judgments, with its first
// problem: a file of an earlier format is refused at each of its grades, so
// the one line names the first.
export class JudgmentsFileError extends Error {
  readonly file: string;

  constructor(file: string, problem: string) {
    super(`${file} is not a judgments file: ${problem}`);
    this.name = 'JudgmentsFileError';
    this.file = file;
  }
}
