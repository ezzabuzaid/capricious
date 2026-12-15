// A graded collection whose people gave a grade that the judge cannot give:
// its people grade on the judge's grades, so one qrels holds one scale, and
// the grade has no place on it. Its one line names each pair
// (gradesOffJudge).
export class GradesOffJudgeError extends Error {
  readonly problems: readonly string[];

  constructor(grades: readonly number[], problems: readonly string[]) {
    super(
      `A graded collection's people grade on its judge's grades, ${grades.join(', ')}: ${problems.join('; ')}`,
    );
    this.name = 'GradesOffJudgeError';
    this.problems = problems;
  }
}
