import { poll, timeout } from '@zukhruf/async';
import {
  type Container,
  Docker,
  DockerError,
  ImageNotFoundError,
} from '@zukhruf/docker';
import type { Environment } from '@zukhruf/process';

import { TrialServerError } from './trial-server-error.ts';

const name = 'capricious-dataset-hub';
const image = 'ghcr.io/model-delivery/registry:0.9.0';
const port = 8080;
// No secret: the port is published on loopback alone, and a read needs no token.
const token = 'dataset-hub-local';
const answerWithin = 30_000;

/** A server that speaks the API of Hugging Face, and is not Hugging Face. */
export type HfServer = {
  readonly endpoint: string;
  readonly token: string;
};

/** Starts the trial server, or finds the one that runs, and waits for its answer. */
export async function startTrialServer(signal: AbortSignal): Promise<HfServer> {
  try {
    await refuseRemoteEngine();
    await using docker = await Docker.connect({
      environment: process.env,
      clock: globalThis,
      signal,
    });
    const { container, created } = await serverContainer(docker, signal);
    await container.start({ signal });
    const published = await container.port(port, 'tcp', { signal });
    if (published === undefined)
      throw new TrialServerError(
        `the container ${name} does not publish its port ${port}: remove it with docker rm --force ${name}, and run the command again`,
      );
    const endpoint = `http://${published.host}:${published.port}`;
    await untilAnswer(endpoint, signal);
    if (created) console.log(`started the trial server at ${endpoint}`);
    return { endpoint, token };
  } catch (error) {
    if (error instanceof DockerError)
      throw new TrialServerError(
        `the trial server did not start, so nothing is uploaded: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
}

/** The environment in which hf reaches the server, whatever server or proxy the shell names. */
export function serverEnvironment({ endpoint, token }: HfServer): Environment {
  const { hostname } = new URL(endpoint);
  return {
    ...process.env,
    HF_ENDPOINT: endpoint,
    HF_TOKEN: token,
    // With 1, hf ignores HF_ENDPOINT.
    HUGGINGFACE_CO_STAGING: '0',
    // The server has no Xet, which hf takes for a file over 10 MiB.
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_OFFLINE: '0',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '0',
    // A proxy of the shell would get the files. hf reads both names.
    NO_PROXY: hostname,
    no_proxy: hostname,
  };
}

/** Whether the server holds a commit of the repo. */
export async function hasCommit(
  { endpoint }: HfServer,
  repo: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const main = await fetch(`${endpoint}/api/datasets/${repo}/revision/main`, {
      signal,
    });
    await main.body?.cancel();
    return main.status !== 404;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new TrialServerError(
      `the trial server at ${endpoint} is away: docker logs ${name} shows why`,
      { cause: error },
    );
  }
}

// Before the connection, which would log in over SSH only to be refused.
async function refuseRemoteEngine(): Promise<void> {
  const contexts = await Docker.contexts({ environment: process.env });
  const engine = contexts.find(({ current }) => current);
  if (engine?.host.startsWith('ssh://'))
    throw new TrialServerError(
      `the Docker engine is ${engine.host}, which publishes the port of the trial server on another machine: select a local engine with DOCKER_HOST or DOCKER_CONTEXT`,
    );
}

async function serverContainer(
  docker: Docker,
  signal: AbortSignal,
): Promise<{ container: Container; created: boolean }> {
  const found = await createOrGet(docker, signal);
  if (found.created) return found;
  // Another run can remove the container at any time.
  const info = await docker.containers.inspect(found.container.id, { signal });
  if (info?.Config?.Image === image) return found;
  await found.container.remove({ force: true, signal });
  return await createOrGet(docker, signal);
}

async function createOrGet(docker: Docker, signal: AbortSignal) {
  const get = () =>
    docker.containers.createOrGet(
      {
        Image: image,
        Env: [`REGISTRY_ADMIN_TOKEN=${token}`],
        ExposedPorts: { [`${port}/tcp`]: {} },
        HostConfig: {
          Mounts: [{ Type: 'volume', Source: name, Target: '/data' }],
          PortBindings: {
            [`${port}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: '18182' }],
          },
          // An evaluation reads the server at any time.
          RestartPolicy: { Name: 'unless-stopped' },
        },
      },
      { name, signal },
    );
  try {
    return await get();
  } catch (error) {
    if (!(error instanceof ImageNotFoundError)) throw error;
    console.log(`pulling ${image}`);
    await docker.images.pull(image, { signal });
    return await get();
  }
}

async function untilAnswer(
  endpoint: string,
  signal: AbortSignal,
): Promise<void> {
  using limit = timeout(answerWithin, { clock: globalThis, ref: true });
  const either = AbortSignal.any([signal, limit.signal]);
  try {
    await poll(() => answers(endpoint, either), {
      interval: 200,
      signal: either,
      clock: globalThis,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (!limit.signal.aborted) throw error;
    throw new TrialServerError(
      `the trial server at ${endpoint} did not answer in ${answerWithin / 1000} s, so nothing is uploaded: docker logs ${name} shows why`,
      { cause: error },
    );
  }
}

async function answers(
  endpoint: string,
  signal: AbortSignal,
): Promise<true | undefined> {
  try {
    const response = await fetch(endpoint, { redirect: 'manual', signal });
    await response.body?.cancel();
    return true;
  } catch (error) {
    // fetch gives a TypeError for a connection that is refused or reset.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}
