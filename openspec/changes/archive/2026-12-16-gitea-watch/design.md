# Design

## Context

See proposal.md — Why. The built-in `watch_pr` works only on GitHub through `gh`. This module mirrors its behavior
for one Gitea instance with only what a drop-in has: `web.settings`, `host.fetchPublic`, `host.inbox.deliver`,
`host.dataDir`, `host.requesterOf`, and `web.command`. The module rules of AGENTS.md apply: 1 file,
`extensions/gitea-watch/gitea-watch.ts`, lowercase names with no `pocket-` prefix, `pocketApi = 2`, and
`scripts/check.sh` exit code 0.

## Goals / Non-Goals

**Goals:**
- Tell a session what needs doing on 1 Gitea pull request until it is merged or closed.
- Survive a module reload or a server restart: no lost watch, no duplicate message.
- Match the built-in watch's feel: the same message cap, the same end conditions, a fenced payload.

**Non-Goals:**
- No GitHub. No `gh`, no webhooks, no watch of a whole repository.
- No watch of more than 1 instance: the settings name 1 `gitea_url`.
- No pull request action (comment, merge, label). The module only reads.

## Decisions

**One file, one extension, 3 names.** Extension `gitea-watch`, tool `gitea_watch_pr`, command `gitea-watch`.
`pocketApi = 2` because the tool returns `output` (the tool result tells the session what was started or what
failed). A Pi Pocket before 0.18 does not load the module, and the module does nothing when `host.inbox?.deliver` is
not there.

**Settings by `web.settings`.** `gitea_url` (text, the base URL without a trailing slash), `gitea_token` (text,
`secret: true`), `poll_minutes` (number, default 5, min 1). The token is read on the server and goes only in the
`Authorization: Bearer` header; it is not in `watches.json`, in a message, or in an error. A settings change takes
effect at the next look; the intervals already running are not restarted.

**Pull request argument.** 3 forms, resolved to `{ host, owner, repo, index }`:
- a number `12`: the session's own repository, read from the git remote of `host.cwdOf(conversationId)`;
- `owner/repo#12`;
- a full URL `https://<host>/<owner>/<repo>/pulls/12`.
A URL's host must equal the host of `gitea_url`, else the tool errors with the configured host in the message. A
number in a session whose folder has no Gitea remote is an error too.

**Gitea API v1, read only.** For each look, 3 GET requests through `host.fetchPublic`:
- `/api/v1/repos/{owner}/{repo}/pulls/{index}` for `state` (`open`/`closed`) and `merged`;
- `/api/v1/repos/{owner}/{repo}/commits/{head.sha}/statuses` for the CI statuses of the head commit;
- `/api/v1/repos/{owner}/{repo}/issues/{index}/comments` for the comments (Gitea keeps pull request comments as
  issue comments).
The owner and collaborator set comes from `/api/v1/repos/{owner}/{repo}` (`owner`) and
`/api/v1/repos/{owner}/{repo}/collaborators`, kept for the watch for 10 minutes. The account of the token
(`/api/v1/user`) counts too: it is the person who set the watch up. A comment counts when its author's login is
the owner, in that set, or the account of the token. The set of the collaborators of a repository does not hold
the members of its teams, so the account of the token is what lets the owner see their own comments on a
repository of an organization.

**Delivery through `host.inbox.deliver`.** `by` is the person who started the watch (`host.requesterOf` at the
tool call, saved with the watch); `via: "Gitea PR watch"`; `mode: "followUp"`; `tag: "gitea-pr"`;
`limit: { bucket: "gitea-watch:<session>", perHour: 10 }`. The payload is the finding in plain lines: pull request
address, what changed (CI statuses, new comments with author and body), quoted as text. The key is durable and built
from the item: `gitea-watch-<owner>-<repo>-<index>-status-<status.id>` or `...-comment-<comment.id>`. Status 429
leaves the item untold for the next look; status 410, 409, and 503 also leave it untold, and the look retries with
the same key.

**State in `watches.json`.** One JSON file in `gitea-watch/` in `host.dataDir` with an array of watches:
`{ id, host, owner, repo, index, conversationId, by, startedAt, lastNewAt, messages, toldStatusIds, toldCommentIds,
failures, nextEndReason }`. Written on each change with a write to a temporary file and a rename, so a crash never
leaves half a file. On module load the module reads the file and arms 1 `setInterval` (or `setTimeout` chain) per
watch, and disposes each timer with `web.onDispose`. A watch that starts, and a watch that the module re-arms,
looks at once, so a finding that came while the module was off arrives without waiting for the first interval. Each look first reads the file's entry again, so a watch that
`/gitea-watch` stopped while a look was in flight does not write back.

**End conditions.** A watch ends with a line to the session when: the PR is `closed` (with `merged` or not),
`messages` reaches 10, `lastNewAt` is 14 days old, or 5 looks in a row fail. A look that fails does not count as
progress and gives the reason of the last error to the end message. The end message goes through `deliver` too.

**Command.** `/gitea-watch` with no argument lists the watches in a toast or a message: address, state, message
count. `/gitea-watch <owner>/<repo>#<index>` (or the URL) stops that watch, removes it from `watches.json`, and
clears its timer.

**Loop protection on own comments.** The module tells every accepted comment, including one the owner wrote. The
built-in watch skips the bot's own account for GitHub, since Pi posts there; this module posts nothing, so it has no
account to skip.

## Risks / Trade-offs

- **While the module is off or reloading, nothing polls.** A drop-in gets no durable-task API, so a look is a
  `setInterval` of the loaded module only. A finding that came while the module was off is seen at the first look
  after it loads again, because the told ids are on disk. → Accepted; the design records it as a known limit.
- **The instance must be publicly resolvable from the server.** `host.fetchPublic` refuses loopback, private,
  link-local, and local-interface addresses, and checks each DNS answer and each redirect. A Gitea instance on a
  private address cannot be watched; the look fails with `POCKET_NOT_PUBLIC`, and the watch ends after repeated
  failures with that reason. → Accepted; a public host (the owner's, or gitea.com) works the same way.
- **Coarser permission check.** Gitea's API does not tell whether an account can write to the repository, the way
  GitHub's does. The repository owner, its collaborators, and the account of the token count; a member with write
  rights through a team is counted only if the API lists them as a collaborator. → Accepted; the end of a message or
  the tool description says so.
- **Polling load.** Each look is 3 requests each `poll_minutes` for each watch, with at most 10 messages and 2 weeks
  of life for each watch. → Bounds the load; no back-off is needed below 5 watches.
- **Rate limit.** Gitea's API allows fewer requests with a token than without, but a burst of watches can still reach
  the limit; a 429 from Gitea is a failed look and counts toward the failure end.
- **Comment body size.** A comment can be long; the payload is cut to the inbox's 8,000 characters, and long bodies
  keep their first lines with a mark that it was cut.

## Migration Plan

A new module: add `extensions/gitea-watch/gitea-watch.ts`, run `scripts/check.sh`, copy the file into the drop-in
folder with the `extension-dropin` skill (Playbook 1), and turn it on in Menu → Extensions. The owner sets
`gitea_url`, `gitea_token`, and `poll_minutes`. Rollback: turn the module off and remove the copy from the
drop-in folder with the skill; `watches.json` in the data folder can stay or go.
