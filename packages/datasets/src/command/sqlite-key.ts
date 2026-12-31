/** The same text for two names that SQLite takes for one: it folds only A-Z. */
export function sqliteKey(name: string): string {
  return name.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
}
