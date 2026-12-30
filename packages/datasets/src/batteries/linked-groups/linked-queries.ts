function isSmaller(one: string, other: string): boolean {
  return one.length === other.length ? one < other : one.length < other.length;
}

/**
 * Sets of query ids, joined two at a time. The root of a set is its smallest
 * id: the shorter first, and then the first by code unit.
 */
export class LinkedQueries {
  readonly #parents = new Map<string, string>();

  /** An id that nothing joins is a set of its own. */
  add(id: string): void {
    this.#parents.getOrInsert(id, id);
  }

  #root(id: string): string {
    let at = id;
    for (;;) {
      const parent = this.#parents.getOrInsert(at, at);
      if (parent === at) return at;
      // Each step halves the way to the root, so a long chain stays fast.
      const next = this.#parents.getOrInsert(parent, parent);
      this.#parents.set(at, next);
      at = next;
    }
  }

  join(one: string, other: string): void {
    const a = this.#root(one);
    const b = this.#root(other);
    if (isSmaller(a, b)) this.#parents.set(b, a);
    else this.#parents.set(a, b);
  }

  /** Each id with the root of its set. */
  *roots(): Generator<readonly [id: string, root: string]> {
    for (const id of this.#parents.keys()) yield [id, this.#root(id)];
  }
}
