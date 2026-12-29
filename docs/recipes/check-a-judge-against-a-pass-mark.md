# Recipe: Check a judge against a pass mark

**Use case.** An LLM judge grades pairs that no person graded, and your scores depend on its grades. So you want to know if the judge is good enough, and you want a command to say yes or no. `judge-check <evaluation>` prints how far the judge agrees with people, but a person must then decide if the numbers are good. When you see the numbers first, it is easy to accept them. A **check** states the rule first: this judge, these pairs that people graded, and at most this many wrong answers. `capricious judge-check <check>` asks the judge, counts the wrong answers and exits 0 for a pass or 3 for a fail ([ADR 0019](../adr/0019-a-judge-is-checked-against-a-pass-mark-that-a-check-declares.md)).

**What you need.** A root with a judge in `judges/` and a collection of `HumanGrades` on a binary scale in `collections/` ([Declare an evaluation in folders](./declare-an-evaluation-in-folders.md)). You need no system and no evaluation. For a judge of a real provider, you need its API key, in the environment or in an env file: the first run of a check sends paid requests.

## The steps

1. Count the pairs that people graded 0 and the pairs that they graded 1 in the split.
2. Write one file in the srcDir's `checks/`. It names the judge, the split and the pass mark. Write it before you ask the judge.
3. Run `npx capricious plan <check> --root <root>`. It shows how many pairs the check would send, and sends nothing.
4. Run `npx capricious judge-check <check> --root <root> --env-file <file>`. It sends the pairs, then prints the verdict.
5. Commit the check, the judge's grades in `output/judge-checks/` and the lock.

## The program

The root is a small help centre: four documents, three questions, and pairs that people graded 1 (relevant) or 0 (not relevant). On `dev` they graded three pairs 1 and four pairs 0:

```text
data/corpus.jsonl
{"_id":"d1","title":"","text":"To reset a password, open Settings and choose Security."}
{"_id":"d2","title":"","text":"An invoice is sent by email on the first day of the month."}
{"_id":"d3","title":"","text":"A refund arrives within five days."}
{"_id":"d4","title":"","text":"A password has at least twelve characters."}

data/queries.jsonl
{"_id":"q1","text":"how do I reset my password"}
{"_id":"q2","text":"when do I get my invoice"}
{"_id":"q3","text":"how long does a refund take"}

data/qrels/dev.tsv (tabs between the columns)
query-id	corpus-id	score
q1	d1	1
q1	d4	0
q1	d2	0
q2	d2	1
q2	d3	0
q3	d3	1
q3	d2	0

data/qrels/test.tsv
query-id	corpus-id	score
q2	d1	0
q3	d1	0
```

The collection says that a judge's grade of 2 or more counts as relevant. Import the layouts, the query formats, `Topics`, `TestCollection` and `DepthPool` from `@capricious/collections`, not from `@zukhruf/evals/ranking`. The classes tell each other by `instanceof`, so a layout or a `DepthPool` of `@capricious/collections` takes a `TestCollection` of `@zukhruf/evals/ranking` as one with no grades, with no error ([Move from `@zukhruf/evals/ranking`](../../packages/collections/README.md#move-from-zukhrufevalsranking)).

```ts title="src/collections/help.ts"
import { fileURLToPath } from 'node:url';

import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { BeirLayout } from '@capricious/collections';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
```

The judge of this recipe calls no model, so you can run every command below for free. Its provider is the `FakeBatches` of this repo's tests, `packages/cli/src/testing/fake-batches.ts`; copy that file to the top of the root. It gives the grades that the judge file lists. A real judge has a provider's batch API in its place, such as `anthropic.experimental_batch()`, or sends [one call for each request](./declare-an-evaluation-in-folders.md#a-judge-that-sends-one-call-for-each-request) through a `LocalBatch`:

```ts title="src/judges/umbrela.ts"
import { fileURLToPath } from 'node:url';

import { Route, WaitForEnd } from '@zukhruf/batch';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

import { FakeBatches } from '../../fake-batches.ts';

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(
    new Route({
      api: new FakeBatches({
        folder: fileURLToPath(new URL('../../provider', import.meta.url)),
        // The grades of each batch, in the order of the split's qrels.
        batches: [
          [3, 2, 0, 3, 0, 1, 1],
          [0, 2],
        ],
      }),
      model: 'claude-haiku-5-5',
    }),
  ),
  sampling: { kind: 'fixed' },
} satisfies Judge;
```

The check allows one wrong answer of each kind. A **false positive** is a pair that people graded 0 and the judge found relevant. A **false negative** is a pair that people graded 1 and the judge did not find relevant. `of` is how many such pairs the split holds:

```ts title="src/checks/umbrela-on-help.ts"
import type { Check } from '@capricious/cli';

import help from '../collections/help.ts';
import umbrela from '../judges/umbrela.ts';

export default {
  judge: umbrela,
  parts: [
    {
      collection: help,
      split: 'dev',
      pass: {
        falsePositives: { atMost: 1, of: 4 },
        falseNegatives: { atMost: 1, of: 3 },
      },
    },
  ],
} satisfies Check;
```

The outputs below are of the built bin, run in the root on 2026-12-25, and on 2026-12-26 for the failed pair. The ids of the judgings change from run to run.

```text
$ npx capricious list --root .
umbrela-on-help  judge umbrela  parts help@dev (false positives at most 1 of 4; false negatives at most 1 of 3)

$ npx capricious plan umbrela-on-help --root .
judge-check:help@dev/umbrela: hold (manual): stale: never run; 7 pairs in 1 attempt, cost unknown: a route of the judge has no counter
check:umbrela-on-help: run (automatic): never run
```

A check has two kinds of stage. `judge-check:help@dev/umbrela` is paid and manual: it gets the judge's grades. `check:umbrela-on-help` is free: it counts the wrong answers. Now run the check:

```text
$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
judge-check:help@dev/umbrela: running
7 graded pairs: 0 checked with the same request, 7 to check
batch batch-1 on route 1 (claude-haiku-5-5) started: 7 requests
batch batch-1 on route 1 (claude-haiku-5-5) ended completed
output/judge-checks/help/dev/umbrela/f69c42a3-570a-421f-adc7-89d0b9767dc9.json
judging: f69c42a3-570a-421f-adc7-89d0b9767dc9
grades: 0 2, 1 2, 2 1, 3 2, failed 0
graded 1 or more: 5/7; graded 2 or more: 3/7; graded 3 or more: 2/7
7 calls: 70 input tokens, 7 output tokens, $0.0000052500000000000006 at list price
judge-check:help@dev/umbrela: done
check:umbrela-on-help: running
help@dev: pass, false positives 1 of 4, at most 1; false negatives 1 of 3, at most 1
  7 pairs, relevance level 2: kappa at relevance level 1 0.4615, 2 0.4167, 3 0.6957
  true positive rate at relevance level 1 100.0%, 2 66.7%, 3 66.7%; false positive rate at relevance level 1 50.0%, 2 25.0%, 3 0.0%
umbrela-on-help: pass
output/checks/umbrela-on-help.json
check:umbrela-on-help: done
exit 0
```

The judge gave 2 to `q1` with `d4`, which people graded 0: one false positive. It gave 1 to `q3` with `d3`, which people graded 1: one false negative. Each is within its mark, so the judge passes.

## A second run sends nothing

The grades are on disk, so the same command prints the verdict again, with the same exit code, and pays nothing:

```text
$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
judge-check:help@dev/umbrela: up to date
check:umbrela-on-help: up to date
help@dev: pass, false positives 1 of 4, at most 1; false negatives 1 of 3, at most 1
  7 pairs, relevance level 2: kappa at relevance level 1 0.4615, 2 0.4167, 3 0.6957
  true positive rate at relevance level 1 100.0%, 2 66.7%, 3 66.7%; false positive rate at relevance level 1 50.0%, 2 25.0%, 3 0.0%
umbrela-on-help: pass
output/checks/umbrela-on-help.json
exit 0
```

## A changed mark decides again and sends nothing

Set `falsePositives: { atMost: 0, of: 4 }`: now the judge may never call a wrong document relevant. Only the free stage is stale, and the same grades fail:

```text
$ npx capricious plan umbrela-on-help --root .
judge-check:help@dev/umbrela: hold (manual): up to date
check:umbrela-on-help: run (automatic): definition

$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
judge-check:help@dev/umbrela: up to date
check:umbrela-on-help: running
help@dev: fail, false positives 1 of 4, at most 0; false negatives 1 of 3, at most 1
  7 pairs, relevance level 2: kappa at relevance level 1 0.4615, 2 0.4167, 3 0.6957
  true positive rate at relevance level 1 100.0%, 2 66.7%, 3 66.7%; false positive rate at relevance level 1 50.0%, 2 25.0%, 3 0.0%
umbrela-on-help: fail
output/checks/umbrela-on-help.json
check:umbrela-on-help: done
exit 3
```

One mark that is not kept fails the whole check, also when each other mark is kept.

## A part with no mark is reported and decides nothing

Set the mark back to `{ atMost: 1, of: 4 }`, and add a second part, with no `pass`:

```ts
{ collection: help, split: 'test' },
```

`judge-check` sends the two pairs of `test` only, because the grades of `dev` are on disk. The lines of the paid stage are left out here:

```text
$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
judge-check:help@dev/umbrela: up to date
judge-check:help@test/umbrela: running
2 graded pairs: 0 checked with the same request, 2 to check
…
judge-check:help@test/umbrela: done
check:umbrela-on-help: running
help@dev: pass, false positives 1 of 4, at most 1; false negatives 1 of 3, at most 1
  7 pairs, relevance level 2: kappa at relevance level 1 0.4615, 2 0.4167, 3 0.6957
  true positive rate at relevance level 1 100.0%, 2 66.7%, 3 66.7%; false positive rate at relevance level 1 50.0%, 2 25.0%, 3 0.0%
help@test: no pass mark
  2 pairs, people graded each 0: the judge graded 0 1, 1 0, 2 1, 3 0
  false positive rate at relevance level 1 50.0%, 2 50.0%, 3 0.0%
umbrela-on-help: pass
output/checks/umbrela-on-help.json
check:umbrela-on-help: done
exit 0
```

The judge got one of the two pairs of `test` wrong, and the check still passes. Use such a part for pairs that you want to see and cannot hold a judge to. A check in which no part has a mark does not load.

## A mark that does not fit the data is refused

In a fresh copy of the root, write `falsePositives: { atMost: 1, of: 5 }`. The split holds four such pairs, so the command stops before it sends anything (`<root>` stands for the path of the root):

```text
$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
capricious: <root>/src/checks/umbrela-on-help.ts has 1 problem:
- parts.0.pass.falsePositives.of: is 5, and help@dev holds 4 pairs that people graded 0
exit 1
```

So a mark is always about the pairs that you counted. When people grade more pairs, count again, and choose `atMost` again for the new number. `plan` does not show this problem; `judge-check` finds it before it sends.

## A failed pair leaves no verdict

A provider can fail a pair. In another fresh copy, the last grade of the first batch in the judge file is `'failed'` in place of `1`. The last line before the exit code is on stderr:

```text
$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
…
grades: 0 2, 1 1, 2 1, 3 2, failed 1
  1 failed: overloaded
…
judge-check:help@dev/umbrela: failed
check:umbrela-on-help: running
umbrela-on-help: no verdict: 6 of 7 pairs hold a grade
output/checks/umbrela-on-help.json
check:umbrela-on-help: done
capricious: The stage "judge-check:help@dev/umbrela" failed: 1 of the 7 pairs sent got no grade; run the same command again: it sends only the pairs with no grade
exit 1

$ npx capricious judge-check umbrela-on-help --root .; echo "exit $?"
judge-check:help@dev/umbrela: running
7 graded pairs: 6 checked with the same request, 1 to check
batch batch-2 on route 1 (claude-haiku-5-5) started: 1 request
…
judge-check:help@dev/umbrela: done
check:umbrela-on-help: running
help@dev: pass, false positives 1 of 4, at most 1; false negatives 1 of 3, at most 1
  7 pairs, relevance level 2: kappa at relevance level 1 0.7200, 2 0.4167, 3 0.6957
  true positive rate at relevance level 1 100.0%, 2 66.7%, 3 66.7%; false positive rate at relevance level 1 25.0%, 2 25.0%, 3 0.0%
umbrela-on-help: pass
output/checks/umbrela-on-help.json
check:umbrela-on-help: done
exit 0
```

A missing answer is neither right nor wrong, so the first run says neither pass nor fail.

**The second run is paid, for the failed pair alone.** The six grades of the first run are on disk and are not sent again. While a pair still gets no grade, the command exits 1, and the next one sends that pair again.

## Things to know

- **The exit code is the answer.** A script can stop on it:

  | Exit | When                                                                                                          |
  | ---- | ------------------------------------------------------------------------------------------------------------- |
  | 0    | the judge is within every pass mark                                                                           |
  | 1    | no verdict: a pair has no grade, a mark does not fit the data, or a file or a stage failed; stderr says which |
  | 2    | the command line is wrong                                                                                     |
  | 3    | the judge is over a pass mark                                                                                 |

- **Only `judge-check` sends the pairs of a check.** `plan` counts them. `repro` decides again from the grades on disk, holds the paid stage while it has a pair to send, and exits 0 also when the judge fails.
- **A check and an evaluation share the paid stage.** When both name one judge and one split, each pair is sent once, and the lowest `budget` that one of them declares holds for the send. A check takes a `budget` as an evaluation does, beside a judge whose every route, or whose `LocalBatch`, has a counter.
- **A failed check blocks nothing.** `judge` still grades holes with that judge, and `score` still reads its grades. Stop your own script on exit 3.
- **A mark can be changed after you know the grades.** Nothing refuses it. The file of the check is in git, so the change shows there. Choose the mark first.
- **A few pairs prove little.** A judge that makes no mistake on 5 pairs can still be wrong often. The output prints the count beside each mark for this reason.
- **The verdict is in `output/checks/<check>.json`**, with the marks that decided it and the agreement of each part. Delete it when you like: `repro check:<check>` makes it again, for free, from `output/judge-checks/`.
- **What a check refuses when it loads**, naming the field: a judge or a collection that no file of its folder default-exports, a collection of `NoGrades`, a split that the collection does not have or that a decision holds out, one split twice, a mark on a graded collection, an `atMost` that is not below `of`, an empty `pass`, no mark in any part, a relevance level that the judge cannot give, and a name that another declaration has.
