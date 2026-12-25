import { readFile } from 'node:fs/promises';

import type { FakeBatchesOptions } from './fake-batches.ts';
import { temporaryRoot } from './temporary-root.ts';

// The source of a judge on a FakeBatches whose batches are in provider/ at the
// root.
export function fakeJudge(
  provider: Omit<FakeBatchesOptions, 'folder'>,
): string {
  return `import { fileURLToPath } from 'node:url';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';
import { FakeBatches } from '../../fake-batches.ts';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const api = new FakeBatches({
  folder: fileURLToPath(new URL('../../provider', import.meta.url)),
  ...${JSON.stringify(provider)},
});

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({ api, model: 'claude-haiku-5-5' })),
  sampling: { kind: 'fixed' },
};
`;
}

// A root of three documents and three queries that can declare a fakeJudge.
export async function judgedRoot(files: Readonly<Record<string, string>>) {
  return temporaryRoot({
    'package.json': '{"type":"module","private":true}\n',
    'fake-batches.ts': await readFile(
      new URL('./fake-batches.ts', import.meta.url),
      'utf8',
    ),
    'data/corpus.jsonl': [
      '{"_id":"d1","title":"","text":"apple pie"}',
      '{"_id":"d2","title":"","text":"banana bread"}',
      '{"_id":"d3","title":"","text":"cherry tart"}',
      '',
    ].join('\n'),
    'data/queries.jsonl': [
      '{"_id":"q1","text":"apple"}',
      '{"_id":"q2","text":"banana"}',
      '{"_id":"q3","text":"cherry"}',
      '',
    ].join('\n'),
    ...files,
  });
}
