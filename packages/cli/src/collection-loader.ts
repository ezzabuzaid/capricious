import type { Layout } from '@zukhruf/evals/ranking';
import { FileNotFoundError, type FileSystem } from '@zukhruf/fs';

import { TestCollectionError } from './errors.ts';
import type {
  CollectionGrades,
  GradesName,
  LoadedSplit,
  SplitFiles,
} from './grades.ts';
import { type Splits, pickSplit } from './splits.ts';

// DirFileSystem and HfFileSystem name their root, which an error names.
export type RootedFileSystem = FileSystem & { readonly root: string };

// One collection of one or more splits, as MTEB's eval_splits. It composes
// three parts that vary apart: where the files are (the file system), how
// each split lays them out (its Layout), and what a split holds (its grades:
// HumanGrades or NoGrades). It owns once what none of them changes: the
// splits, the snapshot, and the errors of a read (ADR 0006, ADR 0012).
export class CollectionLoader<
  Q = string,
  const T extends Splits = Splits,
  G extends GradesName = GradesName,
> {
  // Each names its own stages and folders, which the evaluation's loader
  // checks. Their literal type lets a comparison's split type-check.
  readonly splits: T;
  readonly grades: CollectionGrades<G>;
  // The queries are documents of the corpus, so a ranked document whose id
  // is the query's id is not scored (BEIR's ignore_identical_ids).
  readonly ignoreIdenticalIds: boolean;
  readonly #fileSystem: RootedFileSystem;
  // A method's type, whose parameter is bivariant, so a loader of literal
  // splits is a CollectionLoader of any splits, as Evaluation declares it.
  readonly #layout: { of(split: T[number]): Layout<Q> };

  constructor(
    fileSystem: RootedFileSystem,
    layout: (split: T[number]) => Layout<Q>,
    grades: CollectionGrades<G>,
    {
      ignoreIdenticalIds,
      splits,
    }: { readonly ignoreIdenticalIds: boolean; readonly splits: T },
  ) {
    this.#fileSystem = fileSystem;
    this.#layout = { of: layout };
    this.grades = grades;
    this.splits = splits;
    this.ignoreIdenticalIds = ignoreIdenticalIds;
  }

  // A stage keys its result by the snapshot and the toJSON() of its split's
  // layout.
  layout(split: T[number]): Layout<Q> {
    return this.#layout.of(split);
  }

  // The identity of the collection's files, read with no parse: the commit of
  // a Hub repo, the hash of a folder. The load() of each split returns it.
  snapshot(): Promise<string> {
    return this.#fileSystem.snapshot();
  }

  // The collection, of the grades of people: none when no one graded it.
  // Its grades part answers for itself, so it gets the loader it is a part
  // of.
  peopleGraded(): readonly CollectionLoader<Q, T, 'HumanGrades'>[] {
    return this.grades.peopleGraded(this);
  }

  // A split that the collection does not declare is refused with an
  // UnknownSplitError.
  async load(split: T[number]): Promise<LoadedSplit<Q, G>> {
    // A declaration that skips the types can name any split.
    const picked = pickSplit(this.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const [read, snapshot] = await Promise.all([
      this.grades.load(this.#files(this.layout(split))),
      this.snapshot(),
    ]);
    return { snapshot, ...read };
  }

  #files(layout: Layout<Q>): SplitFiles<Q> {
    const fileSystem = this.#fileSystem;
    const { root } = fileSystem;
    const { ignoreIdenticalIds } = this;
    return {
      async read(read) {
        try {
          return await read(layout, fileSystem);
        } catch (error) {
          if (error instanceof FileNotFoundError)
            throw new TestCollectionError(root, [`${error.path} is missing`], {
              cause: error,
            });
          if (
            error instanceof RangeError ||
            error instanceof TypeError ||
            error instanceof SyntaxError
          )
            throw new TestCollectionError(root, [error.message], {
              cause: error,
            });
          throw error;
        }
      },
      build(build, problems) {
        let built;
        try {
          built = build(ignoreIdenticalIds);
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          throw new TestCollectionError(root, [error.message, ...problems], {
            cause: error,
          });
        }
        if (problems.length > 0) throw new TestCollectionError(root, problems);
        return built;
      },
    };
  }
}
