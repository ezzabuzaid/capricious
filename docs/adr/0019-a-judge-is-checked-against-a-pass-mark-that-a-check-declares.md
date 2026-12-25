# A judge is checked against a pass mark that a check declares

Status: Accepted 2026-12-25 (backlog #8932).

Decision-makers: the main session of #8932, from the evidence below. Ezz was away, and he has not ruled on the declaration or on its exit codes.

A judge grades pairs in place of people, so it needs a test of its own: does it give the grades that people gave? Until this change, `capricious judge-check <evaluation>` sent the pairs that people graded, and the agreement stage printed how far the two agree. Three things were missing:

- **A verdict.** The command exits 0 whatever the agreement is, and no rule says which agreement is enough. A person reads the numbers after they exist, when any judge can be argued to be good enough.
- **A test with no system.** The command takes an evaluation, which declares systems, a depth and measures. To check a judge on pairs that no system has searched, #8440 planned a system that only gives back the judged documents.
- **A test over more than one collection.** One judge can meet several sets of known answers, and an evaluation has one collection.

Since 12aaa5c the judge-check stage takes its pairs from the collection's qrels and reads no run ([ADR 0002](./0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md)), so nothing in that stage needs a system any more.

The leading tools test a judge on labelled items that stand by themselves, and give a report. UMBRELA compares the judge with every NIST judgment of each grade that it is asked for, with no run and no sample, and prints kappa and a confusion matrix. LLMJudge, Ragas, Inspect Scout and Braintrust do the same on a labelled dataset. In what was read of these tools, none declares a pass mark for the judge; [promptfoo's guide](https://www.promptfoo.dev/docs/guides/llm-as-a-judge/) and [Confident AI's playbook](https://www.confident-ai.com/blog/the-ultimate-llm-evaluation-playbook) give a number as advice. The nearest mechanism is promptfoo's pass rate for ordinary tests, whose exit code for "below the threshold" is not its code for an error ([its command line](https://www.promptfoo.dev/docs/usage/command-line/)). The survey, with its sources, is `~/.claude/scratch/research/capricious-judge-check-without-runs.md`.

## Decision

1. **A check is a file of the srcDir's `checks/`**, one default export, `satisfies Check`: `{ judge, budget?, parts: [{ collection, split, pass? }, …] }`. It names one judge and the splits that the judge must answer.
2. **A pass mark counts wrong answers**: `pass: { falsePositives: { atMost, of }, falseNegatives: { atMost, of } }`, one of them or both. A false positive is a pair that people graded 0 and the judge graded the collection's relevance level or more. A false negative is a pair that people graded 1 and the judge graded below that level. The judge passes when no part is over a mark.
3. **`of` must be the number of such pairs that the data holds.** Another number is refused before anything is sent. So a mark that was chosen for 100 pairs is not applied to 300, and a person chooses it again.
4. **A part with no mark is reported and decides nothing.** A check in which no part has a mark does not load, because it could never fail; `judge-check <evaluation>` is that report already.
5. **`capricious judge-check <check>` gives the verdict as an exit code**, with the codes of a decision: 0 for a pass, 3 for a fail. While a pair has no grade of the judge there is no verdict, and the code is 1: a missing answer is neither right nor wrong.
6. **The paid stage is shared, and the verdict is a free stage of its own.** `judge-check:<collection>@<split>/<judge>` is one stage for all the evaluations and checks that ask for it, so no pair is paid for twice, and the lowest budget that one of them declares holds. `check:<check>` is automatic and sends nothing. The marks are in its definition only, so a new mark decides again on the grades that are paid already.
7. **No command but `judge-check` sends the pairs of a check.** `plan` counts them. `repro` brings the verdict up to date from the grades on disk, holds the paid stage, and exits 0 whatever the verdict is, as it does for a comparison.
8. **A part on a split that a decision holds out does not load** ([ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). A judge that was tuned on those answers would then grade the holes that the confirmation scores.

### Non-standard parts

- **The declared pass mark of a judge is capricious's own.** It follows the rule of a decision, which is stated before the scores exist, and promptfoo's separate exit code.
- **`of` is capricious's own too.** Without it, a dataset that grows changes how strict a mark is, and nothing says so.

## Considered Options

- **An evaluation with a judge and no systems.** An evaluation is what makes the scores, and this one makes none. Each reader of `systems`, `measures` and `pool` would have to tell it apart, comparisons and decisions would have to refuse it, and it still has one collection and no place for a mark. A check is not in the `Evaluation` union, so `run` and `score` cannot reach it.
- **The type `Decision`.** Its rule compares a change with a baseline system. A judge is no system.
- **A sample of the graded pairs.** UMBRELA takes every pair of a grade. The check that the change was made for has about 200 pairs, and `budget` stops a batch that costs too much. A sample waits for a check that needs one, such as the 9,260 graded pairs of TREC DL 2019 (#8440).
- **A mark as a rate, such as "at most 6 %".** A rate hides how few pairs it rests on: 6 wrong of 100 and 3 of 50 are one rate and not one proof.
- **A mark on kappa or alpha.** Neither says which mistake the judge makes, and with one class of people's grades neither says anything about the judge.
- **A mark on a graded collection.** No one level says which answers are wrong there. Such a part can be reported.
- **A mark in the collection's file or in the judge's file.** One collection serves judges with other marks, and one judge is used by evaluations that do not check it.
- **A flag, such as `judge-check --at-most 6`.** The rule would be in a shell's history and not in git, and the lock could not hold it.
- **The verdict read from the agreement file.** With 5 systems or more the agreement stage needs every run, which a check exists to do without.
- **One check for each collection.** Nothing would then say that the judge as a whole passed.

## Consequences

- A root can hold a judge to a rule in a script: `capricious judge-check <check>` stops it with exit 3.
- A mark can be changed after the grades are known, because that costs nothing. The check's file and the lock are in git, so the change shows there. Nothing refuses it: a check has no record that spends its pairs, as a decision has.
- A verdict blocks nothing. `judge` still runs with a judge that failed its check, and `score` still reads that judge's grades.
- A held-out split has no judge-check stage and no agreement stage for an evaluation either (ADR 0007, Changed 2026-12-25).
- `exit.dontShip` is `exit.no` (ADR 0015, Changed 2026-12-25), and the type of `plan --check`'s verdict in `@capricious/stages` is `PlanCheck` (ADR 0013, Changed 2026-12-25).

Left open:

- **A failed pair is not sent again (#10181).** The judge-check stage is up to date after a batch in which a pair failed, so the check stays at "no verdict". Until #10181 is built, do not start a paid check that must end with a verdict.
- **The marks are counts, with no confidence bound.** 0 wrong of 5 passes a mark of 0, and proves little.

## Confirmation

- `packages/cli/src/check.test.ts`, through the bin on temporary roots, with a batch provider whose batches are files: a judge at its marks passes, and one over a mark of an earlier part fails, although a later part passes; the second run sends nothing and gives the same code; a failed pair leaves no verdict; a mark whose `of` is not the data's sends nothing; a changed mark decides again and sends nothing; a part with no mark decides nothing; a part on a held-out split does not load; `plan` counts and `repro` never sends; a check and an evaluation send a shared split once, under the lower budget; and `run`, `score`, `judge`, `compare` and `confirm` refuse the name of a check.
- `packages/declarations/src/check.test.ts`: `satisfies Check` refuses a collection of `NoGrades`, a mark with no count, an empty `pass` and a check with no part (`@ts-expect-error`).
- The code was broken in memory in 51 ways, 41 in the first round and 10 after the review's fixes, and a test failed for each one. That `run`, `score`, `judge`, `compare` and `confirm` refuse a check has a test for each command, and no such break was tried.
- The recipe [Check a judge against a pass mark](../recipes/check-a-judge-against-a-pass-mark.md) runs the built bin on a scratch root, with its outputs as run on 2026-12-25.
