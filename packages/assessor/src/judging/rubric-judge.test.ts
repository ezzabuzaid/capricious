import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  JsonQrels,
  MemoryCorpus,
  TestCollection,
  Topics,
} from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';

import {
  type Graded,
  HoleFilling,
  type JudgeGrades,
  type JudgeModel,
  type Judgments,
  JudgmentsFile,
  RubricJudge,
  UmbrelaJudge,
} from '../index.ts';

const template =
  'Is the passage directly useful to a prescribing decision?\nQuery: {query}\nPassage: {passage}\nAnswer 0, 1 or 2.';

const judgeModel: JudgeModel = {
  model: 'a-model',
  sampling: { kind: 'temperature', temperature: 0 },
  settings: {},
};

function qrelsCollection(
  qrels: Readonly<Record<string, Readonly<Record<string, number>>>>,
): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map([
        ['d1', { title: 'Aspirin', text: 'lowers fever' }],
        ['d2', { title: '', text: 'two' }],
        ['d3', { title: '', text: 'three' }],
      ]),
    ),
    queries: new Map([['q1', 'what lowers fever']]),
    qrels: new JsonQrels().parse(JSON.stringify(qrels)),
  });
}

// The grades of q1's documents, each with the request that judge sends the
// model for its pair from the collection.
async function q1Judgments<G extends number>(
  judge: RubricJudge<G>,
  collection: TestCollection,
  grades: Readonly<Record<string, G>>,
): Promise<Judgments<G>> {
  const prompts = await judge.prompts(
    collection,
    Object.keys(grades).map((document) => ({ query: 'q1', document })),
    [judgeModel],
  );
  return {
    id: 'judgments-1',
    judge: { ...judgeModel, prompt: judge.prompt },
    qrels: new Map([
      [
        'q1',
        new Map(
          prompts.map(({ document, requests: [request] }) => {
            const grade = grades[document];
            if (grade === undefined)
              throw new Error(`The prompt of ${document} has no grade`);
            return [document, { grade, request, rationale: 'a rationale' }];
          }),
        ),
      ],
    ]),
    failed: [],
    usage: { calls: 1, inputTokens: 1, outputTokens: 1, cost: 0 },
  };
}

test('a RubricJudge renders its template with the query and the passage of each pair', async () => {
  // Arrange
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });

  // Act
  const [prompt] = await judge.prompts(
    qrelsCollection({ q1: { d2: 1 } }),
    [{ query: 'q1', document: 'd1' }],
    [judgeModel],
  );

  // Assert
  assert.equal(
    prompt?.prompt,
    'Is the passage directly useful to a prescribing decision?\nQuery: what lowers fever\nPassage: Aspirin lowers fever\nAnswer 0, 1 or 2.',
  );
});

test("a RubricJudge renders a record query's information need, its query, and no other field", async () => {
  // Arrange
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });
  const topics = new Topics({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map([['d1', { title: 'Aspirin', text: 'lowers fever' }]]),
    ),
    queries: new Map([
      [
        'q1',
        { query: 'what lowers fever', keywords: ['antipyretic'] as const },
      ],
    ]),
  });

  // Act
  const [prompt] = await judge.prompts(
    topics,
    [{ query: 'q1', document: 'd1' }],
    [judgeModel],
  );

  // Assert
  assert.equal(
    prompt?.prompt,
    'Is the passage directly useful to a prescribing decision?\nQuery: what lowers fever\nPassage: Aspirin lowers fever\nAnswer 0, 1 or 2.',
  );
});

test("a string query's request is the SHA-256 of the model, its sampling, its settings and the prompt with sorted keys, and a record of the same need sends it too", async () => {
  // Arrange
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });
  const corpus = new MemoryCorpus(
    new Map([['d1', { title: 'Aspirin', text: 'lowers fever' }]]),
  );
  const pairs = [{ query: 'q1', document: 'd1' }];
  const text = new Topics({
    ignoreIdenticalIds: false,
    corpus,
    queries: new Map([['q1', 'what lowers fever']]),
  });
  const record = new Topics({
    ignoreIdenticalIds: false,
    corpus,
    queries: new Map([['q1', { query: 'what lowers fever' }]]),
  });

  // Act
  const [fromText] = await judge.prompts(text, pairs, [judgeModel]);
  const [fromRecord] = await judge.prompts(record, pairs, [judgeModel]);

  // Assert: the SHA-256 of {"model":"a-model","prompt":…,"sampling":
  // {"kind":"temperature","temperature":0},"settings":{}}. Before ADR 0003
  // the request held no sampling and was sha256:35fc1718…53f7.
  assert.equal(
    fromText?.requests[0],
    'sha256:ed4e393d0fb6b5cedd5dca2966e6ae347689856a7907e4957475cd0201f1c192',
  );
  assert.equal(fromRecord?.requests[0], fromText.requests[0]);
});

test("a pair's request changes with the kind of the judge's sampling, its temperature and its seed", async () => {
  // Arrange
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });
  const collection = qrelsCollection({ q1: { d1: 2 } });
  const request = async (sampling: JudgeModel['sampling']) =>
    (
      await judge.prompts(
        collection,
        [{ query: 'q1', document: 'd2' }],
        [{ ...judgeModel, sampling }],
      )
    )[0]?.requests[0];

  // Act
  const requests = [
    await request({ kind: 'fixed' }),
    await request({ kind: 'temperature', temperature: 0 }),
    await request({ kind: 'temperature', temperature: 1 }),
    await request({ kind: 'temperature', temperature: 0, seed: 7 }),
    await request({ kind: 'temperature', temperature: 0, seed: 8 }),
  ];

  // Assert
  assert.equal(new Set(requests).size, requests.length);
  assert.equal(await request({ kind: 'fixed' }), requests[0]);
});

test('a sampling of a fixed kind holds no temperature, and a temperature sampling needs its temperature', () => {
  // Act
  const samplings: JudgeModel['sampling'][] = [
    // @ts-expect-error a model that fixes its own sampling takes no temperature
    { kind: 'fixed', temperature: 0 },
    // @ts-expect-error a temperature sampling names its temperature
    { kind: 'temperature', seed: 7 },
  ];

  // Assert
  assert.equal(samplings.length, 2);
});

test("an UmbrelaJudge is a RubricJudge of UMBRELA's zero-shot Bing template and its 0 to 3", () => {
  // Act
  const judge = new UmbrelaJudge();

  // Assert
  assert.ok(judge instanceof RubricJudge);
  assert.deepEqual(judge.grades, [0, 1, 2, 3]);
  assert.equal(
    judge.prompt,
    'sha256:b79b0657c2ef2633857f835c6a9371092b73662afcd2c344aa828e5c4a44a6ea',
  );
});

test('a RubricJudge whose template lacks {query} or {passage} is refused when it is built, and the refusal names the placeholder', () => {
  // Act
  const noQuery = () =>
    new RubricJudge({ template: 'Passage: {passage}', grades: [0, 1] });
  const noPassage = () =>
    new RubricJudge({ template: 'Query: {query}', grades: [0, 1] });

  // Assert
  assert.throws(noQuery, {
    name: 'RangeError',
    message: 'A RubricJudge is refused: its template has no {query}',
  });
  assert.throws(noPassage, {
    name: 'RangeError',
    message: 'A RubricJudge is refused: its template has no {passage}',
  });
});

test('a RubricJudge whose grades are repeated, negative, not whole or not least first is refused when it is built, and the refusal names the grade', () => {
  // Act
  const built = (grades: JudgeGrades<number>) =>
    new RubricJudge({ template, grades });

  // Assert
  assert.throws(() => built([0, 1, 1]), {
    message: 'A RubricJudge is refused: its grade 1 is repeated',
  });
  assert.throws(() => built([-1, 0, 1]), {
    message:
      'A RubricJudge is refused: its grade -1 is not a whole number of 0 or more',
  });
  assert.throws(() => built([0, 0.5, 1]), {
    message:
      'A RubricJudge is refused: its grade 0.5 is not a whole number of 0 or more',
  });
  assert.throws(() => built([0, 2, 1]), {
    message:
      'A RubricJudge is refused: its grade 1 comes after 2: give the grades least first',
  });
});

test('a RubricJudge with no grades is refused when it is built, as an untyped declaration gives them', () => {
  // Act
  const built = () => {
    Reflect.construct(RubricJudge, [{ template, grades: [] }]);
  };

  // Assert
  assert.throws(built, {
    name: 'RangeError',
    message: 'A RubricJudge is refused: it has no grades',
  });
});

test('the type of a RubricJudge on 0 to 2 holds its grades, so a grade of 3 does not type-check, and an UmbrelaJudge gives 0 to 3', () => {
  // Arrange
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });
  const umbrela = new UmbrelaJudge();
  const request = `sha256:${'0'.repeat(64)}`;
  const rationale = 'a rationale';

  // Act
  const graded: Graded<(typeof judge.grades)[number]>[] = [
    { grade: 2, request, rationale },
    // @ts-expect-error a judge on 0 to 2 cannot give 3
    { grade: 3, request, rationale },
  ];
  const umbrelaGraded: Graded<(typeof umbrela.grades)[number]>[] = [
    { grade: 3, request, rationale },
    // @ts-expect-error UMBRELA grades 0 to 3
    { grade: 4, request, rationale },
  ];

  // Assert
  assert.deepEqual(
    [...graded, ...umbrelaGraded].map(({ grade }) => grade),
    [2, 3, 3, 4],
  );
});

test('a judgments file of a RubricJudge on 0 to 2 keeps its grades, and a graded collection takes them as given', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('rubric-judge-');
  const judge = new RubricJudge({ template, grades: [0, 1, 2] });
  const collection = qrelsCollection({ q1: { d1: 2 } });
  const file = new JudgmentsFile(join(folder.path, 'judgments.json'));
  await file.write(await q1Judgments(judge, collection, { d2: 0, d3: 2 }));

  // Act
  const read = await file.read();
  const filled = await new HoleFilling({
    prompt: judge,
    models: [judgeModel],
  }).fill({ collection, scale: { relevance: 'graded' } }, [read]);

  // Assert
  const grades = read.qrels.get('q1');
  if (grades === undefined) throw new Error('The file has no grades of q1');
  assert.deepEqual(
    [...grades].map(([document, { grade }]) => [document, grade]),
    [
      ['d2', 0],
      ['d3', 2],
    ],
  );
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 2, d2: 0, d3: 2 },
  });
});

test('a grade that the judge cannot give now is a hole again, though its request is the same', async () => {
  // Arrange
  const collection = qrelsCollection({ q1: { d1: 2 } });
  const judgments = await q1Judgments(
    new RubricJudge({ template, grades: [0, 1, 2, 3] }),
    collection,
    { d2: 3, d3: 1 },
  );

  // Act
  const filled = await new HoleFilling({
    prompt: new RubricJudge({ template, grades: [0, 1, 2] }),
    models: [judgeModel],
  }).fill({ collection, scale: { relevance: 'graded' } }, [judgments]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 2, d3: 1 },
  });
  assert.deepEqual(filled.changed, [
    { judgments: 'judgments-1', query: 'q1', document: 'd2' },
  ]);
});

test("a graded collection whose people gave a grade that its judge cannot give is refused, and the refusal names the pair and the judge's grades", async () => {
  // Arrange
  const collection = qrelsCollection({ q1: { d1: 3, d2: 1 } });

  // Act
  const fill = () =>
    new HoleFilling({
      prompt: new RubricJudge({ template, grades: [0, 1, 2] }),
      models: [judgeModel],
    }).fill({ collection, scale: { relevance: 'graded' } }, []);

  // Assert
  await assert.rejects(fill, {
    name: 'GradesOffJudgeError',
    message:
      'A graded collection\'s people grade on its judge\'s grades, 0, 1, 2: the grade of "d1" for query "q1" is 3',
  });
});

test("a binary collection's people grade 0 or 1 whatever the judge's grades", async () => {
  // Arrange
  const collection = qrelsCollection({ q1: { d1: 1, d2: 0 } });
  const judge = new RubricJudge({ template, grades: [2, 4, 6] });

  // Act
  const filled = await new HoleFilling({
    prompt: judge,
    models: [judgeModel],
  }).fill({ collection, scale: { relevance: 'binary', relevanceLevel: 4 } }, [
    await q1Judgments(judge, collection, { d3: 4 }),
  ]);

  // Assert
  assert.deepEqual(JSON.parse(new JsonQrels().stringify(filled.qrels)), {
    q1: { d1: 1, d2: 0, d3: 1 },
  });
});
