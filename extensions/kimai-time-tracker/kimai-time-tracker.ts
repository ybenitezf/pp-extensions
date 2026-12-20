/**
 * Books the time of Pi Pocket sessions into the owner's self-hosted Kimai as timesheet entries.
 *
 * What it does: it listens to runs and messages, measures the activity of each session, and books one Kimai
 * timesheet entry per activity block, with the repository, the branch, and the FIZZY card and Gitea issue
 * references of the block as the description. One owner route answers the day's digest, at
 * /api/x/kimai-time-tracker/digest, and a browser part gives the owner a rail button and a digest panel. It
 * installs no tool and no command.
 *
 * What it tracks: only sessions whose working folder is a git repository with a remote under the `ai2iu`
 * organization on `git.ai2iu.com`. Every other folder produces no record. To find them, the module runs `git`
 * on the server. It talks HTTPS to Kimai (the owner's `kimai_url`, by default https://tracking.ai2iu.com) as the
 * owner, and only timesheet fields leave the machine: begin, end, project, activity, and the description. The
 * Kimai token is a secret setting (`kimai_token`) and never leaves the server.
 *
 * `dry_run` is on by default: the module records what it would post, with the same fields, in its day documents,
 * and posts nothing until the owner turns that setting off.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    defineDoc,
    defineDocFamily,
    defineExtension,
    hook,
    ToolTask,
} from "@earendil-works/pi-durable";
import type { ConversationId, DocumentReader, HookApi, TaskId, ToolHookCall, Tx } from "@earendil-works/pi-durable";
import type { AskAnswer, AskRequest, Host, Web, WebRequest } from "./_pocket.d.ts";

// ─── The repository-to-project table (spec: the mapping rule (c)) ────────────────────────────────────────────

const DEFAULT_PROJECT = "Ai2iu-OCR-MVP";
const REPO_PROJECTS: Record<string, string> = {
    "api-gateway": "Ai2iu-OCR-MVP",
    "ai-api-core": "Ai2iu-OCR-MVP",
    "ocr-api": "Ai2iu-OCR-MVP",
    "ai-event-flow-orchestrator": "Ai2iu-OCR-MVP",
    "event-manager": "Ai2iu-OCR-MVP",
    "infraestructure": "Ai2iu-Infrastructure",
    "infraestructure-aws": "Ai2iu-Infrastructure",
    "api-validate-files": "Ai2iu-Infrastructure",
    "valkey-backup-sidecar": "Ai2iu-Infrastructure",
    "ai2pm": "Ai2iu-Infrastructure",
};

// ─── The 2 durable documents ─────────────────────────────────────────────────────────────────────────────────

type BlockState = "open" | "buffered" | "queued" | "posted" | "dry";

type Block = {
    /** Stable id of the block: session and begin time. Also the idempotency key of its Kimai entry. */
    id: string;
    session: number;
    repo: string;
    branch: string;
    begin: number;
    end: number;
    refs: string[];
    state: BlockState;
    project?: string;
    activity?: string;
    note?: string;
    description?: string;
    kimaiId?: number;
};

type DayValue = { blocks: Block[]; failedNotice?: string };

const DayDoc = defineDocFamily<DayValue, string>({
    kind: "x.kimai-time-tracker.day",
    version: 1,
    scope: "session",
    family: true,
    checkpointWhen: () => true,
    initial: (_day: string) => ({ blocks: [] }),
});

type IdsValue = {
    projects: { id: number; name: string }[];
    activities: { id: number; name: string; project: number | null; visible: boolean }[];
    at: number;
};

const IdsDoc = defineDoc<IdsValue>({
    kind: "x.kimai-time-tracker.ids",
    version: 1,
    scope: "session",
    checkpointWhen: () => true,
    initial: () => ({ projects: [], activities: [], at: 0 }),
});

// The web and host of this version, set while the module loads and read by the hook and the route.
let currentHost: Host | undefined;
let currentWeb: Web | undefined;

/**
 * Whether this server can show a question card: `host.ask` exists, and its `AskField` can carry `choices`
 * and `other` (Pi Pocket 0.27 or later). On an older server the module asks nothing and books as today.
 */
function askReady(): boolean {
    const host = currentHost;
    if (typeof host?.ask !== "function") {
        return false;
    }
    const version = /^(\d+)\.(\d+)/.exec(String(host.pocketVersion ?? ""));
    return version !== null && (Number(version[1]) > 0 || Number(version[2]) >= 27);
}

// ─── Settings ──────────────────────────────────────────────────────────────────────────────────────────────

type KimaiSettings = {
    url: string;
    token: string;
    gapMinutes: number;
    minMinutes: number;
    dry: boolean;
    tz: string;
};

/** The 6 settings, with their defaults. `undefined` while url or token is not set: capture nothing, call nothing. */
function readSettings(): KimaiSettings | undefined {
    const web = currentWeb;
    if (web === undefined || typeof web.setting !== "function") {
        return undefined;
    }
    const url = web.setting("kimai_url");
    const token = web.setting("kimai_token");
    if (
        typeof url !== "string" ||
        typeof token !== "string" ||
        url.trim() === "" ||
        token === ""
    ) {
        return undefined;
    }
    const minutes = (name: string, dflt: number): number => {
        const value = web.setting(name);
        return typeof value === "number" && value >= 1 ? value : dflt;
    };
    return {
        url: url.trim().replace(/\/+$/, ""),
        token,
        gapMinutes: minutes("gap_minutes", 10),
        minMinutes: minutes("min_block_minutes", 15),
        dry: web.setting("dry_run") !== false,
        tz: zone(web.setting("tz")),
    };
}

/** An IANA zone name, or `local` for the server's own zone: the default, and the answer to an empty value. */
function zone(value: unknown): string {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : "local";
}

// ─── The billable check (task 2.1) ──────────────────────────────────────────────────────────────────────────

const run = promisify(execFile);
const AI2IU_REMOTE = /git\.ai2iu\.com[\/:]ai2iu\/(\S+?)(?:\.git)?(?=\s|$)/;
const repoByFolder = new Map<string, { repo: string; branch: string } | null>();

/**
 * A folder is billable when a remote URL matches `git.ai2iu.com[/:]ai2iu/`. The repository name is the segment
 * after `ai2iu/` without `.git`; the branch comes from `git branch --show-current`. The verdict is cached per
 * folder path: it is a derivation, not tracked time, so a restart recomputes it without loss. Exported so a
 * check can call it.
 */
export async function repoAt(cwd: string): Promise<{ repo: string; branch: string } | undefined> {
    if (repoByFolder.has(cwd)) {
        return repoByFolder.get(cwd) ?? undefined;
    }
    let info: { repo: string; branch: string } | null = null;
    try {
        const remotes = await run("git", ["-C", cwd, "remote", "-v"], { timeout: 5000 });
        const match = AI2IU_REMOTE.exec(String(remotes.stdout));
        if (match !== null) {
            const branch = await run("git", ["-C", cwd, "branch", "--show-current"], { timeout: 5000 });
            info = { repo: match[1], branch: String(branch.stdout).trim() };
        }
    } catch {
        info = null;
    }
    repoByFolder.set(cwd, info);
    return info ?? undefined;
}

// ─── Evidence extraction (task 2.2) ─────────────────────────────────────────────────────────────────────────

/**
 * The references of a session's text: `FIZZY-<number>` cards, Gitea issue references `repo#42`, and a bare
 * `#42` in the repository's context, which becomes `repo#42`. Exported so a check can call it.
 */
export function extractRefs(branch: string, texts: readonly string[], repo: string): string[] {
    const corpus = `${branch}\n${texts.join("\n")}`;
    const refs: string[] = [];
    const seen = new Set<string>();
    const add = (ref: string): void => {
        if (!seen.has(ref)) {
            seen.add(ref);
            refs.push(ref);
        }
    };
    for (const match of corpus.matchAll(/\bFIZZY-(\d+)\b/g)) {
        add(`FIZZY-${match[1]}`);
    }
    for (const match of corpus.matchAll(/(?:^|[^A-Za-z0-9_.-])([A-Za-z0-9][A-Za-z0-9_.-]*)#(\d+)\b/g)) {
        add(`${match[1]}#${match[2]}`);
    }
    for (const match of corpus.matchAll(/(?:^|[^A-Za-z0-9_.-])#(\d+)\b/g)) {
        add(`${repo}#${match[1]}`);
    }
    return refs;
}

// ─── In-memory capture state (never written from a listener: listeners have no commit) ──────────────────────

const MAX_CONVERSATIONS = 2000;
const MAX_TEXTS = 100;
const convToSession = new Map<number, number>();
const sessionTicks = new Map<number, number[]>();
const sessionTexts = new Map<number, { at: number; text: string }[]>();
// The blocks whose posting runs right now, so two writers never post the same block twice.
const postingLock = new Set<string>();
let idsStale = false;
let lastFoldDay = "";

function mapConversation(conversationId: number, session: number): void {
    if (conversationId !== session) {
        convToSession.set(conversationId, session);
    }
    if (convToSession.size > MAX_CONVERSATIONS) {
        const oldest = convToSession.keys().next().value;
        if (typeof oldest === "number") {
            convToSession.delete(oldest);
        }
    }
}

function sessionOf(conversationId: number): number {
    return convToSession.get(conversationId) ?? conversationId;
}

function tick(session: number, at: number): void {
    const ticks = sessionTicks.get(session);
    if (ticks === undefined) {
        sessionTicks.set(session, [at]);
    } else {
        ticks.push(at);
    }
}

function note(session: number, at: number, text: string): void {
    const texts = sessionTexts.get(session) ?? [];
    texts.push({ at, text: text.slice(0, 2000) });
    if (texts.length > MAX_TEXTS) {
        texts.splice(0, texts.length - MAX_TEXTS);
    }
    sessionTexts.set(session, texts);
}

function dropSession(session: number): void {
    const mappedSession = sessionOf(session);
    sessionTicks.delete(session);
    sessionTexts.delete(session);
    sessionQuestions.delete(session);
    sessionQuestions.delete(mappedSession);
    convToSession.delete(session);
    for (const [conversation, mapped] of convToSession) {
        if (mapped === session) {
            sessionQuestions.delete(mapped);
            convToSession.delete(conversation);
        }
    }
}

// ─── The question card's per-session state, in memory only ────────────────────────────────────────────────

type SessionAnswer = "tracking" | "not-billable" | { ref: string };
type SessionQuestion = { state: "waiting" } | { state: "answered"; answer: SessionAnswer };

/**
 * The question state of each session, kept in memory only: `host.ask` values are never written to a memo or a
 * document, and a restart drops them so held blocks book by rules (b) to (d) at the day flush.
 */
const sessionQuestions = new Map<number, SessionQuestion>();

/** A block is held while its session's question card waits; the day-end flush ignores the hold. */
export function holdBlock(question: SessionQuestion | undefined, dayEnded: boolean): boolean {
    return question?.state === "waiting" && !dayEnded;
}

/** True after the person answered "Not billable this session". */
function isNotBillable(session: number): boolean {
    const question = sessionQuestions.get(session);
    return question?.state === "answered" && question.answer === "not-billable";
}

/**
 * Whether a block stays in the day document: a not-billable answer removes the session's blocks that have not
 * posted, so they post nothing and make no dry-run record. Exported so a check can call it.
 */
export function blockRemains(block: Block, question: SessionQuestion | undefined): boolean {
    const notBillable = question?.state === "answered" && question.answer === "not-billable";
    return !notBillable || block.state === "posted";
}

/** The typed reference of an answered card, if the person typed one. */
function typedRef(session: number): string | undefined {
    const question = sessionQuestions.get(session);
    if (question?.state !== "answered" || typeof question.answer !== "object") {
        return undefined;
    }
    return question.answer.ref;
}

// ─── Days and times ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The key of a day document: the day of an activity time in the owner's zone, `tz` (an IANA name, or `local` for
 * the server's own zone). Exported so a check can call it.
 */
export function dayKey(ms: number, tz = "local"): string {
    if (tz !== "local") {
        try {
            const parts = new Intl.DateTimeFormat("en-US", {
                timeZone: tz,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
            }).formatToParts(ms);
            const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
            return `${part("year")}-${part("month")}-${part("day")}`;
        } catch {
            // Intl refuses a zone name that is not IANA: the day key stays the server's day.
        }
    }
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Kimai takes a local datetime without a timezone and reads it in the user's timezone. */
function kimaiTime(ms: number): string {
    const d = new Date(ms);
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The same time of day: Kimai gives a local time back, with or without a zone offset, and both name one instant. */
function sameBegin(value: unknown, begin: number): boolean {
    const text = String(value ?? "");
    return text.replace(" ", "T").slice(0, 19) === kimaiTime(begin) || new Date(text).getTime() === begin;
}

// ─── The Kimai REST client ──────────────────────────────────────────────────────────────────────────────────

const KIMAI_TIMEOUT_MS = 15_000;

async function kimai<T>(s: KimaiSettings, path: string, init?: { method?: string; body?: string }): Promise<T | undefined> {
    const response = await fetch(`${s.url}${path}`, {
        method: init?.method ?? "GET",
        body: init?.body,
        // shortcut: Kimai 2.61 answers 403 to the old X-AUTH headers; only Bearer works. Keep Bearer when Kimai drops it.
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` },
        signal: AbortSignal.timeout(KIMAI_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`Kimai ${path} answered ${response.status}`);
    }
    const text = await response.text();
    if (text === "") {
        return undefined;
    }
    return JSON.parse(text) as T;
}

/** A Kimai collection, paged through with a large page size. */
async function kimaiRows(s: KimaiSettings, path: string): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= 50; page += 1) {
        const part = await kimai<unknown>(s, `${path}${path.includes("?") ? "&" : "?"}page=${page}&size=100`);
        if (!Array.isArray(part)) {
            break;
        }
        rows.push(...(part as Record<string, unknown>[]));
        if (part.length < 100) {
            break;
        }
    }
    return rows;
}

// ─── The mapping rules (task 4.1) ──────────────────────────────────────────────────────────────────────────

type Mapping = {
    projectId: number;
    projectName: string;
    activityId: number;
    activityName: string;
    note?: string;
    rule: "a" | "b" | "c" | "d";
};

function projectNamed(ids: IdsValue, name: string): { id: number; name: string } | undefined {
    return ids.projects.find((p) => p.name === name);
}

function firstActivityOf(ids: IdsValue, projectId: number): { id: number; name: string } | undefined {
    return ids.activities.find((a) => a.visible && a.project === projectId);
}

/** Resolves a FIZZY card or Gitea issue reference with the project of rule (a) or (b). */
function resolveRef(ids: IdsValue, repo: string, ref: string): Mapping | undefined {
    if (/^FIZZY-\d+$/.test(ref)) {
        const card = ids.activities.find((a) => a.visible && a.name.includes(ref));
        if (card === undefined) {
            return undefined;
        }
        const project =
            card.project === null
                ? projectNamed(ids, REPO_PROJECTS[repo] ?? DEFAULT_PROJECT)
                : ids.projects.find((p) => p.id === card.project);
        if (project === undefined) {
            return undefined;
        }
        return {
            projectId: project.id,
            projectName: project.name,
            activityId: card.id,
            activityName: card.name,
            rule: "a",
        };
    }
    const issue = /#(\d+)$/.exec(ref);
    if (issue === null) {
        return undefined;
    }
    const tableProject = REPO_PROJECTS[repo];
    const tableId = tableProject === undefined ? undefined : projectNamed(ids, tableProject)?.id;
    if (tableId === undefined) {
        return undefined;
    }
    const found = ids.activities.find(
        (a) => a.visible && a.project === tableId && a.name.includes(`#${issue[1]}`),
    );
    if (found === undefined) {
        return undefined;
    }
    return {
        projectId: tableId,
        projectName: tableProject!,
        activityId: found.id,
        activityName: found.name,
        rule: "b",
    };
}

/**
 * The fixed order of the spec: (a′) the card or issue that the person typed into the session's question card,
 * (a) a FIZZY card reference, (b) a Gitea issue reference of the repository's project, (c) the repository
 * table, (d) any available activity of the table's project, or of the default project for an unknown
 * repository, with the no-card note. A rule that resolves nothing falls through.
 */
export function mapBlock(ids: IdsValue, block: Block, reference?: string): Mapping | undefined {
    // (a′) the typed answer: the same resolution as a FIZZY card or a Gitea issue reference.
    if (reference !== undefined) {
        const typed = resolveRef(ids, block.repo, reference);
        if (typed !== undefined) {
            return typed;
        }
    }

    // (a) a FIZZY card reference: the activity whose name carries it.
    for (const ref of block.refs) {
        if (/^FIZZY-\d+$/.test(ref)) {
            const card = resolveRef(ids, block.repo, ref);
            if (card !== undefined) {
                return card;
            }
        }
    }

    const tableProject = REPO_PROJECTS[block.repo];
    const tableId = tableProject === undefined ? undefined : projectNamed(ids, tableProject)?.id;

    // (b) a Gitea issue reference: an activity of the repository's project whose name carries it.
    for (const ref of block.refs) {
        if (/#\d+$/.test(ref)) {
            const issue = resolveRef(ids, block.repo, ref);
            if (issue !== undefined) {
                return issue;
            }
        }
    }

    // (c) the repository table: the activity named like the repository in that project, else its first activity.
    if (tableId !== undefined) {
        const like = ids.activities.find(
            (a) => a.visible && a.project === tableId && a.name.toLowerCase().includes(block.repo.toLowerCase()),
        );
        const found = like ?? firstActivityOf(ids, tableId);
        if (found !== undefined) {
            return {
                projectId: tableId,
                projectName: tableProject!,
                activityId: found.id,
                activityName: found.name,
                rule: "c",
            };
        }
    }

    // (d) the fallback: any available activity of the table's project, or of the default project, with the note.
    const fallback = projectNamed(ids, tableProject ?? DEFAULT_PROJECT);
    if (fallback === undefined) {
        return undefined;
    }
    const found = firstActivityOf(ids, fallback.id) ?? ids.activities.find((a) => a.visible && a.project === null);
    if (found === undefined) {
        return undefined;
    }
    return {
        projectId: fallback.id,
        projectName: fallback.name,
        activityId: found.id,
        activityName: found.name,
        note: "no card matched",
        rule: "d",
    };
}

/**
 * True when a block would book by rule (c) or (d): no card or issue reference of the session resolves first.
 * Exported so a check can call it.
 */
export function needsQuestion(ids: IdsValue, block: Block): boolean {
    const rule = mapBlock(ids, block)?.rule;
    return rule !== "a" && rule !== "b";
}

/**
 * The entry's description: the repository, the branch, the typed reference (when any), and the block's
 * references, plus the no-card note. A typed reference is passed here, not added to the block's stored refs.
 * Exported so a check can call it.
 */
export function describe(block: Block, mapping: Mapping, reference?: string): string {
    const refs = [...new Set([...(reference === undefined ? [] : [reference]), ...block.refs])].join(", ");
    return `[kimai-time-tracker] ${block.repo} @ ${block.branch}${refs === "" ? "" : ` — ${refs}`}${mapping.note === undefined ? "" : ` (${mapping.note})`}`.slice(0, 250);
}

/**
 * The mapping and description of a block's booking: the dry-run record and the Kimai entry carry the same
 * activity and description. Exported so a check can call it.
 */
export function booking(
    ids: IdsValue,
    block: Block,
    reference?: string,
): { mapping: Mapping; description: string } | undefined {
    const mapping = mapBlock(ids, block, reference);
    return mapping === undefined ? undefined : { mapping, description: describe(block, mapping, reference) };
}

// ─── The two writers: the hook's task runtime, and a digest request ─────────────────────────────────────────

/** A commit context, as both writers give it. */
type Ctx = Parameters<HookApi["memo"]>[2];

/** The runtime that Pi Durable passes to each hook beyond the public `HookApi` type: it also has `commit`. */
type HookRuntime = HookApi & {
    commit?(change: (tx: Tx, current: unknown) => Promise<void> | void, context: Ctx): Promise<void>;
};

type Intent = {
    day: string;
    block: string;
    begin: string;
    end: string;
    project: number;
    activity: number;
    description: string;
};

type Writer = {
    readDay(day: string): Promise<Readonly<DayValue> | undefined>;
    readIds(): Promise<Readonly<IdsValue> | undefined>;
    changeDay<T>(day: string, apply: (doc: DayValue) => T): Promise<T>;
    changeIds<T>(apply: (ids: IdsValue) => T): Promise<T>;
    memoIntent(intent: Intent): Promise<void>;
};

function hookWriter(api: HookRuntime, context: Ctx): Writer {
    const commit = api.commit;
    return {
        readDay: (day) => api.snapshot(DayDoc, day, context),
        readIds: () => api.snapshot(IdsDoc, context),
        changeDay: async <T>(day: string, apply: (doc: DayValue) => T): Promise<T> => {
            let out: T | undefined;
            await commit!(
                async (tx) => {
                    out = apply(await tx.doc(DayDoc, day, day));
                    return undefined;
                },
                context,
            );
            return out as T;
        },
        changeIds: async <T>(apply: (ids: IdsValue) => T): Promise<T> => {
            let out: T | undefined;
            await commit!(
                async (tx) => {
                    out = apply(await tx.doc(IdsDoc));
                    return undefined;
                },
                context,
            );
            return out as T;
        },
        memoIntent: async (intent) => {
            // A name per block: a memo keeps the first candidate it gets, so one name for every block would keep
            // only the first block's intent.
            await api.memo(`kimai-intent.${intent.block}`, intent, context);
        },
    };
}

function routeWriter(request: WebRequest): Writer {
    return {
        readDay: (day) => request.snapshot(DayDoc, day, request.context),
        readIds: () => request.snapshot(IdsDoc, request.context),
        changeDay: <T>(day: string, apply: (doc: DayValue) => T): Promise<T> =>
            request.commit(async (tx) => apply(await tx.doc(DayDoc, day, day))),
        changeIds: <T>(apply: (ids: IdsValue) => T): Promise<T> =>
            request.commit(async (tx) => apply(await tx.doc(IdsDoc))),
        // A request has no memo. A block that a crash left queued is covered by the read-back reconcile.
        memoIntent: async () => {},
    };
}

// ─── Ids resolution, posting, and notices (tasks 4.1 to 4.3, 5.2) ──────────────────────────────────────────

async function resolveIds(writer: Writer, s: KimaiSettings): Promise<IdsValue> {
    const cached = await writer.readIds();
    if (cached !== undefined && cached.projects.length > 0 && !idsStale) {
        return cached;
    }
    const projects = (await kimaiRows(s, "/api/projects"))
        .map((p) => ({ id: Number(p.id), name: String(p.name ?? "") }))
        .filter((p) => Number.isInteger(p.id) && p.id > 0 && p.name !== "");
    const activities = (await kimaiRows(s, "/api/activities"))
        .map((a) => ({
            id: Number(a.id),
            name: String(a.name ?? ""),
            project: a.project === null || a.project === undefined ? null : Number(a.project),
            visible: a.visible === undefined ? true : Boolean(a.visible),
        }))
        .filter((a) => Number.isInteger(a.id) && a.id > 0 && a.name !== "");
    if (projects.length === 0) {
        throw new Error("no Kimai projects came back");
    }
    idsStale = false;
    const value = { projects, activities, at: Date.now() };
    await writer.changeIds((ids) => {
        ids.projects = value.projects;
        ids.activities = value.activities;
        ids.at = value.at;
    });
    return value;
}

/** A retry may have landed in Kimai before the posted marker was committed: adopt the match instead of posting again. */
async function findEntry(
    s: KimaiSettings,
    block: Block,
    mapping: Mapping,
    description: string,
): Promise<number | undefined> {
    const begin = new Date(block.begin);
    begin.setHours(0, 0, 0, 0);
    const end = new Date(block.end);
    end.setHours(23, 59, 59, 999);
    const rows = await kimaiRows(
        s,
        `/api/timesheets?begin=${encodeURIComponent(kimaiTime(begin.getTime()))}&end=${encodeURIComponent(kimaiTime(end.getTime()))}`,
    );
    for (const row of rows) {
        if (
            Number(row.project) === mapping.projectId &&
            Number(row.activity) === mapping.activityId &&
            String(row.description ?? "") === description &&
            sameBegin(row.begin, block.begin)
        ) {
            return Number(row.id);
        }
    }
    return undefined;
}

async function postBlock(writer: Writer, s: KimaiSettings, day: string, block: Block): Promise<void> {
    const ids = await resolveIds(writer, s);
    const reference = typedRef(block.session);
    const booked = booking(ids, block, reference);
    if (booked === undefined) {
        throw new Error(`no Kimai project or activity for ${block.repo}`);
    }
    const found = booked.mapping;
    const description = booked.description;

    if (s.dry) {
        await writer.changeDay(day, (doc) => {
            const b = doc.blocks.find((c) => c.id === block.id);
            if (b !== undefined && b.state === "queued") {
                b.state = "dry";
                b.project = found.projectName;
                b.activity = found.activityName;
                b.note = found.note;
                b.description = description;
            }
        });
        return;
    }

    const existing = await findEntry(s, block, found, description);
    if (existing !== undefined) {
        await markPosted(writer, day, block.id, found, description, existing);
        return;
    }

    // The intent memo before the POST: a replay of this task finds it and never posts a second time blindly.
    await writer.memoIntent({
        day,
        block: block.id,
        begin: kimaiTime(block.begin),
        end: kimaiTime(block.end),
        project: found.projectId,
        activity: found.activityId,
        description,
    });
    const created = await kimai<Record<string, unknown>>(s, "/api/timesheets", {
        method: "POST",
        body: JSON.stringify({
            begin: kimaiTime(block.begin),
            end: kimaiTime(block.end),
            project: found.projectId,
            activity: found.activityId,
            description,
        }),
    });
    await markPosted(writer, day, block.id, found, description, Number(created?.id));
}

async function markPosted(
    writer: Writer,
    day: string,
    blockId: string,
    found: Mapping,
    description: string,
    kimaiId: number,
): Promise<void> {
    await writer.changeDay(day, (doc) => {
        const b = doc.blocks.find((c) => c.id === blockId);
        if (b !== undefined && (b.state === "queued" || b.state === "posted")) {
            b.state = "posted";
            b.project = found.projectName;
            b.activity = found.activityName;
            b.note = found.note;
            b.description = description;
            if (Number.isInteger(kimaiId) && kimaiId > 0) {
                b.kimaiId = kimaiId;
            }
        }
    });
}

/** 1 notice for the day's first posting failure: the block stays queued and is retried on the next write. */
async function noticeFailure(writer: Writer, day: string, error: unknown): Promise<void> {
    const message = `kimai-time-tracker: a timesheet entry stayed queued: ${error instanceof Error ? error.message : String(error)}`;
    try {
        await writer.changeDay(day, (doc) => {
            if (doc.failedNotice === undefined) {
                doc.failedNotice = message;
                if (typeof currentHost?.notice === "function") {
                    currentHost.notice("error", message);
                }
            }
        });
    } catch {
        // The notice is best effort; the block stays queued either way.
    }
}

async function processQueuedDay(writer: Writer, s: KimaiSettings, day: string, dayEnded = false): Promise<void> {
    const doc = await writer.readDay(day);
    let blocks = doc?.blocks ?? [];
    // A not-billable answer removes the session's held blocks before they post or make a dry-run record.
    if (blocks.some((b) => !blockRemains(b, sessionQuestions.get(b.session)))) {
        await writer.changeDay(day, (d) => {
            d.blocks = d.blocks.filter((b) => blockRemains(b, sessionQuestions.get(b.session)));
        });
        blocks = blocks.filter((b) => blockRemains(b, sessionQuestions.get(b.session)));
    }
    const queued = blocks.filter((b) => b.state === "queued");
    for (const block of queued) {
        if (
            postingLock.has(block.id) ||
            isNotBillable(block.session) ||
            holdBlock(sessionQuestions.get(block.session), dayEnded)
        ) {
            continue;
        }
        postingLock.add(block.id);
        try {
            await postBlock(writer, s, day, block);
        } catch (error) {
            await noticeFailure(writer, day, error);
        } finally {
            postingLock.delete(block.id);
        }
    }
}

/** Closes the open blocks of an ended day and flushes its buffer; a running day only retries its queued blocks. */
async function flushDay(writer: Writer, s: KimaiSettings, day: string): Promise<void> {
    const doc = await writer.readDay(day);
    if (doc === undefined) {
        return;
    }
    const ended = day !== dayKey(Date.now(), s.tz);
    const pending = doc.blocks.some(
        (b) => b.state === "queued" || (ended && (b.state === "open" || b.state === "buffered")),
    );
    if (!pending) {
        return;
    }
    const minMs = s.minMinutes * 60_000;
    await writer.changeDay(day, (d) => {
        for (const b of d.blocks) {
            if (b.state === "open" && ended) {
                b.state = b.end - b.begin < minMs ? "buffered" : "queued";
            } else if (b.state === "buffered" && ended) {
                // The day has ended: even a short block posts, so no tracked time of the day is lost.
                b.state = "queued";
            }
        }
    });
    // The day-end flush ignores the question hold: an unanswered card books by rules (c) and (d).
    await processQueuedDay(writer, s, day, ended);
}

// ─── The fold: the afterTool hook is the durable writer (tasks 3.1 to 3.3) ─────────────────────────────────

function refsFor(session: number, since: number, branch: string, repo: string): string[] {
    const texts = sessionTexts.get(session) ?? [];
    return extractRefs(branch, texts.filter((t) => t.at >= since).map((t) => t.text), repo);
}

async function fold(call: ToolHookCall, api: HookRuntime, context: Ctx): Promise<void> {
    const s = readSettings();
    const session = sessionOf(api.conversationId);
    if (s === undefined) {
        // Capture nothing and call nothing while url, user, or token is missing.
        sessionTicks.delete(session);
        return;
    }

    const now = Date.now();
    const times = sessionTicks.get(session) ?? [];
    sessionTicks.delete(session);
    times.push(now);
    try {
        note(session, now, `${call.name} ${JSON.stringify(call.arguments ?? {})}`);
    } catch {
        note(session, now, call.name);
    }

    const host = currentHost;
    if (host === undefined) {
        return;
    }
    let cwd: string;
    try {
        // The parent session's folder, fresh each call: a subagent inherits it.
        cwd = host.cwdOf(session as ConversationId);
    } catch {
        return;
    }
    const info = await repoAt(cwd);
    if (info === undefined) {
        // Not an Ai2iu repository: no activity, no block, no entry.
        return;
    }

    const day = dayKey(now, s.tz);
    const writer = hookWriter(api, context);
    if (lastFoldDay !== day) {
        // The first fold after a load or a day change flushes the days before.
        lastFoldDay = day;
        for (const back of [1, 2]) {
            await flushDay(writer, s, dayKey(now - back * 86_400_000, s.tz));
        }
    }

    const gapMs = s.gapMinutes * 60_000;
    const minMs = s.minMinutes * 60_000;
    const notBillable = isNotBillable(session);
    if (!notBillable) {
        await writer.changeDay(day, (doc) => {
            let open = doc.blocks.find((b) => b.state === "open" && b.session === session);
            for (const at of times) {
                if (open !== undefined && at - open.end > gapMs) {
                    open.state = open.end - open.begin < minMs ? "buffered" : "queued";
                    open = undefined;
                }
                if (open === undefined) {
                    open = {
                        id: `${session}:${at}`,
                        session,
                        repo: info.repo,
                        branch: info.branch,
                        begin: at,
                        end: at,
                        refs: [],
                        state: "open",
                    };
                    doc.blocks.push(open);
                } else {
                    open.end = at;
                }
            }
            if (open !== undefined) {
                open.refs = refsFor(session, open.begin, open.branch, open.repo);
            }
        });
    }

    await askIfNeeded(call, api, writer, s, day, session);
    await processQueuedDay(writer, s, day);
}

// ─── The question card (tasks 2.1 and 2.2) ─────────────────────────────────────────────────────────────────

/**
 * Reads a typed answer as a reference: `FIZZY-142`, a bare `142`, a FIZZY card link, `#42`, `repo#42`, or a
 * Gitea issue link, else `undefined`. Exported so a check can call it.
 */
export function parseAnswer(value: string, repo: string): string | undefined {
    const text = String(value ?? "").trim();
    if (text === "") {
        return undefined;
    }
    const fizzy = /\bFIZZY-(\d+)\b/i.exec(text);
    if (fizzy !== null) {
        return `FIZZY-${fizzy[1]}`;
    }
    const repoIssue = /^([A-Za-z0-9][A-Za-z0-9_.-]*)#(\d+)$/.exec(text);
    if (repoIssue !== null) {
        return `${repoIssue[1]}#${repoIssue[2]}`;
    }
    const bareIssue = /^#(\d+)$/.exec(text);
    if (bareIssue !== null) {
        return `${repo}#${bareIssue[1]}`;
    }
    const issueLink = /\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/issues\/(\d+)\b/i.exec(text);
    if (issueLink !== null) {
        return `${issueLink[1]}#${issueLink[2]}`;
    }
    const looseIssue = /\/issues\/(\d+)\b/i.exec(text);
    if (looseIssue !== null) {
        return `${repo}#${looseIssue[1]}`;
    }
    const cardLink = /\/cards\/(\d+)\b/i.exec(text);
    if (cardLink !== null) {
        return `FIZZY-${cardLink[1]}`;
    }
    const bareNumber = /^(\d+)$/.exec(text);
    if (bareNumber !== null) {
        return `FIZZY-${bareNumber[1]}`;
    }
    return undefined;
}

/**
 * The session's question card: the 2 choice buttons, a typed answer, and an id unique while the card waits.
 * Exported so a check can call it.
 */
export function questionCard(conversationId: ConversationId, taskId: TaskId, callId: string): AskRequest {
    return {
        conversationId,
        id: `${taskId}:${callId}`,
        taskId,
        callId,
        title: "Book this session's time?",
        fields: [
            {
                name: "booking",
                label: "Book this session's time to a card or issue?",
                header: "Kimai",
                choices: [
                    { label: "Track it", description: "Book by today's rules: the repository table, or the fallback." },
                    { label: "Not billable this session", description: "Book nothing for this session." },
                ],
                other: true,
                placeholder: "Card or issue number, such as FIZZY-142 or #42",
            },
        ],
        submit: "Send",
    };
}

/** Applies the person's answer to the session in memory; the next durable writer books with it. */
function applyAnswer(session: number, answer: AskAnswer, repo: string): void {
    if (!answer.answered) {
        // A declined card counts as no answer: book by today's rules, and do not ask again.
        sessionQuestions.set(session, { state: "answered", answer: "tracking" });
        return;
    }
    const value = String(answer.values["booking"] ?? "").trim();
    if (value === "Track it") {
        sessionQuestions.set(session, { state: "answered", answer: "tracking" });
        return;
    }
    if (value === "Not billable this session") {
        sessionQuestions.set(session, { state: "answered", answer: "not-billable" });
        return;
    }
    const ref = parseAnswer(value, repo);
    if (ref === undefined) {
        // An unreadable answer is not accepted: the gate stays open and the blocks stay held.
        return;
    }
    sessionQuestions.set(session, { state: "answered", answer: { ref } });
}

/**
 * Opens the session's one question card when a closed block would book by rule (c) or (d). The hook does not
 * await the card's answer; the answer is applied at the next durable writer.
 */
async function askIfNeeded(
    call: ToolHookCall,
    api: HookRuntime,
    writer: Writer,
    s: KimaiSettings,
    day: string,
    session: number,
): Promise<void> {
    if (sessionQuestions.has(session) || !askReady()) {
        return;
    }
    const host = currentHost;
    if (host === undefined) {
        return;
    }
    const doc = await writer.readDay(day);
    const closed = (doc?.blocks ?? []).filter(
        (b) => b.session === session && (b.state === "buffered" || b.state === "queued"),
    );
    if (closed.length === 0) {
        return;
    }
    let ids: IdsValue;
    try {
        ids = await resolveIds(writer, s);
    } catch {
        // Kimai's ids are not available: no card, and posting reports the failure as it does today.
        return;
    }
    const hit = closed.find((b) => needsQuestion(ids, b));
    if (hit === undefined) {
        return;
    }
    const request = questionCard(api.conversationId, api.taskId, call.id);
    sessionQuestions.set(session, { state: "waiting" });
    try {
        // BACKGROUND_CONTEXT: the hook's own context aborts when the tool task's invocation ends.
        void host
            .ask(request, BACKGROUND_CONTEXT)
            .then(
                (answer) => {
                    if (sessionQuestions.get(session)?.state === "waiting") {
                        applyAnswer(session, answer, hit.repo);
                    }
                },
                () => {
                    if (sessionQuestions.get(session)?.state === "waiting") {
                        // A failed ask books as today, and the session is not asked again.
                        sessionQuestions.set(session, { state: "answered", answer: "tracking" });
                    }
                },
            )
            .catch(() => {
                // An answer handler never touches the session's work.
            });
    } catch {
        sessionQuestions.set(session, { state: "answered", answer: "tracking" });
    }
}

const trackerHook = hook(ToolTask, {
    afterTool: async (call, _result, api, context) => {
        const runtime = api as HookRuntime;
        if (typeof runtime.commit === "function") {
            try {
                await fold(call, runtime, context);
            } catch {
                // A failure of the tracker never touches the session's work.
            }
        }
        return undefined;
    },
});

// ─── The digest route (task 5.1) ───────────────────────────────────────────────────────────────────────────

type DigestRow = {
    project: string;
    activity: string;
    bookedMinutes: number;
    heldMinutes: number;
    heldReasons: string[];
};

export function digestRows(blocks: readonly Block[]): DigestRow[] {
    const rows = new Map<string, DigestRow>();
    for (const b of blocks) {
        if (b.state === "open") {
            continue;
        }
        const minutes = Math.round((b.end - b.begin) / 60_000);
        const project = b.project ?? "(not mapped)";
        const activity = b.activity ?? "(not mapped)";
        const key = `${project}\n${activity}`;
        let row = rows.get(key);
        if (row === undefined) {
            row = { project, activity, bookedMinutes: 0, heldMinutes: 0, heldReasons: [] };
            rows.set(key, row);
        }
        if (b.state === "posted") {
            row.bookedMinutes += minutes;
        } else {
            row.heldMinutes += minutes;
            const reason = b.state === "buffered" ? "buffered" : b.state === "dry" ? "dry-run" : "not posted yet";
            if (!row.heldReasons.includes(reason)) {
                row.heldReasons.push(reason);
            }
        }
    }
    return [...rows.values()];
}

async function digest(request: WebRequest): Promise<{ day: string; rows: DigestRow[]; notice?: string }> {
    const s = readSettings();
    const asked = request.query.get("day");
    const day =
        asked !== null && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : dayKey(Date.now(), s?.tz ?? "local");
    if (s !== undefined) {
        try {
            await flushDay(routeWriter(request), s, day);
        } catch {
            // The digest still answers; the blocks stay queued and say why.
        }
    }
    const doc = await request.snapshot(DayDoc, day, request.context);
    return { day, rows: digestRows(doc?.blocks ?? []), notice: doc?.failedNotice };
}

// ─── The module (tasks 1.1 and 1.3) ────────────────────────────────────────────────────────────────────────

export default function createKimaiTimeTracker(host: Host, web: Web) {
    // The events API, `host.cwdOf`, and settings are experimental. An older server installs nothing, stays silent.
    if (
        typeof host.on !== "function" ||
        typeof host.cwdOf !== "function" ||
        typeof web.settings !== "function"
    ) {
        // The module returns its extension even here: a module that returns nothing and adds nothing fails to load.
        return defineExtension({ name: "kimai-time-tracker" });
    }
    currentHost = host;
    currentWeb = web;

    web.settings([
        {
            name: "kimai_url",
            label: "Kimai URL",
            description: "The Kimai instance that the time is booked into.",
            type: "text",
            placeholder: "https://tracking.ai2iu.com",
        },
        {
            name: "kimai_token",
            label: "Kimai API token",
            description: "A Kimai access token (profile \u2192 API Access), sent as the Bearer token. A secret: it never leaves the server.",
            type: "text",
            secret: true,
        },
        { name: "gap_minutes", label: "Gap that splits blocks (minutes)", type: "number", default: 10, min: 1 },
        { name: "min_block_minutes", label: "Shortest posted block (minutes)", type: "number", default: 15, min: 1 },
        {
            name: "tz",
            label: "Time zone of the day key",
            description: "A day document holds the activity of one day in this zone.",
            type: "choice",
            default: "America/Havana",
            // A list of names, so that the owner never types an IANA zone by hand.
            choices: [
                { value: "local", label: "Same as server" },
                { value: "America/Havana", label: "Cuba (America/Havana)" },
                { value: "UTC", label: "UTC" },
                { value: "Europe/Madrid", label: "Spain (Europe/Madrid)" },
                { value: "America/New_York", label: "US East (America/New_York)" },
                { value: "America/Mexico_City", label: "Mexico (America/Mexico_City)" },
                { value: "Europe/Berlin", label: "Germany (Europe/Berlin)" },
            ],
        },
        {
            name: "dry_run",
            label: "Dry run (record, post nothing)",
            description: "On: the module records what it would post and posts nothing.",
            type: "boolean",
            default: true,
        },
    ]);
    if (typeof web.onSettings === "function") {
        // A settings change clears the cached Kimai ids.
        web.onSettings(() => {
            idsStale = true;
        });
    }

    web.onDispose(
        host.on("run.started", ({ conversationId, session }) => {
            mapConversation(conversationId, session);
            tick(session, Date.now());
        }),
    );
    web.onDispose(
        host.on("run.ended", ({ conversationId, session }) => {
            mapConversation(conversationId, session);
            tick(session, Date.now());
        }),
    );
    web.onDispose(
        host.on("message.sent", ({ conversationId, text }) => {
            const session = sessionOf(conversationId);
            tick(session, Date.now());
            note(session, Date.now(), text);
        }),
    );
    web.onDispose(
        host.on("session.removed", ({ conversationId }) => {
            dropSession(conversationId);
        }),
    );

    // The browser part has the default owner access, as the digest route does.
    web.client("kimai-time-tracker");
    web.route("GET", "digest", digest);

    return defineExtension({ name: "kimai-time-tracker", hooks: [trackerHook] });
}
