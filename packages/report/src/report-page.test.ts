import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RunLog, type Weighted } from '@zukhruf/evals';
import {
  type AllPairsDesign,
  type ComparisonResult,
  JsonVerdicts,
  type ManyToOneDesign,
  RunScorecards,
  type RunScores,
  type ScoredDocument,
  TrecRun,
  compareRuns,
} from '@zukhruf/evals/ranking';
import { HtmlRenderer } from '@zukhruf/evals/report';

import {
  ReportPage,
  type ResumedSpeed,
  type TimedLog,
  type WholeSpeed,
} from './index.ts';

const ndcg = { name: 'ndcg', higherIsBetter: true };
const recall = { name: 'recall', higherIsBetter: true };

// The per-query scores of a run on ndcg and recall, as trec_eval -q gives
// them; each run moves its scores by its own step so the runs differ.
function runScores(run: string, step: number): RunScores {
  const queries = (base: number) =>
    new Map(
      ['q1', 'q2', 'q3', 'q4'].map(
        (query, at) => [query, base + step * (at + 1)] as const,
      ),
    );
  return {
    run,
    scores: new Map([
      ['ndcg', queries(0.3)],
      ['recall', queries(0.4)],
    ]),
  };
}

// The log of a run as the report stage builds it: the samples of its scores
// over its TREC run, each query timed with no model call, and its speed.
function timedLog(
  scores: RunScores,
  label: string,
  speed: WholeSpeed | ResumedSpeed,
): TimedLog<readonly ScoredDocument[], Weighted> {
  const run = new TrecRun().parse(
    ['q1', 'q2', 'q3', 'q4']
      .map((query) => `${query} Q0 d1 1 0.9 ${scores.run}\n`)
      .join(''),
    { name: scores.run },
  );
  return new RunLog(
    { id: scores.run, label, createdAt: new Date(0), ...speed },
    new RunScorecards(scores).samples(run).map((sample) => ({
      ...sample,
      call: { replayed: false, latencyMs: 40 } as const,
      calls: [],
    })),
  );
}

const whole: WholeSpeed = {
  kind: 'whole',
  build: { replayed: false, latencyMs: 250 },
  wall: { ms: 2000, concurrency: 4 },
};

// The verdicts of the comparison tuning as the compare stage gives them, with
// a fixed seed and few resamples.
function compared(
  design: ManyToOneDesign | AllPairsDesign,
  scores: readonly RunScores[],
  unjudged: Readonly<Record<string, number>>,
): ComparisonResult {
  return compareRuns(
    {
      comparison: 'tuning',
      evaluation: 'scifact',
      design,
      test: { resamples: 100, seed: 7 },
    },
    scores,
    [ndcg, recall],
    { k: 10, unjudged },
  );
}

void test('a design that names a system with no log throws a TypeError naming the comparison, the system and the logs it has', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [timedLog(base, 'base run', whole)];

  assert.throws(() => new ReportPage().page(logs, result, [ndcg, recall]), {
    name: 'TypeError',
    message: 'The page of tuning shows c1, and no log is of it; logs of: base',
  });
});

void test('a design whose primary measure is not declared throws a TypeError naming it and the declared measures', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  assert.throws(() => new ReportPage().page(logs, result, [recall]), {
    name: 'TypeError',
    message:
      'The page of tuning shows ndcg, and no measure is of it; measures: recall',
  });
});

void test('a design whose secondary measure is not declared throws a TypeError naming it and the declared measures', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  assert.throws(() => new ReportPage().page(logs, result, [ndcg]), {
    name: 'TypeError',
    message:
      'The page of tuning shows recall, and no measure is of it; measures: ndcg',
  });
});

void test('a verdicts file with no coverage of a run throws a TypeError naming the run and the coverage it has', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const written = JSON.parse(
    new JsonVerdicts().stringify(
      compared(
        {
          kind: 'many-to-one',
          baseline: 'base',
          changes: ['c1'],
          primary: 'ndcg',
          secondaries: ['recall'],
        },
        [base, c1],
        { base: 0.1, c1: 0.2 },
      ),
    ),
  );
  // The file as a hand edit or another tool leaves it: c1's coverage gone,
  // which JsonVerdicts reads without a check against the design.
  const result = new JsonVerdicts().parse(
    JSON.stringify({
      ...written,
      coverage: { k: 10, unjudged: { base: 0.1 } },
    }),
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  assert.throws(() => new ReportPage().page(logs, result, [ndcg, recall]), {
    name: 'TypeError',
    message:
      'The page of tuning shows c1, and no coverage is of it; coverage of: base',
  });
});

// The ids of the page's sections, in its order.
const sectionIds = (html: string): string[] =>
  [...html.matchAll(/<section[^>]* id="([^"]+)"/g)].map(([, id]) => id ?? '');

const section = (html: string, id: string): string =>
  new RegExp(`<section[^>]* id="${id}">([\\s\\S]*?)</section>`).exec(
    html,
  )?.[1] ?? '';

// The cells of the last table of an HTML text, its header row first, each
// cell as a reader sees its text.
const lastTable = (html: string): string[][] => {
  const table = [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].at(
    -1,
  )?.[1];
  return [...(table ?? '').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
    [...(row ?? '').matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(
      ([, text]) => (text ?? '').replace(/<[^>]+>/g, ''),
    ),
  );
};

const heading = (html: string): string =>
  /<h2>([\s\S]*?)<\/h2>/.exec(html)?.[1] ?? '';

void test("a many-to-one page shows each change against the baseline, each verdict section with the Unjudged@k of its two runs, then the speed, then each pair's test scores, tests moved and influence", () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const c2 = runScores('c2', -0.05);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1', 'c2'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1, c2],
    { base: 0.1236, c1: 0.2, c2: 0.05 },
  );
  const logs = [
    timedLog(c2, 'c2 run', whole),
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.ok(html.includes('<h1>c1 run, c2 run against base run</h1>'), html);
  assert.deepEqual(sectionIds(html), [
    'verdicts',
    'verdicts-1',
    'build',
    'latency',
    'cost',
    'throughput',
    'test-scores',
    'tests-moved',
    'influence',
    'test-scores-1',
    'tests-moved-1',
    'influence-1',
  ]);
  assert.deepEqual(lastTable(section(html, 'verdicts')), [
    ['run', 'Unjudged@10'],
    ['base run', '0.124'],
    ['c1 run', '0.200'],
  ]);
  assert.deepEqual(lastTable(section(html, 'verdicts-1')), [
    ['run', 'Unjudged@10'],
    ['base run', '0.124'],
    ['c2 run', '0.050'],
  ]);
  const changes = (id: string) =>
    ['c1 run', 'c2 run'].filter((label) => section(html, id).includes(label));
  assert.deepEqual(
    {
      'test-scores': changes('test-scores'),
      'tests-moved': changes('tests-moved'),
      influence: changes('influence'),
      'test-scores-1': changes('test-scores-1'),
      'tests-moved-1': changes('tests-moved-1'),
      'influence-1': changes('influence-1'),
    },
    {
      'test-scores': ['c1 run'],
      'tests-moved': ['c1 run'],
      influence: ['c1 run'],
      'test-scores-1': ['c2 run'],
      'tests-moved-1': ['c2 run'],
      'influence-1': ['c2 run'],
    },
  );
  assert.deepEqual(
    {
      verdicts: heading(section(html, 'verdicts')),
      'verdicts-1': heading(section(html, 'verdicts-1')),
      'test-scores': heading(section(html, 'test-scores')),
      'tests-moved': heading(section(html, 'tests-moved')),
      influence: heading(section(html, 'influence')),
      'test-scores-1': heading(section(html, 'test-scores-1')),
      'tests-moved-1': heading(section(html, 'tests-moved-1')),
      'influence-1': heading(section(html, 'influence-1')),
    },
    {
      verdicts:
        'No difference beyond chance on ndcg, corrected for 2 changes (+0.250, simultaneous [+0.125, +0.369] at 97.5%); the other score is not beyond chance: the primary score did not pass',
      'verdicts-1':
        'No difference beyond chance on ndcg, corrected for 2 changes (-0.125, simultaneous [-0.185, -0.053] at 97.5%); the other score is not beyond chance: the primary score did not pass',
      'test-scores':
        'c1 run scores higher than base run on ndcg on 4 of 4 tests, lower on 0 and the same on 0',
      'tests-moved':
        '4 of 4 tests moved on ndcg, 4 better and 0 worse; q4 moved most, from 0.300 to 0.700',
      influence:
        'Leaving out q1 (25% of the whole) moves the difference of c1 run over base run on ndcg most, from +0.250 to +0.300',
      'test-scores-1':
        'c2 run scores higher than base run on ndcg on 0 of 4 tests, lower on 4 and the same on 0',
      'tests-moved-1':
        '4 of 4 tests moved on ndcg, 0 better and 4 worse; q4 moved most, from 0.300 to 0.100',
      'influence-1':
        'Leaving out q1 (25% of the whole) moves the difference of c2 run over base run on ndcg most, from -0.125 to -0.150',
    },
  );
  assert.deepEqual(rowRuns(html, ['influence', 'influence-1']), {
    influence: ['ndcg', 'recall'],
    'influence-1': ['ndcg', 'recall'],
  });
});

void test('a page whose primary measure is lower-is-better counts a test whose score rose as worse', () => {
  const lowerNdcg = { name: 'ndcg', higherIsBetter: false };
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compareRuns(
    {
      comparison: 'tuning',
      evaluation: 'scifact',
      design: {
        kind: 'many-to-one',
        baseline: 'base',
        changes: ['c1'],
        primary: 'ndcg',
        secondaries: ['recall'],
      },
      test: { resamples: 100, seed: 7 },
    },
    [base, c1],
    [lowerNdcg, recall],
    { k: 10, unjudged: { base: 0.1, c1: 0.2 } },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [lowerNdcg, recall]),
  );

  assert.equal(
    heading(section(html, 'tests-moved')),
    '4 of 4 tests moved on ndcg, 0 better and 4 worse; q4 moved most, from 0.300 to 0.700',
  );
});

void test('a run with no unjudged documents shows its Unjudged@k as 0.000', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.deepEqual(lastTable(section(html, 'verdicts')), [
    ['run', 'Unjudged@10'],
    ['base run', '0.000'],
    ['c1 run', '0.200'],
  ]);
});

void test('an all-pairs page names every run in the order of the design, and each family section shows the Unjudged@k of every run', () => {
  const a = runScores('a', 0);
  const b = runScores('b', 0.1);
  const c = runScores('c', -0.05);
  const result = compared(
    {
      kind: 'all-pairs',
      systems: ['b', 'a', 'c'],
      measures: ['ndcg', 'recall'],
    },
    [a, b, c],
    { a: 0.3, b: 0.0004, c: 0.25 },
  );
  const logs = [
    timedLog(a, 'a run', whole),
    timedLog(c, 'c run', whole),
    timedLog(b, 'b run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.ok(html.includes('<h1>Every pair of b run, a run, c run</h1>'), html);
  assert.deepEqual(sectionIds(html), [
    'all-pairs',
    'all-pairs-1',
    'build',
    'latency',
    'cost',
    'throughput',
  ]);
  const coverage = [
    ['run', 'Unjudged@10'],
    ['b run', '0.000'],
    ['a run', '0.300'],
    ['c run', '0.250'],
  ];
  assert.deepEqual(
    {
      ndcg: lastTable(section(html, 'all-pairs')),
      recall: lastTable(section(html, 'all-pairs-1')),
    },
    { ndcg: coverage, recall: coverage },
  );
});

// The first cell of each body row of the last table of each section, by the
// section's id.
const rowRuns = (
  html: string,
  ids: readonly string[],
): Record<string, string[]> =>
  Object.fromEntries(
    ids.map((id) => [
      id,
      lastTable(section(html, id))
        .slice(1)
        .map(([run]) => run ?? ''),
    ]),
  );

void test('a page of whole runs shows the build, latency, cost and throughput of each run and no resumed section', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.deepEqual(sectionIds(html).slice(1, 5), [
    'build',
    'latency',
    'cost',
    'throughput',
  ]);
  assert.ok(!sectionIds(html).includes('resumed'));
  assert.deepEqual(rowRuns(html, ['build', 'latency', 'cost', 'throughput']), {
    build: ['base run', 'c1 run'],
    latency: ['base run', 'c1 run'],
    cost: ['base run', 'c1 run'],
    throughput: ['base run', 'c1 run'],
  });
});

void test('a page of whole and resumed runs shows the build and throughput of the whole runs only, and the resumed section of the resumed runs only', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const c2 = runScores('c2', -0.05);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1', 'c2'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1, c2],
    { base: 0.1, c1: 0.2, c2: 0.3 },
  );
  const resumed: ResumedSpeed = {
    kind: 'resumed',
    segments: [
      {
        build: { replayed: false, latencyMs: 300 },
        wall: { ms: 900, concurrency: 4 },
        answers: 3,
      },
      {
        build: { replayed: true },
        wall: { ms: 300, concurrency: 4 },
        answers: 1,
      },
    ],
  };
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', resumed),
    timedLog(c2, 'c2 run', whole),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.deepEqual(sectionIds(html).slice(2, 7), [
    'build',
    'latency',
    'cost',
    'throughput',
    'resumed',
  ]);
  assert.deepEqual(
    rowRuns(html, ['build', 'latency', 'cost', 'throughput', 'resumed']),
    {
      build: ['base run', 'c2 run'],
      latency: ['base run', 'c1 run', 'c2 run'],
      cost: ['base run', 'c1 run', 'c2 run'],
      throughput: ['base run', 'c2 run'],
      resumed: ['c1 run', 'c1 run'],
    },
  );
});

void test('the resumed section of one resumed run shows each segment with its build, answers, concurrency and wall time, and says in how many segments it was resumed', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', {
      kind: 'resumed',
      segments: [
        {
          build: { replayed: false, latencyMs: 123 },
          wall: { ms: 1500, concurrency: 4 },
          answers: 3,
        },
        {
          build: { replayed: true },
          wall: { ms: 640, concurrency: 2 },
          answers: 1,
        },
      ],
    }),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.equal(
    heading(section(html, 'resumed')),
    'c1 run was resumed in 2 segments',
  );
  assert.deepEqual(lastTable(section(html, 'resumed')), [
    ['run', 'segment', 'build', 'answers', 'concurrency', 'wall time'],
    ['c1 run', '1 of 2', '123 ms', '3', '4', '1.50 s'],
    ['c1 run', '2 of 2', 'reused', '1', '2', '640 ms'],
  ]);
});

void test('the resumed section of several resumed runs shows the segments of each run in the order of the page, and names each run with its segments', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(c1, 'c1 run', {
      kind: 'resumed',
      segments: [
        {
          build: { replayed: false, latencyMs: 80 },
          wall: { ms: 700, concurrency: 2 },
          answers: 2,
        },
        {
          build: { replayed: true },
          wall: { ms: 700, concurrency: 2 },
          answers: 2,
        },
      ],
    }),
    timedLog(base, 'base run', {
      kind: 'resumed',
      segments: [
        {
          build: { replayed: false, latencyMs: 1234 },
          wall: { ms: 400, concurrency: 1 },
          answers: 1,
        },
        {
          build: { replayed: true },
          wall: { ms: 400, concurrency: 1 },
          answers: 1,
        },
        {
          build: { replayed: true },
          wall: { ms: 800, concurrency: 1 },
          answers: 2,
        },
      ],
    }),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.equal(
    heading(section(html, 'resumed')),
    '2 runs were resumed: base run in 3 segments, c1 run in 2 segments',
  );
  assert.deepEqual(lastTable(section(html, 'resumed')).slice(1), [
    ['base run', '1 of 3', '1.23 s', '1', '1', '400 ms'],
    ['base run', '2 of 3', 'reused', '1', '1', '400 ms'],
    ['base run', '3 of 3', 'reused', '2', '1', '800 ms'],
    ['c1 run', '1 of 2', '80 ms', '2', '2', '700 ms'],
    ['c1 run', '2 of 2', 'reused', '2', '2', '700 ms'],
  ]);
});

void test('a resumed segment of exactly one second shows its wall time in seconds', () => {
  const base = runScores('base', 0);
  const c1 = runScores('c1', 0.1);
  const result = compared(
    {
      kind: 'many-to-one',
      baseline: 'base',
      changes: ['c1'],
      primary: 'ndcg',
      secondaries: ['recall'],
    },
    [base, c1],
    { base: 0.1, c1: 0.2 },
  );
  const logs = [
    timedLog(base, 'base run', whole),
    timedLog(c1, 'c1 run', {
      kind: 'resumed',
      segments: [
        {
          build: { replayed: false, latencyMs: 50 },
          wall: { ms: 1000, concurrency: 1 },
          answers: 2,
        },
        {
          build: { replayed: true },
          wall: { ms: 500, concurrency: 1 },
          answers: 2,
        },
      ],
    }),
  ];

  const html = new HtmlRenderer().render(
    new ReportPage().page(logs, result, [ndcg, recall]),
  );

  assert.deepEqual(lastTable(section(html, 'resumed')).slice(1), [
    ['c1 run', '1 of 2', '50 ms', '2', '1', '1.00 s'],
    ['c1 run', '2 of 2', 'reused', '2', '1', '500 ms'],
  ]);
});
