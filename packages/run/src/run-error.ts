import plur from 'plur';

// system → query → what went wrong
export class RunError extends Error {
  readonly failures: ReadonlyMap<string, ReadonlyMap<string, string>>;

  constructor(failures: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    super(
      [...failures]
        .map(
          ([system, queries]) =>
            `${system} failed on ${queries.size} ${plur('query', queries.size)}:\n${[...queries].map(([query, reason]) => `- ${query}: ${reason}`).join('\n')}`,
        )
        .join('\n'),
    );
    this.name = 'RunError';
    this.failures = failures;
  }
}
