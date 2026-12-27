import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';

import { JsonQrels } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';

import { MemoryCorpus, TestCollection, Topics } from '@capricious/collections';

import {
  type GradeScale,
  type Graded,
  HoleFilling,
  type JudgeModel,
  type Judgments,
  JudgmentsFile,
  UmbrelaJudge,
} from '../index.ts';
import { HandJudge } from '../testing/hand-judge.ts';

const sampling: JudgeModel['sampling'] = {
  kind: 'temperature',
  temperature: 0,
};

const judgeModel: JudgeModel = { model: 'a-model', sampling, settings: {} };

const handJudge = new HandJudge<number>(new UmbrelaJudge());

type Loaded = Parameters<HoleFilling<number>['fill']>[0];

function loadedCollection(
  qrels: Readonly<Record<string, Readonly<Record<string, number>>>>,
  scale: GradeScale,
  texts: Readonly<Record<string, string>> = {},
): Loaded {
  const collection = new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map(
        ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'].map((id) => [
          id,
          { title: '', text: texts[id] ?? id },
        ]),
      ),
    ),
    queries: new Map([['q1', 'first query']]),
    qrels: new JsonQrels().parse(JSON.stringify(qrels)),
  });
  return { scale, collection, judgeTopics: collection };
}

function q1Judgments(
  { collection }: Loaded,
  model: JudgeModel,
  grades: Readonly<Record<string, number>>,
): Promise<Judgments<number>> {
  return handJudge.judge(collection, model, grades);
}

test('a graded collection keeps the 0 to 3 of the judge in each hole, beside the grades of people', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3, d2: 1, d3: 0 } },
    { relevance: 'graded' },
  );
  const judgments = await q1Judgments(collection, judgeModel, {
    d2: 3,
    d4: 1,
    d5: 3,
    d6: 0,
    d7: 2,
  });

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 1, d3: 0, d4: 1, d5: 3, d6: 0, d7: 2 },
  });
});

test('a binary collection makes a judge grade of its relevance level or more 1 and a lower one 0', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 1 } },
    { relevance: 'binary', relevanceLevel: 2 },
  );
  const judgments = await q1Judgments(collection, judgeModel, {
    d1: 0,
    d2: 0,
    d3: 1,
    d4: 2,
    d5: 3,
  });

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 1, d2: 0, d3: 0, d4: 1, d5: 1 },
  });
});

test('a rebuilt collection with one changed passage makes only that pair a hole again, and the other pairs keep their grades', async () => {
  // Arrange
  const before = loadedCollection({ q1: { d1: 3 } }, { relevance: 'graded' });
  const judgments = await q1Judgments(before, judgeModel, {
    d2: 3,
    d3: 1,
    d4: 2,
  });
  const rebuilt = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
    { d3: 'd3, rewritten' },
  );

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).fill(rebuilt, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 3, d4: 2 },
  });
  assert.deepEqual(filled.changed, [
    { judgments: 'judgments-1', query: 'q1', document: 'd3' },
  ]);
});

test('grades that answer the prompt of another template are all holes again', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const current = await q1Judgments(collection, judgeModel, { d2: 3, d3: 1 });
  // UMBRELA's template as the judge sent it before its last line went: the
  // query and the passage are the same, the prompt is not.
  const earlier: Judgments<number> = {
    ...current,
    qrels: new Map(
      await Promise.all(
        current.qrels
          .entries()
          .map(
            async ([query, grades]): Promise<
              [string, Map<string, Graded<number>>]
            > => [
              query,
              new Map(
                (
                  await new UmbrelaJudge().prompts(
                    collection.collection,
                    [...grades.keys()].map((document) => ({ query, document })),
                    [judgeModel],
                  )
                ).map(({ document, prompt }) => {
                  const graded = grades.get(document);
                  if (graded === undefined)
                    throw new Error(`The prompt of ${document} has no grade`);
                  return [
                    document,
                    {
                      grade: graded.grade,
                      rationale: 'a rationale',
                      request: `sha256:${hash(
                        'sha256',
                        JSON.stringify({
                          model: 'a-model',
                          prompt: `${prompt}\nDo not provide any code in result. Provide each score in the format of: ##final score: score without providing any reasoning.`,
                          settings: {},
                        }),
                        'hex',
                      )}`,
                    },
                  ];
                }),
              ),
            ],
          ),
      ),
    ),
  };

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).fill(collection, [earlier]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3 },
  });
  assert.deepEqual(
    filled.changed.map(({ document }) => document),
    ['d2', 'd3'],
  );
});

test('a judge that sends its prompts to another model makes every graded pair a hole again', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const judgments = await q1Judgments(collection, judgeModel, { d2: 3, d3: 1 });

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [
      {
        model: 'another-model',
        sampling,
        settings: {},
      },
    ],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3 },
  });
  assert.deepEqual(
    filled.changed.map(({ document }) => document),
    ['d2', 'd3'],
  );
});

test('a judge that sends its prompts with other settings makes every graded pair a hole again', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const judgments = await q1Judgments(
    collection,
    { model: 'a-model', sampling, settings: { maxOutputTokens: 4096 } },
    { d2: 3, d3: 1 },
  );

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [
      {
        model: 'a-model',
        sampling,
        settings: { maxOutputTokens: 1024 },
      },
    ],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3 },
  });
  assert.deepEqual(
    filled.changed.map(({ document }) => document),
    ['d2', 'd3'],
  );
});

test('a judge that sends its prompts at another sampling makes every graded pair a hole again', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const judgments = await q1Judgments(collection, judgeModel, { d2: 3, d3: 1 });

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [
      {
        ...judgeModel,
        sampling: { kind: 'fixed' },
      },
    ],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3 },
  });
  assert.deepEqual(
    filled.changed.map(({ document }) => document),
    ['d2', 'd3'],
  );
});

test('an unchanged judge keeps every grade of a judgments file it wrote, whatever order it gives its settings in', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('hole-filling-');
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const file = new JudgmentsFile(join(folder.path, 'judgments.json'));
  await file.write(
    await q1Judgments(
      collection,
      {
        model: 'a-model',
        sampling,
        settings: {
          providerOptions: {
            anthropic: { effort: 'low', thinking: undefined },
          },
          maxOutputTokens: 4096,
        },
      },
      { d2: 3, d3: 1 },
    ),
  );

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [
      {
        model: 'a-model',
        sampling,
        settings: {
          maxOutputTokens: 4096,
          providerOptions: { anthropic: { effort: 'low' } },
        },
      },
    ],
  }).fill(collection, [await file.read()]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 3, d3: 1 },
  });
  assert.deepEqual(filled.changed, []);
});

test('a judge with two routes fills a hole with a grade of the request of either route', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const secondRoute: JudgeModel = { ...judgeModel, model: 'b-model' };
  const first = await q1Judgments(collection, judgeModel, { d2: 3 });
  const second = {
    ...(await q1Judgments(collection, secondRoute, { d3: 1 })),
    id: 'judgments-2',
  };

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel, secondRoute],
  }).fill(collection, [first, second]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 3, d3: 1 },
  });
  assert.deepEqual(filled.changed, []);
});

test('a grade of a route that the judge no longer declares makes its pair a hole again', async () => {
  // Arrange
  const collection = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );
  const removedRoute: JudgeModel = { ...judgeModel, model: 'b-model' };
  const judgments = await q1Judgments(collection, removedRoute, { d2: 3 });

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel, { ...judgeModel, model: 'c-model' }],
  }).fill(collection, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3 },
  });
  assert.deepEqual(
    filled.changed.map(({ document }) => document),
    ['d2'],
  );
});

test('a binary scale must name its relevance level, and a graded one cannot', () => {
  // Act
  const scales: GradeScale[] = [
    // @ts-expect-error a binary collection maps the judge's grade at its level
    { relevance: 'binary' },
    // @ts-expect-error a graded collection keeps the judge's grade as given
    { relevance: 'graded', relevanceLevel: 2 },
  ];

  // Assert
  assert.equal(scales.length, 2);
});

test('topics that no one graded take each grade of the judge as given, and leave out a judged pair whose document their corpus lacks', async () => {
  // Arrange
  const createTopics = (...documents: readonly string[]) =>
    new Topics({
      ignoreIdenticalIds: false,
      corpus: new MemoryCorpus(
        new Map(documents.map((id) => [id, { title: '', text: id }])),
      ),
      queries: new Map([['q1', 'first query']]),
    });
  const judgments = await handJudge.judge(
    createTopics('d1', 'd2', 'd9'),
    judgeModel,
    { d1: 3, d2: 0, d9: 2 },
  );

  const topics = createTopics('d1', 'd2');

  // Act
  const filled = await new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  }).fill({ topics, judgeTopics: topics }, [judgments]);

  // Assert
  assert.deepEqual(filled, {
    grades: new Map([
      [
        'q1',
        new Map([
          ['d1', 3],
          ['d2', 0],
        ]),
      ],
    ]),
    outside: [{ judgments: 'judgments-1', query: 'q1', document: 'd9' }],
    changed: [],
  });
});

test('a TestCollection given as topics is refused in one line, so its human grades are never dropped', async () => {
  // Arrange
  const { collection } = loadedCollection(
    { q1: { d1: 3 } },
    { relevance: 'graded' },
  );

  // Act
  const fill = () =>
    new HoleFilling({ prompt: new UmbrelaJudge(), models: [judgeModel] }).fill(
      { topics: collection, judgeTopics: collection },
      [],
    );

  // Assert
  await assert.rejects(fill, {
    name: 'TypeError',
    message:
      'A TestCollection holds human grades, so fill takes it with the scale of its grades, as { collection, scale }, not as { topics }',
  });
});

test('a grade that the judge gave on its own texts of a pair fills the hole, and a pair that only those texts hold is outside', async () => {
  // Arrange
  const filed = (...documents: readonly string[]) =>
    new Topics({
      ignoreIdenticalIds: false,
      corpus: new MemoryCorpus(
        new Map(
          documents.map((id) => [id, { title: '', text: `${id}, as filed` }]),
        ),
      ),
      queries: new Map([['q1', 'first query, as filed']]),
    });
  const judgeTopics = filed('d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd9');
  const graded: Loaded = {
    ...loadedCollection({ q1: { d1: 3 } }, { relevance: 'graded' }),
    judgeTopics,
  };
  const { corpus, queries } = graded.collection;
  const ungraded = {
    topics: new Topics({ corpus, queries, ignoreIdenticalIds: false }),
    judgeTopics,
  };
  const judgments = await handJudge.judge(judgeTopics, judgeModel, {
    d2: 2,
    d9: 3,
  });
  const holeFilling = new HoleFilling({
    prompt: new UmbrelaJudge(),
    models: [judgeModel],
  });

  // Act
  const filled = await holeFilling.fill(graded, [judgments]);
  const filledTopics = await holeFilling.fill(ungraded, [judgments]);

  // Assert
  const outside = [{ judgments: 'judgments-1', query: 'q1', document: 'd9' }];
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 3, d2: 2 },
  });
  assert.deepEqual([filled.outside, filled.changed], [outside, []]);
  assert.deepEqual(filledTopics, {
    grades: new Map([['q1', new Map([['d2', 2]])]]),
    outside,
    changed: [],
  });
});
