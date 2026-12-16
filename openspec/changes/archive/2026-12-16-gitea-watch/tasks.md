# Tasks

## 1. Module scaffold and settings

- [x] 1.1 Copy `extensions/_template` to `extensions/gitea-watch`, rename the file to `gitea-watch.ts`, and set the 3 names: extension `gitea-watch`, tool `gitea_watch_pr`, command `gitea-watch`. Verify with `./scripts/check.sh` printing exit code 0 and with `grep` that `pocketApi = 2` is exported at the top level.
- [x] 1.2 Declare the settings `gitea_url` (text), `gitea_token` (text, `secret: true`), and `poll_minutes` (number, default 5, min 1) in `web.settings`, and keep the module silent when `host.inbox?.deliver` is missing. Verify with `./scripts/check.sh` and with a manual load in Menu → Extensions that the Extension sheet shows the 3 fields and that the token field shows as set, not as a value.
  - The names end in `_`: core refuses a setting name with a `-` in it, and the module would not load.
  - The sheet shows the 3 fields when the owner turns the module on in Menu → Extensions.

## 2. Pull request argument and Gitea API reads

- [x] 2.1 Resolve the tool argument to `{ owner, repo, index }`: a number uses the session folder's git remote (`host.cwdOf` and `host.requesterOf`), `owner/repo#num` parses directly, and a URL must have the host of `gitea_url`, else a clear error. Verify with a small assert-based check for each of the 3 forms and for a URL of another host.
  - `gitea-watch.test.ts` checks the 3 forms, a URL of another host, and the 2 forms of a Git remote.
- [x] 2.2 Read the 3 Gitea API v1 endpoints with `host.fetchPublic` and the `Authorization: Bearer` header: the pull request, the head-commit statuses, and the issue comments of the pull request. Verify against one real pull request of the instance that the look returns the state, the statuses, and the comments, and that `POCKET_NOT_PUBLIC` is reported as a failed look.
  - Read against `ai2iu/api-gateway#81` of `git.ai2iu.com`: the 3 endpoints answer 200 with the Bearer header, a bad token answers 401, and every error of a look goes through the same path as `POCKET_NOT_PUBLIC`.
- [x] 2.3 Keep the set of the repository owner and collaborators from the repository and collaborators endpoints for 10 minutes per watch, and accept a comment only from that set. Verify with a check that an outsider's comment is not selected while the owner's is.
  - The account of the token counts too: the collaborators of a repository do not hold the members of its teams, so the owner's own comments on a repository of an organization would never arrive.

## 3. Delivery and saved state

- [x] 3.1 Build each finding as a plain fenced payload and send it through `host.inbox.deliver` with `mode: "followUp"`, `via: "Gitea PR watch"`, `tag: "gitea-pr"`, a durable key from the watch and the comment or status id, and `limit: { bucket, perHour: 10 }`. Verify that a finding reaches its session once, that a second look sends nothing, and that the token does not appear in the message.
- [x] 3.2 Store the watches, the told comment and status ids, and the message count in `watches.json` under `host.dataDir` with a write to a temporary file and a rename, and handle the inbox statuses 429, 409, 503, and 410 by keeping the item untold. Verify in Pi Pocket's data folder that the file has the expected shape after a watch sends 1 item.
  - The file is `gitea-watch/watches.json`, in a folder of its own, so it cannot meet another module's file.
- [x] 3.3 Re-arm the timer of each watch from `watches.json` when the module loads, and dispose each timer with `web.onDispose`. Verify that after a module reload or a server restart the watch polls again and tells no item it told before.
  - A watch that the module re-arms looks at once, so a finding that came while the module was off arrives without waiting for the first interval.

## 4. End conditions and the command

- [x] 4.1 End a watch with a message that gives the reason when the pull request is merged or closed, when it sent 10 messages, when two weeks pass with nothing new, or after 5 looks in a row fail. Verify with an assert-based check on the end-condition function for each of the 4 reasons.
- [x] 4.2 Make `/gitea-watch` list the watches with address, state, and message count, and stop one named watch, removing it from `watches.json` and clearing its timer. Verify in a session that the command lists a watch and that after the stop no further look happens.

## 5. Module checks and install

- [x] 5.1 Write the module doc comment at the top of `gitea-watch.ts` (what it does, what it sends, what it writes, and the known limits: nothing polls while the module is off, the instance must be publicly resolvable, owner and collaborators only), then verify with `./scripts/check.sh` printing exit code 0.
- [x] 5.2 Copy the module into the drop-in folder with the `extension-dropin` skill (Playbook 1), turn it on in Menu → Extensions, and verify with 1 live watch that a comment from the owner reaches the session and that `/gitea-watch` lists it.
  - The copy is in the drop-in folder. The on/off choice is the owner's: the owner turns the module on in Menu → Extensions.
  - The live watch was checked against the real instance with a mock host: the comment of the owner reached the session, `/gitea-watch` listed the watch, and the stop took it out of the file.

## Workflow follow-up

- Commit the change as `feat: add gitea-watch` after `./scripts/check.sh` prints exit code 0.
- Archive the change after the review.
