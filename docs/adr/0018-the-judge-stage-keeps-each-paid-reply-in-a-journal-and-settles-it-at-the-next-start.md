# The judge stage keeps each paid reply in a journal and settles it at the next start

Status: Accepted 2026-12-25 (backlog #10293).

Changed 2026-12-25 (#10701), decision 3: the next start of a stage settles its journal, but a stage can be gone before that: a decision holds its split out, or its evaluation, its judge's file or its split is removed. No command then reads its record or its journal. `plan` of the whole root starts from these files, not from the stages, and names each that no declared stage owns, with the decisions that hold its split out or the one that confirmed it. It prints no way to read them: a way changes the declarations by hand, and it can send a new paid batch or run systems on a held-out split, under conditions that a line cannot carry, so the [recipe](../recipes/run-a-declared-evaluation.md#collect-the-replies-by-hand) has it. It deletes nothing and fails no check, as the files are paid for and make no stage wrong. The loader does not refuse such a root: that would stop the `judge` or `judge-check` that reads the batch, and a declaration would be valid or not by a file that git ignores.

Changed 2026-12-25 (#10700), decisions 3 and 6: a confirm stage does step 2 of decision 3 too, before it scores, as its record is final ([ADR 0007](./0007-a-decision-confirms-one-change-once-on-a-held-out-split.md)). It runs inside the stage, where the engine holds the root's file lock, so no `judge` is at work on the journal. When a batch is recorded, the replies stay in the journal for the `judge` that attaches to it, and the confirm stage refuses while a pair waits for a grade. `score` and `agreement` still read the files alone: a judgments file that is written later makes both stale, and they run again.

Changed 2026-12-25 (#10556): the record of the batch, which the text below calls `pending.batch.json`, left the folder of the judgments files. It is `<judge>.batch.json`, beside the journal of decision 1. The next `@zukhruf/batch` keeps a lock file beside the record, and the lock file stays when the record is gone (zukhruf #10212). In the folder of the judgments it would be an output of the stage: `capricious.lock.json` would record it, and a clone, which lacks it, would find a paid stage stale. A start moves a record that an earlier version left at `pending.batch.json`, before step 1 of decision 3, so its batch is attached to and none is started beside it. `plan` and the count of `repro` read that record where it is. When both files are there, the stage stops with one line that names both, because each batch may be paid for, and when the file system refuses the move, with one that names both paths and the cause. The record is no output and no input of the stage, so it makes no stage stale: `plan` and a run name the record of a stage that is up to date. Each stage that can be the first to make a folder above the record, a run or an agreement too, makes it with `makeDurableFolder`, and a move syncs both folders.

Changed 2026-12-26 (#10155), decision 7: `CorruptJudgingError` is no longer a `CorruptJournalError`. It is an error of `@capricious/stages` with the journal's error as its cause, because the bin prints by the mark of an error's class, and a class with the mark has no subclass. Its message is the same. A line that is damaged after the judge read the journal gives the same refusal, at the read just before the send, and nothing is sent.

Changed 2026-12-26 (#10181): a failed pair after a resume that attached is no longer left open. The batch gives the same failure again, so the stage writes its files and fails with an `IncompleteJudgingError`, as it does for each pair that it sent and that has no grade. The next start finds no recorded batch and sends that pair alone.

Changed 2026-12-26 (#8127), decisions 3 and 5: a judge can send one call for each request, through its `LocalBatch` ([assessor ADR 0004](../../packages/assessor/docs/adr/0004-a-judge-sends-on-its-routes-and-the-judge-check-is-the-assessors.md)). It has no record, so the journal alone holds its replies, and each start settles it. A `LocalBatch` keeps a call's place until the stage asks for the next result, so each reply is in the journal before a new call takes its place. A stop by Ctrl-C, or by a key that the provider refuses, gives the stage each reply that had come. Any stop loses the calls on their way, at most the judge's `concurrency`: the provider may bill them, and their pairs are sent again. A judge that moves to one call for each request while a batch, or a start of one, is recorded is refused with an `UncollectedBatchError`, in the same place as a `BatchMismatchError`: its calls could pay again for what the batch answers. `plan` prints the refusal in place of the count, and the record and the journal stay.

Decision-makers: Ezz, on the design (2026-12-25); the main session, on the skip rule by request and on the rest from the evidence below.

A run keeps each answer in a journal ([ADR 0009](./0009-a-run-resumes-from-a-journal-keyed-by-its-stage-fingerprint.md)), but a judge stage held every reply in memory and wrote its judgments files at the end. The batch's record, `pending.batch.json`, covered a crash while the batch ran: the next `judge` attached to it. But `ProviderBatch` of `@zukhruf/batch` deletes the record when it is asked for the result after the last one, so a process that died between that and the files lost every reply that was paid for. A judge that sends one call for each request (#8127) will have no record at all, so a crash would lose all its replies.

Of five evaluation tools, three keep results during the run and can skip them in the next one: Inspect AI writes samples to its log, promptfoo a database row for each result, and DeepEval a cache file after each test case. ragas and UMBRELA write at the end (the research is `~/.claude/scratch/research/capricious-judge-journal-design.md`).

## Decision

1. **A `judge` or `judge-check` stage keeps each reply in a journal of `@zukhruf/journal` before it asks for the next one** (`JudgmentsJournal` of `@capricious/assessor`): `<outDir>/.journal/<collection>/<split>/judgments/<judge>.jsonl`, or `judge-checks/<judge>.jsonl`. The first reply writes a `judging` line before its own: the number of requests, and for each route the judge and the id that its judgments file gets. Then each reply is a `graded` or a `failed` line. A failed reply is kept because it can be paid for too, and the judgments file lists it with its reason.
2. **The path holds no key.** A run deletes the journals of other keys, whose answers are worth nothing now. A judge's replies were paid for, so no start deletes them unread. The request in each line says whether its grade still holds, as in a judgments file. A judge that changed can start a second `judging` line in the same file, because a judgments file names the one judge that gave its grades.
3. **A start does this, in order** (`judge`, `packages/stages/src/judge-stage.ts`):
   1. It reads the journal, and when it holds a reply, it says so: `<judge>: resumed with <n> of <m> requests answered`.
   2. When no batch is recorded, it settles the journal: it writes the judgments files, then deletes the journal.
   3. It reads the judgments files and works out the pairs with no grade.
   4. It checks the budget and sends those pairs. When a batch is recorded, the journal's pairs are among them, so the requests are the same as before, and the send attaches to the recorded batch in place of starting it again. After the attach, a `Failover` can still start a batch on its next route, and that one is paid.
   5. It appends each reply that the journal does not hold.
   6. It settles the journal.
4. **A reply is skipped when the journal has a line with the same query, the same document and one of the requests of its prompt**, on any route. An attached batch gives all of its results again. The request alone is no key: two queries of one text, or two documents of one passage, send the same request.
5. **The record goes first, then the files are written, then the journal is deleted.** At each moment one of them holds each reply that reached the journal. The files are written with `durableWrite`, in a folder that `makeDurableFolder` made. The journal holds the ids, so a process that dies between the files and the deletion leaves a journal that the next one settles into the same files.
6. **`plan` and the count of `repro` write nothing.** When no batch is recorded, they count the journal's replies with those of the files, each judgments once by its id. `score` and `agreement` read the files alone.
7. **A damaged line stops the stage**, with one line that says to repair or delete that line, never the file, and that a line that starts a judging can only be repaired (`CorruptJudgingError`, a `CorruptJournalError`). A torn last line is dropped, as in a run's journal.

## Considered Options

- **Write the judgments files under temporary names and rename them once the record is gone.** The files would still be written after the last reply, so a judge with no record would lose every reply of a crash before that.
- **An `acknowledge()` call of `@zukhruf/batch`, which would delete the record when the stage says so** (zukhruf #10185). Asking for the next result is that call already: the stage asks only once the last reply is in the journal. It would not serve a judge with no record.
- **Let the judgments file itself grow, line by line.** Its grades would count at once, so the next start would send fewer pairs, and a recorded batch refuses other requests than its own (`BatchMismatchError`). `score` would read a judging that is not done.
- **The stage's fingerprint in the path, as for a run.** An edit of the code would orphan replies that were paid for.

## Consequences

- With no recorded batch, a round that stopped leaves the judgments files of the replies of before and, when pairs are left to send, those of the rest.
- A changed judge keeps its old replies. With no recorded batch they become a judgments file, and their pairs are holes again. With one, a change that reaches a route of the record is refused with a `BatchMismatchError`, and the journal and the record stay.
- A deleted journal is a loss: with no recorded batch, its pairs are sent and paid again.

Left open:

- **A power loss right after the last result.** An append does not call fsync (`@zukhruf/journal` ADR 0003), so when the record is gone and the files are not yet written, the last lines can be lost, and their pairs are paid again.
- **The stage asks whether `pending.batch.json` exists**, because `ProviderBatch` cannot say whether it holds a send to resume (zukhruf #10435). A record that a person emptied by hand to `{"attempts":[]}` counts as one here and as none there, so the journal's pairs would be sent again.

## Confirmation

`packages/cli/src/past-version.test.ts`, through the bin on a temporary root, with a batch provider whose batches are files and which kills the process after a given reply: a judging killed among its replies, and after the last one; the same with the record of the batch then deleted by the test, for a process that died after the record was gone; and with the journal put back beside its judgments file, for one that died before the deletion of the journal; a failover killed in its second batch; a judge changed after the kill, with and without a record; a failed pair; the count of `plan`; `repro` of a journal that holds every reply; and a damaged line.
