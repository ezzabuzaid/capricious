import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { Command, ExitError } from '@zukhruf/process';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

// mteb/scifact at one commit, every file of it, in the cache of Python's
// huggingface_hub: hf download prints the folder of the commit there (fs ADR
// 0018 of @zukhruf/fs). The whole commit, so the folder and its snapshot are
// the same on every machine.
const download = await new Command(
  'hf',
  [
    'download',
    'mteb/scifact',
    '--repo-type',
    'dataset',
    '--revision',
    'd56462d0e63a25450459c4f213e49ffdb866f7f9',
    '--format',
    'quiet',
  ],
  { env: process.env, clock: globalThis },
).run();
if (download.exitCode !== 0) throw new ExitError('hf download', download);

// People graded only the pairs they found relevant, as 1. A judge's 2 or more
// counts as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export default new CollectionLoader(
  new DirFileSystem(download.stdout.trim()),
  (split) => new HfDatasetLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
