/**
 * Watches one pull request on a Gitea instance and tells the session what needs doing on it.
 *
 * What it does: the tool `gitea_watch_pr` starts a watch of one pull request of the Gitea instance that the owner
 * configured (`gitea_url`). Every `poll_minutes` the module reads the pull request, the CI statuses of its head
 * commit, and its comments, and sends what changed to the session that started the watch. The command `/gitea-watch`
 * lists the watches and stops one.
 *
 * What it sends: one message per new CI status and per new comment, with the address of the pull request, the
 * author, and the text. Only the owner of the repository, its collaborators, and the account of the token count.
 *
 * What it writes: `gitea-watch/watches.json` in Pi Pocket's data folder: the watches, the ids already told, and
 * the message count of each watch. The token is a secret setting and never leaves the server.
 *
 * Known limits: nothing polls while the module is off or reloads, so a finding that came then arrives at the first
 * look after it loads again. The instance must be publicly resolvable, because the module reads it with
 * `host.fetchPublic`. A person with write rights through a team counts only when the API lists them as a
 * collaborator.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { obj, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Host, Web } from "./_pocket.d.ts";

// The tool returns `output`, so the module needs version 2 of the extension API. A Pi Pocket before 0.18 does not load it.
export const pocketApi = 2;

// ─── The names of this module ─────────────────────────────────────────────────────────────────────────────────

const extensionName = "gitea-watch";
const toolName = "gitea_watch_pr";
const commandName = "gitea-watch";

// ─── The limits of a watch ───────────────────────────────────────────────────────────────────────────────────

/** The messages one watch sends before it ends. */
const MAX_MESSAGES = 10;
/** The looks that fail in a row before a watch ends. */
const MAX_FAILURES = 5;
/** The time without a new finding after which a watch ends: two weeks. */
const IDLE_MS = 14 * 24 * 60 * 60 * 1000;
/** The time the set of the owner and the collaborators is kept: ten minutes. */
const ALLOWED_MS = 10 * 60 * 1000;
/** The messages one session gets from its watches in an hour. */
const PER_HOUR = 10;
/** The characters of a comment body that go into a message. */
const BODY_MAX = 2000;
/** The time one request to the instance may take. */
const REQUEST_MS = 15_000;

// ─── The state of a watch ───────────────────────────────────────────────────────────────────────────────────

/** One watch, as it lies in `watches.json`. */
export type Watch = {
    /** The id of the watch: unique, and part of the key of its end message. */
    id: string;
    /** The host of the instance: the host of `gitea_url` when the watch started. */
    host: string;
    owner: string;
    repo: string;
    index: number;
    /** The session that gets the messages. */
    conversationId: number;
    /** The person of this app that Pi works for in that session. */
    by: string;
    /** What the last look found: "open", "closed", or "merged". */
    state: string;
    startedAt: number;
    /** The time of the last message the watch sent. */
    lastNewAt: number;
    /** The messages the watch sent. */
    messages: number;
    /** The ids of the CI statuses the session already got. */
    toldStatusIds: number[];
    /** The ids of the comments the session already got, or that did not count. */
    toldCommentIds: number[];
    /** The looks that failed in a row. */
    failures: number;
    /** The reason of the last error, for the message that ends the watch. */
    nextEndReason: string;
};

/** What one look found: a CI status or a comment. */
export type Finding =
    | { kind: "status"; id: number; context: string; status: string; description: string }
    | { kind: "comment"; id: number; author: string; body: string };

type PullRequest = {
    state?: string;
    merged?: boolean;
    head?: { sha?: string };
};

type CommitStatus = {
    id: number;
    status?: string;
    context?: string;
    description?: string;
};

type IssueComment = {
    id: number;
    body?: string;
    user?: { login?: string };
};

type RepoInfo = { owner?: { login?: string } };
type Collaborator = { login?: string };
type Account = { login?: string };

// ─── The settings ────────────────────────────────────────────────────────────────────────────────────────────

type Settings = {
    /** The base URL of the instance, without a trailing slash. */
    url: string;
    /** The token, sent as the bearer token of each request. */
    token: string;
    /** The host of the instance: the host of a URL must be this one. */
    host: string;
    /** The minutes between two looks. */
    pollMinutes: number;
};

const currentHost: { host: Host | undefined } = { host: undefined };
const currentWeb: { web: Web | undefined } = { web: undefined };

/**
 * The 3 settings, with their defaults. Without `gitea_url` or `gitea_token` the module polls nothing, and the
 * names of the missing settings are what it reports.
 */
function readSettings(): { ok: true; settings: Settings } | { ok: false; missing: string[] } {
    const web = currentWeb.web;
    if (web === undefined || typeof web.setting !== "function") {
        return { ok: false, missing: ["gitea_url", "gitea_token"] };
    }
    let url: unknown;
    let token: unknown;
    let minutes: unknown;
    try {
        url = web.setting("gitea_url");
        token = web.setting("gitea_token");
        minutes = web.setting("poll_minutes");
    } catch {
        return { ok: false, missing: ["gitea_url", "gitea_token"] };
    }
    const missing: string[] = [];
    if (typeof url !== "string" || url.trim() === "") {
        missing.push("gitea_url");
    }
    if (typeof token !== "string" || token.trim() === "") {
        missing.push("gitea_token");
    }
    if (missing.length > 0) {
        return { ok: false, missing };
    }
    const clean = (url as string).trim().replace(/\/+$/, "");
    let host: string;
    try {
        host = new URL(clean).hostname;
    } catch {
        return { ok: false, missing: ["gitea_url"] };
    }
    return {
        ok: true,
        settings: {
            url: clean,
            token: token as string,
            host,
            pollMinutes: typeof minutes === "number" && minutes >= 1 ? minutes : 5,
        },
    };
}

// ─── The pull request of a tool call ─────────────────────────────────────────────────────────────────────────

/** A pull request, as the 3 forms of the tool name it. */
export type PullRef = { owner: string; repo: string; index: number };

/**
 * The pull request of an argument: `owner/repo#number` or the URL of a pull request. A number alone does not name
 * one, and the URL of a pull request of another instance carries its host.
 */
export function parsePullRef(arg: string): { ok: true; ref: PullRef; host: string | undefined } | { ok: false; error: string } {
    const text = arg.trim();
    if (text === "") {
        return { ok: false, error: "give owner/repo#number or the URL of a pull request" };
    }
    if (/^\d+$/.test(text)) {
        return { ok: false, error: "give owner/repo#number or the URL of a pull request" };
    }
    const address = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(text);
    if (address !== null) {
        return { ok: true, ref: { owner: address[1], repo: address[2], index: Number(address[3]) }, host: undefined };
    }
    if (/^https?:\/\//i.test(text)) {
        let url: URL;
        try {
            url = new URL(text);
        } catch {
            return { ok: false, error: "that is not the URL of a pull request" };
        }
        const parts = url.pathname.split("/").filter((part) => part !== "");
        if (parts.length < 4 || parts[2] !== "pulls" || !/^\d+$/.test(parts[3])) {
            return { ok: false, error: "that URL is not the address of a pull request" };
        }
        return { ok: true, ref: { owner: parts[0], repo: parts[1], index: Number(parts[3]) }, host: url.hostname };
    }
    return { ok: false, error: "give owner/repo#number or the URL of a pull request" };
}

/**
 * The pull request of a tool call, with the 3 forms: a number is a pull request of the repository of the session,
 * `owner/repo#number` names one, and a URL must be of the configured instance.
 */
export function resolvePullRef(
    arg: string,
    instanceHost: string,
    own: { owner: string; repo: string } | undefined,
): { ok: true; ref: PullRef } | { ok: false; error: string } {
    const text = arg.trim();
    if (/^\d+$/.test(text)) {
        if (own === undefined) {
            return {
                ok: false,
                error: "this session's folder has no Git remote on the configured instance; give owner/repo#number",
            };
        }
        return { ok: true, ref: { owner: own.owner, repo: own.repo, index: Number(text) } };
    }
    const parsed = parsePullRef(text);
    if (!parsed.ok) {
        return parsed;
    }
    if (parsed.host !== undefined && parsed.host !== instanceHost) {
        return { ok: false, error: `that pull request is on ${parsed.host}, and the configured instance is ${instanceHost}` };
    }
    return { ok: true, ref: parsed.ref };
}

/** The host, the owner, and the repository of a Git remote: `git@host:owner/repo.git` and `https://host/owner/repo`. */
export function parseRemote(url: string): { host: string; owner: string; repo: string } | undefined {
    const match = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url.trim());
    if (match === null) {
        return undefined;
    }
    const [, host, owner, repo] = match;
    if (host === undefined || owner === undefined || repo === undefined || host === "" || owner === "" || repo === "") {
        return undefined;
    }
    return { host, owner, repo };
}

const run = promisify(execFile);

/** The repository of the session, from the Git remote of its folder: only a remote of the instance counts. */
async function ownRepository(cwd: string, instanceHost: string): Promise<{ owner: string; repo: string } | undefined> {
    let remotes: string;
    try {
        remotes = String((await run("git", ["-C", cwd, "remote", "-v"], { timeout: 5000 })).stdout);
    } catch {
        return undefined;
    }
    for (const line of remotes.split("\n")) {
        const url = line.trim().split(/\s+/)[1];
        if (url === undefined) {
            continue;
        }
        const parsed = parseRemote(url);
        if (parsed !== undefined && parsed.host === instanceHost) {
            return { owner: parsed.owner, repo: parsed.repo };
        }
    }
    return undefined;
}

// ─── The findings of one look ───────────────────────────────────────────────────────────────────────────────

/**
 * What one look finds: the newest record of each CI context that the session did not get, and the comments of the
 * people who count that the session did not get. The comments of the others are ignored, and their ids go into
 * `ignored`, so they never come again.
 */
export function findingsOf(
    statuses: readonly CommitStatus[],
    comments: readonly IssueComment[],
    toldStatusIds: readonly number[],
    toldCommentIds: readonly number[],
    allowed: ReadonlySet<string>,
): { findings: Finding[]; ignored: number[] } {
    const told = new Set(toldStatusIds);
    const toldComments = new Set(toldCommentIds);
    const findings: Finding[] = [];
    const ignored: number[] = [];

    // The newest record of a context is the state of that check; the older ones are history.
    const newest = new Map<string, CommitStatus>();
    for (const status of statuses) {
        const context = status.context ?? "";
        const current = newest.get(context);
        if (current === undefined || status.id > current.id) {
            newest.set(context, status);
        }
    }
    for (const status of [...newest.values()].sort((a, b) => a.id - b.id)) {
        if (told.has(status.id)) {
            continue;
        }
        findings.push({
            kind: "status",
            id: status.id,
            context: status.context ?? "",
            status: status.status ?? "",
            description: status.description ?? "",
        });
    }

    for (const comment of [...comments].sort((a, b) => a.id - b.id)) {
        if (toldComments.has(comment.id)) {
            continue;
        }
        const author = comment.user?.login ?? "";
        if (!allowed.has(author)) {
            ignored.push(comment.id);
            continue;
        }
        findings.push({ kind: "comment", id: comment.id, author, body: comment.body ?? "" });
    }
    return { findings, ignored };
}

/**
 * The reason a watch ends, or `undefined` while it goes on: the pull request was merged or closed, the watch sent
 * its 10 messages, nothing was new for two weeks, or the looks failed again and again.
 */
export function endReason(watch: Watch, now: number): string | undefined {
    if (watch.state === "merged") {
        return "the pull request was merged";
    }
    if (watch.state === "closed") {
        return "the pull request was closed";
    }
    if (watch.messages >= MAX_MESSAGES) {
        return `the watch sent its ${MAX_MESSAGES} messages`;
    }
    if (now - watch.lastNewAt >= IDLE_MS) {
        return "nothing was new for two weeks";
    }
    if (watch.failures >= MAX_FAILURES) {
        return `${MAX_FAILURES} looks in a row failed: ${watch.nextEndReason}`;
    }
    return undefined;
}

// ─── The file of the watches ────────────────────────────────────────────────────────────────────────────────

function statePath(): string {
    const host = currentHost.host;
    return join(host?.dataDir ?? ".", "gitea-watch", "watches.json");
}

/** The watches of the file. A file that is not there holds no watch. */
async function readState(): Promise<Watch[]> {
    try {
        const parsed = JSON.parse(await readFile(statePath(), "utf8")) as { watches?: unknown };
        return Array.isArray(parsed.watches) ? (parsed.watches as Watch[]) : [];
    } catch {
        return [];
    }
}

/** The watches of the file, written to a temporary file and renamed, so a crash never leaves half a file. */
async function writeState(watches: Watch[]): Promise<void> {
    const path = statePath();
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, watches }, null, 2)}\n`, "utf8");
    await rename(temporary, path);
}

/** The writes of the file go one after the other, so two of them never lose each other's watch. */
let chain: Promise<unknown> = Promise.resolve();

function locked<T>(work: () => Promise<T>): Promise<T> {
    const run = chain.then(() => work());
    chain = run.then(
        () => undefined,
        () => undefined,
    );
    return run;
}

/** A watch that is added to the file. */
async function addWatch(watch: Watch): Promise<void> {
    await locked(async () => {
        const watches = await readState();
        watches.push(watch);
        await writeState(watches);
    });
}

/** A watch that is written back. A watch that was stopped while the look ran is not written back. */
async function saveWatch(watch: Watch): Promise<void> {
    await locked(async () => {
        const watches = await readState();
        const index = watches.findIndex((each) => each.id === watch.id);
        if (index < 0) {
            return;
        }
        watches[index] = watch;
        await writeState(watches);
    });
}

/** A watch that is taken out of the file. It says whether it was there. */
async function removeWatch(id: string): Promise<boolean> {
    return locked(async () => {
        const watches = await readState();
        const index = watches.findIndex((each) => each.id === id);
        if (index < 0) {
            return false;
        }
        watches.splice(index, 1);
        await writeState(watches);
        return true;
    });
}

// ─── The timers of the watches ──────────────────────────────────────────────────────────────────────────────

const timers = new Map<string, ReturnType<typeof setInterval>>();

function disarm(id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) {
        clearInterval(timer);
        timers.delete(id);
    }
}

function arm(watch: Watch, minutes: number): void {
    disarm(watch.id);
    const timer = setInterval(() => {
        void look(watch.id);
    }, Math.max(1, minutes) * 60_000);
    // The timer must not keep the server alive on its own.
    timer.unref();
    timers.set(watch.id, timer);
}

// ─── The reads of the instance ───────────────────────────────────────────────────────────────────────────────

/** One GET request to the instance. The token goes in the header and in nothing else. */
async function gitea<T>(settings: Settings, path: string): Promise<T> {
    const host = currentHost.host;
    if (host === undefined || typeof host.fetchPublic !== "function") {
        throw new Error("this Pi Pocket cannot read a public address");
    }
    const response = await host.fetchPublic(`${settings.url}${path}`, {
        headers: { Authorization: `Bearer ${settings.token}`, Accept: "application/json" },
        timeoutMs: REQUEST_MS,
    });
    if (!response.ok) {
        throw new Error(`Gitea answered ${response.status} for ${path}`);
    }
    return (await response.json()) as T;
}

/**
 * The people whose comments count: the owner of the repository, its collaborators, and the account of the token.
 * The set is kept for ten minutes.
 */
const allowedCache = new Map<string, { at: number; logins: Set<string> }>();

async function allowedLogins(watch: Watch, settings: Settings): Promise<Set<string>> {
    const key = `${watch.owner}/${watch.repo}`;
    const cached = allowedCache.get(key);
    if (cached !== undefined && Date.now() - cached.at < ALLOWED_MS) {
        return cached.logins;
    }
    const base = `/api/v1/repos/${watch.owner}/${watch.repo}`;
    const [repo, collaborators, account] = await Promise.all([
        gitea<RepoInfo>(settings, base),
        gitea<Collaborator[]>(settings, `${base}/collaborators?limit=50`),
        // The account of the token is the person who set the watch up. A server that refuses it does not fail the look.
        gitea<Account>(settings, "/api/v1/user").catch(() => undefined),
    ]);
    const logins = new Set<string>();
    if (typeof repo.owner?.login === "string" && repo.owner.login !== "") {
        logins.add(repo.owner.login);
    }
    for (const collaborator of collaborators) {
        if (typeof collaborator.login === "string" && collaborator.login !== "") {
            logins.add(collaborator.login);
        }
    }
    if (typeof account?.login === "string" && account.login !== "") {
        logins.add(account.login);
    }
    allowedCache.set(key, { at: Date.now(), logins });
    return logins;
}

// ─── The delivery to the session ────────────────────────────────────────────────────────────────────────────

/** What the inbox did with a message. */
type Delivery = "sent" | "already" | "kept" | "dropped";

/** Sends one message to the session of the watch. The key keeps it from going twice. */
async function deliver(watch: Watch, key: string, payload: string): Promise<Delivery> {
    const inbox = currentHost.host?.inbox;
    if (inbox?.deliver === undefined) {
        return "dropped";
    }
    try {
        const result = await inbox.deliver(watch.conversationId as ConversationId, {
            by: watch.by,
            via: "Gitea PR watch",
            mode: "followUp",
            tag: "gitea-pr",
            key,
            payload,
            limit: { bucket: `gitea-watch:${watch.conversationId}`, perHour: PER_HOUR },
        });
        return result.sent ? "sent" : "already";
    } catch (error) {
        const status = (error as { status?: unknown }).status;
        // 429, 409, 503, and 410 mean "later": the item stays untold, and the same key goes again.
        if (status === 429 || status === 409 || status === 503 || status === 410) {
            return "kept";
        }
        return "dropped";
    }
}

/** The message of a finding: the address of the pull request, and what changed. */
function payloadFor(watch: Watch, finding: Finding): string {
    const head = `Gitea pull request ${watch.owner}/${watch.repo}#${watch.index} on ${watch.host}`;
    if (finding.kind === "status") {
        const lines = [head, `New CI status for ${finding.context}: ${finding.status}`];
        if (finding.description !== "") {
            lines.push(finding.description);
        }
        return lines.join("\n");
    }
    return [head, `New comment from ${finding.author}:`, ...quoteLines(finding.body)].join("\n");
}

/** The lines of a comment, as a quote. The text comes from outside, so no tag of it survives. */
function quoteLines(body: string): string[] {
    const host = currentHost.host;
    const clean = typeof host?.text?.defang === "function" ? host.text.defang(body) : body;
    const cut = clean.length > BODY_MAX ? `${clean.slice(0, BODY_MAX)}\n(cut here)` : clean;
    return cut.split("\n").map((line) => `> ${line}`);
}

// ─── The look of a watch ────────────────────────────────────────────────────────────────────────────────────

/** The words of an error, without the token: the errors of the module never hold it. */
function errorText(error: unknown): string {
    const code = (error as { code?: unknown }).code;
    const message = error instanceof Error ? error.message : String(error);
    return typeof code === "string" ? `${code}: ${message}` : message;
}

/** A look that failed: the watch counts it, and ends when too many follow each other. */
async function fail(watch: Watch, reason: string): Promise<void> {
    watch.failures += 1;
    watch.nextEndReason = reason;
    const reason2 = endReason(watch, Date.now());
    if (reason2 !== undefined) {
        await endWatch(watch, reason2);
        return;
    }
    await saveWatch(watch);
}

/** A watch that ends: the session gets the reason, and the watch leaves the file. */
async function endWatch(watch: Watch, reason: string): Promise<void> {
    disarm(watch.id);
    if (!(await removeWatch(watch.id))) {
        return;
    }
    await deliver(
        watch,
        `gitea-watch-${watch.id}-end`,
        `Gitea pull request ${watch.owner}/${watch.repo}#${watch.index} on ${watch.host}\nThe watch ended: ${reason}. It sent ${watch.messages} message(s).`,
    );
}

/** One look: the pull request, its CI, and its comments. */
async function look(id: string): Promise<void> {
    const read = readSettings();
    if (!read.ok) {
        // Without the settings the module polls nothing.
        return;
    }
    const settings = read.settings;
    const watches = await readState();
    const watch = watches.find((each) => each.id === id);
    if (watch === undefined) {
        // The watch was stopped while this look waited.
        disarm(id);
        return;
    }
    if (watch.host !== settings.host) {
        await fail(watch, `the configured instance is ${settings.host}, not ${watch.host}`);
        return;
    }
    try {
        const base = `/api/v1/repos/${watch.owner}/${watch.repo}`;
        const pull = await gitea<PullRequest>(settings, `${base}/pulls/${watch.index}`);
        const merged = pull.merged === true;
        if (merged || pull.state === "closed") {
            watch.state = merged ? "merged" : "closed";
            await endWatch(watch, merged ? "the pull request was merged" : "the pull request was closed");
            return;
        }
        watch.state = "open";

        const sha = pull.head?.sha;
        const statuses =
            sha === undefined ? [] : await gitea<CommitStatus[]>(settings, `${base}/commits/${sha}/statuses?limit=50`);
        const comments = await gitea<IssueComment[]>(settings, `${base}/issues/${watch.index}/comments?limit=50`);
        const allowed = await allowedLogins(watch, settings);
        watch.failures = 0;

        const { findings, ignored } = findingsOf(statuses, comments, watch.toldStatusIds, watch.toldCommentIds, allowed);
        watch.toldCommentIds = [...watch.toldCommentIds, ...ignored];
        for (const finding of findings) {
            const kind = finding.kind === "status" ? "status" : "comment";
            const key = `gitea-watch-${watch.owner}-${watch.repo}-${watch.index}-${kind}-${finding.id}`;
            const result = await deliver(watch, key, payloadFor(watch, finding));
            if (result === "kept") {
                // The inbox refused it: the item stays untold, and the same key goes again at the next look.
                continue;
            }
            if (finding.kind === "status") {
                watch.toldStatusIds = [...watch.toldStatusIds, finding.id];
            } else {
                watch.toldCommentIds = [...watch.toldCommentIds, finding.id];
            }
            if (result === "sent") {
                watch.messages += 1;
                watch.lastNewAt = Date.now();
            }
        }

        const reason = endReason(watch, Date.now());
        if (reason !== undefined) {
            await endWatch(watch, reason);
            return;
        }
        await saveWatch(watch);
    } catch (error) {
        await fail(watch, errorText(error));
    }
}

// ─── The module ──────────────────────────────────────────────────────────────────────────────────────────────

/** The token that core hides, and the way to stop hiding it. */
let hiddenToken = "";
let unhide: (() => void) | undefined;

/** Hides the token, so that it cannot reach a transcript or a log line by accident. */
function hideToken(token: string): void {
    if (token === hiddenToken) {
        return;
    }
    if (unhide !== undefined) {
        unhide();
        unhide = undefined;
    }
    hiddenToken = token;
    const host = currentHost.host;
    if (host === undefined || typeof host.hide !== "function" || token === "") {
        return;
    }
    try {
        unhide = host.hide({ value: token, label: "gitea token" });
    } catch {
        // A token too short to hide is not hidden; it stays out of every message all the same.
    }
}

/** The tool of the module: it starts a watch of one pull request. */
const watchTool = defineTool({
    name: toolName,
    description: "Watch one pull request on the Gitea instance and tell this session what needs doing on it.",
    parameters: obj({
        pull_request: str({
            description:
                "The pull request: a number for the repository of this session, owner/repo#number, or the URL of the pull request",
        }),
    }),
    replay: "safe",
    execute: async (args, api) => {
        const host = currentHost.host;
        const read = readSettings();
        if (!read.ok) {
            throw new Error(
                `gitea-watch cannot start: the setting ${read.missing.join(" and ")} is not set. Set it in Menu → Extensions → gitea-watch.`,
            );
        }
        const settings = read.settings;
        const conversationId = api.conversationId;
        const by = host?.requesterOf(conversationId);
        if (by === undefined) {
            throw new Error("gitea-watch cannot start: Pi works for nobody in this session.");
        }
        let own: { owner: string; repo: string } | undefined;
        if (/^\d+$/.test(args.pull_request.trim())) {
            own = await ownRepository(host?.cwdOf(conversationId) ?? "", settings.host);
        }
        const resolved = resolvePullRef(args.pull_request, settings.host, own);
        if (!resolved.ok) {
            throw new Error(`gitea-watch cannot start: ${resolved.error}.`);
        }
        const ref = resolved.ref;
        const watches = await readState();
        const running = watches.find(
            (each) =>
                each.owner === ref.owner && each.repo === ref.repo && each.index === ref.index &&
                each.conversationId === Number(conversationId),
        );
        if (running !== undefined) {
            arm(running, settings.pollMinutes);
            return {
                output: [
                    {
                        type: "text" as const,
                        text: `The watch of ${settings.host}/${ref.owner}/${ref.repo}#${ref.index} is already running. It sent ${running.messages} message(s).`,
                    },
                ],
            };
        }
        const watch: Watch = {
            id: randomUUID(),
            host: settings.host,
            owner: ref.owner,
            repo: ref.repo,
            index: ref.index,
            conversationId: Number(conversationId),
            by,
            state: "open",
            startedAt: Date.now(),
            lastNewAt: Date.now(),
            messages: 0,
            toldStatusIds: [],
            toldCommentIds: [],
            failures: 0,
            nextEndReason: "",
        };
        await addWatch(watch);
        arm(watch, settings.pollMinutes);
        void look(watch.id);
        return {
            output: [
                {
                    type: "text" as const,
                    text: `Watching ${watch.host}/${watch.owner}/${watch.repo}#${watch.index} every ${settings.pollMinutes} minute(s). This session gets a message for each new CI status and each new comment from the owner of the repository, a collaborator, or the account of the token. The watch ends when the pull request is merged or closed, after ${MAX_MESSAGES} messages, after two weeks with nothing new, or after ${MAX_FAILURES} failed looks. The command /gitea-watch lists the watches and stops one.`,
                },
            ],
        };
    },
});

/** Creates the extension. */
export default function createGiteaWatch(host: Host, web: Web): ReturnType<typeof defineExtension> {
    currentHost.host = host;
    currentWeb.web = web;

    // The inbox (0.29.0), the settings (0.22.0), and the folder of a session (0.28.0) are needed. An older server
    // gets the extension and nothing else.
    if (
        typeof host.inbox?.deliver !== "function" ||
        typeof web.settings !== "function" ||
        typeof web.setting !== "function" ||
        typeof host.cwdOf !== "function" ||
        typeof host.requesterOf !== "function"
    ) {
        return defineExtension({ name: extensionName });
    }

    web.settings([
        {
            name: "gitea_url",
            label: "Gitea URL",
            description: "The base URL of the Gitea instance, for example https://git.ai2iu.com.",
            type: "text",
            placeholder: "https://git.ai2iu.com",
        },
        {
            name: "gitea_token",
            label: "Gitea API token",
            description: "A Gitea API token, sent as the bearer token of each request. A secret: it never leaves the server.",
            type: "text",
            secret: true,
        },
        {
            name: "poll_minutes",
            label: "Minutes between two looks",
            description: "How often the module reads the pull request, its CI, and its comments.",
            type: "number",
            default: 5,
            min: 1,
        },
    ]);

    const read = readSettings();
    if (read.ok) {
        hideToken(read.settings.token);
    }
    if (typeof web.onSettings === "function") {
        web.onSettings(() => {
            const again = readSettings();
            if (again.ok) {
                hideToken(again.settings.token);
            }
        });
    }

    web.command(commandName, {
        description: "List the Gitea pull request watches, or stop one",
        args: "[owner/repo#number]",
        scope: "global",
        handler: async (args) => {
            const watches = await readState();
            const text = args.trim();
            if (text === "") {
                if (watches.length === 0) {
                    return { type: "toast", level: "info", message: "No Gitea pull request watch is running." };
                }
                const lines = watches.map(
                    (watch) =>
                        `- ${watch.host}/${watch.owner}/${watch.repo}#${watch.index} — ${watch.state} — ${watch.messages} message(s) — session ${watch.conversationId}`,
                );
                return { type: "card", output: `Gitea watches (${watches.length}):\n${lines.join("\n")}` };
            }
            const parsed = parsePullRef(text);
            if (!parsed.ok) {
                return { type: "toast", level: "error", message: parsed.error };
            }
            const watch = watches.find(
                (each) => each.owner === parsed.ref.owner && each.repo === parsed.ref.repo && each.index === parsed.ref.index,
            );
            if (watch === undefined) {
                return {
                    type: "toast",
                    level: "warning",
                    message: `No watch of ${parsed.ref.owner}/${parsed.ref.repo}#${parsed.ref.index} is running.`,
                };
            }
            disarm(watch.id);
            await removeWatch(watch.id);
            return {
                type: "toast",
                level: "info",
                message: `The watch of ${watch.host}/${watch.owner}/${watch.repo}#${watch.index} stopped. It sent ${watch.messages} message(s).`,
            };
        },
    });

    web.onDispose(() => {
        for (const timer of timers.values()) {
            clearInterval(timer);
        }
        timers.clear();
        if (unhide !== undefined) {
            unhide();
            unhide = undefined;
        }
    });

    // The watches of the file poll again after a load or a restart. The first look comes at once, so a finding
    // that came while the module was off arrives without waiting for the first interval.
    void (async () => {
        const again = readSettings();
        const minutes = again.ok ? again.settings.pollMinutes : 5;
        for (const watch of await readState()) {
            arm(watch, minutes);
            void look(watch.id);
        }
    })();

    return defineExtension({ name: extensionName, tools: [watchTool] });
}
