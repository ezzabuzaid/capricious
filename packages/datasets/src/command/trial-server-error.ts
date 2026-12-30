import type { DockerError } from '@zukhruf/docker';

import { errors } from '../error-scope.ts';

/** The trial server cannot be used. A family: only a leaf is thrown, and the leaf says the next step. */
export abstract class TrialServerError extends Error {
  abstract override readonly name:
    | 'UnpublishedPortError'
    | 'TrialServerNotStartedError'
    | 'TrialServerAwayError'
    | 'RemoteEngineError';
  static {
    errors.brandFamily(this, 'TrialServerError');
  }
}

/** The container does not publish the port of the server: remove it. */
export class UnpublishedPortError extends TrialServerError {
  override readonly name = 'UnpublishedPortError';
  static {
    errors.brandOperational(this, 'UnpublishedPortError');
  }

  constructor(container: string, port: number) {
    super(
      `the container ${container} does not publish its port ${port}: remove it with docker rm --force ${container}, and run the command again`,
    );
  }
}

/** Docker refused a step of the start: fix what its message names. */
export class TrialServerNotStartedError extends TrialServerError {
  override readonly name = 'TrialServerNotStartedError';
  static {
    errors.brandOperational(this, 'TrialServerNotStartedError');
  }

  constructor(refusal: DockerError) {
    super(
      `the trial server did not start, so nothing is uploaded: ${refusal.message}`,
      { cause: refusal },
    );
  }
}

/** Where the server should answer, and the container that runs it. */
export type TrialServerPlace = {
  readonly endpoint: string;
  readonly container: string;
};

export type NoAnswer =
  | { readonly kind: 'no connection'; readonly cause: TypeError }
  | {
      readonly kind: 'no answer in time';
      readonly seconds: number;
      readonly cause: unknown;
    };

function describe(noAnswer: NoAnswer): string {
  switch (noAnswer.kind) {
    case 'no connection':
      return 'is away';
    case 'no answer in time':
      return `did not answer in ${noAnswer.seconds} s, so nothing is uploaded`;
  }
}

/** The container started, and its server gives no answer: read its log. */
export class TrialServerAwayError extends TrialServerError {
  override readonly name = 'TrialServerAwayError';
  static {
    errors.brandOperational(this, 'TrialServerAwayError');
  }

  constructor({ endpoint, container }: TrialServerPlace, noAnswer: NoAnswer) {
    super(
      `the trial server at ${endpoint} ${describe(noAnswer)}: docker logs ${container} shows why`,
      { cause: noAnswer.cause },
    );
  }
}

/** The Docker engine is on another machine: select a local one. */
export class RemoteEngineError extends TrialServerError {
  override readonly name = 'RemoteEngineError';
  static {
    errors.brandOperational(this, 'RemoteEngineError');
  }

  constructor(engine: string) {
    super(
      `the Docker engine is ${engine}, which publishes the port of the trial server on another machine: select a local engine with DOCKER_HOST or DOCKER_CONTEXT`,
    );
  }
}
