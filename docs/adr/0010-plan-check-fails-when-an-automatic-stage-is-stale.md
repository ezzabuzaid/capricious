# plan --check fails when an automatic stage is stale

Status: Accepted 2026-12-15 (backlog #8014, Tier 2 change 10).

Changed 2026-12-18 (#9220 step C3, Ezz approved the design on 2026-12-18): `readSending` of `stages.ts` is now `sending` of the judge stages' `JudgeStage` strategy, `grading` and `checking`; `pendingRequests` and `estimateJudging` call it, and the check's selection is `JudgeCheck.unchecked` of `@capricious/assessor`.

Changed 2026-12-16 (#8387, design B, Ezz: yes): a judge stage that would send nothing no longer waits for a person. The `repro` commands that the check names (point 3) also bring each stale judge and judge-check stage upstream of their target that would send no request up to date, in a no-send mode where the bin refuses any request before it is sent (`judgeWhatSendsNothing` in `commands.ts`, `Judging` and `pendingRequests` in `stages.ts`). So after a code change or an `@zukhruf` bump, SciFact's judge stages at 0 pairs (point 4) leave the `manual stages not checked` line with the lock entries those commands rewrite. Point 4 stands: a manual stage still never fails the check, and point 6 stands: the code fingerprint and `@zukhruf/incremental` are unchanged, and `--check` still reads no collection.

Changed 2026-12-17 (#8280, Ezz: "Yes, as dvc repro"): points 2 and 3 and the `--json` check change. `capricious repro` with no stage brings every stale automatic stage of the root up to date, as `dvc repro` with no target runs the whole pipeline (`reproEvery` in `commands.ts`): the engine runs every automatic stage and holds each manual one, each judge and judge-check stage that would send 0 requests then runs in no-send mode (#8387), and a last line `manual stages held: <stages>` names each manual stage still stale. So `StaleStagesError` names one command, `capricious repro --root <root>`, and the `check` field of `--json` loses `commands`; the one-`repro`-per-last-stale-stage list of point 3 is gone, and with it the loop each caller wrote over it (CI, the run recipe and a test). Exit codes, point 4 and point 6 stand. The Confirmation tests read the new message and the new test `repro with no stage brings every stale automatic stage up to date` in `config.test.ts` runs it.

Changed 2026-12-18 (#8014 change 10, Ezz: "Print always"): a `compare` whose stage is up to date prints the verdicts that its file holds, as one whose stage runs prints them, so a reader sees the verdicts without opening the JSON, as `dvc metrics show` prints committed metrics without a rerun and `promptfoo view` shows cached results. The `compare` command reads the file (`printComparedVerdicts` in `stages.ts`) only when its target stage did not run (`run` in `commands.ts`), so the verdicts print once; `repro`, `report` and `diff` print as before. The exit code stays 0 for any verdict, and only `confirm`, the Decision, sets one by its verdict (3, a change that does not ship; point 2): a `compare` that failed on a worse verdict would gate on the selection split, and a gate checked there after each change is the repeated peeking that the held-out Decision prevents (ADR 0007). The tests `compare of a root with a fresh compare stage prints its verdicts once` and `compare of a root whose compare stage is up to date prints the verdicts of the run that wrote them and exits 0 on a worse primary` in `config.test.ts` run both cases through the bin.

Decision-makers: Ezz, on the change and its spec (2026-12-15): `plan --check` exits 1 when an automatic stage would run, names the manual stages without failing, and keeps `--json` parseable; on `--check` reading no collection data and on no CI step in this change (2026-12-15, through the coordinating session); the implementer session, on the rest from the evidence below.

A root commits its lock, `capricious.lock.json`, and its outputs. `plan` shows which stages are stale, but it exits 0 whatever it finds, so nothing fails when a commit changes what a stage used and leaves its output behind. On 2026-12-15 that is SciFact's state: `963617c` rewrote the lock on `@zukhruf` 0.8.562, and the next commit, `86c12a0`, moved the packages to 0.8.565, so `plan --root apps/scifact` shows 12 automatic stages to run, each for `package @zukhruf/batch@0.8.565 modified`, and exits 0.

The leaders that plan before they run give the answer as an exit code:

- `dvc status -q` prints nothing and exits 1 when a stage or its data changed, 0 when the pipeline is up to date ([dvc status](https://dvc.org/doc/command-reference/status), `-q`).
- `terraform plan -detailed-exitcode` exits 0 for an empty diff, 1 for an error and 2 for a diff ([terraform plan](https://developer.hashicorp.com/terraform/cli/commands/plan), "Other Options").
- `prettier --check` exits 1 when a file is not formatted and 2 when Prettier fails ([Prettier CLI](https://prettier.io/docs/cli), "Exit codes"; Prettier 3.10.1 on an unformatted file exits 1, 2026-12-15); `nx format:check` lists the files and exits 1.

## Decision

1. **`plan --check [<name>] --root <root>` prints the plan as `plan` does, then exits 1 when an automatic stage would run.** An automatic stage would run when the engine plans it `run` (`checkPlan`, `packages/cli/src/commands.ts`). The verdict reads the engine's steps, so a stage that the plan shows `blocked` fails the check when the lock holds it as stale, and only then.
2. **Exit 1, not 2.** The bin's exit 2 is a wrong command line and 3 is a decision that does not ship, so a stale lock takes 1, "an error that a person can fix", as `dvc status -q` and `prettier --check` do. stderr has one line, a `StaleStagesError`: `capricious: <n> automatic stages are stale: <stages>; bring them up to date with capricious repro <stage> --root <root> and …`.
3. **The command names one `repro` for each last stale stage**: each stale stage that no other stale stage names as `upstream`. `repro <stage>` runs the stale stages upstream of the stage, then the stage, so these commands bring every stale automatic stage up to date and run nothing else. The root is the path from the current folder, as `prettier --check` and `nx format:check` name a file, so a CI log reads `--root apps/scifact`.
4. **A manual stage never fails the check.** `judge` and `judge-check` send a paid batch, and `confirm` spends a held-out split once (ADR 0001, ADR 0007): a person starts each. A manual stage that is stale, held or a target, is named in a last line on stdout, `manual stages not checked: <stages>`. SciFact's judge stages stay stale at 0 pairs until #8387, so a check that failed on them would fail on every commit.
5. **`--check --json` prints the plan's JSON with a `check` field**: `{ "ok": true, "manual": [...] }`, or `{ "ok": false, "stale": [...], "commands": [...], "manual": [...] }`. stdout stays one JSON document; the error line goes to stderr, and the exit code is the same as without `--json`.
6. **`--check` reads no collection data.** Plain `plan` estimates each held judge stage once its runs are up to date, and the estimate loads the collection (`estimateHeldJudges` in `commands.ts`, `readSending` in `stages.ts`). A manual stage never fails the check (4), so its estimate cannot change the verdict: `--check` skips it, and a held judge stage shows its status only. The judge estimate is plain `plan`'s. So the check needs no network for a collection on the Hugging Face Hub, and no provider key.

## Considered Options

- **Exit 2 for a stale stage, as Terraform does.** The bin's 2 is a usage error already, and a CI step could not tell the two apart.
- **A manual stage that fails the check.** SciFact's judge stages are stale at 0 pairs, and only a paid call can make them up to date, so the check would fail until a person pays.
- **One command for the whole root.** The bin has none that runs every automatic stage: `run`, `score`, `compare` and `report` each take one name. The `repro` of each last stale stage covers every stale stage and runs no stage that is up to date.
- **`--check` with the judge estimate.** The estimate loads the collection: for SciFact, a download of `mteb/scifact` into an empty cache. With `HF_HOME` on an empty folder and a proxy that refuses each connection, the load fails with `TestCollectionError: The test collection in hf://datasets/mteb/scifact@d56462d0e63a25450459c4f213e49ffdb866f7f9 has 1 problems: - fetch failed` (2026-12-15), so a CI runner with no cache would need the network for a number that no verdict reads.
- **A check in `@zukhruf/incremental`.** Its `Plan` holds each step's action and trigger, so the verdict is a filter of public data. The split of manual stages into "a person runs it" is the bin's, from its paid stages.

## Consequences

- A CI step can run `npx capricious plan --check --root apps/scifact` after the build with no network and no secret: on an empty Hugging Face cache behind a proxy that refuses each connection, it prints the same plan and line as with the network, and leaves the cache empty (2026-12-15). The step is not in `.github/workflows/ci.yml`: it is a change of its own.
- Every commit that changes a module or a package that a stage's code reaches makes that stage stale, so the check fails until someone runs the `repro` commands it names and commits the lock and the outputs. An `@zukhruf` bump stales every SciFact stage, and so does an edit of `packages/cli`: this change rebuilt `packages/cli/dist/errors.js`, so SciFact's check names that module beside `@zukhruf/batch@0.8.565` until its lock is brought up to date.
- The lock fingerprints `dist` for the built bin, so the check needs the packages built; a step that builds only the affected projects leaves the others' `dist` missing.

## Confirmation

Through the bin on a temporary root of the tiny collection, `packages/cli/src/config.test.ts`:

- after `report` and the agreement of a check, `plan --check` exits 0 with nothing on stderr, and its last line names the two judge stages;
- after an edit of one system's file, it exits 1, and stderr names the 4 stale automatic stages and `capricious repro report:words-vs-reverse --root <root>`;
- with `--json` after the same edit, it exits 1, and the `check` field holds `ok: false`, the 4 stages, the one command and the 2 manual stages.

`packages/cli/src/past-version.test.ts`, with a fake batch provider that reaches no network: after `judge`, `judge-check` and `score`, `plan --check` exits 0, prints every stage `up to date` and no `manual stages not checked` line.

`config.test.ts`, on a tiny collection whose layout fails to read it while a marker file is in the root, as a Hub collection fails on a runner with no cache and no network: after every automatic stage ran, plain `plan` exits 1 on the judge estimate, and `plan --check` exits 0 with nothing on stderr.

Three mutations, each run against these tests and reverted (2026-12-15): counting the manual stages that would run in place of the automatic ones fails the exit-1 and the `--json` tests; failing also on a stale manual stage fails the exit-0 test of the tiny root; estimating the held judge stages under `--check` too fails the test of the collection that cannot be read, with the `TestCollectionError` of `fetch failed`.

Changed 2026-12-17 (#8549, capricious e055424): the step is now in `.github/workflows/ci.yml` ("Check SciFact's lock"). It builds the bin, runs the repro commands that `plan --check --json` names (they rebuild the git-ignored outputs, and a stale stage reruns there, which may download mteb/scifact), then runs `plan --check` and `git diff --exit-code -- apps/scifact`, so a commit that leaves the lock stale turns CI red with the stale files shown. A judge stage runs only when it would send 0 requests (#8387), so CI needs no provider key.
