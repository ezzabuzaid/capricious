import { basename, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { BatchProgress, RequestCounts, Route } from '@zukhruf/batch';
import {
  type AdjustedVerdict,
  type SimultaneousInterval,
  type TestedVerdict,
  simultaneousNotation,
} from '@zukhruf/evals';
import {
  ComparisonDesign,
  type ComparisonResult,
  type RunEvaluation,
  Unjudged,
} from '@zukhruf/evals/ranking';
import { type KeepGoingEvent, Plan, PrunePlan } from '@zukhruf/incremental';
import type { Experimental_BatchStatus } from 'ai';
import plur from 'plur';

import {
  type Agreement,
  type HumanAgreement,
  type Judgments,
  type RankingAgreement,
  rankingFloor,
} from '@capricious/assessor';
import { type DeclarationError, operandLabel } from '@capricious/declarations';
import {
  type CallsProgress,
  type CheckResult,
  type CheckedPlan,
  type ComparedSlice,
  type ConfirmationRecord,
  type Confirmed,
  type DecidedMark,
  type EstimatedPlan,
  type JudgeEstimate,
  type PlannedPrune,
  type RootPruneEvent,
  type SentIn,
  type SliceAgreement,
  type SliceSize,
  type SmokeEvent,
  type StagesEvent,
  type Survey,
  TwoBatchRecordsError,
  type UndeclaredJudging,
  type UndeclaredReason,
  type Warning,
} from '@capricious/stages';

import { blockedLine } from './errors.ts';

// A path as the cwd names it. A copy of the engine's, which names a file in
// its errors (docs/copied-code.md).
function shown(path: string): string {
  return relative(process.cwd(), path) || '.';
}

// US dollars as every line of the bin prints them. A copy of the engine's,
// whose OverBudgetError prints them (docs/copied-code.md).
function usd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

// More than 200 printed characters need, each in its own 24-bit colour. The
// rest is not read, because stripVTControlCharacters takes quadratic time on
// commands with no end.
const readLimit = 10_000;

// A text that a provider or a model wrote, as a part of one line of the bin: it
// can hold line breaks, terminal codes, direction controls that show the line in
// another order (CVE-2021-42574), any length, and private text, such as a reply
// that quotes a passage. An … ends a first line of more than 200 characters, and
// one that others follow. Control characters alone are no line, so they become
// spaces before the trim. A JudgmentsFileError is not such a text, and prints
// whole: its remedy is at its end. The same rule is in @zukhruf/model-middleware
// (docs/copied-code.md).
function foreign(text: string): string {
  return withoutControls(text.slice(0, readLimit))
    .trim()
    .replace(/[\r\n].*/s, '…')
    .replace(/^(.{199}).{2,}$/su, '$1…');
}

// The message of an error that a person can fix, whole, as a part of one line
// of the bin: what to do is often at its end or on a later line.
function advice(message: string): string {
  return withoutControls(message)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('; ');
}

// Keeps the line breaks, which each caller treats in its own way.
function withoutControls(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\p{Cc}--[\r\n]]+/gv, ' ');
}

// Each event of a run as the lines it prints: a warning on stderr, as
// console.warn writes it, every other line on stdout. One renderer per
// command, as it counts the polls of each send.
export function renderer(): (event: StagesEvent | SmokeEvent) => void {
  const lines = sendLines();
  return (event) => {
    switch (event.type) {
      case 'start':
      case 'done':
      case 'skip':
      case 'cutoff':
      case 'failed':
      case 'upstream-failed':
        console.log(eventLine(event));
        return;
      case 'resumed':
        console.log(
          `${event.system}: resumed with ${event.answered} of ${event.queries} queries answered`,
        );
        return;
      case 'indexed':
        // Each worker builds its own system; the build is the slowest
        // worker's factory (ADR 0004).
        console.log(
          `${event.system}: indexed in ${Math.round(event.buildMs)} ms${event.workers === 1 ? '' : `, the slowest of ${event.workers} workers`}`,
        );
        return;
      case 'run-written':
        console.log(
          `${shown(event.path)}: ${event.queries} ${plur('query', event.queries)}`,
        );
        return;
      case 'speed-written':
        console.log(
          `${shown(event.path)}: ${event.times} query ${plur('time', event.times)}`,
        );
        return;
      case 'queries-failed':
        // Beside the stage's error, on stderr.
        if (event.unlisted > 0)
          console.warn(
            `${event.stage}: capricious repro ${event.stage} --json asks the failed queries again and gives each reason`,
          );
        return;
      case 'sending':
        console.log(
          event.stage === 'judge'
            ? `${event.pool.pairs} ${plur('pair', event.pool.pairs)}: ${event.pool.judged} judged, ${event.pool.toGrade} to grade`
            : `${event.pool.judged} graded ${plur('pair', event.pool.judged)}: ${event.pool.judged - event.toCheck} checked with the same request, ${event.toCheck} to check`,
        );
        return;
      case 'judging-resumed':
        console.log(
          `${event.judge}: resumed with ${event.answered} of ${event.requests} requests answered`,
        );
        return;
      case 'batch': {
        const line = lines.batch(event.progress, event.routes);
        if (line !== undefined) console.log(line);
        return;
      }
      case 'calls': {
        const line = lines.calls(event.progress, event.model);
        if (line !== undefined) console.log(line);
        return;
      }
      case 'estimated':
        console.log(estimateLine(event.estimate));
        return;
      case 'batch-recorded':
        console.log(`${event.stage}: ${recordedBatch(event.records)}`);
        return;
      case 'nothing-to-grade':
        console.log('0 pairs to grade');
        return;
      case 'judgments-written':
        for (const line of judgmentsLines(event)) console.log(line);
        return;
      case 'no-judge-check':
        console.log(
          `no judge-check yet: run capricious judge-check ${event.evaluation}`,
        );
        console.log(shown(event.path));
        return;
      case 'agreement':
        console.log(
          `${event.checks} ${plur('check', event.checks)}: ${event.agreement.kind === 'no-pairs' ? 0 : event.agreement.pairs} of ${event.gradedPairs} graded ${plur('pair', event.gradedPairs)} checked with the request the judge sends now`,
        );
        for (const line of agreementLines(event.agreement)) console.log(line);
        console.log(shown(event.path));
        return;
      case 'checked':
        for (const line of checkLines(event.check, event.result))
          console.log(line);
        console.log(shown(event.path));
        return;
      case 'means':
        printMeans(event.evaluations);
        return;
      case 'scores-written':
        console.log(
          `${shown(event.path)}: ${event.measures} ${plur('measure', event.measures)}`,
        );
        return;
      case 'coverage-written':
        console.log(`${shown(event.path)}: ${event.measure}`);
        return;
      case 'slice-scored': {
        const { scores } = event;
        for (const line of sliceLines(scores)) console.log(line);
        if (scores.kind === 'scored')
          printMeans([scores.runs.evaluated, scores.runs.unjudged]);
        console.log(shown(event.folder));
        return;
      }
      case 'slice-agreement':
        for (const slice of event.slices)
          console.log(sliceAgreementLine(slice));
        return;
      case 'unjudged':
      case 'pairs-outside':
      case 'holes-again':
        console.warn(warningLine(event));
        return;
      case 'verdicts':
        for (const line of [
          ...verdictLines(event.result),
          ...event.slices.flatMap(comparedSliceLines),
        ])
          console.log(line);
        console.log(shown(event.path));
        return;
      case 'report-written':
        console.log(shown(event.path));
        return;
      case 'confirmed':
        console.log(confirmedLine(event.confirmed));
        return;
      case 'record-written':
        console.log(shown(event.path));
        return;
      case 'record-restored':
        console.log(`${shown(event.path)}: restored`);
        return;
      case 'confirmation':
        for (const line of confirmationLines(event.record)) console.log(line);
        return;
      case 'held':
      case 'blocked':
        console.log(notRunLine(event));
        return;
      case 'smoke':
        console.log(
          `smoke run of the first ${event.limit} ${plur('query', event.limit)} of each split: its means are not a result, and it writes no file`,
        );
        return;
      case 'smoke-queries-failed':
        // Beside the error, on stderr. A smoke run keeps no journal, so it asks
        // the answered queries again too.
        if (event.unlisted > 0)
          console.warn(
            `${event.stage}: capricious run ${event.evaluation} --limit ${event.limit} --json asks the first ${event.limit} queries again and gives each reason`,
          );
        return;
      case 'smoke-answered':
        console.log(
          `${event.split}: ${event.run} answered ${event.queries} ${plur('query', event.queries)}, ${event.depth} ${plur('document', event.depth)} deep at most`,
        );
        return;
      case 'smoke-ungraded':
        console.log(
          `${event.split}: nothing is scored, as none of its first ${event.queries} ${plur('query', event.queries)} is graded`,
        );
        return;
      case 'smoke-means':
        console.log(
          `${event.split}: means over ${event.judged} ${plur('query', event.judged)}`,
        );
        printMeans([event.evaluated, event.unjudged]);
        return;
    }
  };
}

function eventLine(event: KeepGoingEvent): string {
  switch (event.type) {
    case 'start':
      return `${event.stage}: running`;
    case 'done':
      return `${event.stage}: done`;
    case 'skip':
      return `${event.stage}: up to date`;
    case 'cutoff':
      return `${event.stage}: up to date, its inputs did not change`;
    case 'failed':
      return `${event.stage}: failed`;
    case 'upstream-failed':
      return `${event.stage}: not run, as ${event.failed.join(', ')} failed`;
  }
}

// One status line in this many polls of a send: every 10 minutes, so a wait
// of an hour for a stall prints six, not 120.
const pollsPerStatusLine = 20;

// A line for each batch that starts, stalls or ends, a line for each route
// whose start gave no batch, with what happens to its pairs, and a line of a
// running batch's counts once in pollsPerStatusLine of its polls.
// Each route by its place in the judge's sending, from 1, and its model.
// Calls, one for each request, get the lines of a batch that starts, runs and
// ends.
function sendLines() {
  const polls = new Map<string, number>();
  const statusLine = (
    on: string,
    {
      counts,
      sinceProgress,
    }: {
      readonly counts: RequestCounts | undefined;
      readonly sinceProgress: number;
    },
  ): string | undefined => {
    const polled = polls.getOrInsert(on, 0) + 1;
    polls.set(on, polled);
    if (polled % pollsPerStatusLine !== 0) return undefined;
    return `${on}: ${countsLine(counts)}, no new answer for ${Math.round(sinceProgress / 60_000)} min`;
  };
  return {
    batch(
      progress: BatchProgress,
      routes: readonly Route[],
    ): string | undefined {
      if (progress.kind === 'refused') return unstartedLine(progress, routes);
      const { route } = progress;
      const on = `batch ${progress.batch} on route ${routes.indexOf(route) + 1} (${route.model})`;
      switch (progress.kind) {
        case 'started':
          return `${on} started: ${progress.requests} ${plur('request', progress.requests)}`;
        case 'status':
          return statusLine(on, progress);
        case 'stalled':
          return `${on} stalled at ${countsLine(progress.counts)}: batch ${progress.successor} sends the pairs with no answer yet, and the stalled batch runs on beside it`;
        case 'ended':
          return `${on} ended ${endLine(progress.status)}`;
      }
    },
    calls(progress: CallsProgress, model: string): string | undefined {
      const on = `one call each to ${model}`;
      switch (progress.kind) {
        case 'started':
          // Each split of a judging starts its own calls.
          polls.delete(on);
          return `${on} started: ${progress.requests} ${plur('request', progress.requests)}, ${progress.concurrency} at once`;
        case 'status':
          return statusLine(on, progress);
        case 'ended':
          return `${on} ended: ${countsLine(progress.counts)}`;
      }
    },
  };
}

// After an unknown outcome the batch may run, so no other route starts and the
// send rejects (@zukhruf/batch ADR 0013).
function unstartedLine(
  {
    route,
    outcome,
    statusCode,
    message,
  }: Extract<BatchProgress, { readonly kind: 'refused' }>,
  routes: readonly Route[],
): string {
  const place = routes.indexOf(route) + 1;
  const on = `batch on route ${place} (${route.model}, ${route.api.provider})`;
  const answer = foreign(message);
  switch (outcome) {
    case 'nothing-started': {
      const next =
        place === routes.length
          ? 'no route is left'
          : `its pairs go to route ${place + 1}`;
      return `${on} refused: ${answer}; ${next}`;
    }
    case 'unknown': {
      // The message names a status of 400 or more itself. A lower one, such as
      // a proxy's 302 or a 200 that cannot be read, is only in the event.
      const status =
        statusCode !== undefined && statusCode < 400
          ? `HTTP ${statusCode}: `
          : '';
      return `${on}: the outcome of its start is unknown: ${status}${answer}; the send stops, and no other route starts: run capricious plan for the way out`;
    }
  }
}

// The AI SDK calls an expired or a cancelled batch failed, and only its raw
// status tells them apart. Anthropic's batch whose requests all expired is
// completed, and only its counts tell.
function endLine({
  status,
  rawStatus,
  requestCounts,
  error,
}: Experimental_BatchStatus): string {
  let line: string =
    status === 'failed' && rawStatus !== undefined
      ? foreign(rawStatus)
      : status;
  if (requestCounts !== undefined && requestCounts.failed > 0)
    line += ` (${countsLine(requestCounts)})`;
  if (error !== undefined) line += `: ${foreign(error.message)}`;
  return line;
}

// A provider that gives no counts while a batch runs is a state of its own.
function countsLine(counts: RequestCounts | undefined): string {
  if (counts === undefined) return 'no counts from the provider';
  const { completed, failed, total } = counts;
  return `${completed} of ${total} completed, ${failed} failed`;
}

function judgmentsLines({
  path,
  judgments,
  grades,
}: {
  readonly path: string;
  readonly judgments: Judgments<number>;
  readonly grades: readonly number[];
}): string[] {
  const givenGrades = [...judgments.qrels.values()].flatMap((documents) =>
    [...documents.values()].map(({ grade }) => grade),
  );
  // The judge's grades, least first.
  const [, ...above] = grades;
  const total = givenGrades.length + judgments.failed.length;
  return [
    shown(path),
    `judging: ${judgments.id}`,
    `grades: ${grades.map((grade) => `${grade} ${givenGrades.filter((given) => given === grade).length}`).join(', ')}, failed ${judgments.failed.length}`,
    ...reasonLines(judgments.failed),
    above
      .map(
        (grade) =>
          `graded ${grade} or more: ${givenGrades.filter((given) => given >= grade).length}/${total}`,
      )
      .join('; '),
    usageLine(judgments.usage),
  ];
}

// Each sum, with the calls that it covers when some do not have its part. The
// cost is the tokens at the provider's list price, which nobody is charged on
// a plan login.
function usageLine({
  calls,
  inputTokens,
  outputTokens,
  cost,
  unknown,
}: Judgments<number>['usage']): string {
  const covering = (lacking: number | undefined) =>
    lacking === undefined ? '' : ` (${calls - lacking} of ${calls} calls)`;
  const spent = [
    inputTokens === undefined
      ? 'input tokens unknown'
      : `${inputTokens} input ${plur('token', inputTokens)}${covering(unknown?.inputTokens)}`,
    outputTokens === undefined
      ? 'output tokens unknown'
      : `${outputTokens} output ${plur('token', outputTokens)}${covering(unknown?.outputTokens)}`,
    cost === undefined
      ? 'cost unknown'
      : `$${cost}${covering(unknown?.cost)} at list price`,
  ];
  return `${calls} ${plur('call', calls)}: ${spent.join(', ')}`;
}

// The most items that a list shows, as the Vercel CLI's lists do
// (https://vercel.com/design/cli).
const reasonsShown = 5;

// Most frequent first, as that reason decides what to do next. The judgments
// file holds every reason whole, with its pair.
function reasonLines(failed: Judgments<number>['failed']): string[] {
  const reasons = [...Map.groupBy(failed, ({ reason }) => reason)].toSorted(
    ([, a], [, b]) => b.length - a.length,
  );
  const lines = reasons
    .slice(0, reasonsShown)
    .map(([reason, pairs]) => `  ${pairs.length} failed: ${foreign(reason)}`);
  const more = reasons.length - reasonsShown;
  if (more > 0) lines.push(`  and ${more} more ${plur('reason', more)}`);
  return lines;
}

// One line for the pairs, one for the judge's rates, one for the ranking.
function agreementLines(agreement: Agreement): string[] {
  if (agreement.kind === 'no-pairs')
    return [
      'no pair: no check holds a grade of a pair that people graded with the request the judge sends now',
    ];
  return [
    humanLine(agreement),
    ratesLine(agreement.atRelevanceLevel),
    rankingLine(agreement.ranking),
  ];
}

// Each part with its marks, then what the judge's grades say beside them, as
// the agreement of an evaluation says it, so a part with no mark and a mistake
// with none show too.
function checkLines(check: string, result: CheckResult): string[] {
  if (result.kind === 'undecided')
    return [
      `${check}: no verdict: ${result.checked} of ${result.pairs} pairs hold a grade`,
    ];
  return [
    ...result.parts.flatMap(({ collection, split, marks, agreement }) => [
      `${collection}@${split}: ${marks.length === 0 ? 'no pass mark' : `${passText(marks.every(({ passes }) => passes))}, ${marks.map(markText).join('; ')}`}`,
      `  ${humanLine(agreement)}`,
      `  ${ratesLine(agreement.atRelevanceLevel)}`,
    ]),
    `${check}: ${passText(result.passes)}`,
  ];
}

function passText(passes: boolean): string {
  return passes ? 'pass' : 'fail';
}

const mistakeNouns = {
  falsePositives: 'false positives',
  falseNegatives: 'false negatives',
} as const;

function markText({ mistake, wrong, of, atMost }: DecidedMark): string {
  return `${mistakeNouns[mistake]} ${wrong} of ${of}, at most ${atMost}`;
}

function humanLine(agreement: HumanAgreement): string {
  switch (agreement.kind) {
    case 'graded':
      return `${agreement.pairs} ${plur('pair', agreement.pairs)}: quadratic kappa ${fixed(agreement.kappa.quadratic)}, ordinal alpha ${fixed(agreement.alpha)}; ${kappas(agreement.atRelevanceLevel)}`;
    case 'binary':
      return `${agreement.pairs} ${plur('pair', agreement.pairs)}, relevance level ${agreement.relevanceLevel}: ${kappas(agreement.atRelevanceLevel)}`;
    case 'one-class':
      return `${agreement.pairs} ${plur('pair', agreement.pairs)}, people graded each ${agreement.humanGrade}: the judge graded ${Object.entries(
        agreement.judgeGrades,
      )
        .map(([grade, count]) => `${grade} ${count}`)
        .join(', ')}`;
  }
}

function rankingLine(ranking: RankingAgreement): string {
  if ('tooFew' in ranking)
    return `ranking: ${ranking.systems.length} ${plur('system', ranking.systems.length)}, fewer than ${rankingFloor}: no tau`;
  return `ranking of ${ranking.systems.length} systems: ${ranking.measures
    .map((each) =>
      each.tau === null
        ? `${each.measure} tau none`
        : `${each.measure} tau ${fixed(each.tau)} (p ${fixed(each.p)})`,
    )
    .join(', ')}`;
}

type RatesByLevel = Extract<
  HumanAgreement,
  { readonly kind: 'graded' }
>['atRelevanceLevel'];

// Kappa at the levels that hold one. People who gave more than one grade are
// of both classes at one level or more, so the list is never empty.
function kappas(byLevel: RatesByLevel): string {
  return `kappa at relevance level ${Object.entries(byLevel)
    .flatMap(([level, rates]) =>
      rates.people === 'both' ? [`${level} ${fixed(rates.kappa)}`] : [],
    )
    .join(', ')}`;
}

// Each rate at the levels where people gave its class, so a rate that no level
// has is not named.
function ratesLine(byLevel: RatesByLevel): string {
  const levels = Object.entries(byLevel);
  const truePositive = levels.flatMap(([level, rates]) =>
    rates.people === 'none-relevant'
      ? []
      : [`${level} ${percent(rates.truePositiveRate)}`],
  );
  const falsePositive = levels.flatMap(([level, rates]) =>
    rates.people === 'all-relevant'
      ? []
      : [`${level} ${percent(rates.falsePositiveRate)}`],
  );
  return [
    { rate: 'true positive rate', shares: truePositive },
    { rate: 'false positive rate', shares: falsePositive },
  ]
    .filter(({ shares }) => shares.length > 0)
    .map(
      ({ rate, shares }) => `${rate} at relevance level ${shares.join(', ')}`,
    )
    .join('; ');
}

function fixed(value: number): string {
  return value.toFixed(4);
}

function percent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

function estimateLine(estimate: JudgeEstimate): string {
  switch (estimate.status) {
    case 'runs-stale':
      return 'pairs unknown until the runs run';
    case 'unreadable':
      return `pairs unknown: ${estimate.reason}`;
    case 'counted': {
      const { pairs, inputTokens, cost, budget } = estimate;
      const line = `${pairs} ${plur('pair', pairs)}, ${inputTokens} input ${plur('token', inputTokens)}, ${usd(cost.low)} to ${usd(cost.high)} ${sentInText(estimate)}`;
      if (budget === undefined) return line;
      return cost.high > budget
        ? `${line}, above the budget of ${usd(budget)}`
        : `${line}, budget ${usd(budget)}`;
    }
    case 'resumed':
      return `${estimate.pairs} ${plur('pair', estimate.pairs)} in a batch that runs already, nothing new to pay`;
    case 'uncounted':
      return `${estimate.pairs} ${plur('pair', estimate.pairs)} ${sentInText(estimate)}, cost unknown: ${'attempts' in estimate ? 'a route of the judge' : "the judge's LocalBatch"} has no counter`;
    case 'unknown-start':
      return `${estimate.pairs} ${plur('pair', estimate.pairs)}, not counted: ${estimate.reason}`;
    case 'mismatched-batch':
    case 'not-counted':
      return `${estimate.pairs} ${plur('pair', estimate.pairs)}, not counted: ${advice(estimate.reason)}`;
    case 'sdk-error':
      return `${estimate.pairs} ${plur('pair', estimate.pairs)}, not counted: ${foreign(estimate.reason)}`;
  }
}

// Beside a judge stage that is up to date, which hides no paid batch.
function recordedBatch(records: readonly string[]): string {
  return `a batch is recorded for it at ${records.map(shown).join(' and ')}; it is read at the next change that makes the stage stale`;
}

// low is the first attempt alone, high every route's attempt at every pair.
function sentInText(sent: SentIn): string {
  if ('concurrency' in sent)
    return `in one call each, ${sent.concurrency} at once`;
  return sent.attempts === 1
    ? 'in 1 attempt'
    : `in up to ${sent.attempts} attempts`;
}

// How much of the split a slice holds, or why it has no score. Under 6 queries a
// two-sided sign-flip test, whose least p is 2 in 2 to their number, gives no p
// below 0.05 whatever the scores are, so the table ranks no two systems.
function sliceLines(slice: { readonly name: string } & SliceSize): string[] {
  if (slice.kind === 'unscored')
    return [`${slice.name}: no score: ${slice.reason}`];
  const { scored } = slice.counts.queries;
  const least = 2 / 2 ** scored;
  return [
    sliceCountsLine(slice),
    ...(least <= 0.05
      ? []
      : [
          `${slice.name}: no two systems can be told apart at 0.05 on ${scored} ${plur('query', scored)}: a two-sided sign-flip test gives no p below ${least}`,
        ]),
  ];
}

function sliceCountsLine({
  name,
  counts: { queries, pairs, documents },
}: { readonly name: string } & Extract<
  SliceSize,
  { readonly kind: 'scored' }
>): string {
  const { withoutRelevant } = queries;
  const unknown = [
    { count: queries.unknown, noun: 'query' },
    { count: documents.unknown, noun: 'document' },
  ].filter(({ count }) => count > 0);
  return [
    `${name}: ${queries.scored} of ${queries.of} ${plur('query', queries.of)}, ${pairs.judged} of ${pairs.of} judged ${plur('pair', pairs.of)}, ${pairs.relevant} relevant`,
    ...(withoutRelevant === 0
      ? []
      : [
          `${withoutRelevant} ${name} ${plur('query', withoutRelevant)} ${withoutRelevant === 1 ? 'has' : 'have'} no relevant pair in it`,
        ]),
    ...(unknown.length === 0
      ? []
      : [
          `a null leaves ${unknown.map(({ count, noun }) => `${count} ${plur(noun, count)}`).join(' and ')} unknown`,
        ]),
  ].join('; ');
}

// Each change's differences on a slice, which no test decides.
function comparedSliceLines(slice: ComparedSlice): string[] {
  if (slice.kind === 'unscored') return sliceLines(slice);
  const byChange = Map.groupBy(
    slice.differences,
    ({ change, baseline }) => `${change} against ${baseline}`,
  );
  return [
    sliceCountsLine(slice),
    ...byChange
      .entries()
      .map(
        ([change, differences]) =>
          `  ${change}, no test: ${differences.map(({ measure, difference }) => `${measure} difference ${difference.toFixed(4)}`).join(', ')}`,
      ),
  ];
}

function sliceAgreementLine({
  name,
  inside,
  outside,
  unknown,
}: SliceAgreement): string {
  const line = `${name}: the judge agrees with people on ${inside.agreed} of ${inside.pairs} ${plur('pair', inside.pairs)} in it and ${outside.agreed} of ${outside.pairs} outside it`;
  return unknown.pairs === 0
    ? line
    : `${line}, and on ${unknown.agreed} of ${unknown.pairs} that a null leaves unknown`;
}

// The means of each run, a row each, under the measures of every evaluation
// of it.
function printMeans(evaluations: readonly (readonly RunEvaluation[])[]): void {
  const rows = new Map<string, Record<string, number>>();
  for (const evaluated of evaluations)
    for (const { run, meanScores } of evaluated)
      rows.set(run, {
        ...rows.get(run),
        ...Object.fromEntries(
          [...meanScores].map(([measure, mean]) => [
            measure,
            Number(mean.toFixed(4)),
          ]),
        ),
      });
  console.table(Object.fromEntries(rows));
}

// The stages that a repro of the root did not run.
export function notRunLine(
  event: Extract<StagesEvent, { readonly type: 'held' | 'blocked' }>,
): string {
  switch (event.type) {
    case 'held':
      return `manual stages held: ${event.stages.join(', ')}`;
    case 'blocked':
      return blockedLine(event.blocked);
  }
}

export function warningLine(warning: Warning): string {
  switch (warning.type) {
    case 'unjudged':
      return `${warning.run}: ${warning.measure} ${Number(warning.mean.toFixed(4))} > 0: the top holds pairs no one graded; ${remedyLine(warning.remedy)}`;
    case 'pairs-outside':
      return `${shown(warning.file)}: judged pairs not in the collection, so not scored: ${warning.pairs}; the first is query ${warning.first.query} and document ${warning.first.document}`;
    case 'holes-again':
      return `${shown(warning.file)}: judged pairs that are holes again: ${warning.pairs}, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query ${warning.first.query} and document ${warning.first.document}; capricious judge ${warning.evaluation} grades them`;
  }
}

function remedyLine({
  kind,
  evaluation,
}: Extract<Warning, { readonly type: 'unjudged' }>['remedy']): string {
  switch (kind) {
    case 'no-judge':
      return `they count as not relevant, as ${evaluation} declares no judge`;
    case 'judge':
      return `run capricious judge ${evaluation}`;
    case 'judge-before-confirm':
      return `they count as not relevant in this confirmation; capricious judge ${evaluation} grades them before confirm`;
  }
}

// Each tested verdict shows its marginal interval beside its raw p and its
// simultaneous interval beside its adjusted p: the adjusted p decides the
// verdict, and the simultaneous interval comes from the same graph (#8188).
function verdictLines(result: ComparisonResult): string[] {
  const lines: string[] = [];
  const tested = (
    { verdict, adjusted, simultaneous: interval }: AdjustedVerdict,
    outcome: string,
    label: string,
  ) => {
    const { observed, low, high } = verdict.difference;
    lines.push(
      `  ${verdict.name}: ${outcome}, difference ${observed.toFixed(4)}, marginal interval [${low.toFixed(4)}, ${high.toFixed(4)}], p ${verdict.p.toFixed(4)}, adjusted p ${adjusted.toFixed(4)}, simultaneous interval ${simultaneousNotation(interval)}`,
      `    ${verdict.improvements} improved, ${verdict.regressions} regressed, ${verdict.ties} tied of ${verdict.tests} queries`,
    );
    const warning = unreachable(label, verdict, interval);
    if (warning !== undefined) lines.push(`    ${warning}`);
  };
  // Each run's coverage, in the order given, named apart from a measure of
  // the design: coverage Unjudged@10: porter 0.0090, …
  const { k, unjudged } = result.coverage;
  const coverage = (runs: readonly string[]) =>
    `coverage ${new Unjudged({ k }).name}: ${runs.map((run) => `${run} ${(unjudged[run] ?? Number.NaN).toFixed(4)}`).join(', ')}`;
  if ('verdicts' in result)
    for (const change of result.verdicts) {
      // A deterministic system against its own past version: every query
      // tied on every measure is no change at all.
      const { tests } = change.primary.verdict;
      if (
        [change.primary, ...change.secondaries].every(
          ({ verdict }) => verdict.ties === verdict.tests,
        )
      ) {
        lines.push(
          `${change.change} against ${change.baseline}: unchanged (${tests} of ${tests} queries tied on every measure)`,
          `  ${coverage([change.change, change.baseline])}`,
        );
        continue;
      }
      lines.push(
        `${change.change} against ${change.baseline}: gate ${change.gate}, family of ${change.family}`,
      );
      for (const [at, each] of [
        change.primary,
        ...change.secondaries,
      ].entries()) {
        const outcome = at === 0 ? `${each.result} (primary)` : each.result;
        if ('adjusted' in each) tested(each, outcome, each.verdict.name);
        else lines.push(`  ${each.verdict.name}: ${outcome}`);
      }
      lines.push(`  ${coverage([change.change, change.baseline])}`);
    }
  else {
    lines.push(coverage(result.design.systems));
    for (const { measure, pairs } of result.families) {
      lines.push(`${measure}: ${pairs.length} ${plur('pair', pairs.length)}`);
      for (const pair of pairs) {
        const outcome = `${pair.second} against ${pair.first}: ${pair.result}`;
        if ('adjusted' in pair)
          tested(
            pair,
            outcome,
            `${pair.verdict.name}: ${pair.second} against ${pair.first}`,
          );
        else lines.push(`  ${pair.verdict.name}: ${outcome}`);
      }
    }
  }
  return lines;
}

// A tested verdict that its graph does not reject, whose permutation test
// could not give a p at or below its local level α_j whatever the data: its
// smallest p is above α_j. α_j is known where the interval is two-sided: the
// interval carries it as alpha (evals ADR 0019). A rejected verdict reached its level, and a level of 0 (a
// secondary measure behind a closed gate) is the graph's, which no resample
// count changes, so neither is named. The line holds whether the test drew
// its sign patterns or enumerated them all, which evals does not say.
function unreachable(
  label: string,
  { smallestP }: TestedVerdict,
  interval: SimultaneousInterval,
): string | undefined {
  if (interval.bounds !== 'both') return undefined;
  const { alpha } = interval;
  if (smallestP <= alpha) return undefined;
  return `${label}: this test cannot give a p below ${smallestP.toFixed(4)}, above this hypothesis's local level ${alpha.toFixed(4)}, so it cannot reject: it needs more queries, or more resamples when its p is drawn`;
}

function confirmedLine({ stage, place }: Confirmed): string {
  return `${stage}: confirmed ${
    place.kind === 'commit'
      ? `at ${place.commit.slice(0, 12)} (${place.path})`
      : `in ${place.path}`
  }`;
}

// A paid stage that no declaration has now, with what is left of it on disk.
function undeclaredLine({ stage, left, reason }: UndeclaredJudging): string {
  const line = `${stage}: undeclared: `;
  if (left.kind === 'journal')
    return `${line}paid replies are kept for it at ${shown(left.journal)}; ${undeclaredReason(reason)}`;
  const [record, second] = left.records;
  return second === undefined
    ? `${line}a batch is recorded for it at ${shown(record)}; ${undeclaredReason(reason)}`
    : `${line}${new TwoBatchRecordsError([shown(record), shown(second)]).message}`;
}

// What the root declares of the stage. It gives no way to read the replies: the
// ways depend on more than a line can say, so the recipe has them.
function undeclaredReason(reason: UndeclaredReason): string {
  if (reason.kind === 'confirmed')
    return `no declared stage reads its replies, and decision ${reason.decision.name}, ${shown(reason.decision.file)}, confirmed the split; its record is final`;
  if (reason.kind === 'not-declared')
    return 'no evaluation or check declares it, so no stage reads its replies';
  const { decisions } = reason;
  return `no declared stage reads its replies, and ${decisions
    .map(({ name, file }) => `decision ${name}, ${shown(file)},`)
    .join(' and ')} ${decisions.length === 1 ? 'holds' : 'hold'} the split out`;
}

// Each measure's status, its means and the one-sided bounds that give it, as
// the record holds them: evals has no notation of a bound, and the status is
// evals', never read again here.
function confirmationLines({
  confirmation,
  baseline,
  change,
  decision,
  measures,
}: ConfirmationRecord): string[] {
  const lines = [
    `${confirmation.split}: ${decision}, ${change} against ${baseline}`,
  ];
  const value = (each: number) => each.toFixed(4);
  const level = (each: number) => `${Number((each * 100).toFixed(2))}%`;
  const bound = (
    test: string,
    each: { readonly level: number; readonly threshold: number } & (
      { readonly low: number } | { readonly high: number }
    ),
  ) => {
    const [side, edge] =
      'low' in each ? ['low', each.low] : ['high', each.high];
    return `${test} ${side} ${value(edge)} at ${level(each.level)} against ${value(each.threshold)}`;
  };
  for (const outcome of measures) {
    const line = `  ${outcome.role} ${outcome.measure}: ${outcome.status}`;
    if (outcome.status === 'untested') {
      lines.push(line);
      continue;
    }
    const means = `${value(outcome.baseline)} to ${value(outcome.change)}, difference ${value(outcome.difference)}`;
    switch (outcome.role) {
      case 'success':
        lines.push(
          `${line}, ${means}, ${bound('superiority', outcome.superiority)}, ${bound('deterioration', outcome.deterioration)}`,
        );
        break;
      case 'guardrail':
        lines.push(
          `${line}, ${means}, ${bound('non-inferiority', outcome.nonInferiority)}, ${bound('deterioration', outcome.deterioration)}`,
        );
        break;
      case 'secondary':
        lines.push(
          `${line}, ${means}, interval [${value(outcome.interval.low)}, ${value(outcome.interval.high)}] at ${level(outcome.interval.level)}`,
        );
        break;
    }
  }
  if (confirmation.foreknowledge.length > 0)
    lines.push(
      `  scored before this confirmation: ${confirmation.foreknowledge.join(', ')}`,
    );
  if (confirmation.lost !== undefined)
    lines.push(`  accepted as lost: ${confirmation.lost.join(', ')}`);
  for (const slice of confirmation.slices ?? []) {
    if (slice.kind === 'unscored') {
      lines.push(...sliceLines(slice).map((line) => `  ${line}`));
      continue;
    }
    lines.push(
      `  ${sliceCountsLine(slice)}`,
      ...slice.measures.map(
        ({ measure, baseline: before, change: after, difference }) =>
          `    ${measure}: ${value(before)} to ${value(after)}, difference ${value(difference)}, no test`,
      ),
    );
  }
  return lines;
}

// list: a row of each declaration that loads, as JSON or a line each.
export function surveyText(
  { evaluations, comparisons, decisions, checks }: Survey,
  json: boolean,
): string[] {
  const evaluationRows = evaluations.map((loaded) => ({
    name: loaded.name,
    collection: loaded.collection.name,
    splits: loaded.evaluation.collection.splits,
    judge: loaded.judge === undefined ? null : loaded.judge.name,
    systems: Object.keys(loaded.evaluation.systems),
  }));
  const comparisonRows = comparisons.map(
    ({ name, evaluation, split, comparison }) => ({
      name,
      evaluation: evaluation.name,
      split,
      design: comparison.design.kind,
      systems: ComparisonDesign.from(comparison.design).systems.map(
        operandLabel,
      ),
    }),
  );
  const decisionRows = decisions.map(({ name, evaluation, decision }) => ({
    name,
    evaluation: evaluation.name,
    selection: decision.selection,
    heldOut: decision.confirm.splits,
    baseline: decision.confirm.baseline,
    change: decision.confirm.change ?? null,
  }));
  const checkRows = checks.map(({ name, judge, parts }) => ({
    name,
    judge: judge.name,
    parts: parts.map(({ collection, split, pass }) => ({
      collection: collection.name,
      split,
      marks: pass?.marks ?? [],
    })),
  }));
  if (json)
    return [
      JSON.stringify(
        {
          evaluations: evaluationRows,
          comparisons: comparisonRows,
          decisions: decisionRows,
          checks: checkRows,
        },
        null,
        2,
      ),
    ];
  return [
    ...evaluationRows.map(
      (row) =>
        `${row.name}  collection ${row.collection}  splits ${row.splits.join(', ')}  ${row.judge === null ? 'no judge' : `judge ${row.judge}`}  systems ${row.systems.join(', ')}`,
    ),
    ...comparisonRows.map(
      (row) =>
        `${row.name}  evaluation ${row.evaluation}  split ${row.split}  ${row.design}  systems ${row.systems.join(', ')}`,
    ),
    ...decisionRows.map(
      (row) =>
        `${row.name}  evaluation ${row.evaluation}  selection ${row.selection}  held out ${row.heldOut.join(', ')}  baseline ${row.baseline}  ${row.change === null ? 'no change yet' : `change ${row.change}`}`,
    ),
    ...checkRows.map(
      (row) =>
        `${row.name}  judge ${row.judge}  parts ${row.parts
          .map(
            ({ collection, split, marks }) =>
              `${collection}@${split} (${marks.length === 0 ? 'no pass mark' : marks.map(({ mistake, atMost, of }) => `${mistakeNouns[mistake]} at most ${atMost} of ${of}`).join('; ')})`,
          )
          .join(', ')}`,
    ),
  ];
}

// The declarations of a root that do not load: the problems of each. One with
// no problem but its evaluation's, whose cause is then the evaluation's own
// error, is named in one line under that error instead.
export function unloadedText(failed: readonly DeclarationError[]): string[] {
  const byEvaluation = Map.groupBy(failed, ({ cause, problems }) =>
    failed.find(
      (evaluation) =>
        evaluation === cause && evaluation.problems.length === problems.length,
    ),
  );
  const name = ({ file }: DeclarationError) => basename(file, '.ts');
  return (byEvaluation.get(undefined) ?? []).flatMap((each) => {
    const stopped = byEvaluation.get(each);
    return stopped === undefined
      ? [each.message]
      : [
          each.message,
          `not loaded because of evaluation ${name(each)}: ${stopped.map(name).join(', ')}`,
        ];
  });
}

// plan: the planned steps, then the blocked stages, then the confirmed
// splits, then the paid files of no declared stage, and with --check the
// manual stages that it does not check.
export function planText(
  plan: EstimatedPlan | CheckedPlan,
  json: boolean,
): string {
  const blockedSteps = plan.blocked.map(
    ({ stage, trigger, reason }) =>
      ({ action: 'blocked', stage, trigger, reason: reason.message }) as const,
  );
  const confirmedSteps = plan.confirmed.map(
    ({ stage, place }) => ({ action: 'confirmed', stage, place }) as const,
  );
  const undeclaredSteps = plan.undeclared.map(
    ({ stage, left, reason }) =>
      ({
        action: 'undeclared',
        stage,
        files:
          left.kind === 'batch'
            ? [
                ...left.records,
                ...(left.journal === undefined ? [] : [left.journal]),
              ]
            : [left.journal],
        reason,
      }) as const,
  );
  const check = 'check' in plan ? plan.check : undefined;
  if (json)
    return JSON.stringify(
      {
        steps: [
          ...plan.steps,
          ...blockedSteps,
          ...confirmedSteps,
          ...undeclaredSteps,
        ],
        ...(check === undefined ? {} : { check: checkJson(check) }),
      },
      null,
      2,
    );
  return [
    ...plan.steps.map((step) => {
      const line = new Plan([step]).toString();
      if ('records' in step) return `${line}; ${recordedBatch(step.records)}`;
      return 'estimate' in step
        ? `${line}; ${estimateLine(step.estimate)}`
        : line;
    }),
    ...plan.blocked.map(blockedLine),
    ...plan.confirmed.map(confirmedLine),
    ...plan.undeclared.map(undeclaredLine),
    ...(check === undefined || check.manual.length === 0
      ? []
      : [`manual stages not checked: ${check.manual.join(', ')}`]),
  ].join('\n');
}

export type QueriesFailed = Extract<
  StagesEvent | SmokeEvent,
  { readonly type: 'queries-failed' | 'smoke-queries-failed' }
>;

// The failed queries of each run stage, or of each that a smoke run samples, as
// run and repro print them with --json.
export function failedText(failed: readonly QueriesFailed[]): string {
  return JSON.stringify(
    {
      failed: failed.map(({ stage, queries }) => ({
        stage,
        queries: Object.fromEntries(queries),
      })),
    },
    null,
    2,
  );
}

export const nothingToPrune = 'nothing to prune';

// prune --dry-run: the lines that the prune would print.
export function prunePlanText({ steps, blocked }: PlannedPrune): string {
  const lines = [new PrunePlan(steps).toString(), ...blocked.map(blockedLine)]
    .filter((line) => line !== '')
    .join('\n');
  return lines === '' ? nothingToPrune : lines;
}

// An event of a prune as the engine's plan words it: a line, or one for each
// file of a kept stage.
export function pruneLine(event: RootPruneEvent): string {
  switch (event.type) {
    case 'file':
      return new PrunePlan([
        {
          stage: event.stage,
          entry: 'keep',
          policy: 'delete',
          files: [event.file],
        },
      ]).toString();
    case 'forget':
      return new PrunePlan([
        { stage: event.stage, entry: 'forget', policy: 'delete', files: [] },
      ]).toString();
    case 'kept':
      return new PrunePlan([event.step]).toString();
    case 'blocked':
      return blockedLine(event.blocked);
  }
}

// The check as --json prints it: the stale stages and the blocked ones by
// name.
function checkJson(check: CheckedPlan['check']) {
  if (check.ok) return check;
  const { failing, manual } = check;
  return {
    ok: false,
    stale: failing.flatMap((each) =>
      each.kind === 'stale' ? [each.stage] : [],
    ),
    blocked: failing.flatMap((each) =>
      each.kind === 'blocked' ? [each.blocked.stage] : [],
    ),
    manual,
  } as const;
}
