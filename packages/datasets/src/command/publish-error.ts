import type { ExitError } from '@zukhruf/process';

import { errors } from '../error-scope.ts';
import { lockPath } from '../release/draft.ts';
import type { FileDifference } from '../release/published-copy.ts';

/** The draft is not published, or its record is not written. A family: only a leaf is thrown, and the leaf says the next step. */
export abstract class PublishError extends Error {
  abstract override readonly name:
    | 'OtherServerError'
    | 'StaleDraftError'
    | 'MissingRecordError'
    | 'OlderDataError'
    | 'RenamedRepositoryError'
    | 'RepositoryUnreadableError'
    | 'ReleaseNotAtHeadError'
    | 'RecordCommitError'
    | 'UploadNotRecordedError'
    | 'RecordExistsError';
  static {
    errors.brandFamily(this, 'PublishError');
  }
}

/** The shell names a server that is not huggingface.co: unset the variable. */
export class OtherServerError extends PublishError {
  override readonly name = 'OtherServerError';
  static {
    errors.brandOperational(this, 'OtherServerError');
  }

  constructor(
    variable: 'HF_ENDPOINT' | 'HUGGINGFACE_CO_STAGING',
    value: string,
  ) {
    super(
      `${variable} is ${JSON.stringify(value)}, and publish uploads to https://huggingface.co alone: unset it, or run capricious-datasets stage for a trial`,
    );
  }
}

export type StaleDraft =
  /** `reason` is what `readDraft` gives in place of a draft. */
  | { readonly kind: 'no draft'; readonly reason: string }
  | {
      readonly kind: 'changed files';
      readonly folder: string;
      readonly differences: readonly FileDifference[];
    }
  | {
      readonly kind: 'not after the newest';
      readonly newest: string;
      readonly releases: string;
    };

function describeDraft(draft: StaleDraft): string {
  switch (draft.kind) {
    case 'no draft':
      return draft.reason;
    case 'changed files': {
      const changes = draft.differences.map(({ path, found }) =>
        found === undefined ? `${path} is missing` : `${path} is changed`,
      );
      return `${draft.folder} is not as the build wrote it (${changes.join(', ')})`;
    }
    case 'not after the newest':
      return `the draft was built without ${draft.newest}, the newest release of ${draft.releases}`;
  }
}

/** The output folder holds no draft that can be uploaded: run build. */
export class StaleDraftError extends PublishError {
  override readonly name = 'StaleDraftError';
  static {
    errors.brandOperational(this, 'StaleDraftError');
  }

  constructor(draft: StaleDraft) {
    super(`${describeDraft(draft)}: run capricious-datasets build first`);
  }
}

export type UnrecordedRelease =
  | { readonly of: 'draft'; readonly releases: string }
  | {
      readonly of: 'head';
      readonly repo: string;
      readonly commit: string;
      readonly releases: string;
    };

function describeUnrecorded(release: UnrecordedRelease): string {
  switch (release.of) {
    case 'draft':
      return `the draft was built after a release that ${release.releases} does not have: take its record from git, or run capricious-datasets build first`;
    case 'head':
      return `${release.repo}@${release.commit} holds a release that ${release.releases} has no record of: take the record from git, and run capricious-datasets build again; when no machine has it, see 'A release that no record names' in the README of @capricious/datasets`;
  }
}

/** A release has no record in the `releases` folder: take the record from git. */
export class MissingRecordError extends PublishError {
  override readonly name = 'MissingRecordError';
  static {
    errors.brandOperational(this, 'MissingRecordError');
  }

  /** `release` is the one that the draft was built after, or the one at the head of the repository. */
  constructor(release: UnrecordedRelease) {
    super(describeUnrecorded(release));
  }
}

/** The draft is of older data than the newest release: build with a refresh. */
export class OlderDataError extends PublishError {
  override readonly name = 'OlderDataError';
  static {
    errors.brandOperational(this, 'OlderDataError');
  }

  constructor({
    draft,
    newest,
    releases,
  }: {
    readonly draft: string;
    readonly newest: string;
    readonly releases: string;
  }) {
    super(
      `the draft ${draft} is of older data than ${newest}, the newest release of ${releases}: run capricious-datasets build with a refresh first`,
    );
  }
}

/** The repository has another name now: write that one in the declaration. */
export class RenamedRepositoryError extends PublishError {
  override readonly name = 'RenamedRepositoryError';
  static {
    errors.brandOperational(this, 'RenamedRepositoryError');
  }

  constructor(declared: string, current: string) {
    super(
      `${declared} is ${current} on Hugging Face now: name that repo in the declaration`,
    );
  }
}

/** `hf` cannot read the repository: make it when it is not there. */
export class RepositoryUnreadableError extends PublishError {
  override readonly name = 'RepositoryUnreadableError';
  static {
    errors.brandOperational(this, 'RepositoryUnreadableError');
  }

  constructor(repo: string, refusal: ExitError) {
    super(
      `${refusal.message}\nif the repository is not there, make a private one first: hf repos create ${repo} --repo-type dataset --private`,
      { cause: refusal },
    );
  }
}

/** The head of the repository has no release, and the records have one: put its files back. */
export class ReleaseNotAtHeadError extends PublishError {
  override readonly name = 'ReleaseNotAtHeadError';
  static {
    errors.brandOperational(this, 'ReleaseNotAtHeadError');
  }

  constructor({
    repo,
    head,
    newest,
    releases,
  }: {
    readonly repo: string;
    readonly head: string;
    readonly newest: { readonly release: string; readonly commit: string };
    readonly releases: string;
  }) {
    super(
      `${repo}@${head} has no ${lockPath}, and ${releases} has the release ${newest.release}: put the files of ${repo}@${newest.commit} back first`,
    );
  }
}

/** A record names a commit that holds no release: correct the commit. */
export class RecordCommitError extends PublishError {
  override readonly name = 'RecordCommitError';
  static {
    errors.brandOperational(this, 'RecordCommitError');
  }

  constructor(repo: string, commit: string) {
    super(
      `${repo}@${commit} has no ${lockPath}, so it is no release: correct the commit of its record`,
    );
  }
}

/** `uploaded` is the repository at the commit of the upload, as `<repo>@<commit>`. */
export type UnrecordedUpload =
  | {
      readonly kind: 'other files';
      readonly uploaded: string;
      readonly paths: readonly string[];
    }
  | { readonly kind: 'not read back'; readonly cause: Error }
  | {
      readonly kind: 'not written';
      readonly uploaded: string;
      readonly cause: Error;
    };

function describeUpload(upload: UnrecordedUpload): string {
  switch (upload.kind) {
    case 'other files':
      return `${upload.uploaded} does not hold what was uploaded (${upload.paths.join(', ')}), so no record is written: run the same command again, before another build`;
    case 'not read back':
      return `the upload is done but cannot be read back, so no record is written: run the same command again, before another build: ${upload.cause.message}`;
    case 'not written':
      return `the upload is done at ${upload.uploaded}, but no record is written: run the same command again, before another build: ${upload.cause.message}`;
  }
}

/** The upload ended, and no record of it is written: run the same command again. */
export class UploadNotRecordedError extends PublishError {
  override readonly name = 'UploadNotRecordedError';
  static {
    errors.brandOperational(this, 'UploadNotRecordedError');
  }

  constructor(upload: UnrecordedUpload) {
    super(
      describeUpload(upload),
      'cause' in upload ? { cause: upload.cause } : {},
    );
  }
}

/** Another run wrote the record first: compare it with the upload. */
export class RecordExistsError extends PublishError {
  override readonly name = 'RecordExistsError';
  static {
    errors.brandOperational(this, 'RecordExistsError');
  }

  /** `uploaded` is the repository at the commit of the upload, as `<repo>@<commit>`. */
  constructor(record: string, uploaded: string) {
    super(
      `the upload is done, and another run wrote ${record} in the meantime, which stays: compare it with ${uploaded}`,
    );
  }
}
