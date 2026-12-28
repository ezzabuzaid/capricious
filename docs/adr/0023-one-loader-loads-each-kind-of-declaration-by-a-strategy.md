# One loader loads each kind of declaration by a strategy

Status: Accepted 2026-12-28 (backlog #10705).

Decision-makers: Ezz, on 2026-12-28, after he saw the caller's code before and after: "for loaders, use template or strategy pattern or whatever, but make sure to use standard design pattern". The coordinating session, on Strategy and not Template Method, and on what each role holds.

A root declares four kinds of files: evaluations, comparisons, decisions and checks. Each kind had a loader class of its own (`EvaluationLoader`, `ComparisonLoader`, `DecisionLoader`, `CheckLoader`), and each class repeated the same work: list the folder, import the file, parse it, check that no other declaration has its name, collect the problems and throw them in one error. Four classes for an unknown name repeated one shape too. A fifth kind would have been a fifth copy.

Of the six tools with kinds of declarations that were read, five use one loader and give it the kind as a value: Nx (a loop over plugin objects), Terraform (`parser_config.go`), Astro (`getEntry(collection, id)`), Docusaurus (one executor over plugin objects) and Kubernetes (one scheme of registered kinds). dbt has a class for each kind over an abstract base, and even those classes hold only what differs.

## Decision

`@capricious/declarations` has one `DeclarationLoader({ srcDir })`, with `list(kind)` and `load(kind, name)`, by the Strategy pattern (Gamma, Helm, Johnson and Vlissides, _Design Patterns_, 1994):

- **The context is `DeclarationLoader`** (`packages/declarations/src/declaration-loader.ts`). It holds what is the same for each kind, and throws the one `DeclarationError` or the one `UnknownNameError`.
- **The strategy is the interface `Kind`** (`kind.ts`): the schema, and `resolve`, which gives the loaded declaration or its own problems. The registry of the loader names each kind, and the compiler refuses a missing or a swapped strategy. There is one for each kind, in `evaluation.ts`, `comparison.ts`, `decision.ts` and `check.ts`.
- **The context gives itself to `resolve`.** So a comparison and a decision get their evaluation from the same loader, and no kind imports the module of another one.
- **The loader keeps each declaration that it loads, a failure too**, so the evaluation of two comparisons is one object, and a command imports each file once (#11033, #11034). A host that adds, moves or changes a file makes a new loader.

The loader checks the name of an evaluation too, which only the three other loaders did: a name that two declarations share is refused from each side.

## Considered Options

- **Template Method**: an abstract loader with a subclass for each kind. It removes the copies too, but the four public classes stay, and a comparison's loader still needs an evaluation's.
- **The four class names over a shared base**, as dbt has a parser class for each resource. No caller changes, and each new kind adds a public class.
- **An exported object for each kind**, `new DeclarationLoader({ srcDir, kind: evaluationKind })`. It makes the strategy type public, and no host needs it.

## Consequences

- A caller writes `new DeclarationLoader({ srcDir }).load('evaluation', name)`. The four classes and their four errors are gone, with no alias. None of the known hosts used one.
- A new kind of declaration is one strategy, one folder in `declaration-kinds.ts` and one entry in the loader; the compiler names what is missing.
- A comparison and a decision still each find their evaluation and wrap its problems, in two places (`packages/declarations/docs/copied-code.md`).
