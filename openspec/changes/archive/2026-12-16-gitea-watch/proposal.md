# Proposal

## Why

Pi Pocket's built-in watch (Pi's `watch_pr` tool and `/watch`) watches pull requests on GitHub only, through the
`gh` command. The owner also works on pull requests in Gitea instances (the owner's own instance, and gitea.com-style
hosts). One drop-in extension gives the same "tell the session what needs doing until the PR is merged or closed"
loop for a Gitea instance, with no `gh` and no Pi Pocket change.

## What Changes

- Add the drop-in module `extensions/gitea-watch/gitea-watch.ts`: extension name `gitea-watch`, tool
  `gitea_watch_pr`, command `/gitea-watch`, and `pocketApi = 2` because the tool returns `output`.
- Add owner settings through `web.settings`: `gitea_url` (the instance base URL), `gitea_token` (a secret field),
  and `poll_minutes` (a number, default 5).
- The tool starts a watch on 1 pull request of the configured instance. It accepts a PR number (the session's own
  repository), `owner/repo#num`, or a full PR URL; a URL for another host than the configured instance is an error.
- Each watch polls the Gitea API v1 every `poll_minutes` with `host.fetchPublic`, and looks at once when it
  starts: the PR (state, merged), the head-commit statuses (CI), and the PR comments. Comments count only
  from the repository owner, its collaborators, and the account of the token.
- Findings go to the session through `host.inbox.deliver`, with `mode: "followUp"`, `via` "Gitea PR watch",
  a fenced payload, 1 durable key for each item (so a message goes once, also across restarts), and an hourly bucket
  limit.
- State lives in 1 `watches.json` file in `gitea-watch/` under `host.dataDir`: the watches, the comment and
  status ids already told, and the message count. On module load the module re-arms the timers from that file.
- The command `/gitea-watch` lists the watches and stops 1.
- The watch stops, with the reason reported, when the PR is merged or closed, after 10 messages, after two weeks
  with nothing new, or after repeated failed looks.

## Capabilities

### New Capabilities

- `gitea-watch`: watching 1 pull request on a Gitea instance and telling the session what needs doing.

### Modified Capabilities

(none)

## Impact

- New files: `extensions/gitea-watch/gitea-watch.ts`, and its copy in Pi Pocket's drop-in folder (not committed).
- New runtime file: `gitea-watch/watches.json` in Pi Pocket's data folder (`host.dataDir`).
- Uses the drop-in API: `web.settings`, `host.fetchPublic`, `host.inbox.deliver`, `host.dataDir`,
  `host.requesterOf`. Needs a Pi Pocket with `host.inbox` (0.29.0) and the extension API version 2 (0.18.0).
- No change to Pi Pocket itself, and no new dependency. `scripts/check.sh` must print exit code 0.
