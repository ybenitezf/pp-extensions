/**
 * The checks of tasks 2.1, 2.3, and 4.1: the 3 forms of the pull request of the tool, the people whose comments
 * count, and the reasons a watch ends. Run it:
 * `node extensions/gitea-watch/gitea-watch.test.ts`
 *
 * The module imports `@earendil-works/pi-durable`, which the drop-in folder holds. The test copies the module into a
 * temporary folder with that folder's `node_modules` beside it, as `scripts/check.sh` does, and imports the copy.
 */
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const dropin = `${process.env.PI_POCKET_DIR ?? join(homedir(), ".pi-pocket")}/extensions`;
const work = mkdtempSync(join(tmpdir(), "gitea-watch-test."));

type Ref = { owner: string; repo: string; index: number };
type Parsed = { ok: true; ref: Ref; host: string | undefined } | { ok: false; error: string };
type Resolved = { ok: true; ref: Ref } | { ok: false; error: string };
type Watch = {
    id: string;
    host: string;
    owner: string;
    repo: string;
    index: number;
    conversationId: number;
    by: string;
    state: string;
    startedAt: number;
    lastNewAt: number;
    messages: number;
    toldStatusIds: number[];
    toldCommentIds: number[];
    failures: number;
    nextEndReason: string;
};

try {
    symlinkSync(join(dropin, "node_modules"), join(work, "node_modules"), "dir");
    cpSync(join(here, "gitea-watch.ts"), join(work, "gitea-watch.ts"));
    const module = (await import(pathToFileURL(join(work, "gitea-watch.ts")).href)) as {
        parsePullRef(arg: string): Parsed;
        resolvePullRef(arg: string, instanceHost: string, own: Ref | undefined): Resolved;
        parseRemote(url: string): { host: string; owner: string; repo: string } | undefined;
        findingsOf(
            statuses: readonly { id: number; status?: string; context?: string; description?: string }[],
            comments: readonly { id: number; body?: string; user?: { login?: string } }[],
            toldStatusIds: readonly number[],
            toldCommentIds: readonly number[],
            allowed: ReadonlySet<string>,
        ): { findings: { kind: string; id: number; context?: string; author?: string }[]; ignored: number[] };
        endReason(watch: Watch, now: number): string | undefined;
    };

    // ─── Task 2.1: the 3 forms of the pull request ───────────────────────────────────────────────────────────
    const own = { owner: "ai2iu", repo: "api-gateway" };

    const number = module.resolvePullRef("12", "git.ai2iu.com", own);
    assert.equal(number.ok, true, "a number is a pull request of the repository of the session");
    assert.deepEqual(number.ok ? number.ref : undefined, { owner: "ai2iu", repo: "api-gateway", index: 12 });

    const noRemote = module.resolvePullRef("12", "git.ai2iu.com", undefined);
    assert.equal(noRemote.ok, false, "a number without a Gitea remote of the session is an error");

    const address = module.resolvePullRef("ai2iu/ai-api-core#53", "git.ai2iu.com", own);
    assert.equal(address.ok, true, "owner/repo#number names a pull request");
    assert.deepEqual(address.ok ? address.ref : undefined, { owner: "ai2iu", repo: "ai-api-core", index: 53 });

    const url = module.resolvePullRef("https://git.ai2iu.com/ai2iu/api-gateway/pulls/81", "git.ai2iu.com", own);
    assert.equal(url.ok, true, "the URL of a pull request of the instance names one");
    assert.deepEqual(url.ok ? url.ref : undefined, { owner: "ai2iu", repo: "api-gateway", index: 81 });

    const otherHost = module.resolvePullRef("https://gitea.com/other/repo/pulls/7", "git.ai2iu.com", own);
    assert.equal(otherHost.ok, false, "the URL of another instance is refused");
    assert.match(otherHost.ok ? "" : otherHost.error, /gitea\.com/, "the error names the host of the pull request");
    assert.match(otherHost.ok ? "" : otherHost.error, /git\.ai2iu\.com/, "the error names the configured instance");

    assert.equal(module.parsePullRef("81").ok, false, "a number alone names no pull request");
    assert.equal(module.parsePullRef("").ok, false, "no argument names no pull request");

    // The Git remote of the session: both forms give the owner and the repository.
    assert.deepEqual(module.parseRemote("git@git.ai2iu.com:ai2iu/api-gateway.git"), {
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
    });
    assert.deepEqual(module.parseRemote("https://git.ai2iu.com/ai2iu/ai-api-core.git"), {
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "ai-api-core",
    });
    assert.equal(module.parseRemote("not a remote"), undefined, "text that is not a remote names no repository");

    // ─── Task 2.3: the people whose comments count ───────────────────────────────────────────────────────────
    const allowed = new Set(["ai2iu", "vlc"]);
    const comments = [
        { id: 11, body: "please fix", user: { login: "vlc" } },
        { id: 12, body: "hello", user: { login: "stranger" } },
        { id: 13, body: "thanks", user: { login: "ai2iu" } },
    ];
    const found = module.findingsOf([], comments, [], [], allowed);
    assert.deepEqual(
        found.findings.map((each) => each.id),
        [11, 13],
        "the comment of the owner and of a collaborator count",
    );
    assert.deepEqual(found.ignored, [12], "the comment of an outsider does not count, and is marked told");

    const again = module.findingsOf([], comments, [], [11, 12, 13], allowed);
    assert.deepEqual(again.findings, [], "a comment that was told comes no more");
    assert.deepEqual(again.ignored, [], "a comment that was told is not ignored again");

    // The CI: the newest record of each context is the state of that check.
    const statuses = [
        { id: 1, status: "pending", context: "ci/woodpecker/pr/ci" },
        { id: 2, status: "success", context: "ci/woodpecker/pr/ci" },
        { id: 3, status: "pending", context: "ci/woodpecker/pr/test" },
    ];
    const checks = module.findingsOf(statuses, [], [], [], allowed);
    assert.deepEqual(
        checks.findings.map((each) => each.id),
        [2, 3],
        "the oldest record of a context is history, and its newest record is the state of the check",
    );

    // ─── Task 4.1: the reasons a watch ends ──────────────────────────────────────────────────────────────────
    const now = Date.parse("2026-12-15T12:00:00Z");
    const live: Watch = {
        id: "w1",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: now,
        lastNewAt: now,
        messages: 0,
        toldStatusIds: [],
        toldCommentIds: [],
        failures: 0,
        nextEndReason: "",
    };
    assert.equal(module.endReason(live, now), undefined, "a live watch does not end");

    assert.match(module.endReason({ ...live, state: "merged" }, now) ?? "", /merged/, "a merged pull request ends it");
    assert.match(module.endReason({ ...live, state: "closed" }, now) ?? "", /closed/, "a closed pull request ends it");
    assert.match(
        module.endReason({ ...live, messages: 10 }, now) ?? "",
        /10 messages/,
        "the tenth message ends it",
    );
    assert.match(
        module.endReason({ ...live, lastNewAt: now - 15 * 24 * 60 * 60 * 1000 }, now) ?? "",
        /two weeks/,
        "two weeks without anything new end it",
    );
    assert.match(
        module.endReason({ ...live, failures: 5, nextEndReason: "Gitea answered 401" }, now) ?? "",
        /401/,
        "five failed looks in a row end it, with the reason of the last error",
    );

    console.log("gitea-watch: the pull request forms, the comments that count, and the end reasons pass.");
} finally {
    rmSync(work, { recursive: true, force: true });
}
