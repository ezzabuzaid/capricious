import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

// mteb/scifact at one commit, every file of it, in the cache of Python's
// huggingface_hub: hf download prints the folder of the commit there (fs ADR
// 0018 of @zukhruf/fs). The whole commit, so the folder and its snapshot are
// the same on every machine.
const { stdout } = await promisify(execFile)('hf', [
  'download',
  'mteb/scifact',
  '--repo-type',
  'dataset',
  '--revision',
  'd56462d0e63a25450459c4f213e49ffdb866f7f9',
  '--format',
  'quiet',
]);

// People graded only the pairs they found relevant, as 1. A judge's 2 or more
// counts as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export default new CollectionLoader(
  new DirFileSystem(stdout.trim()),
  (split) => new HfDatasetLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
