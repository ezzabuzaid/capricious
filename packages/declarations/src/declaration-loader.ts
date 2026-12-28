import { type LoadedCheck, checkKind } from './check.ts';
import { type LoadedComparison, comparisonKind } from './comparison.ts';
import { type LoadedDecision, decisionKind } from './decision.ts';
import { type DeclarationKind, folders } from './declaration-kinds.ts';
import {
  declaredFiles,
  importDeclared,
  nameProblems,
  schemaProblems,
} from './declared-files.ts';
import { DeclarationError, UnknownNameError } from './errors.ts';
import { type LoadedEvaluation, evaluationKind } from './evaluation.ts';
import type { Kind } from './kind.ts';

export type LoadedDeclarations = {
  readonly evaluation: LoadedEvaluation;
  readonly comparison: LoadedComparison;
  readonly decision: LoadedDecision;
  readonly check: LoadedCheck;
};

type Loads = {
  readonly [K in DeclarationKind]: (
    name: string,
  ) => Promise<LoadedDeclarations[K]>;
};

// Loads each declaration once in its life, so the evaluation of a comparison or
// a decision is the object that load('evaluation', name) gives. A failure and
// an unknown name are kept too, as Node evaluates a module once: a host that
// adds, moves or changes a file makes a new loader.
export class DeclarationLoader {
  readonly #srcDir: string;
  readonly #loads: Loads;

  constructor({ srcDir }: { readonly srcDir: string }) {
    this.#srcDir = srcDir;
    this.#loads = {
      evaluation: this.#once('evaluation', evaluationKind),
      comparison: this.#once('comparison', comparisonKind),
      decision: this.#once('decision', decisionKind),
      check: this.#once('check', checkKind),
    };
  }

  async list(kind: DeclarationKind): Promise<string[]> {
    return (await declaredFiles(this.#srcDir, folders[kind])).map(
      ({ name }) => name,
    );
  }

  load<K extends DeclarationKind>(
    kind: K,
    name: string,
  ): Promise<LoadedDeclarations[K]> {
    return this.#loads[kind](name);
  }

  #once<K extends DeclarationKind, Declared>(
    noun: K,
    kind: Kind<Declared, LoadedDeclarations[K]>,
  ): (name: string) => Promise<LoadedDeclarations[K]> {
    const loads = new Map<string, Promise<LoadedDeclarations[K]>>();
    return (name) =>
      loads.getOrInsertComputed(name, () => this.#load(noun, kind, name));
  }

  async #load<Declared, Loaded>(
    noun: DeclarationKind,
    kind: Kind<Declared, Loaded>,
    name: string,
  ): Promise<Loaded> {
    const srcDir = this.#srcDir;
    const imported = await importDeclared(srcDir, folders[noun], name);
    if (imported.kind === 'missing')
      throw new UnknownNameError(srcDir, [noun], name, imported.known);
    const { file, declared } = imported;
    const parsed = kind.schema.safeParse(declared);
    const problems = [
      ...schemaProblems(parsed.error?.issues ?? []),
      ...(await nameProblems(srcDir, noun, name)),
    ];
    const resolved = await kind.resolve(
      { srcDir, name, file, declared, parsed },
      this,
    );
    if (resolved.kind === 'refused')
      throw new DeclarationError(
        file,
        [...problems, ...resolved.problems],
        resolved.through,
      );
    if (problems.length > 0) throw new DeclarationError(file, problems);
    return resolved.loaded;
  }
}
