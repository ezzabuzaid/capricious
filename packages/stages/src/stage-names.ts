// A split follows its collection or its evaluation after "@", as DVC names
// each stage of a foreach <stage>@<item> (ADR 0006).
export const stageNames = {
  // A run file is the split's and the system's, so its stage is too:
  // evaluations of one collection share it, and of two collections or two
  // splits do not.
  run: (collection: string, split: string, system: string) =>
    `run:${collection}@${split}/${system}`,
  // A grade is the split's and the judge's (SplitJudge), so its stages
  // are too: evaluations and checks that declare both share them.
  judge: (collection: string, split: string, judge: string) =>
    `judge:${collection}@${split}/${judge}`,
  'judge-check': (collection: string, split: string, judge: string) =>
    `judge-check:${collection}@${split}/${judge}`,
  // The agreement of a judge check with the people's grades is the check's.
  agreement: (collection: string, split: string, judge: string) =>
    `agreement:${collection}@${split}/${judge}`,
  // The verdict of a check on its judge.
  check: (check: string) => `check:${check}`,
  score: (evaluation: string, split: string) => `score:${evaluation}@${split}`,
  compare: (comparison: string) => `compare:${comparison}`,
  report: (comparison: string) => `report:${comparison}`,
  // A decision confirms its change once on each held-out split (ADR 0007).
  confirm: (decision: string, split: string) => `confirm:${decision}@${split}`,
};
