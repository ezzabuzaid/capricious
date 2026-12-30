import type { QueryType, Retriever } from '@zukhruf/retrieval';

// The compiler refuses a system with no list `unavailable` too, but a declared
// system runs with no typecheck. The runner reads the list when a query fails,
// so without this check the system's own error would give way to a TypeError
// about undefined (ADR 0008).
export async function buildSystem<Q extends QueryType>(
  build: () => Promise<Retriever<Q>>,
): Promise<Retriever<Q>> {
  const retriever = await build();
  const declared: unknown = retriever.unavailable;
  if (!Array.isArray(declared)) {
    throw new TypeError(
      'the system has no list `unavailable`: write `unavailable: []` beside its `retrieve`, or list there the classes of the errors that mean that its source did not answer, so a query that ends in one is asked again',
    );
  }
  return retriever;
}
