# Recipe: Confirm a decision

**Use case.** You explore systems on one split and pick the change that leads. Its lead there is chosen, not measured: the split you picked it on cannot also confirm it. So you state, before any score of a held-out split exists, which change you will confirm against which baseline and by what rule: the change must win on nDCG@10, and RR is reported. capricious then runs the two systems on the held-out split once, decides `ship` or `dont-ship`, and keeps that record as final: it prints it again and runs nothing more on the split, and it refuses a confirmation of the split's data or of its queries under another declaration, by this decision or any other ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)).

**What you need.** A root whose collection declares two splits or more ([ADR 0006](../adr/0006-a-collection-declares-its-splits.md)), an evaluation of it, and git: a held-out split is spent by a record, committed or on disk. How to write the files of a root is in [Declare an evaluation in folders](./declare-an-evaluation-in-folders.md).

## The steps

1. Write one file in the srcDir's `decisions/`. It imports its evaluation and declares the selection split, the held-out splits, the baseline, the rule and the test, and no change yet. From then on, no evaluation runs the held-out splits and no comparison compares them.
2. Run `npx capricious score <evaluation> --root <root>`. It scores the splits that no decision holds out; the selection split is one of them.
3. Run `npx capricious plan <decision> --root <root>`. While the change is not set, the confirm stage of each held-out split is blocked: the root does not declare it, `plan` names it with the leader on the selection split, and `confirm` refuses with the same line.
4. Set `confirm.change` to the system you picked. When the judge grades the pool, run `npx capricious judge <evaluation> --root <root>` now: the record is final, and a later grade changes nothing in it. When a `judge` was stopped, run it again before `confirm`. Then run `npx capricious confirm <decision> --root <root>`. It runs the baseline and the change on each held-out split, decides, and writes `<outDir>/decisions/<decision>/<split>.<key>.json`, where the key is that of the split's data. It exits 0 when every split ships and 3 when one does not.
5. Commit the record with the decision file. The split is confirmed: `confirm` prints its record from then on, and another declaration, of this decision or of any other on a split that has the same data or shares a query, is refused.

## The program

The root is a scratch folder of eight one-word queries, `q1` to `q8`, each with one relevant document, `d1` to `d8` (`apple pie`, `banana pie`, …). The collection reads them with `BeirLayout`, whose `qrels/dev.tsv` grades `q1` to `q3` and whose `qrels/test.tsv` grades `q4` to `q8`. Three free systems rank every document: `exact` ranks first the document that holds the query's word, `by-id` ranks the documents by id whatever the query, and `reverse` ranks last the document that holds the query's word. The qrels are complete, so the evaluation declares no pool and no judge ([ADR 0011](../adr/0011-an-evaluation-of-complete-qrels-declares-no-judge.md)): its score and confirm stages read the qrels as they are. Import the layouts, the query formats, `Topics`, `TestCollection` and `DepthPool` from `@capricious/collections`, not from `@zukhruf/evals/ranking`. The classes tell each other by `instanceof`, so a layout or a `DepthPool` of `@capricious/collections` takes a `TestCollection` of `@zukhruf/evals/ranking` as one with no grades, with no error ([Move from `@zukhruf/evals/ranking`](../../packages/collections/README.md#move-from-zukhrufevalsranking)).

```ts title="src/collections/fruit.ts"
import { fileURLToPath } from 'node:url';

import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { BeirLayout } from '@capricious/collections';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
```

```ts title="src/evaluations/fruit-eval.ts"
import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';

import fruit from '../collections/fruit.ts';
import byId from '../systems/by-id.ts';
import exact from '../systems/exact.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: fruit,
  systems: { 'by-id': byId, exact, reverse },
  depth: 8,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
};
```

The decision picks on `dev` and holds `test` out. `by-id` is the baseline, and the change is not set yet:

```ts title="src/decisions/pick.ts"
import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/fruit-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'by-id',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: ['RR'] },
  },
  test: { resamples: 1000, seed: 42 },
} satisfies Decision<typeof evaluation>;
```

The outputs below are of the source bin, run on 2026-12-16 in the root, with `npx capricious` standing for `node --conditions=@capricious/source packages/cli/src/cli.ts` of this repo. The root is a git repository with no commit yet.

```text
$ npx capricious list --root .
fruit-eval  collection fruit  splits dev, test  no judge  systems by-id, exact, reverse
pick  evaluation fruit-eval  selection dev  held out test  baseline by-id  no change yet

$ npx capricious plan pick --root .
confirm:pick@test: blocked (manual): confirm.change is not set; dev has no scores yet: capricious score fruit-eval scores it
```

`score` runs and scores `dev` only:

```text
$ npx capricious score fruit-eval --root .
run:fruit@dev/by-id: running
…
score:fruit-eval@dev: running
┌─────────┬─────────┬────────┐
│ (index) │ nDCG@10 │ RR     │
├─────────┼─────────┼────────┤
│ by-id   │ 0.7103  │ 0.6111 │
│ exact   │ 1       │ 1      │
│ reverse │ 0.3155  │ 0.125  │
└─────────┴─────────┴────────┘
…
by-id: Unjudged@8 0.875 > 0: the top holds pairs no one graded; they count as not relevant, as fruit-eval declares no judge
exact: Unjudged@8 0.875 > 0: the top holds pairs no one graded; they count as not relevant, as fruit-eval declares no judge
reverse: Unjudged@8 0.875 > 0: the top holds pairs no one graded; they count as not relevant, as fruit-eval declares no judge
score:fruit-eval@dev: done

$ npx capricious plan pick --root .
confirm:pick@test: blocked (manual): confirm.change is not set; on dev the leader on nDCG@10 is exact
```

With `change: 'exact'` set in `src/decisions/pick.ts`, the held-out split gets its stages, the two systems only:

```text
$ npx capricious plan pick --root .
run:fruit@test/by-id: run (automatic): never run
run:fruit@test/exact: run (automatic): never run
confirm:pick@test: run (manual): never run, upstream "run:fruit@test/by-id", upstream "run:fruit@test/exact"

$ npx capricious confirm pick --root .; echo "exit $?"
run:fruit@test/by-id: running
by-id: indexed in 0 ms
output/runs/fruit/test/by-id.txt: 5 queries
output/runs/fruit/test/by-id.json: 5 query times
run:fruit@test/by-id: done
run:fruit@test/exact: running
exact: indexed in 0 ms
output/runs/fruit/test/exact.txt: 5 queries
output/runs/fruit/test/exact.json: 5 query times
run:fruit@test/exact: done
confirm:pick@test: running
by-id: Unjudged@8 0.875 > 0: the top holds pairs no one graded; they count as not relevant, as fruit-eval declares no judge
exact: Unjudged@8 0.875 > 0: the top holds pairs no one graded; they count as not relevant, as fruit-eval declares no judge
output/decisions/pick/test.995a83708006b5f3.json
confirm:pick@test: done
test: ship, exact against by-id
  success nDCG@10: won, 0.3645 to 1.0000, difference 0.6355, superiority low 0.6017 at 95% against 0.0000, deterioration high 0.6657 at 95% against 0.0000
  secondary RR: reported, 0.1769 to 1.0000, difference 0.8231, interval [0.7814, 0.8595] at 95%
  scored before this confirmation: dev
exit 0
```

The record holds the `JsonDecision` of `@zukhruf/evals` and capricious's `confirmation` key. The names of the record on this page are of a run on 2026-12-25, and its fields and `digest` of one on 2026-12-28:

```json title="output/decisions/pick/test.995a83708006b5f3.json (its confirmation key)"
"confirmation": {
  "collection": "fruit",
  "split": "test",
  "snapshot": {
    "snapshot": "h1:iofzMTQoXzE1RYpurvgldqGCUjoFqyRbPigynqc5YGA=",
    "layout": { "format": "beir", "split": "test" }
  },
  "declaration": "sha256:1f4bbb54d1dea3970af7a980d00cd3a3fe6be8bb946f37fbcf29b78544878210",
  "queries": [
    "0cb0d2c127d192f2",
    "220e1c1cfdb3f41d",
    "31144846f4369749",
    "809e7ad5fcc62a1f",
    "b0a090f783d19232"
  ],
  "queryIds": [
    "4b824221a02549ba",
    "8f6c258a5d2efe3d",
    "a96dece7cc9285b3",
    "dbf1bdba02122b2a",
    "eb793a6f75d6cfe4"
  ],
  "queryColumns": null,
  "commit": null,
  "foreknowledge": ["dev"],
  "digest": "sha256:09510fdfc96d8e13966d9347c7a59ee0a807e37e792dc916772e433929110d17"
}
```

`queries` holds a digest of each query's id and value, `queryIds` one of each id alone, and `queryColumns` the columns that the layout reads for a query, null for the default ones. With them a later `confirm` tells whether another split holds one of these queries.

When the evaluation declares `slices`, the key also holds `slices`, a list with one entry for each: its `name`, `query` and `document` as declared, then `kind: "scored"` with its `counts` and, in `measures`, the `measure`, `baseline`, `change` and `difference` of each measure of the rule, or `kind: "unscored"` with a `reason`; the decision does not read them ([ADR 0022](../adr/0022-a-slice-of-a-collection-is-scored-beside-the-whole-and-decides-nothing.md)).

After `git add -A && git commit -m 'pick confirms exact on test'`, `test` is confirmed: `confirm` prints the committed record and runs nothing. Another rule, `success: ['nDCG@10', 'RR']` with no secondary measure, is refused, and the record stays as committed. So is a second decision, `src/decisions/other.ts`, that holds out `test` with `change: 'reverse'`. With the rule as committed, an edit of `src/systems/exact.ts` that ranks the other documents by id, highest first, changes nothing: the bin prints the committed record again:

```text
$ npx capricious confirm pick --root .; echo "exit $?"
confirm:pick@test: confirmed at 1fdc1f4ffb91 (output/decisions/pick/test.995a83708006b5f3.json)
test: ship, exact against by-id
  success nDCG@10: won, 0.3645 to 1.0000, difference 0.6355, superiority low 0.6017 at 95% against 0.0000, deterioration high 0.6657 at 95% against 0.0000
  secondary RR: reported, 0.1769 to 1.0000, difference 0.8231, interval [0.7814, 0.8595] at 95%
  scored before this confirmation: dev
exit 0

$ npx capricious confirm pick --root .; echo "exit $?"
capricious: confirm:pick@test: blocked (manual): split 'test' of fruit is spent: decision pick confirmed fruit@test at 1fdc1f4ffb91; replace it in confirm.splits with a new held-out split
exit 1

$ git status --short
 M src/decisions/pick.ts

$ npx capricious confirm other --root .; echo "exit $?"
capricious: confirm:other@test: blocked (manual): split 'test' of fruit is spent: decision pick confirmed fruit@test at 1fdc1f4ffb91; replace it in confirm.splits with a new held-out split
exit 1

$ npx capricious confirm pick --root .; echo "exit $?"
confirm:pick@test: confirmed at 1fdc1f4ffb91 (output/decisions/pick/test.995a83708006b5f3.json)
test: ship, exact against by-id
  success nDCG@10: won, 0.3645 to 1.0000, difference 0.6355, superiority low 0.6017 at 95% against 0.0000, deterioration high 0.6657 at 95% against 0.0000
  secondary RR: reported, 0.1769 to 1.0000, difference 0.8231, interval [0.7814, 0.8595] at 95%
  scored before this confirmation: dev
exit 0
```

On a second root of the same files, `change: 'reverse'` does not ship, and the bin exits 3:

```text
$ npx capricious confirm pick --root .; echo "exit $?"
…
confirm:pick@test: done
test: dont-ship, reverse against by-id
  success nDCG@10: lost, 0.3645 to 0.3155, difference -0.0490, superiority low -0.0782 at 95% against 0.0000, deterioration high -0.0198 at 95% against 0.0000
  secondary RR: reported, 0.1769 to 0.1250, difference -0.0519, interval [-0.0936, -0.0186] at 95%
exit 3
```

## What the output shows

- **Nothing ran on `test` before the change was set.** `list`, `plan` and `score` touch `dev` only; the decision had no stage, only the blocked line of its confirm stage, which named the leader on `dev` by the rule's first success measure.
- **`test` ran the two systems of the decision only**: `by-id` and `exact`, not `reverse`. Their runs are the split's runs, `runs/fruit/test/`, and the confirm stage scored them in memory: no scores file of `test` exists.
- **`exact` won on nDCG@10**: its superiority test reads the low end of a one-sided cut of the bootstrap differences, 0.6017 on 2026-12-16 (a percentile cut then; a BCa cut since @zukhruf 0.8.661, evals ADR 0023), above 0 at 1 − 0.05 / 1, one success measure. RR is reported and never decides. The rule, the tests and the statuses are `@zukhruf/evals`' (`decideRuns`, evals ADR 0020); capricious prints them as the record holds them.
- **`reverse` lost on nDCG@10**: its deterioration test's high end of a one-sided cut of change − baseline, −0.0198 on 2026-12-16, lies below 0, so the decision is `dont-ship` and the bin exits 3.
- **The record names what it knew**: `foreknowledge` lists `dev`, scored before this confirmation; `commit` is null before the first commit of the root, and holds `HEAD` after it.
- **The commit confirmed `test` for good.** The bin reads the record of every decision in every commit of the repository that a ref or a reflog reaches, a side that a merge did not keep included, then those on disk, in the root's outDir and in the repository's working tree. A file under `decisions/` with no key in its name is no record, and the bin never opens it. The committed record has the declaration of `pick` on `test` and the split's key, so the split has no stage left: `confirm` prints the record, from git when it is not on disk, and the edited `exact` ran nothing. The edited rule is another declaration, and the committed record has `test`'s key, so its confirm stage is blocked and nothing runs. The second decision, `other`, is blocked by the same record: the key is the data's, not a decision's. So `reverse` never ran on `test`, `judge` sends nothing for it, and `plan` prints the same line. A record with another key refuses a split too when the two share a query. Only the loaded split tells that, so the bin loads the split when a record of other data exists, and prints the same line; `plan --check` loads none and names the stage in `manual stages not checked`.

## Things to know

- **Commit the record.** A record on disk spends the split too, in the root's own outDir and under any other outDir or root of the repository, but the bin does not see one that another outDir or root keeps in a `node_modules` folder or behind a linked folder, nor one that only another clone or worktree has: commit the record, and share the commit, before anyone else confirms ([the holes that stay](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). Only git keeps a record: a deleted record that git never held spends nothing, and neither does a root that ignores `decisions/`. A renamed or deleted decision's records stay in git's history, and a commit that a reset or an amend dropped stays in the reflog until gc; the bin reads them on any branch, an orphan one too, and from any root of the repository. So a new name, a new split name, a new outDir or a second root over the same data does not unspend its queries. In a shallow clone, which can lack the commit of a record, `plan` prints an open confirm stage as `blocked (manual)` and `confirm` exits 1: run `git fetch --unshallow`. A root outside git reads the records on disk only, in its outDir and in its own folder: `run`, `plan`, `dag`, `repro` and `qrels` work there, but `confirm` does not, as its record holds the commit: `git rev-parse` fails, and the bin prints its first line with exit 1.
- **A record that does not read still spends its split.** A record is cut when it is empty, cut short, in merge conflict or edited by hand, when you have no permission to read it, when its path is too long to look at, when something that is no file, such as a folder or a pipe, has its name, or when it is a link that leads to nothing, or a link in a commit. A renamed file is not cut: its content says which data it confirmed. A folder that you have no permission to read can hold a record, so it blocks each open confirm stage too, and the line names each such folder. So does a folder whose path is too long or whose disk does not answer, and a link that leads to itself or to nothing, such as one to a drive that is away, in place of the outDir, of its `decisions` folder or of a decision's folder: the line says what hides each folder. A file, a pipe or a socket in one of these three places blocks the stage too: `<path>: is no folder, so it can hold no record: move it away`. When a record or a folder changes while the bin reads it, the stage is blocked as well, unless the entry is gone. For a hidden folder, do what the line says; or, when you cannot, commit every record and confirm in a git worktree outside these folders (`git worktree add <path>`, then install the packages there), and commit the new record there: the main tree then prints the split as confirmed. The worktree has only what a commit holds, so it does not see another record. While git, the outDir or the working tree holds a whole copy, nothing is lost: `confirm` prints the record, and writes the whole text back over the decision's own cut file (`<file>: restored`), or ends with a line that says why it cannot, unless you have no permission to write there. It never writes over a file that you have no permission to read: it ends with a line that names the file. With no whole copy, the key in its name still says which data it confirmed, so `plan` prints `confirm:<decision>@<split>: blocked (manual): <file>: does not read as a decision record, and …`, and `confirm <decision>` stops with that line and exit 1. While a decision's change is not set, its line says that instead. Every other stage of the root runs. No way on deletes the file:
  - Restore the file from git or a backup. The printed path starts at the repository's top, so run git there: `git checkout HEAD -- <file>`. Without `HEAD`, git puts back the staged file, which can be the damaged one. In an unfinished merge, that command takes your side, and `git checkout MERGE_HEAD -- <file>` takes the other. When the record was committed damaged, `git log --all --full-history -- <file>` lists the commits that changed it, on every branch and on a side that a merge did not keep, and `git show <commit>:<file>` prints what one holds; `git checkout <commit> -- <file>` restores the file from the commit that holds it whole.
  - When neither holds it and the line says that the split is spent, put a new held-out split in its place in `confirm.splits`: `confirm <decision>` refuses while one of its splits is blocked. The new split must share no query with the old one. While a collection of the root still has the old split, under any name, `confirm` reads its queries and refuses a split that shares one.
  - When the line says that no declared split has the key, the bin cannot know which queries are spent, so each open confirm stage of the root is blocked. Declare the data that the record confirmed again, as a split of a collection that an evaluation or a decision reads: `confirm` then compares the queries.
  - When the file and its data are both gone, accept the loss in the decision, with the key that the line gives: `confirm: { …, lost: ['995a83708006b5f3'] }`. It lifts the block of that key for that decision only, and unspends no query that is known to be spent. The new record keeps the list, and `confirm` prints it: `accepted as lost: 995a83708006b5f3`. The new split can then hold a query that the lost record spent, and nothing tells you.
- **The declaration is what the file declares, not its bytes**: the record holds the SHA-256 of the canonical JSON (RFC 8785) of the evaluation, the collection, the selection split, the one held-out split, the baseline, the change, the rule and the test. A comment or a reflow of the file is the same declaration, and `confirm` prints the record; so does a held-out split added beside it, which confirms on its own, new corpus documents and all. Another margin, measure, baseline, change or seed is another declaration, refused. A new rule or a new change needs a new held-out split, of data and queries that no record holds.
- **A confirmation is final.** Once a record of the split's declaration and key exists (the key is the data's snapshot and the split's layout), the split has no stage: no run, judge or confirm stage, in `plan`, `confirm`, `run`, `dag` or `repro`. An edited change system or another judge changes nothing in the record, whose `commit` names the code it ran with. More grades or new corpus documents change the key; the bin then loads the split, and a record of its own declaration that shares a query with it is still its confirmation, so nothing runs again. While the split does not load, such as one whose qrels file is missing or holds a bad row, its confirm stage is `blocked (manual)` with the reason, and every other stage runs. Only a `TestCollectionError` counts as a split that does not load; any other error, such as a mistake in a layout of your own, or the `TypeError: fetch failed` of a file system of your own that reads over the network, stops the command. `plan --check` does not load it: it names the confirm stage in `manual stages not checked`. The bin does not warn that the data changed: the record stands. `plan --json` gives each confirmed split as `{ "action": "confirmed", "stage", "place" }`, its place the commit's full hash and the path from the repository's top, or the path of a file on disk.
- **A record follows the current format.** A committed record is read with the current `JsonDecision` of `@zukhruf/evals`, with no migration ([ADR 0007](../adr/0007-a-decision-confirms-one-change-once-on-a-held-out-split.md), "Changed 2026-12-18", #9276). When that format changes, an older record is refused, also the record of a spent split, which then cannot be decided again: since zukhruf ca12c538 a record must name its BCa interval (`test.interval`), so a record written before that is refused.
- **`confirm` never sends a paid batch.** Its targets are the confirm stages, so the engine holds a stale judge stage of the split, as for `repro`. `capricious judge <evaluation>` grades the pool of a held-out split that is not confirmed yet, from the decision's baseline and change: run it before `confirm`. A pair that was never sent counts as not relevant in the confirmation, and the bin warns with the coverage.
- **`confirm` keeps the grades of a `judge` that was stopped.** With no batch recorded, it first writes the replies in the judge's journal to a judgments file, and sends nothing. With a batch recorded and a pair with no grade, it exits 1, records nothing and names the command that reads the batch. A pair that another decision's change brought into the split's pool counts too. On 2026-12-25, with the built bin on the data above, with `by-id` and `exact`, a judge on a fake batch API and a pool of depth 1, after a kill of `judge` among the replies of `test`:

  ```text
  $ npx capricious confirm pick --root .; echo "exit $?"
  run:fruit@test/by-id: up to date
  run:fruit@test/exact: up to date
  confirm:pick@test: running
  capricious: The stage "confirm:pick@test" failed: judge:fruit@test/judge has 5 pairs with no grade and a batch recorded for it, and a confirmation is final, so nothing was decided; run capricious judge fruit-eval first, which reads that batch
  exit 1
  ```

  `judge` reads that batch only while the judge, the change and the pooled systems are those that it was sent with. After an edit of one of them, `judge` refuses too: put them back, run `judge`, and make the edit again.

- **Check the judge on the selection split.** A held-out split has no judge-check stage and no agreement stage, and a check with a part on it does not load: a judge that was tuned on those answers would then grade the holes that the confirmation scores. A judge check that was paid for before the decision held the split out keeps its files.
- **A held-out split is the data's.** It is held out by its snapshot key, the collection's snapshot and the split's layout, so an evaluation over a copy of the collection file runs and scores no held-out split. A comparison of `test`, and `capricious qrels <evaluation> --split test`, are refused with a `DeclarationError` that names the decision, and so is a decision whose selection split another decision holds out. Two decisions may declare one held-out split, but the first confirmation spends its data and its queries: the second is refused before a system runs, also when its collection file reads another column of the same data. When the data changed too, two collection files that read other query columns share a query when they share its id. A second root of the repository over other data, with other queries, confirms its own split, even with the same names. A deliberate copy of the held-out data (an alias split over a copy of its qrels file, its queries under new ids, a copy with one byte changed) is outside what the guard sees; keep such data outside the repository, as offers-evals does.
- **A relative margin needs a baseline mean above 0** on the held-out split: otherwise `decideRuns` refuses it, and the confirmation fails with a `DeclarationError` of the decision file at `confirm.rule`, and writes no record.

| Exit | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | every held-out split of the decision ships                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 1    | a declared file, a stage or the pipeline failed: a batch of the split's judge that still has pairs with no grade, the file of a confirmed split's record that you have no permission to read (nothing is written over it), or what blocks a split before a system runs: a record of another declaration that spent it; a decision record that does not read; a folder that can hold a record and cannot be read (no permission, a link that leads to itself or to nothing, a name that is too long, a disk that does not answer); a file, a pipe or a socket where the record goes, or no permission to write there; what cannot be read for one of these causes, or is no folder, in place of a folder of the runs, of the scores of its evaluation or, with a judge, of the judgments, the judge's journal and its recorded batch; the same causes, or a folder, in place of a run file, a speed record, a scores file, that journal or that batch's record, but a link to nothing at a run file or a speed record, which the run replaces; a pipe or a socket in place of that journal or that record; no permission to write in the folder of the judgments or of that journal, when the journal is there and no batch is recorded; or, in the line of a stale run stage, one of these causes, something that is no folder, or no permission to write, at the folder of its runs or of its journals |
| 2    | the command line is wrong                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3    | a held-out split does not ship: its record's decision is `dont-ship`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
