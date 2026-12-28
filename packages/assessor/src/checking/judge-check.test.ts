import assert from 'node:assert/strict';
import { test } from 'node:test';

import { report } from '@zukhruf/errors';
import { JsonQrels, Run } from '@zukhruf/evals/ranking';

import { MemoryCorpus, TestCollection, Topics } from '@capricious/collections';

import {
  type Agreement,
  type GradeScale,
  JudgeCheck,
  type JudgeModel,
  type Judgments,
  UmbrelaJudge,
} from '../index.ts';
import { HandJudge } from '../testing/hand-judge.ts';

const judgeModel: JudgeModel = {
  model: 'a-model',
  sampling: { kind: 'fixed' },
  settings: {},
};

const pairs = [
  { query: 'q1', document: 'd1' },
  { query: 'q1', document: 'd2' },
];

const topicsOptions = {
  ignoreIdenticalIds: false,
  corpus: new MemoryCorpus(
    new Map(
      ['d1', 'd2', 'd3', 'd4'].map((id) => [id, { title: '', text: id }]),
    ),
  ),
  queries: new Map([['q1', 'first query']]),
};

function topics(): Topics {
  return new Topics(topicsOptions);
}

// A check that grades q1's documents, d1 alone unless given, each with the
// request of the model given.
async function check(
  id: string,
  model: JudgeModel,
  grades: Readonly<Record<string, number>> = { d1: 2 },
): Promise<Judgments<number>> {
  return {
    ...(await new HandJudge<number>(new UmbrelaJudge()).judge(
      topics(),
      model,
      grades,
    )),
    id,
  };
}

// The agreement of the judge with people on q1's d1, d2 and so on, each given
// the people's grade and the judge's.
async function checkAgainstPeople(
  scale: GradeScale,
  graded: readonly { readonly people: number; readonly judge: number }[],
): Promise<Agreement> {
  const grades = (side: 'people' | 'judge') =>
    Object.fromEntries(graded.map((pair, at) => [`d${at + 1}`, pair[side]]));
  const collection = new TestCollection({
    ...topicsOptions,
    qrels: new JsonQrels().parse(JSON.stringify({ q1: grades('people') })),
  });
  return new JudgeCheck({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).agreement(
    { collection, scale, judgeTopics: collection },
    [await check('current', judgeModel, grades('judge'))],
    { kind: 'too-few', systems: ['words'] },
  );
}

const ranking = { systems: ['words'], tooFew: true };

test('a check sends each pair but one that a check holds a grade of with the request the judge sends now', async () => {
  // Arrange
  const judgeCheck = new JudgeCheck({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  });
  const checks = [
    await check('current', judgeModel),
    await check('shorter', {
      ...judgeModel,
      settings: { maxOutputTokens: 5 },
    }),
  ];

  // Act
  const prompts = await judgeCheck.unchecked(topics(), pairs, checks);

  // Assert
  assert.deepEqual(
    prompts.map(({ id, query, document }) => ({ id, query, document })),
    [{ id: '1', query: 'q1', document: 'd2' }],
  );
});

test('a check whose pair two checks hold a grade of with the request the judge sends now is refused with a TypeError that names both', async () => {
  // Arrange
  const judgeCheck = new JudgeCheck({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  });
  const checks = [
    await check('first', judgeModel),
    await check('second', judgeModel),
  ];

  // Act
  const unchecked = () => judgeCheck.unchecked(topics(), pairs, checks);

  // Assert
  await assert.rejects(unchecked, {
    name: 'TypeError',
    message:
      'The pair of query q1 and document d1 is graded with the request the judge sends now by both judgments first and second; a pair takes one grade',
  });
});

test('people who graded every pair not relevant give the false positive rate of the judge at each relevance level, and no true positive rate', async () => {
  // Act
  const agreement = await checkAgainstPeople(
    { relevance: 'binary', relevanceLevel: 2 },
    [0, 2, 3, 1].map((judge) => ({ people: 0, judge })),
  );

  // Assert
  assert.deepEqual(agreement, {
    kind: 'one-class',
    pairs: 4,
    humanGrade: 0,
    judgeGrades: { 0: 1, 1: 1, 2: 1, 3: 1 },
    atRelevanceLevel: {
      1: { people: 'none-relevant', falsePositiveRate: 0.75 },
      2: { people: 'none-relevant', falsePositiveRate: 0.5 },
      3: { people: 'none-relevant', falsePositiveRate: 0.25 },
    },
    ranking,
  });
});

test('people of a binary collection who graded every pair relevant give the true positive rate of the judge at each relevance level, also at the levels above their 1', async () => {
  // Act
  const agreement = await checkAgainstPeople(
    { relevance: 'binary', relevanceLevel: 2 },
    [0, 2, 3, 1].map((judge) => ({ people: 1, judge })),
  );

  // Assert
  assert.deepEqual(agreement, {
    kind: 'one-class',
    pairs: 4,
    humanGrade: 1,
    judgeGrades: { 0: 1, 1: 1, 2: 1, 3: 1 },
    atRelevanceLevel: {
      1: { people: 'all-relevant', truePositiveRate: 0.75 },
      2: { people: 'all-relevant', truePositiveRate: 0.5 },
      3: { people: 'all-relevant', truePositiveRate: 0.25 },
    },
    ranking,
  });
});

test('people of a graded collection who graded every pair 1 give a true positive rate at level 1 and a false positive rate at each level above it', async () => {
  // Act
  const agreement = await checkAgainstPeople(
    { relevance: 'graded' },
    [3, 1, 0].map((judge) => ({ people: 1, judge })),
  );

  // Assert
  assert.deepEqual(agreement, {
    kind: 'one-class',
    pairs: 3,
    humanGrade: 1,
    judgeGrades: { 0: 1, 1: 1, 2: 0, 3: 1 },
    atRelevanceLevel: {
      1: { people: 'all-relevant', truePositiveRate: 2 / 3 },
      2: { people: 'none-relevant', falsePositiveRate: 1 / 3 },
      3: { people: 'none-relevant', falsePositiveRate: 1 / 3 },
    },
    ranking,
  });
});

test('people of a graded collection who gave more than one grade give both rates and a kappa at a level that parts their grades, and one rate and no kappa at any other level', async () => {
  // Act
  const agreement = await checkAgainstPeople({ relevance: 'graded' }, [
    { people: 1, judge: 0 },
    { people: 1, judge: 2 },
    { people: 2, judge: 2 },
  ]);

  // Assert
  // By hand: quadratic kappa 1 - (2/3)/(10/9), ordinal alpha 1 - (17/6)/6. At
  // level 2 people are [0, 0, 1] and the judge [0, 1, 1].
  assert.deepEqual(agreement, {
    kind: 'graded',
    pairs: 3,
    matrix: {
      human: [0, 1, 2, 3],
      judge: [0, 1, 2, 3],
      counts: [
        [0, 0, 0, 0],
        [1, 0, 1, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 0],
      ],
    },
    kappa: { quadratic: 0.3999999999999999 },
    alpha: 19 / 36,
    atRelevanceLevel: {
      1: { people: 'all-relevant', truePositiveRate: 2 / 3 },
      2: {
        people: 'both',
        truePositiveRate: 1,
        falsePositiveRate: 0.5,
        kappa: 0.3999999999999999,
      },
      3: { people: 'none-relevant', falsePositiveRate: 0 },
    },
    ranking,
  });
});

test('people of a binary collection who graded pairs relevant and not relevant give both rates and a kappa at each relevance level', async () => {
  // Act
  const agreement = await checkAgainstPeople(
    { relevance: 'binary', relevanceLevel: 2 },
    [
      { people: 1, judge: 2 },
      { people: 1, judge: 1 },
      { people: 0, judge: 1 },
    ],
  );

  // Assert
  assert.deepEqual(agreement, {
    kind: 'binary',
    pairs: 3,
    relevanceLevel: 2,
    matrix: {
      human: [0, 1],
      judge: [0, 1, 2, 3],
      counts: [
        [0, 1, 0, 0],
        [0, 1, 1, 0],
      ],
    },
    atRelevanceLevel: {
      1: {
        people: 'both',
        truePositiveRate: 1,
        falsePositiveRate: 1,
        kappa: 0,
      },
      2: {
        people: 'both',
        truePositiveRate: 0.5,
        falsePositiveRate: 0,
        kappa: 0.3999999999999999,
      },
      3: {
        people: 'both',
        truePositiveRate: 0,
        falsePositiveRate: 0,
        kappa: 0,
      },
    },
    ranking,
  });
});

test('people of a binary collection who graded a pair other than 0 or 1 are refused with a RangeError that names the pair', async () => {
  // Act
  const agreement = checkAgainstPeople(
    { relevance: 'binary', relevanceLevel: 2 },
    [{ people: 2, judge: 3 }],
  );

  // Assert
  await assert.rejects(agreement, {
    name: 'RangeError',
    message:
      'the grade of "d1" for query "q1" is 0 or 1 in a binary collection, not 2',
  });
});

test("people of a graded collection who graded a pair above the judge's grades are refused with a GradesOffJudgeError that names the pair", async () => {
  // Act
  const agreement = checkAgainstPeople({ relevance: 'graded' }, [
    { people: 4, judge: 3 },
  ]);

  // Assert
  await assert.rejects(agreement, {
    name: 'GradesOffJudgeError',
    message:
      'A graded collection\'s people grade on its judge\'s grades, 0, 1, 2, 3: the grade of "d1" for query "q1" is 4',
  });
});

test("report gives the message of the refusal of a grade above the judge's grades, as a person can fix it", async () => {
  // Act
  const agreement = checkAgainstPeople({ relevance: 'graded' }, [
    { people: 4, judge: 3 },
  ]);

  // Assert
  await assert.rejects(agreement, (error) => {
    assert.deepEqual(report(error), {
      kind: 'operational',
      message:
        'A graded collection\'s people grade on its judge\'s grades, 0, 1, 2, 3: the grade of "d1" for query "q1" is 4',
    });
    return true;
  });
});

test("the pairs that a check holds are those it graded on the judge's own texts, not on the collection's", async () => {
  // Arrange
  const collection = new TestCollection({
    ...topicsOptions,
    qrels: new JsonQrels().parse('{"q1":{"d1":3,"d2":0}}'),
  });
  const judgeTopics = new Topics({
    ...topicsOptions,
    queries: new Map([['q1', 'first query, as filed']]),
  });
  const onItsTexts = await new HandJudge<number>(new UmbrelaJudge()).judge(
    judgeTopics,
    judgeModel,
    { d1: 2 },
  );
  const onTheCollections = await check('collection', judgeModel, { d2: 1 });

  // Act
  const pairsHeld = await new JudgeCheck({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).checkedPairs({ collection, scale: { relevance: 'graded' }, judgeTopics }, [
    onItsTexts,
    onTheCollections,
  ]);

  // Assert
  assert.deepEqual(pairsHeld, [
    { query: 'q1', document: 'd1', human: 3, judge: 2 },
  ]);
});

test('a ranking of 0, 1 or 2 runs is refused as too few with a RangeError whose noun agrees with the count', async () => {
  // Arrange
  const collection = new TestCollection({
    ...topicsOptions,
    qrels: new JsonQrels().parse(JSON.stringify({ q1: { d1: 2 } })),
  });
  const judgeCheck = new JudgeCheck({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  });
  const checks = [await check('current', judgeModel)];
  const runs = ['words', 'vectors'].map((name) => new Run(new Map(), { name }));

  // Act
  const refused = await Promise.allSettled(
    [0, 1, 2].map((count) =>
      judgeCheck.agreement(
        { collection, scale: { relevance: 'graded' }, judgeTopics: collection },
        checks,
        { kind: 'ranked', runs: runs.slice(0, count), measures: [] },
      ),
    ),
  );

  // Assert
  assert.deepEqual(
    refused.map(
      (result): unknown => result.status === 'rejected' && result.reason,
    ),
    ['0 runs', '1 run', '2 runs'].map(
      (counted) =>
        new RangeError(
          `A ranking of ${counted} is too few: fewer than 5 systems give no tau`,
        ),
    ),
  );
});
