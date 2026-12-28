import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { ReleaseLock } from './release-lock.ts';

const content = {
  release: '2026-12',
  previous: null,
  asOf: '2026-12-31T23:59:59.999Z',
  fingerprints: { gold_qrels: 'view-a', gold_queries: 'view-b' },
  roles: 'roles-a',
  card: 'cc',
  tables: {
    gold_qrels: { rows: 120, sha256: 'aa' },
    gold_queries: { rows: 40, sha256: 'bb' },
  },
  subsets: {
    search: {
      features: { project: 'string', automated: 'bool' },
      documentFeatures: { filed: 'string' },
      answers: false,
    },
    similar: { features: {}, documentFeatures: {}, answers: true },
  },
  splits: {
    search: { dev: 10, test: 30 },
    similar: { dev: 4, test: 8 },
  },
  funnel: { gold_queries: { duplicate: 3, empty: 1 } },
  checks: [
    { name: 'no-orphan-qrels', severity: 'error' as const, failing: 0 },
    { name: 'judged-share', severity: 'warn' as const, failing: 2 },
  ],
} as const;

test('the digest does not depend on the order of object keys', () => {
  const reordered = {
    checks: content.checks,
    funnel: { gold_queries: { empty: 1, duplicate: 3 } },
    splits: {
      similar: { test: 8, dev: 4 },
      search: { test: 30, dev: 10 },
    },
    tables: {
      gold_queries: { sha256: 'bb', rows: 40 },
      gold_qrels: { sha256: 'aa', rows: 120 },
    },
    subsets: {
      similar: { answers: true, documentFeatures: {}, features: {} },
      search: {
        answers: false,
        documentFeatures: { filed: 'string' },
        features: { automated: 'bool', project: 'string' },
      },
    },
    card: 'cc',
    roles: content.roles,
    fingerprints: { gold_queries: 'view-b', gold_qrels: 'view-a' },
    asOf: content.asOf,
    previous: content.previous,
    release: content.release,
  } as const;

  const lock = new ReleaseLock(content);
  const same = new ReleaseLock(reordered);

  assert.equal(same.digest, lock.digest);
});

test('the digest changes when release changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, release: '2027-01' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when previous changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, previous: 'ee' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when asOf changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    asOf: '2027-01-31T23:59:59.999Z',
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when fingerprints changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    fingerprints: { ...content.fingerprints, gold_qrels: 'view-c' },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when roles changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, roles: 'roles-b' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when card changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, card: 'dd' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when the type of a feature changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    subsets: {
      ...content.subsets,
      search: {
        ...content.subsets.search,
        features: { project: 'bool', automated: 'bool' },
      },
    },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when the type of a feature of the documents changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    subsets: {
      ...content.subsets,
      search: {
        ...content.subsets.search,
        documentFeatures: { filed: 'bool' },
      },
    },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when a subset has answers or not', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    subsets: {
      ...content.subsets,
      similar: { ...content.subsets.similar, answers: false },
    },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when tables changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    tables: { ...content.tables, gold_qrels: { rows: 121, sha256: 'aa' } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when the count of one split changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    splits: { ...content.splits, search: { dev: 11, test: 30 } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when funnel changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    funnel: { gold_queries: { duplicate: 4, empty: 1 } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when checks changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    checks: content.checks.toReversed(),
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the written file holds all the content and the digest', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  const lock = new ReleaseLock(content);

  await lock.write(path);

  const stored: unknown = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(stored, { ...content, digest: lock.digest });
});
