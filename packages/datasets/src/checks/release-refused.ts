type Failure = { readonly check: string; readonly rows: readonly string[] };

const rowsShown = 5;

function describe({ check, rows }: Failure): string {
  const lines = rows.slice(0, rowsShown).map((row) => `  - ${row}`);
  const hidden = rows.length - lines.length;
  return [
    `${check}: ${rows.length}`,
    ...lines,
    ...(hidden > 0 ? [`  and ${hidden} more`] : []),
  ].join('\n');
}

export class ReleaseRefused extends Error {
  override readonly name = 'ReleaseRefused';
  readonly failures: readonly Failure[];

  constructor(dataset: string, failures: readonly Failure[]) {
    super(
      [
        `Dataset ${dataset} is refused, and nothing is written.`,
        ...failures.map(describe),
      ].join('\n'),
    );
    this.failures = failures;
  }
}
