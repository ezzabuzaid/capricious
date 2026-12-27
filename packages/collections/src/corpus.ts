import { RefusedDataError } from '@zukhruf/evals/ranking';

import { emptyId } from './empty-id.ts';

/** A document of a corpus: its `title`, which a row may lack, and its `text`. */
export type Document = {
  readonly title: string | undefined;
  readonly text: string;
};

/**
 * The documents of a collection by their ids, as ir_datasets' `docs_store()`
 * and `docs_iter()` give them: `size` and `has` read an index in memory,
 * `get` reads one document, and `for await` gives each document in the order
 * of its file (ADR 0007). No id is the empty string, so `has('')` is false
 * (ranking ADR 0029 of @zukhruf/evals). A `D` is what the layout's document
 * format reads from a row, a `Document` or one with more fields (ADR 0011).
 */
export interface Corpus<D extends Document = Document> {
  /** The number of documents. */
  readonly size: number;
  has(id: string): boolean;
  /** The document of the id, or `undefined` for an id that the corpus does not hold, as `Map.get` gives it. */
  get(id: string): Promise<D | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<[id: string, document: D]>;
}

/**
 * The corpus of a `Map`, in the order of the map, for tests and for hosts that
 * build topics in code. It copies the map, so a later change to the host's map
 * does not change the corpus. An empty id is a `RefusedDataError`.
 */
export class MemoryCorpus<D extends Document = Document> implements Corpus<D> {
  readonly #documents: ReadonlyMap<string, D>;

  constructor(documents: ReadonlyMap<string, D>) {
    if (documents.has(''))
      throw new RefusedDataError(emptyId('a document id of the corpus'));
    this.#documents = new Map(documents);
  }

  get size(): number {
    return this.#documents.size;
  }

  has(id: string): boolean {
    return this.#documents.has(id);
  }

  get(id: string): Promise<D | undefined> {
    return Promise.resolve(this.#documents.get(id));
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<[id: string, document: D]> {
    yield* this.#documents;
  }
}
