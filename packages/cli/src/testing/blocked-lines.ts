// The reasons that block a confirm stage, each by the path that its line names
// from the repository's top.
export const blocksAsCut = (path: string) =>
  `${path}: does not read as a decision record, and no declared split has its key, so which queries it spent is unknown: restore the file from git or a backup; or declare the data that it confirmed again; or, when both are gone, accept the loss in the decision, confirm: { lost: ['0123456789abcdef'] }`;
export const hides = (state: string, way: string) => (path: string) =>
  `${path}: ${state} this folder, which can hold the record of a spent split: ${way}, or commit every record and confirm in a git worktree outside this folder`;
export const blocksAsUnreadable = hides(
  'you have no permission to read',
  'give yourself the permission',
);
export const blocksAsLoop = hides(
  'a link that leads to itself, or through too many links, is in place of',
  'correct the link',
);
export const blocksAsDeadLink = hides(
  'a link that leads to nothing is in place of',
  'bring back what the link leads to, or delete the link when no record was behind it',
);
export const blocksAsTooLong = hides(
  'a name or a path that is too long for the system leads to',
  'make it shorter',
);
export const blocksAsSilentDisk = hides(
  'the disk does not answer for',
  'connect or repair the disk',
);
export const blocksAsReplaced = hides(
  'during the read, something else took the place of',
  'run the command again',
);
export const blocksAsNoFolder = (path: string) =>
  `${path}: is no folder, so it can hold no record: move it away`;
export const ownKeyIsCut = (record: string) =>
  `${record}: does not read as a decision record, and its key is that of split 'test' of tiny, so the split is spent: restore the file from git or a backup, or add a new held-out split`;
