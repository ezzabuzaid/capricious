import { errors } from '../error-scope.ts';

export type FailedCheck = {
  readonly check: string;
  readonly rows: readonly string[];
};

const rowsShown = 5;

function describe({ check, rows }: FailedCheck): string {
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
  static {
    errors.brandOperational(this, 'ReleaseRefused');
  }
  readonly failures: readonly FailedCheck[];

  constructor(dataset: string, failures: readonly FailedCheck[]) {
    super(
      [
        `Dataset ${dataset} is refused, and nothing is written.`,
        ...failures.map(describe),
      ].join('\n'),
    );
    this.failures = failures;
  }
}
