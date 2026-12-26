import { once } from 'node:events';
import { chmod, readFile } from 'node:fs/promises';
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from 'node:http';
import { delimiter, join } from 'node:path';
import { json } from 'node:stream/consumers';

import { isErrno } from '@zukhruf/fs';
import { Command, type Environment } from '@zukhruf/process';
import z from 'zod';

import { bin, datasetProject } from './dataset-project.ts';

export const hubImage = 'ghcr.io/model-delivery/registry:0.9.0';

type Container = {
  readonly id: string;
  readonly image: string;
  readonly running: boolean;
};

type EngineOptions = {
  /** The container that has the name of the trial server before the command runs. */
  readonly container?: Container;
  readonly images?: readonly string[];
  /** What the engine answers to each start. */
  readonly startError?: string;
  readonly publishes?: boolean;
  /** Another run removes the container after this one found it. */
  readonly removedByAnother?: boolean;
};

type TrialServerOptions = {
  /** The repos that an earlier stage uploaded to the trial server. */
  readonly staged?: readonly string[];
  readonly answers?: boolean;
};

export type EngineRequest = {
  readonly request: string;
  readonly body?: unknown;
};

const upload = z.object({
  pid: z.number(),
  args: z.array(z.string()),
  cwd: z.string(),
  files: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});

const createBody = z.looseObject({ Image: z.string() });

// It fails for the repo of HF_FAILS, and never ends for the repo of HF_HANGS.
// Like hf, it fails with --delete for a repo that has no commit.
const hf = `#!/usr/bin/env node
const { appendFileSync, readdirSync } = require('node:fs');

const args = process.argv.slice(2);
const [, repo, folder] = args;
const {
  HF_ENDPOINT, HF_TOKEN, HUGGINGFACE_CO_STAGING, HF_HUB_DISABLE_XET,
  HF_HUB_OFFLINE, HF_HUB_DISABLE_IMPLICIT_TOKEN, NO_PROXY, no_proxy,
} = process.env;
appendFileSync(process.env.HF_LOG, JSON.stringify({
  pid: process.pid,
  args,
  cwd: process.cwd(),
  files: readdirSync(folder).sort(),
  env: {
    HF_ENDPOINT, HF_TOKEN, HUGGINGFACE_CO_STAGING, HF_HUB_DISABLE_XET,
    HF_HUB_OFFLINE, HF_HUB_DISABLE_IMPLICIT_TOKEN, NO_PROXY, no_proxy,
  },
}) + '\\n');
if (repo === process.env.HF_FAILS) {
  console.error('the server refused ' + repo);
  process.exitCode = 1;
} else if (repo === process.env.HF_HANGS) setInterval(() => {}, 1000);
else fetch(HF_ENDPOINT + '/api/datasets/' + repo + '/revision/main').then(({ ok }) => {
  if (ok || !args.includes('--delete')) return console.log(HF_ENDPOINT + '/datasets/' + repo + '/commit/abc');
  console.error('Error: Revision not found in dataset ' + repo);
  process.exitCode = 1;
});
`;

function answer(response: ServerResponse, status: number, body?: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

/** The requests of the Engine API that the command sends, for one container. */
function engineServer(
  hubPort: number,
  requests: EngineRequest[],
  {
    container,
    images = [hubImage],
    startError,
    publishes = true,
    removedByAnother = false,
  }: EngineOptions,
): Server {
  const pulled = new Set(images);
  let current = container;
  let created = 0;

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '', 'http://engine');
    const path = url.pathname.replace(/^\/v[\d.]+/, '');
    const line = [request.method, `${path}${url.search}`].join(' ');
    if (path === '/_ping') {
      requests.push({ request: line });
      response.writeHead(200, { 'Api-Version': '1.51' }).end('OK');
    } else if (path === '/containers/create') {
      const body = createBody.parse(await json(request));
      requests.push({ request: line, body });
      if (!pulled.has(body.Image))
        answer(response, 404, { message: `No such image: ${body.Image}` });
      else if (current !== undefined)
        answer(response, 409, { message: 'the name is in use' });
      else {
        created += 1;
        current = { id: `new-${created}`, image: body.Image, running: false };
        answer(response, 201, { Id: current.id, Warnings: [] });
      }
    } else {
      requests.push({ request: decodeURIComponent(line) });
      if (path === '/images/create') {
        pulled.add(url.searchParams.get('fromImage') ?? '');
        answer(response, 200, { status: 'Download complete' });
      } else if (path.startsWith('/images/')) {
        const image = decodeURIComponent(path.split('/')[2] ?? '');
        if (pulled.has(image)) answer(response, 200, { Id: 'sha256:1' });
        else answer(response, 404, { message: `No such image: ${image}` });
      } else if (
        current === undefined ||
        (removedByAnother &&
          container !== undefined &&
          path === `/containers/${container.id}/json`)
      ) {
        current = undefined;
        answer(response, 404, { message: 'No such container' });
      } else if (request.method === 'DELETE') {
        current = undefined;
        answer(response, 204);
      } else if (path.endsWith('/start')) {
        if (startError !== undefined)
          answer(response, 500, { message: startError });
        else {
          const { running } = current;
          current = { ...current, running: true };
          answer(response, running ? 304 : 204);
        }
      } else
        answer(response, 200, {
          Id: current.id,
          State: { Status: current.running ? 'running' : 'created' },
          Config: { Image: current.image },
          NetworkSettings: {
            Ports:
              publishes && current.running
                ? {
                    '8080/tcp': [
                      { HostIp: '127.0.0.1', HostPort: String(hubPort) },
                    ],
                  }
                : {},
          },
        });
    }
  };
  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      response.destroy(Error.isError(error) ? error : undefined);
    });
  });
}

async function listening(server: Server, at: string | number) {
  if (typeof at === 'string') server.listen(at);
  else server.listen(at, '127.0.0.1');
  await once(server, 'listening');
  return {
    async [Symbol.asyncDispose]() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}

/**
 * A project with a stand-in for each thing that stage reaches: the Docker
 * engine, the trial server and hf. The trial server drops its first request,
 * as one that still starts does.
 */
export async function trialProject(
  files: Readonly<Record<string, string>>,
  {
    staged = [],
    answers = true,
    ...engine
  }: EngineOptions & TrialServerOptions = {},
) {
  await using resources = new AsyncDisposableStack();
  const { path } = resources.use(
    await datasetProject({ ...files, 'stand-in/hf': hf }),
  );
  await chmod(join(path, 'stand-in/hf'), 0o755);

  let asked = 0;
  const hub = createServer((request, response) => {
    asked += 1;
    if (asked === 1 || !answers) request.socket.destroy();
    else {
      const found = staged.some(
        (repo) => request.url === `/api/datasets/${repo}/revision/main`,
      );
      answer(response, found ? 200 : 404, {});
    }
  });
  resources.use(await listening(hub, 0));
  const address = hub.address();
  if (address === null || typeof address === 'string')
    throw new Error('the stand-in trial server has no port');

  const requests: EngineRequest[] = [];
  const socket = join(path, 'engine.sock');
  resources.use(
    await listening(engineServer(address.port, requests, engine), socket),
  );

  const log = join(path, 'uploads.jsonl');
  const held = resources.move();
  return {
    path,
    address: `http://127.0.0.1:${address.port}`,
    /** How often the trial server was asked. */
    asked: () => asked,
    /** What the engine was asked, in order. */
    requests,
    /** Each start of hf, in order. */
    async uploads() {
      try {
        return (await readFile(log, 'utf8'))
          .trimEnd()
          .split('\n')
          .map((line) => upload.parse(JSON.parse(line)));
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return [];
        throw error;
      }
    },
    command(args: readonly string[], env: Environment = {}): Command {
      return new Command(process.execPath, [bin, ...args], {
        cwd: path,
        env: {
          ...process.env,
          PATH: [join(path, 'stand-in'), process.env['PATH']].join(delimiter),
          HF_LOG: log,
          DOCKER_HOST: `unix://${socket}`,
          ...env,
        },
        clock: globalThis,
      });
    },
    async [Symbol.asyncDispose]() {
      await held.disposeAsync();
    },
  };
}
