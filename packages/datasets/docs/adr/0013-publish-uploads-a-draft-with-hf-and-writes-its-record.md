# publish uploads a draft with hf and writes its record

Status: Accepted 2026-12-27 (backlog #11454). It amends [ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md) for who uploads and who writes the record, and [ADR 0012](./0012-stage-uploads-a-draft-to-a-trial-server-that-the-command-starts-itself.md) for the commands.

Decision-makers: Ezz, 2026-12-27. He saw the design with its output and chose `publish` over a command that writes only the record. It changes his ruling of 2026-12-18, "Publishing is not code": `hf` still does the upload, and a command of this package now runs around it.

After a build, a person started `hf upload`, copied the id of the commit and wrote `releases/<dataset>/<release>.json`. Three mistakes had no sign. A forgotten record: the next build reads only that folder, so it takes the published queries for new ones and can move them to the other side. A missing repository: `hf upload` makes it, and makes it public. A draft that was edited after its checks: nothing compared it with its lock.

## Decision

1. **`capricious-datasets publish <dataset>` shows what it would do, and `--yes` does it.** One dataset for each call. There is no question on the terminal, so a person, a script and an agent see the same.
2. **Each refusal comes before the upload**, since an upload cannot be taken back. It refuses a draft that differs from its lock, a draft that was built without the newest release or from older data than it, an address that is not huggingface.co, a repository that it cannot read or that has another name now, and a head that holds a release with no record here.
3. **It uploads a copy.** It copies the files that the lock names to a temporary folder, checks the copy, and gives the copy to `hf`. So the plan, the check and the upload are of the same bytes, although a build can replace the folder at any time, and a file that the lock does not name never leaves the machine.
4. **A lock names the release that it follows.** `previous` is the digest of the newest frozen release that the build read, or null for the first. A machine that builds before it takes the record of another machine gets a draft with the wrong `previous`, and nothing else shows it.
5. **The lock at the head is compared by its bytes with the one at the recorded commit, and is never parsed.** The format of a lock can change. A record in git can then be migrated, and a published file cannot, so a parsed comparison would refuse every later release.
6. **The commit comes from `hf datasets info` after the upload**, not from the URL that `hf upload` prints. The command then downloads that commit and compares each file, the lock too. Only then does it write the record, and never over a file that is there.
7. **It deletes only the files that the last release had and this one does not have**, each by its name. Files of others in the repository stay.
8. **A failure is repaired by the same command.** `hf` makes no commit when nothing changed, so a stop between the upload and the record ends with the right record.
9. **The record is a file in git, and a person commits it.** Hugging Face can rewrite the history of a repository and delete a tag.

## Evidence

Probed on 2026-12-27 with `hf` 2.7.0, on `ghcr.io/model-delivery/registry:0.9.0` in a container of its own:

- `hf datasets info` gives the head commit, whether the repository is private, and its files, in one read.
- `--delete a.txt` removed that file, and a file that was committed in between stayed.
- The same upload again printed the head commit and exited 0.
- `hf download` of a file that the commit does not have exits 0. So the command looks for the file, and not at the exit code.
- On huggingface.co, `hf datasets info squad` gives the `id` `rajpurkar/squad`. So a moved repository is seen before the upload. `hf upload` first asks to create the repository that it is given, so it could make one at the old name; that was not tried.

Read in ten tools on 2026-12-26: changesets and nx start `npm publish` and own the plan, the retry and the record; DVC writes its pointer file after the push, and a person commits it; cargo refuses a registry that the manifest does not list.

## Considered Options

- **`record <dataset> <commit>`, with the upload by hand.** It keeps the ruling of 2026-12-18 whole, and leaves the public repository, the wrong address and the edited draft to memory.
- **Read the releases from Hugging Face and keep no record.** The check "a published copy changed" would then compare Hugging Face with itself.
- **Another address in `HF_ENDPOINT` overridden, as `stage` does.** `stage` can upload again. Here a person who set another address means another server, and would get a real release.
- **`--delete "*"`, as `stage` does.** It removes files that others keep in the repository (#8797).

## Consequences

A draft of an earlier version has no `previous` and is built again. No project had a release, so no record changed.

The command does not look for secrets. Until the scan exists (#9395), a project whose data can hold one does not publish.

A stop between the upload and the record, followed by a new `build`, leaves a release that no record names. The published files are then the draft that was lost: the README says how to take them back and publish again (tried on 2026-12-27 on the server above; the record came out with the same bytes). A flag for it would serve a window of a few seconds.

Between the read of the head and the upload, another machine can upload too: `hf` 2.7.0 has no option that names the expected commit. The read-back finds this when a file differs, and git shows it when both push a record.
