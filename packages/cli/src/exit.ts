// The bin's exit codes, which the usage and the docs list. Ctrl-C has none:
// @zukhruf/shutdown ends the process by the signal (a shell shows 130),
// whatever code the bin set.
export const exit = { done: 0, failed: 1, usage: 2, no: 3 } as const;

// A command that did its work ends with one of these; the others come only
// from a thrown error, through failure in commands.ts.
export type Ended = typeof exit.done | typeof exit.no;
export type Refused = typeof exit.failed | typeof exit.usage;
