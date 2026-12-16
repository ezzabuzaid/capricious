import { getHFHubCachePath } from '@huggingface/hub';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';

import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

// People graded only the pairs they found relevant, as 1. A judge's 2 or more
// counts as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export default new CollectionLoader(
  new HfFileSystem({
    repo: { type: 'dataset', name: 'mteb/scifact' },
    revision: 'd56462d0e63a25450459c4f213e49ffdb866f7f9',
    cacheDir: getHFHubCachePath(),
  }),
  (split) => new HfDatasetLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
