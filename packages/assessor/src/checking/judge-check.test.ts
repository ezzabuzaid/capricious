import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryCorpus, Topics } from '@zukhruf/evals/ranking';

import {
  JudgeCheck,
  type JudgeModel,
  type Judgments,
  UmbrelaJudge,
} from '../index.ts';

const judgeModel: JudgeModel = {
  model: 'a-model',
  sampling: { kind: 'fixed' },
  settings: {},
};

const pairs = [
  { query: 'q1', document: 'd1' },
  { query: 'q1', document: 'd2' },
];

function topics(): Topics<string> {
  return new Topics({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map([
        ['d1', { title: '', text: 'd1' }],
        ['d2', { title: '', text: 'd2' }],
      ]),
    ),
    queries: new Map([['q1', 'first query']]),
  });
}

// A check that grades q1's d1 with the request of the model given.
async function check(
  id: string,
  model: JudgeModel,
): Promise<Judgments<number>> {
  const [prompt] = await new UmbrelaJudge().prompts(
    topics(),
    [{ query: 'q1', document: 'd1' }],
    [model],
  );
  return {
    id,
    judge: { ...model, prompt: new UmbrelaJudge().prompt },
    qrels: new Map([
      [
        'q1',
        new Map([
          [
            'd1',
            {
              grade: 2,
              request: prompt!.requests[0],
              rationale: 'a rationale',
            },
          ],
        ]),
      ],
    ]),
    failed: [],
    usage: { calls: 1, inputTokens: 1, outputTokens: 1, cost: 0 },
  };
}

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
