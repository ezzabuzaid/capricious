# A held-out set is the digests of its items, and two sets meet on one shared item

Status: Proposed 2026-12-19 (backlog #9422), for review; no code.

Decision-makers: Ezz, on identity by content (#9422, DECIDED 2026-12-19: "it identifies a set by content (a digest per item)"); the paper's session, on the digest's form (one length, the main session's review of 2026-12-19).

A name does not identify a held-out set: ladder calls its set `'test'`, and a renamed split, a split cut from a spent one, or a second root over the same data would each look new by name. capricious already knows a split by the digests of its queries (ADR 0007 point 6: the SHA-256 of the canonical JSON of `[id, query]`, cut to 16 hex digits) and refuses by query, not by split (ADR 0007, "Overlap is by query, not by split"). offers-evals knows its rows by the SHA-256 of each page (`spend-held-out.ts`, `metadata.sha256`).

## Decision

1. **`new HeldOutSet(items)` takes the items' digests, which the host computes.** The host knows what an item is (a query and its id, a page's text, a row); hashing it is the host's (#9422, out of scope). The package takes lowercase hex.
2. **An empty set cannot be built.** The constructor takes `readonly [string, ...string[]]`, so the compiler refuses an empty array, and a host with a plain array must take its first element out first. A set with no item could never meet another, so it would spend nothing and look as if it did.
3. **Each digest is a full SHA-256: 64 lowercase hex digits.** Duplicates fold: the set is a set. A bad digest throws `TypeError`, as a platform constructor does for a bad argument (`new URL`): it is a bug of the host, not a state a caller handles.
4. **Two sets meet when they share one digest or more.** One shared item is enough: its score was seen once, so any set that holds it is no longer held out for it. This is capricious's rule (ADR 0007 point 7).
5. **One length, no prefix match.** capricious keeps 16-digit query digests today (`heldQueries` in `packages/stages/src/held-queries.ts`), and digests of the ids alone beside them. A rule that compares digests on their common prefix would keep that quirk alive in the package for one host. Instead, when capricious moves onto the ledger, it migrates its committed decision records once into `.spent.json` records, recomputing each query's full digest from its collection (a one-time data migration, which the no-backward-compatibility rule allows). Considered and rejected: 16 to 64 digits compared on their common prefix (a copy's quirk kept as a rule).

## Considered Options

- **A set by name (`'test'`, `collection@split`).** A rename unspends it.
- **The package hashes the items itself.** It would need to know each host's canonical item form: capricious hashes `[id, query]` with lone surrogates made well-formed, offers-evals hashes page text. That is knowledge of each host.
- **Digests of 16 to 64 digits, compared on their common prefix.** It would let capricious's 16-digit records meet full digests with no migration, but it keeps one host's quirk alive as a rule of the package; the one-time migration of point 5 removes the need.
- **A `Set<string>` or a `string[]` as the type.** It can be empty and carries no check of the digest's form.

## Consequences

- A host must hash an item the same way each time; another canonical form is other items, and spends nothing that is spent.
- A deliberate copy with one byte changed per item has other digests (the same limit as capricious ADR 0007, "The guard covers the declarations and the ordinary flows").

## Confirmation

- A type test: `new HeldOutSet([])` is a compile error (`@ts-expect-error`).
- Tests through `spend`: a set that shares one item with a spent set is refused; a digest that is not 64 lowercase hex digits (upper case, 16 digits, 63 digits) throws `TypeError`.
