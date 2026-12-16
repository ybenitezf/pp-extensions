# gitea-watch

Watches one pull request on a Gitea instance and tells the session what needs doing on it. One module: one tool, one
command, and no browser part. It needs Pi Pocket 0.29.0 (for `host.inbox`); on an older server it installs nothing and
does nothing.

## The 3 settings (Menu → Extensions → Installed)

| Setting          | What it is                                                                       |
| ---------------- | -------------------------------------------------------------------------------- |
| `gitea_url`    | The base URL of the Gitea instance, for example `https://git.ai2iu.com`.          |
| `gitea_token`  | A Gitea API token, sent as the bearer token of each request. A secret setting.    |
| `poll_minutes` | The minutes between two looks. Default 5.                                          |

A setting name holds letters, digits, and `_`, so the names end in `_url`, `_token`, and `_minutes`. Until
`gitea_url` and `gitea_token` are both set, the module polls nothing and the tool says which settings are missing.

## The tool `gitea_watch_pr`

It starts a watch of one pull request and names it in 3 ways:

- a number, such as `12`: a pull request of the repository of the session, read from the Git remote of its folder;
- `owner/repo#12`;
- the URL of a pull request, such as `https://git.ai2iu.com/owner/repo/pulls/12`. A URL of another host is refused,
  and the error names the configured instance.

## The command `/gitea-watch`

Without an argument it lists the watches with their pull request, their state, and their message count. With
`owner/repo#12` it stops that watch.

## What a watch reads and sends

Every `poll_minutes` the module reads, with `host.fetchPublic` and the token as the bearer token:

- `/api/v1/repos/{owner}/{repo}/pulls/{index}`: the state of the pull request and whether it is merged;
- `/api/v1/repos/{owner}/{repo}/commits/{sha}/statuses`: the CI of its head commit;
- `/api/v1/repos/{owner}/{repo}/issues/{index}/comments`: its comments.

The newest record of each CI context is the state of that check. A comment counts when its author is the owner of the
repository, a collaborator of it, or the account of the token. Each finding goes to the session that started the watch
through `host.inbox.deliver`, once, with a key that keeps it from going twice, also after a restart.

A watch ends when the pull request is merged or closed, after 10 messages, after two weeks with nothing new, or after
5 looks that failed in a row. The session gets the reason.

## The known limits

- Nothing polls while the module is off or reloads. A finding that came then arrives at the first look after the module
  loads again.
- The instance must be publicly resolvable, because the module reads it with `host.fetchPublic`. An instance on a
  private address cannot be watched.
- The list of the collaborators of a repository does not hold the members of its teams, so a person with write rights
  through a team counts only when the API lists them. The account of the token always counts.
- The token never leaves the server: it is a secret setting, it goes only in the header of a request, and core hides it.

## The file of the watches

`gitea-watch/watches.json` in Pi Pocket's data folder holds the watches, the ids already told, and the message count
of each watch. It is written to a temporary file and renamed, so a crash never leaves half a file.
