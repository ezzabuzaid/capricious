import { exit } from './exit.ts';

// Each line of an exit code's meaning, keyed by the code, so a code added to
// exit does not compile until the usage says what it means.
const meanings = {
  [exit.done]: ['the command did its work'],
  [exit.failed]: [
    'capricious: <message>, for an error a person can fix; also',
    'judge and judge-check when a pair that they sent got no grade, and',
    'plan --check and repro when an automatic stage is stale or cannot run now',
  ],
  [exit.usage]: ['a wrong command line: the message, then this help'],
  [exit.no]: [
    'the answer is no: confirm, a held-out split does not ship; judge-check',
    '<check>, the judge is over a pass mark',
  ],
} as const satisfies Record<
  (typeof exit)[keyof typeof exit],
  readonly [string, ...string[]]
>;

const exitCodes = Object.entries(meanings)
  .map(([code, [first, ...rest]]) =>
    [`  ${code}  ${first}`, ...rest.map((line) => `     ${line}`)].join('\n'),
  )
  .join('\n');

export const usage = `Usage: capricious <command> [name] [options]

Commands:
  list                 every evaluation, comparison, decision and check
                       under the root
  plan [name]          the stages an evaluation, a comparison, a decision
                       or a check needs, or
                       every stage, in order, and why each will run; a
                       stale judge stage with its pairs and their
                       estimated cost; then each stage that cannot run
                       now, and why; then each held-out split that a
                       decision has confirmed; then, with no name, each
                       paid batch or reply that no declared stage reads
  dag [name]           a Mermaid graph of the same stages and their files
  run <evaluation>     run the systems on each split of the collection
                       that no decision holds out
  judge <evaluation>   grade the new holes, in one paid batch or in one paid
                       call for each, as the judge declares: the holes of
                       the evaluation's collection by its judge, pooled
                       from every evaluation that declares both, and of a
                       held-out split, from a decision's baseline and
                       change
  judge-check <evaluation or check>
                       grade every pair that people graded, but those a
                       check holds with the same request, sent as judge
                       sends, each split apart; then, of an evaluation, the
                       agreement of the judge with them on each split that
                       no decision holds out, or, of a check, its verdict:
                       exit ${exit.done} when the judge is within each pass mark,
                       ${exit.no} when it is over one, ${exit.failed} when a pair has no grade
  score <evaluation>   score the runs of each split that no decision holds
                       out
  compare <comparison> compare the scores as the comparison's design says
  report <comparison>  render the comparison's report page
  diff <comparison>    compare each system that the comparison names as it
                       runs now with its run file at a revision, under the
                       comparison's measures and test; not a stage: the
                       lock records none of its files
  confirm <decision>   confirm the decision's change against its baseline
                       once on each held-out split, under its rule; exit ${exit.done}
                       when every split ships, ${exit.no} when one does not; never
                       a judge stage, which sends paid requests
  repro [stage]        bring one stage that plan names up to date: its
                       stale upstream stages, then it, then each stale
                       judge or judge-check stage upstream that would
                       send no request; a judge or judge-check stage that
                       would send one is refused; or, with no stage,
                       every stale automatic stage, then each stale judge
                       or judge-check stage that would send no request,
                       and name the manual stages held stale and the
                       stages that cannot run now; exit ${exit.failed} when one of
                       them is automatic
  prune                delete the outputs of the stages that no declaration
                       derives any more: only those that are free to make
                       again, or that nothing reads any more, and that were
                       not edited since; never a run file, a judgment, a
                       judge check or a decision record, nor the scores or
                       the agreement of a held-out split that no record
                       confirmed
  qrels <evaluation>   print the filled qrels that score uses on one split,
                       as ranx's qrels JSON
  datasets [args...]   start the capricious-datasets command of the
                       @capricious/datasets that the current folder's
                       project installs, with every argument as it is

Options:
  --root <folder>      the folder of capricious.config.ts and the lock;
                       srcDir and outDir are relative to it (default: .)
  --concurrency <n>    retrievals of one system at once on each worker:
                       run, judge, judge-check, score, compare, report,
                       diff, confirm, repro (default: 1)
  --workers <n>        worker threads that answer one system's queries,
                       each building its own system: run, judge,
                       judge-check, score, compare, report, diff, confirm,
                       repro (default: 1)
  --limit <n>          run: a smoke run, of each system on the first n
                       queries of each split, scored with the grades so far
                       and printed; not a result, and it writes no file
  --env-file <file>    load the variables of a file, such as a provider's
                       key, before the declared files load: every command
  --at <revision>      diff: the git revision, such as HEAD, a branch or
                       a sha (default: HEAD)
  --split <split>      the split of the collection: qrels, needed when the
                       collection has more than one
  --json               print JSON: list, plan; run, repro: each failed query
                       with its reason, in place of the progress and of
                       the means of a smoke run
  --check              plan: exit ${exit.failed} when an automatic stage is stale or
                       cannot run now;
                       a stale manual stage is only named, with no
                       estimate
  --dry-run            prune: print what it would delete, and delete nothing
  -h, --help           print this help

Exit codes:
${exitCodes}
  Ctrl-C ends the bin by SIGINT, which a shell shows as 130`;
