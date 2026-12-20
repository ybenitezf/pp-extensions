/**
 * Watches one pull request on a Gitea instance and tells the session what needs doing on it.
 *
 * What it does: the tool `gitea_watch_pr` starts a watch of one pull request of the Gitea instance that the owner
 * configured (`gitea_url`). Every `poll_minutes` the module reads the pull request, the CI statuses of its head
 * commit, its comments, and its reviews (`/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews`), and sends what
 * changed to the session that started the watch. A watch starts quiet: comments, the newest status of each CI
 * context, and the comments and reviews the look reads that already exist when it starts are marked told and not
 * sent. The command `/gitea-watch` lists the watches and stops one.
 *
 * What it sends: one minimal message per new CI status, comment, or review verdict, with the address of the pull
 * request, what changed, and links instead of body text. A review message gives the reviewer, the state with any
 * `dismissed` or `stale` flags, the line-comment count when the instance gives it, the review `html_url`, its API
 * path, and the line-comments API path when the count is positive or unknown. A comment message gives the author,
 * its `html_url`, and its API path. A CI status message gives the check context, its status, and its description.
 * Read the full text on demand with `tea api <path>`, the browser, or `curl` with the token. Every review verdict
 * (`APPROVED`, `REQUEST_CHANGES`, `COMMENT`) counts, whatever its reviewer; only the owner of the repository, its
 * collaborators, and the account of the token count for comments.
 *
 * What it writes: `gitea-watch/watches.json` in Pi Pocket's data folder: the watches, the ids of the statuses,
 * comments, and reviews already told, and the message count of each watch. The token is a secret setting and never
 * leaves the server.
 *
 * Known limits: nothing polls while the module is off or reloads, so a finding that came then arrives at the first
 * look after it loads again. The instance must be publicly resolvable, because the module reads it with
 * `host.fetchPublic`. A person with write rights through a team counts only when the API lists them as a
 * collaborator. The comments and reviews lists use 50-item pages: a look reads the last page and walks back to
 * page 1 or to a page with a valid pre-start candidate item, at most 20 pages (1000 items) per list including the
 * page-1 request, and with no failure at the cap, so a long or busy list costs more requests per look. A page with
 * a valid pre-start candidate stops the backward walk even when its id was told; a told id at or after the start
 * second never stops it. Without a valid `X-Total-Count`, it reads forward until a page is not full or yields no
 * new ids. An over-reported total steps back over empty pages and spends the 20-page budget, so a large
 * over-report leaves newest items unread until the total is correct. A server clock that differs from Gitea's
 * clock moves the quiet-start boundary by the difference.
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

/** The tool returns `output`, so the module needs version 2 of the extension API. A Pi Pocket before 0.18 does not load it. */
export const pocketApi = 2;

const extensionName = "gitea-watch";
const toolName = "gitea_watch_pr";
const commandName = "gitea-watch";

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
/** The time one request to the instance may take. */
const REQUEST_MS = 15_000;
/** The largest poll interval in minutes that does not overflow the timer of the server. */
const MAX_POLL_MINUTES = 35_791;
/** The page size of the paginated list requests. */
const PAGE_SIZE = 50;
/** The most pages of one comments or reviews list that one look reads. */
const MAX_PAGES = 20;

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
    /** The ids of the CI statuses the session already got, or that did not count. */
    toldStatusIds: number[];
    /** The ids of the comments the session already got, or that did not count. */
    toldCommentIds: number[];
    /** The ids of the reviews the session already got, skipped as a non-verdict state, or saw as old. */
    toldReviewIds: number[];
    /** The looks that failed in a row. */
    failures: number;
    /** The reason of the last error, for the message that ends the watch. */
    nextEndReason: string;
};

/** What one look found: a CI status, a comment, or a submitted review. */
export type Finding =
    | { kind: "status"; id: number; context: string; status: string; description: string }
    | { kind: "comment"; id: number; author: string; htmlUrl: string }
    | {
          kind: "review";
          id: number;
          reviewer: string;
          state: string;
          commentsCount: number | undefined;
          dismissed: boolean;
          stale: boolean;
          htmlUrl: string;
      };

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
    created_at?: string | null;
};

type IssueComment = {
    id: number;
    user?: { login?: string };
    created_at?: string | null;
    html_url?: string;
};

type Review = {
    id: number;
    state?: string;
    user?: { login?: string };
    submitted_at?: string | null;
    comments_count?: number | null;
    dismissed?: boolean;
    stale?: boolean;
    html_url?: string;
};

type RepoInfo = { owner?: { login?: string } };
type Collaborator = { login?: string };
type Account = { login?: string };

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
    const clean = (url as string).trim();
    const cleanToken = (token as string).trim();
    let parsed: URL;
    try {
        parsed = new URL(clean);
    } catch {
        return { ok: false, missing: ["gitea_url"] };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, missing: ["gitea_url"] };
    }
    if (parsed.username !== "" || parsed.password !== "") {
        return { ok: false, missing: ["gitea_url"] };
    }
    const host = parsed.hostname;
    const base = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
    const pollMinutes =
        typeof minutes === "number" && Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= MAX_POLL_MINUTES
            ? minutes
            : 5;
    return {
        ok: true,
        settings: {
            url: base,
            token: cleanToken,
            host,
            pollMinutes,
        },
    };
}

/** A pull request, as the 3 forms of the tool name it. */
export type PullRef = { owner: string; repo: string; index: number };

/** The name rule of an owner or a repo: letters, digits, `_`, `.`, `-` only, and not all dots. */
const validName = (name: string): boolean => /^[A-Za-z0-9_.-]+$/.test(name) && /[^.]/.test(name);

/** True when a host text is non-empty and holds no whitespace, control character, or path separator. */
const validHost = (host: string): boolean => host.length > 0 && !/[\s\u0000-\u001f\u007f-\u009f/\\]/.test(host);

/** The rule of a pull request number: a positive safe integer. */
const validIndex = (index: number): boolean => Number.isSafeInteger(index) && index > 0;

/** The error of a pull request number that is not a positive safe integer. */
const indexError = "the pull request number must be a positive whole number";

/** The review state trimmed and uppercased when it is a string, or an empty string. */
function normalizedState(state: unknown): string {
    return typeof state === "string" ? state.trim().toUpperCase() : "";
}

/** The verdict state of a normalized review state, or undefined when it is not a verdict. */
function verdictState(state: string): string | undefined {
    return state === "APPROVED" || state === "REQUEST_CHANGES" || state === "COMMENT" ? state : undefined;
}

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
    const nameError = "the owner and repo must use letters, digits, _, ., - only and must not be all dots";
    const address = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(text);
    if (address !== null) {
        const owner = address[1] ?? "";
        const repo = address[2] ?? "";
        if (!validName(owner) || !validName(repo)) {
            return { ok: false, error: nameError };
        }
        const index = Number(address[3]);
        if (!validIndex(index)) {
            return { ok: false, error: indexError };
        }
        return { ok: true, ref: { owner, repo, index }, host: undefined };
    }
    if (/^https?:\/\//i.test(text)) {
        let url: URL;
        try {
            url = new URL(text);
        } catch {
            return { ok: false, error: "that is not the URL of a pull request" };
        }
        const parts = url.pathname.split("/").filter((part) => part !== "");
        const owner = parts[0] ?? "";
        const repo = parts[1] ?? "";
        const kind = parts[2] ?? "";
        const number = parts[3] ?? "";
        if (parts.length !== 4 || kind !== "pulls" || !/^\d+$/.test(number)) {
            return { ok: false, error: "that URL is not the address of a pull request" };
        }
        if (!validName(owner) || !validName(repo)) {
            return { ok: false, error: nameError };
        }
        const index = Number(number);
        if (!validIndex(index)) {
            return { ok: false, error: indexError };
        }
        return { ok: true, ref: { owner, repo, index }, host: url.hostname };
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
        const index = Number(text);
        if (!validIndex(index)) {
            return { ok: false, error: indexError };
        }
        if (own === undefined) {
            return {
                ok: false,
                error: "this session's folder has no Git remote on the configured instance; give owner/repo#number",
            };
        }
        return { ok: true, ref: { owner: own.owner, repo: own.repo, index } };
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
    if (host === undefined || owner === undefined || repo === undefined || host === "") {
        return undefined;
    }
    if (!validName(owner) || !validName(repo)) {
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

/** The start second of a watch: the millisecond value rounded down to its second. */
function startSecond(startedAt: number): number {
    return Math.floor(startedAt / 1000) * 1000;
}

/** The time of an item in ms when it is a finite, non-zero date; else undefined. */
function parsedTime(time: string | null | undefined): number | undefined {
    if (time === undefined || time === null) {
        return undefined;
    }
    const at = Date.parse(time);
    return Number.isFinite(at) && at > 0 ? at : undefined;
}

/** True when a time is a valid, non-zero date strictly before the start second. */
function isBeforeStart(time: string | null | undefined, startedAt: number): boolean {
    const at = parsedTime(time);
    return at !== undefined && at < startSecond(startedAt);
}

/**
 * A time before the second of `startedAt`, or one that is missing or not a valid non-zero date, counts as old. API
 * timestamps have second resolution, so an item in the same second as `startedAt` counts as new.
 */
function isOld(time: string | null | undefined, startedAt: number): boolean {
    const at = parsedTime(time);
    return at === undefined || at < startSecond(startedAt);
}

/** The input of one call of `findingsOf`. */
export type FindingsInput = {
    statuses: readonly CommitStatus[];
    comments: readonly IssueComment[];
    reviews: readonly Review[];
    toldStatusIds: readonly number[];
    toldCommentIds: readonly number[];
    toldReviewIds: readonly number[];
    allowed: ReadonlySet<string>;
    startedAt: number;
};

/**
 * What one look finds: the newest record of each CI context that the session did not get, the comments of the
 * people who count that the session did not get, and every unseen review verdict whatever its reviewer. Findings
 * come in delivery order: review verdicts first, then comments, then CI statuses. The verdict states are
 * `APPROVED`, `REQUEST_CHANGES`, and `COMMENT`, ignoring case. A `PENDING` review stays untold, so its
 * submission reports with the same id later. Every other state, such as a `REQUEST_REVIEW` row, is ignored and
 * marked told. Items before the start second of `startedAt`, or without a valid time, are old: the watch starts
 * quiet, so their ids are ignored and marked told. An item in the start second counts as new. A comment of an
 * outsider is ignored too.
 */
export function findingsOf(input: FindingsInput): {
    findings: Finding[];
    ignoredStatusIds: number[];
    ignoredCommentIds: number[];
    ignoredReviewIds: number[];
} {
    const { statuses, comments, reviews, toldStatusIds, toldCommentIds, toldReviewIds, allowed, startedAt } = input;
    const told = new Set(toldStatusIds);
    const toldComments = new Set(toldCommentIds);
    const toldReviews = new Set(toldReviewIds);
    const statusFindings: Finding[] = [];
    const commentFindings: Finding[] = [];
    const reviewFindings: Finding[] = [];
    const ignoredStatusIds: number[] = [];
    const ignoredCommentIds: number[] = [];
    const ignoredReviewIds: number[] = [];

    const newest = new Map<string, CommitStatus>();
    for (const status of statuses) {
        if (!Number.isSafeInteger(status.id)) {
            continue;
        }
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
        if (isOld(status.created_at, startedAt)) {
            ignoredStatusIds.push(status.id);
            continue;
        }
        statusFindings.push({
            kind: "status",
            id: status.id,
            context: status.context ?? "",
            status: status.status ?? "",
            description: status.description ?? "",
        });
    }

    for (const comment of [...comments].sort((a, b) => a.id - b.id)) {
        if (!Number.isSafeInteger(comment.id)) {
            continue;
        }
        if (toldComments.has(comment.id)) {
            continue;
        }
        const author = comment.user?.login ?? "";
        if (isOld(comment.created_at, startedAt) || !allowed.has(author)) {
            ignoredCommentIds.push(comment.id);
            continue;
        }
        commentFindings.push({ kind: "comment", id: comment.id, author, htmlUrl: comment.html_url ?? "" });
    }

    for (const review of [...reviews].sort((a, b) => a.id - b.id)) {
        if (!Number.isSafeInteger(review.id)) {
            continue;
        }
        if (toldReviews.has(review.id)) {
            continue;
        }
        const rawState = normalizedState(review.state);
        if (rawState === "PENDING") {
            continue;
        }
        const state = verdictState(rawState);
        if (state === undefined) {
            ignoredReviewIds.push(review.id);
            continue;
        }
        if (isOld(review.submitted_at, startedAt)) {
            ignoredReviewIds.push(review.id);
            continue;
        }
        reviewFindings.push({
            kind: "review",
            id: review.id,
            reviewer: review.user?.login ?? "",
            state,
            commentsCount:
                typeof review.comments_count === "number" &&
                Number.isSafeInteger(review.comments_count) &&
                review.comments_count >= 0
                    ? review.comments_count
                    : undefined,
            dismissed: review.dismissed === true,
            stale: review.stale === true,
            htmlUrl: review.html_url ?? "",
        });
    }
    return {
        findings: [...reviewFindings, ...commentFindings, ...statusFindings],
        ignoredStatusIds,
        ignoredCommentIds,
        ignoredReviewIds,
    };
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

function statePath(): string {
    const host = currentHost.host;
    return join(host?.dataDir ?? ".", "gitea-watch", "watches.json");
}

/**
 * The watches of the JSON text of the file. Only an object with the required string and finite number fields (a
 * positive safe integer `index` and a `startedAt` of at least 1000000000000 ms), an `owner` and `repo` that
 * pass the name rule, and a valid `host` is a watch; other entries are skipped. A missing or non-array told list
 * reads as an empty list, and told lists keep finite number ids only.
 */
export function parseState(text: string): Watch[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return [];
    }
    if (parsed === null || typeof parsed !== "object") {
        return [];
    }
    const watches = (parsed as { watches?: unknown }).watches;
    if (!Array.isArray(watches)) {
        return [];
    }
    const stringFields = ["id", "host", "owner", "repo", "by", "state", "nextEndReason"];
    const numberFields = ["index", "conversationId", "startedAt", "lastNewAt", "messages", "failures"];
    const toldIds = (value: unknown): number[] =>
        Array.isArray(value)
            ? value.filter((id): id is number => typeof id === "number" && Number.isFinite(id))
            : [];
    return watches
        .filter((watch): watch is Watch => {
            if (watch === null || typeof watch !== "object" || Array.isArray(watch)) {
                return false;
            }
            const entry = watch as Record<string, unknown>;
            const stringsOk =
                stringFields.every((field) => typeof entry[field] === "string") &&
                validName(entry.owner as string) &&
                validName(entry.repo as string) &&
                validHost(entry.host as string);
            const numbersOk =
                numberFields.every((field) => typeof entry[field] === "number" && Number.isFinite(entry[field])) &&
                validIndex(entry.index as number) &&
                (entry.startedAt as number) >= 1_000_000_000_000;
            return stringsOk && numbersOk;
        })
        .map((watch) => ({
            id: watch.id,
            host: watch.host,
            owner: watch.owner,
            repo: watch.repo,
            index: watch.index,
            conversationId: watch.conversationId,
            by: watch.by,
            state: watch.state,
            startedAt: watch.startedAt,
            lastNewAt: watch.lastNewAt,
            messages: watch.messages,
            toldStatusIds: toldIds(watch.toldStatusIds),
            toldCommentIds: toldIds(watch.toldCommentIds),
            toldReviewIds: toldIds(watch.toldReviewIds),
            failures: watch.failures,
            nextEndReason: watch.nextEndReason,
        }));
}

/** The watches of the file. A file that is not there holds no watch. */
async function readState(): Promise<Watch[]> {
    try {
        return parseState(await readFile(statePath(), "utf8"));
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

const timers = new Map<string, ReturnType<typeof setInterval>>();

function disarm(id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) {
        clearInterval(timer);
        timers.delete(id);
    }
}

/** Arms the timer of a watch. `unref()` keeps the timer from holding the server alive on its own. */
function arm(watch: Watch, minutes: number): void {
    disarm(watch.id);
    const timer = setInterval(() => {
        void look(watch.id);
    }, Math.max(1, minutes) * 60_000);
    timer.unref();
    timers.set(watch.id, timer);
}

type HttpError = Error & { status: number };

/** One GET request to the instance. The token goes in the header and in nothing else. */
async function fetchGitea(settings: Settings, path: string) {
    const host = currentHost.host;
    if (host === undefined || typeof host.fetchPublic !== "function") {
        throw new Error("this Pi Pocket cannot read a public address");
    }
    const response = await host.fetchPublic(`${settings.url}${path}`, {
        headers: { Authorization: `Bearer ${settings.token}`, Accept: "application/json" },
        timeoutMs: REQUEST_MS,
    });
    if (!response.ok) {
        const error = new Error(`Gitea answered ${response.status} for ${path}`) as HttpError;
        error.status = response.status;
        throw error;
    }
    return response;
}

async function gitea<T>(settings: Settings, path: string): Promise<T> {
    return (await fetchGitea(settings, path)).json() as Promise<T>;
}

/** A GET whose response also gives the total count of the list in `X-Total-Count`, when the instance sends it. */
async function giteaWithTotal<T>(
    settings: Settings,
    path: string,
): Promise<{ data: T; total: number | undefined }> {
    const response = await fetchGitea(settings, path);
    const header = response.headers?.get?.("X-Total-Count") ?? "";
    const clean = header.trim();
    const parsed = /^\d+$/.test(clean) ? Number(clean) : Number.NaN;
    const total = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
    return { data: (await response.json()) as T, total };
}

/**
 * Reads a paginated list of comments or reviews. With a valid `X-Total-Count`, it collects the first page-1
 * response, starts at the last page, and walks back page by page. The backward walk stops at page 1, at a page that
 * holds a candidate item with a valid time strictly before the start second (even when that item's id was told), or
 * after `MAX_PAGES` pages of a list with no failure. A told id at or after the start second, a non-candidate item,
 * or an item without a valid time never stops it. An empty page from an overreported total steps back a page
 * instead of stopping. Without a valid header, it reads forward from page 1 until a page is not full, yields no new
 * ids, or reaches `MAX_PAGES`. Items are deduped by id. A 404 on the first request counts as an empty list only
 * when `firstPage404IsEmpty` is set; a 404 on a later page throws.
 */
async function giteaList<T extends { id: number }>(
    settings: Settings,
    basePath: string,
    startedAt: number,
    timeOf: (item: T) => string | null | undefined,
    options: { isCandidate?: (item: T) => boolean; firstPage404IsEmpty?: boolean } = {},
): Promise<T[]> {
    const items = new Map<number, T>();
    const collect = (list: T[]): number => {
        let added = 0;
        for (const item of list) {
            if (!items.has(item.id)) {
                items.set(item.id, item);
                added += 1;
            }
        }
        return added;
    };
    const pagePath = (page?: number) =>
        page === undefined ? `${basePath}?limit=${PAGE_SIZE}` : `${basePath}?limit=${PAGE_SIZE}&page=${page}`;
    let first: { data: T[]; total: number | undefined };
    try {
        first = await giteaWithTotal<T[]>(settings, pagePath());
    } catch (error) {
        if (options.firstPage404IsEmpty === true && (error as { status?: unknown }).status === 404) {
            return [];
        }
        throw error;
    }
    let fetched = 1;
    const fetchPage = async (page: number): Promise<T[] | undefined> => {
        if (fetched >= MAX_PAGES) {
            return undefined;
        }
        fetched += 1;
        return gitea<T[]>(settings, pagePath(page));
    };
    const isOldPage = (list: T[]): boolean =>
        list.some((item) => {
            if (options.isCandidate !== undefined && !options.isCandidate(item)) {
                return false;
            }
            return isBeforeStart(timeOf(item), startedAt);
        });
    if (first.total === undefined) {
        let list = first.data;
        collect(list);
        let page = 1;
        while (list.length >= PAGE_SIZE) {
            page += 1;
            const next = await fetchPage(page);
            if (next === undefined) {
                break;
            }
            list = next;
            if (collect(list) === 0) {
                break;
            }
        }
        return [...items.values()];
    }
    const lastPage = Math.max(1, Math.ceil(first.total / PAGE_SIZE));
    collect(first.data);
    let page = lastPage;
    while (page > 1) {
        const list = await fetchPage(page);
        if (list === undefined) {
            break;
        }
        if (list.length === 0) {
            page -= 1;
            continue;
        }
        collect(list);
        if (isOldPage(list)) {
            break;
        }
        page -= 1;
    }
    return [...items.values()];
}

const allowedCache = new Map<string, { at: number; logins: Set<string> }>();

/**
 * The people whose comments count: the owner of the repository, its collaborators, and the account of the token.
 * A refused `/api/v1/user` call is ignored and does not fail the look. The set is kept for ten minutes.
 */
async function allowedLogins(watch: Watch, settings: Settings): Promise<Set<string>> {
    const key = `${watch.owner}/${watch.repo}`;
    const cached = allowedCache.get(key);
    if (cached !== undefined && Date.now() - cached.at < ALLOWED_MS) {
        return cached.logins;
    }
    const base = repoBase(watch);
    const [repo, collaborators, account] = await Promise.all([
        gitea<RepoInfo>(settings, base),
        gitea<Collaborator[]>(settings, `${base}/collaborators?limit=${PAGE_SIZE}`),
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

/** What the inbox did with a message. */
type Delivery = "sent" | "already" | "kept" | "dropped";

/** The inbox refusal statuses that mean "later": the item stays untold and retries with the same key. */
const KEPT_DELIVERY_STATUSES: readonly number[] = [429, 409, 503, 410];

/**
 * Sends one message to the session of the watch. The key keeps it from going twice. A refusal with status 429,
 * 409, 503, or 410 means "later": the item stays untold and retries with the same key at the next look. Any other
 * failure drops the item.
 */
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
        if (typeof status === "number" && KEPT_DELIVERY_STATUSES.includes(status)) {
            return "kept";
        }
        return "dropped";
    }
}

/** Applies one defang layer to outgoing text when the host gives one. */
function defangText(message: string): string {
    const host = currentHost.host;
    return typeof host?.text?.defang === "function" ? host.text.defang(message) : message;
}

/** Replaces line breaks (CR, LF, U+2028, U+2029) in a remote field with a space, so it cannot add a line. */
function oneLine(value: string): string {
    return value.replace(/[\r\n\u2028\u2029]+/g, " ");
}

/**
 * The minimal message of a finding: the address of the pull request and what changed, with links instead of body
 * text. `baseUrl` is the configured URL of the instance, from which the API paths are made absolute. The text
 * comes from outside, so one defang layer goes over the final message.
 */
export function payloadFor(watch: Watch, finding: Finding, baseUrl: string): string {
    const head = `Gitea pull request ${watch.owner}/${watch.repo}#${watch.index} on ${oneLine(watch.host)}`;
    const base = `${baseUrl}${repoBase(watch)}`;
    const viewFallback = `${baseUrl}/${watch.owner}/${watch.repo}/pulls/${watch.index}`;
    let viewOrigin = "";
    try {
        viewOrigin = new URL(baseUrl).origin;
    } catch {}
    const viewOf = (htmlUrl: string): string => {
        try {
            const url = new URL(htmlUrl);
            const http = url.protocol === "http:" || url.protocol === "https:";
            if (http && viewOrigin !== "" && url.origin === viewOrigin) {
                return oneLine(`${url.origin}${url.pathname}`);
            }
        } catch {}
        return oneLine(viewFallback);
    };
    let message: string;
    if (finding.kind === "status") {
        const lines = [
            head,
            `New CI status for ${oneLine(finding.context)}: ${oneLine(finding.status)}`,
        ];
        if (finding.description !== "") {
            lines.push(oneLine(finding.description));
        }
        message = lines.join("\n");
    } else if (finding.kind === "comment") {
        const view = viewOf(finding.htmlUrl);
        message = [
            head,
            `New comment from ${oneLine(finding.author)}`,
            `View: ${view}`,
            `API: ${base}/issues/comments/${finding.id}`,
        ].join("\n");
    } else {
        const flags = [finding.dismissed ? "dismissed" : "", finding.stale ? "stale" : ""].filter(
            (flag) => flag !== "",
        );
        const state = oneLine(flags.length > 0 ? `${finding.state} (${flags.join(", ")})` : finding.state);
        const view = viewOf(finding.htmlUrl);
        const lines = [head, `New review from ${oneLine(finding.reviewer)}: ${state}`];
        if (finding.commentsCount !== undefined) {
            lines.push(`Line comments: ${finding.commentsCount}`);
        }
        lines.push(`View: ${view}`);
        lines.push(`API: ${base}/pulls/${watch.index}/reviews/${finding.id}`);
        if (finding.commentsCount === undefined || finding.commentsCount > 0) {
            lines.push(`Comments API: ${base}/pulls/${watch.index}/reviews/${finding.id}/comments`);
        }
        message = lines.join("\n");
    }
    return defangText(message);
}

/** The base path of a repository on the instance. */
function repoBase(watch: Pick<Watch, "owner" | "repo">): string {
    return `/api/v1/repos/${watch.owner}/${watch.repo}`;
}

/** The path of the reviews list of a watch. */
function reviewsPath(watch: Pick<Watch, "owner" | "repo" | "index">): string {
    return `${repoBase(watch)}/pulls/${watch.index}/reviews`;
}

/** The path of the comments list of a watch. */
function commentsPath(watch: Pick<Watch, "owner" | "repo" | "index">): string {
    return `${repoBase(watch)}/issues/${watch.index}/comments`;
}

/** The path of the CI statuses of a commit. */
function statusesPath(watch: Pick<Watch, "owner" | "repo">, sha: string): string {
    return `${repoBase(watch)}/commits/${sha}/statuses?limit=${PAGE_SIZE}`;
}

/** The durable key of one finding of a watch. */
function findingKey(
    watch: Pick<Watch, "owner" | "repo" | "index">,
    kind: Finding["kind"],
    id: number,
): string {
    return `gitea-watch-${watch.owner}-${watch.repo}-${watch.index}-${kind}-${id}`;
}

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
    const end = endReason(watch, Date.now());
    if (end !== undefined) {
        await endWatch(watch, end);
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
    const message = `Gitea pull request ${watch.owner}/${watch.repo}#${watch.index} on ${oneLine(watch.host)}\nThe watch ended: ${oneLine(reason)}. It sent ${watch.messages} message(s).`;
    await deliver(watch, `gitea-watch-${watch.id}-end`, defangText(message));
}

const inFlight = new Set<string>();

/** One look at a time for each watch: a look that overlaps a running look of the same watch returns at once. */
export async function look(id: string): Promise<void> {
    if (inFlight.has(id)) {
        return;
    }
    inFlight.add(id);
    try {
        await lookOnce(id);
    } finally {
        inFlight.delete(id);
    }
}

async function lookOnce(id: string): Promise<void> {
    const read = readSettings();
    if (!read.ok) {
        return;
    }
    const settings = read.settings;
    const watches = await readState();
    const watch = watches.find((each) => each.id === id);
    if (watch === undefined) {
        disarm(id);
        return;
    }
    if (watch.host !== settings.host) {
        await fail(watch, `the configured instance is ${settings.host}, not ${watch.host}`);
        return;
    }
    try {
        const base = repoBase(watch);
        const pull = await gitea<PullRequest>(settings, `${base}/pulls/${watch.index}`);
        const merged = pull.merged === true;
        if (merged || pull.state === "closed") {
            watch.state = merged ? "merged" : "closed";
            await endWatch(watch, merged ? "the pull request was merged" : "the pull request was closed");
            return;
        }
        watch.state = "open";

        const sha = pull.head?.sha;
        const validSha = typeof sha === "string" && /^[0-9a-f]{7,64}$/i.test(sha) ? sha : undefined;
        const statuses =
            validSha === undefined ? [] : await gitea<CommitStatus[]>(settings, statusesPath(watch, validSha));
        const comments = await giteaList<IssueComment>(
            settings,
            commentsPath(watch),
            watch.startedAt,
            (comment) => comment.created_at,
        );
        const reviews = await giteaList<Review>(
            settings,
            reviewsPath(watch),
            watch.startedAt,
            (review) => review.submitted_at,
            {
                isCandidate: (review) => verdictState(normalizedState(review.state)) !== undefined,
                firstPage404IsEmpty: true,
            },
        );
        const allowed = await allowedLogins(watch, settings);
        watch.failures = 0;

        const { findings, ignoredStatusIds, ignoredCommentIds, ignoredReviewIds } = findingsOf({
            statuses,
            comments,
            reviews,
            toldStatusIds: watch.toldStatusIds,
            toldCommentIds: watch.toldCommentIds,
            toldReviewIds: watch.toldReviewIds,
            allowed,
            startedAt: watch.startedAt,
        });
        watch.toldStatusIds = [...watch.toldStatusIds, ...ignoredStatusIds];
        watch.toldCommentIds = [...watch.toldCommentIds, ...ignoredCommentIds];
        watch.toldReviewIds = [...watch.toldReviewIds, ...ignoredReviewIds];
        for (const finding of findings) {
            if (watch.messages >= MAX_MESSAGES) {
                break;
            }
            const key = findingKey(watch, finding.kind, finding.id);
            const result = await deliver(watch, key, payloadFor(watch, finding, settings.url));
            if (result === "kept") {
                continue;
            }
            if (finding.kind === "status") {
                watch.toldStatusIds = [...watch.toldStatusIds, finding.id];
            } else if (finding.kind === "comment") {
                watch.toldCommentIds = [...watch.toldCommentIds, finding.id];
            } else {
                watch.toldReviewIds = [...watch.toldReviewIds, finding.id];
            }
            if (result === "sent") {
                watch.messages += 1;
                watch.lastNewAt = Date.now();
                if (watch.messages >= MAX_MESSAGES) {
                    break;
                }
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

/** The token that core hides, and the way to stop hiding it. */
let hiddenToken = "";
let unhide: (() => void) | undefined;

/**
 * Hides the token, so that it cannot reach a transcript or a log line by accident. A failed hide still keeps the
 * token out of every message and error, because the module never includes it.
 */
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
    } catch {}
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
            const names = read.missing.join(" and ");
            const phrase = read.missing.length === 1 ? `the setting ${names} is` : `the settings ${names} are`;
            throw new Error(
                `gitea-watch cannot start: ${phrase} not set. Set it in Menu → Extensions → gitea-watch.`,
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
            toldReviewIds: [],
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
                    text: `Watching ${watch.host}/${watch.owner}/${watch.repo}#${watch.index} every ${settings.pollMinutes} minute(s). This session gets a message for each new CI status, each new comment from the owner of the repository, a collaborator, or the account of the token, and each submitted review whatever its reviewer. Existing items are ignored. The watch ends when the pull request is merged or closed, after ${MAX_MESSAGES} messages, after two weeks with nothing new, or after ${MAX_FAILURES} failed looks. The command /gitea-watch lists the watches and stops one.`,
                },
            ],
        };
    },
});

/**
 * Creates the extension. The inbox (0.29.0), the settings (0.22.0), and the folder of a session (0.28.0) are needed;
 * an older server gets the extension and nothing else.
 */
export default function createGiteaWatch(host: Host, web: Web): ReturnType<typeof defineExtension> {
    currentHost.host = host;
    currentWeb.web = web;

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
            description: "The http or https base URL of the Gitea instance, for example https://git.ai2iu.com.",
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
            description: "How often the module reads the pull request, its CI, its comments, and its reviews.",
            type: "number",
            default: 5,
            min: 1,
            max: 35791,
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
