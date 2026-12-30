/** A text as SQLite reads it in a query: a View takes no bound parameters. */
export function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}
