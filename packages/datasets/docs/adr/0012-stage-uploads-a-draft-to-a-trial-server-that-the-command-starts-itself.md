# stage uploads a draft to a trial server that the command starts itself

Amended on 2026-12-27 (#11454): `publish` is a third command, and it uploads to huggingface.co alone. A trial still goes through `stage` ([ADR 0013](./0013-publish-uploads-a-draft-with-hf-and-writes-its-record.md)).

Status: Accepted 2026-12-26 (backlog #11456). It supersedes in part ADR 0011: `build` is no longer the one verb.

Decision-makers: Ezz, 2026-12-26. He approved the command ("Build it"), and then decided that the server belongs to it: no project has a compose file for it.

A draft is tried before it is published: an evaluation reads it from a server that speaks the API of Hugging Face. Two projects, agent-backlog and semantic-layer, each did this by hand, with an `hf upload` line for each dataset and four variables of `hf`. agent-backlog also had a compose file for the server, and semantic-layer a check that the server runs. None of it says anything about a dataset.

## Decision

1. **`capricious-datasets stage [dataset...]` uploads `output/<dataset>` of each dataset, or of those that are named.** It loads the declarations as `build` does, for the name and the `repo` of each dataset. It refreshes nothing, builds nothing and writes nothing in `releases/`, so it freezes nothing.
2. **The command owns the trial server.** It starts one container through `@zukhruf/docker`: `capricious-dataset-hub`, from `ghcr.io/model-delivery/registry:0.9.0`, with its data in the volume `capricious-dataset-hub` and its port on 127.0.0.1:18182. The restart policy is `unless-stopped`, since an evaluation reads the server at any time, not only while `stage` runs.
3. **It uses `createOrGet`.** The container that has the name wins, so a second run finds the server of the first, and two runs at once share one. The package does not compare the configuration, so the command compares the image: a container of another image is replaced, and the volume stays. A missing image is pulled.
4. **The address and the token are constants, and no setting gives them.** The address that `hf` gets is the one that the engine reports for the port of the container. The token is no secret: the port is on loopback alone, and a read needs no token.
5. **`hf` gets its variables from the command, whatever the shell has**: `HF_ENDPOINT` and `HF_TOKEN` of the trial server, `HUGGINGFACE_CO_STAGING=0`, `HF_HUB_DISABLE_XET=1`, `HF_HUB_OFFLINE=0` and `HF_HUB_DISABLE_IMPLICIT_TOKEN=0`. `NO_PROXY` and `no_proxy` name the address of the server, since `hf` sends its requests to a proxy of the shell otherwise, also those for 127.0.0.1 (probed with hf 2.7.0). So a trial cannot go to Hugging Face, and a draft does not leave the machine.
6. **The upload has `--delete '*'`**, so the repo on the server holds the files of the draft and no others. The first upload of a repo goes without it, since `hf` refuses it for a repo with no commit (`Revision not found`); the command asks the server first.
7. **The server starts late.** The declarations are loaded, the names are checked and at least one dataset has a draft before the command connects to Docker.
8. **A dataset that is not built, or whose upload fails, does not stop the others.** The exit code is then 1. When the server does not start, or does not answer in 30 seconds, nothing is uploaded and the exit code is 1.
9. **An engine over `ssh://` is refused**, before a login. It publishes the port on another machine, so the address would name nothing here.

## Why `--delete '*'` is right here and wrong for a real repository

A trial server holds only what `stage` can upload again. Without the flag, a file that the draft lost, such as the split of a subset that is gone, stays on the server, and the evaluation reads it. A repository on Hugging Face can hold files of other people, and the flag would delete them (#8797).

## Evidence

Probed on 2026-12-26, on `ghcr.io/model-delivery/registry:0.9.0` with `hf` 2.7.0, in a container of its own:

- An upload prints the URL of the commit. An upload of an unchanged folder prints the head commit and exits 0.
- Without `--delete`, a file that the draft lost stays on the server. With `--delete '*'`, it goes.
- A file over 10 MiB needs `HF_HUB_DISABLE_XET=1`, as the server has no Xet.
- A server that is away and a wrong token each end `hf` with exit code 1 and a text.

Read in the source, not probed: `constants.py` of `huggingface_hub` replaces the address of `HF_ENDPOINT` by `https://hub-ci.huggingface.co` when `HUGGINGFACE_CO_STAGING` is true.

The command itself has run only against stand-ins of the engine, the server and `hf`, in its tests.

## Considered Options

- **A compose file in each project.** Each project would own the same image, port, volume and token, and a new version of the image would be a change in each. The command would also need the address from the project.
- **A compose file in this package.** It needs the Docker CLI on the PATH. `@zukhruf/docker` speaks to the engine itself, and gives each failure a class.
- **`HF_ENDPOINT` and `HF_TOKEN` from the shell**, with a refusal of huggingface.co. This was the first design. Each project would still set them, and one that is forgotten would be an error of each new user. With constants there is no wrong value.
- **A new container for each run.** An evaluation reads the server after the command ended.
- **An option of `build`, such as `build --stage`.** A draft is often built once and staged later, or built many times and never staged.

## Consequences

- `stage` needs a Docker engine on this machine, and `hf` on the PATH. `build` needs no engine.
- Two projects with different versions of this package can name different images of the server. Each `stage` then replaces the server of the other, also while the other uploads. The upload fails, and the next one works.
- All projects of a machine share one trial server. Two projects whose datasets have one `repo` replace each other's draft there.
- The host port is fixed, so an evaluation can name the address. When another program has the port, the command gives the message of the engine and uploads nothing.
- The command does not compare the port, the token or the volume of a container that it finds. After a change of one of them in this package, remove the container: `docker rm --force capricious-dataset-hub`. The volume stays.
- Nothing stops the server. `docker rm --force capricious-dataset-hub` does, and `docker volume rm capricious-dataset-hub` removes its data.
