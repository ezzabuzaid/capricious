import { report } from '@zukhruf/errors';
import { FileNotFoundError, type FileSystem } from '@zukhruf/fs';

import type { JudgedQuery } from '@capricious/assessor';
import type { ColumnNames, ColumnsData, Layout } from '@capricious/collections';

import { TestCollectionError } from './errors.ts';
import {
  type CollectionGrades,
  type GradesName,
  type LoadedSplit,
  NoGrades,
  type SplitFiles,
} from './grades.ts';
import { type Splits, pickSplit } from './splits.ts';

// A DirFileSystem names its root, which an error names.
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
  // The same files under judgeLayout, which only a judge reads, as a TREC
  // topic holds a title that systems search and a narrative that assessors
  // read. They hold no grade, whatever the collection's part, so no grade of
  // people reaches a judge. Undefined when the judge reads what systems read.
  readonly judgeTexts: CollectionLoader<JudgedQuery, T, 'NoGrades'> | undefined;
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
      judgeLayout,
    }: {
      readonly ignoreIdenticalIds: boolean;
      readonly splits: T;
      readonly judgeLayout?: (split: T[number]) => Layout<JudgedQuery>;
    },
  ) {
    this.#fileSystem = fileSystem;
    this.#layout = { of: layout };
    this.grades = grades;
    this.splits = splits;
    this.ignoreIdenticalIds = ignoreIdenticalIds;
    this.judgeTexts =
      judgeLayout === undefined
        ? undefined
        : new CollectionLoader(fileSystem, judgeLayout, new NoGrades(), {
            ignoreIdenticalIds,
            splits,
          });
  }

  // A stage keys its result by the snapshot and by the toJSON() and the
  // columns() of its split's layout.
  layout(split: T[number]): Layout<Q> {
    return this.#layout.of(split);
  }

  // Undefined when the judge reads the layout that systems read. A stage that
  // renders the judge's prompts keys its result by its toJSON() and its
  // columns() too; a run does not, as no system reads it.
  judgeLayout(split: T[number]): Layout<JudgedQuery> | undefined {
    return this.judgeTexts?.layout(split);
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
    const [read, snapshot] = await Promise.all([
      this.grades.load(this.#files(split)),
      this.snapshot(),
    ]);
    return { snapshot, ...read };
  }

  // The named columns of the rows that load() reads, so of the layout that
  // systems read: the rows of judgeLayout can be of other files, and an
  // evaluation with no judge has none.
  async readColumns(
    split: T[number],
    names: ColumnNames,
  ): Promise<ColumnsData> {
    return this.#files(split).read((layout, files) =>
      layout.readColumns(files, names),
    );
  }

  #files(split: T[number]): SplitFiles<Q> {
    // A declaration that skips the types can name any split.
    const picked = pickSplit(this.splits, split);
    if (picked.kind === 'refused') throw picked.error;
    const layout = this.layout(split);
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
          const reported = report(error);
          if (reported.kind === 'unexpected') throw error;
          throw new TestCollectionError(root, [reported.message], {
            cause: error,
          });
        }
      },
      build(build, problems) {
        let built;
        try {
          built = build(ignoreIdenticalIds);
        } catch (error) {
          const reported = report(error);
          if (reported.kind === 'unexpected') throw error;
          throw new TestCollectionError(root, [reported.message, ...problems], {
            cause: error,
          });
        }
        if (problems.length > 0) throw new TestCollectionError(root, problems);
        return built;
      },
    };
  }
}
