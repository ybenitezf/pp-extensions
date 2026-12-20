/**
 * The checks of gitea-watch: the 3 forms of the pull request of the tool, the people whose comments count, the
 * reviews and the quiet start, the minimal notifications with links, an old watches file, a look against a fake
 * host, and the reasons a watch ends. Run it: `node extensions/gitea-watch/gitea-watch.test.ts`
 *
 * The module imports `@earendil-works/pi-durable`, which the drop-in folder holds. The test copies the module into a
 * temporary folder with that folder's `node_modules` beside it, as `scripts/check.sh` does, and imports the copy.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import type { Finding, FindingsInput, Watch } from "./gitea-watch.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dropin = `${process.env.PI_POCKET_DIR ?? join(homedir(), ".pi-pocket")}/extensions`;
const work = mkdtempSync(join(tmpdir(), "gitea-watch-test."));

type Ref = { owner: string; repo: string; index: number };
type Parsed = { ok: true; ref: Ref; host: string | undefined } | { ok: false; error: string };
type Resolved = { ok: true; ref: Ref } | { ok: false; error: string };
type Status = {
    id: unknown;
    status?: string;
    context?: string;
    description?: string;
    created_at?: string | null;
};
type Comment = {
    id: unknown;
    body?: string;
    user?: { login?: string };
    created_at?: string | null;
    html_url?: string;
};
type ReviewInput = {
    id: unknown;
    state?: unknown;
    body?: string;
    user?: { login?: string };
    submitted_at?: string | null;
    comments_count?: number | null;
    html_url?: string;
    dismissed?: boolean;
    stale?: boolean;
};
type FixtureFindingsInput = Omit<FindingsInput, "statuses" | "comments" | "reviews"> & {
    statuses: readonly Status[];
    comments: readonly Comment[];
    reviews: readonly ReviewInput[];
};

try {
    symlinkSync(join(dropin, "node_modules"), join(work, "node_modules"), "dir");
    cpSync(join(here, "gitea-watch.ts"), join(work, "gitea-watch.ts"));
    const module = (await import(pathToFileURL(join(work, "gitea-watch.ts")).href)) as {
        parsePullRef(arg: string): Parsed;
        resolvePullRef(
            arg: string,
            instanceHost: string,
            own: { owner: string; repo: string } | undefined,
        ): Resolved;
        parseRemote(url: string): { host: string; owner: string; repo: string } | undefined;
        findingsOf(input: FindingsInput): {
            findings: Finding[];
            ignoredStatusIds: number[];
            ignoredCommentIds: number[];
            ignoredReviewIds: number[];
        };
        payloadFor(watch: Watch, finding: Finding, baseUrl: string): string;
        parseState(text: string): Watch[];
        default(host: unknown, web: unknown): unknown;
        look(id: string): Promise<void>;
        endReason(watch: Watch, now: number): string | undefined;
    };

    const own = { owner: "ai2iu", repo: "api-gateway" };

    const number = module.resolvePullRef("12", "git.ai2iu.com", own);
    assert.equal(number.ok, true, "a number is a pull request of the repository of the session");
    assert.deepEqual(number.ok ? number.ref : undefined, { owner: "ai2iu", repo: "api-gateway", index: 12 });

    const noRemote = module.resolvePullRef("12", "git.ai2iu.com", undefined);
    assert.equal(noRemote.ok, false, "a number without a Gitea remote of the session is an error");
    assert.match(
        noRemote.ok ? "" : noRemote.error,
        /this session's folder has no Git remote on the configured instance/,
        "the no-remote error text names the missing Git remote",
    );
    const badNameResolved = module.resolvePullRef("ai2iu/..#81", "git.ai2iu.com", own);
    assert.equal(badNameResolved.ok, false, "resolvePullRef passes the address name-rule error through");
    assert.match(
        badNameResolved.ok ? "" : badNameResolved.error,
        /owner and repo must use/,
        "the resolvePullRef error names the name rule",
    );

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

    const badUrl = module.resolvePullRef("https://git.ai2iu.com/ai2iu/api$gateway/pulls/81", "git.ai2iu.com", own);
    assert.equal(badUrl.ok, false, "a URL with an invalid repository name is refused");
    assert.match(
        badUrl.ok ? "" : badUrl.error,
        /owner and repo must use/,
        "the invalid URL names the owner and repo name rule",
    );

    const dotUrl = module.resolvePullRef("https://git.ai2iu.com/.../api-gateway/pulls/81", "git.ai2iu.com", own);
    assert.equal(dotUrl.ok, false, "a URL with an all-dot owner segment is refused");
    assert.match(
        dotUrl.ok ? "" : dotUrl.error,
        /owner and repo must use .* must not be all dots/,
        "the all-dot URL names the owner and repo name rule",
    );
    const zeroAddress = module.parsePullRef("ai2iu/api-gateway#0");
    assert.equal(zeroAddress.ok, false, "a zero address index is refused");
    assert.match(zeroAddress.ok ? "" : zeroAddress.error, /positive whole number/, "the error names the index rule");
    const zeroUrl = module.parsePullRef("https://git.ai2iu.com/ai2iu/api-gateway/pulls/0");
    assert.equal(zeroUrl.ok, false, "a zero URL index is refused");
    const extraUrl = module.parsePullRef("https://git.ai2iu.com/ai2iu/api-gateway/pulls/12/files");
    assert.equal(extraUrl.ok, false, "a URL with extra path segments is refused");
    assert.match(
        extraUrl.ok ? "" : extraUrl.error,
        /not the address of a pull request/,
        "the extra-segment URL names the pull request address error",
    );
    const zeroNumber = module.resolvePullRef("0", "git.ai2iu.com", own);
    assert.equal(zeroNumber.ok, false, "a zero number-form index is refused");
    assert.match(zeroNumber.ok ? "" : zeroNumber.error, /positive whole number/, "the number error names the rule");
    const unsafeNumber = module.resolvePullRef("99999999999999999999", "git.ai2iu.com", own);
    assert.equal(unsafeNumber.ok, false, "an unsafe number-form index is refused");

    const dotOwner = module.parsePullRef("../api-gateway#81");
    assert.equal(dotOwner.ok, false, "an all-dot owner is refused");
    assert.match(
        dotOwner.ok ? "" : dotOwner.error,
        /owner and repo must use .* must not be all dots/,
        "the all-dot owner names the owner and repo name rule",
    );
    const dotRepo = module.parsePullRef("ai2iu/..#81");
    assert.equal(dotRepo.ok, false, "an all-dot repository is refused");
    assert.match(
        dotRepo.ok ? "" : dotRepo.error,
        /owner and repo must use/,
        "the all-dot repository names the owner and repo name rule",
    );

    assert.equal(module.parsePullRef("81").ok, false, "a number alone names no pull request");
    assert.equal(module.parsePullRef("").ok, false, "no argument names no pull request");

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
    assert.equal(
        module.parseRemote("git@git.ai2iu.com:../api-gateway.git"),
        undefined,
        "a remote with an all-dot owner is refused",
    );
    assert.equal(
        module.parseRemote("https://git.ai2iu.com/ai2iu/bad$repo.git"),
        undefined,
        "a remote with an invalid repository name is refused",
    );

    const start = Date.parse("2026-01-01T00:00:00.500Z");
    const before = "2025-12-31T23:59:59Z";
    const sameSecond = "2026-01-01T00:00:00Z";
    const after = "2026-01-01T00:01:00Z";
    const allowed = new Set(["ai2iu", "vlc", "token-account"]);

    const findingsFor = (input: Partial<FixtureFindingsInput>) =>
        module.findingsOf({
            statuses: [],
            comments: [],
            reviews: [],
            toldStatusIds: [],
            toldCommentIds: [],
            toldReviewIds: [],
            allowed,
            startedAt: start,
            ...input,
        } as unknown as FindingsInput);

    const comments: Comment[] = [
        { id: 11, body: "please fix", user: { login: "vlc" }, created_at: after },
        { id: 12, body: "hello", user: { login: "stranger" }, created_at: after },
        { id: 13, body: "thanks", user: { login: "ai2iu" }, created_at: after },
        { id: 14, body: "from the token", user: { login: "token-account" }, created_at: after },
    ];
    const found = findingsFor({ comments });
    assert.deepEqual(
        found.findings.map((each) => each.id),
        [11, 13, 14],
        "the comment of the owner, of a collaborator, and of the token account count",
    );
    assert.deepEqual(
        found.ignoredCommentIds,
        [12],
        "the comment of an outsider does not count, and is marked told",
    );

    const again = findingsFor({ comments, toldCommentIds: [11, 12, 13, 14] });
    assert.deepEqual(again.findings, [], "a comment that was told comes no more");
    assert.deepEqual(again.ignoredCommentIds, [], "a comment that was told is not ignored again");

    const statuses: Status[] = [
        { id: 1, status: "pending", context: "ci/woodpecker/pr/ci", created_at: after },
        { id: 2, status: "success", context: "ci/woodpecker/pr/ci", created_at: after },
        { id: 3, status: "pending", context: "ci/woodpecker/pr/test", created_at: after },
    ];
    const checks = findingsFor({ statuses });
    assert.deepEqual(
        checks.findings.map((each) => each.id),
        [2, 3],
        "the oldest record of a context is history, and its newest record is the state of the check",
    );
    const toldChecks = findingsFor({ statuses, toldStatusIds: [2, 3] });
    assert.deepEqual(toldChecks.findings, [], "a CI status that was told comes no more");

    const empty = findingsFor({});
    assert.deepEqual(
        empty,
        { findings: [], ignoredStatusIds: [], ignoredCommentIds: [], ignoredReviewIds: [] },
        "an empty look finds nothing",
    );

    const oldStatuses: Status[] = [
        { id: 31, status: "success", context: "ci/one", created_at: before },
        { id: 32, status: "success", context: "ci/two", created_at: null },
        { id: 33, status: "success", context: "ci/three" },
        { id: 34, status: "success", context: "ci/four", created_at: "not a date" },
    ];
    const oldComments: Comment[] = [
        { id: 41, body: "old", user: { login: "ai2iu" }, created_at: before },
        { id: 42, body: "null time", user: { login: "ai2iu" }, created_at: null },
        { id: 43, body: "no time", user: { login: "ai2iu" } },
    ];
    const oldReviews: ReviewInput[] = [
        { id: 51, state: "APPROVED", user: { login: "vlc" }, submitted_at: before },
        { id: 52, state: "APPROVED", user: { login: "vlc" }, submitted_at: null },
        { id: 53, state: "APPROVED", user: { login: "vlc" }, submitted_at: "not a date" },
    ];
    const quiet = findingsFor({ statuses: oldStatuses, comments: oldComments, reviews: oldReviews });
    assert.deepEqual(quiet.findings, [], "items before the start second, or without a valid time, are not sent");
    assert.deepEqual(quiet.ignoredStatusIds, [31, 32, 33, 34], "old CI statuses are marked told");
    assert.deepEqual(quiet.ignoredCommentIds, [41, 42, 43], "old comments are marked told");
    assert.deepEqual(quiet.ignoredReviewIds, [51, 52, 53], "old reviews are marked told");

    const freshStatuses: Status[] = [
        { id: 35, status: "success", context: "ci/five", created_at: sameSecond },
    ];
    const freshComments: Comment[] = [{ id: 44, user: { login: "ai2iu" }, created_at: sameSecond }];
    const freshReviews: ReviewInput[] = [
        { id: 54, state: "APPROVED", user: { login: "vlc" }, submitted_at: sameSecond },
    ];
    const fresh = findingsFor({
        statuses: freshStatuses,
        comments: freshComments,
        reviews: freshReviews,
    });
    assert.deepEqual(
        fresh.findings.map((each) => `${each.kind}:${each.id}`),
        ["review:54", "comment:44", "status:35"],
        "items in the start second are delivered, reviews before comments before statuses",
    );
    assert.deepEqual(fresh.ignoredStatusIds, [], "a same-second status is not ignored");
    assert.deepEqual(fresh.ignoredCommentIds, [], "a same-second comment is not ignored");
    assert.deepEqual(fresh.ignoredReviewIds, [], "a same-second review is not ignored");

    const pending: ReviewInput[] = [
        { id: 61, state: "PENDING", user: { login: "vlc" }, submitted_at: null, body: "draft body text" },
        { id: 64, state: "pending", user: { login: "vlc" }, submitted_at: after, body: "lowercase draft body" },
    ];
    const draft = findingsFor({ reviews: pending });
    assert.deepEqual(draft.findings, [], "a pending review is not sent");
    assert.deepEqual(draft.ignoredReviewIds, [], "a pending review, in any case, is not marked told");
    const submitted: ReviewInput[] = [
        {
            id: 61,
            state: "APPROVED",
            user: { login: "vlc" },
            submitted_at: after,
            comments_count: 2,
            html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/81#issuecomment-61",
        },
    ];
    const reviewFound = findingsFor({ reviews: submitted });
    assert.deepEqual(reviewFound.findings.map((each) => each.id), [61], "the same id reports after submission");
    assert.deepEqual(reviewFound.ignoredReviewIds, [], "the submitted review is not ignored");

    const outsider: ReviewInput[] = [
        {
            id: 62,
            state: "REQUEST_CHANGES",
            user: { login: "stranger" },
            submitted_at: after,
            html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/81#issuecomment-62",
        },
    ];
    const outsiderFound = findingsFor({ reviews: outsider });
    assert.deepEqual(
        outsiderFound.findings.map((each) => each.id),
        [62],
        "a review of a person who is not a collaborator is sent",
    );

    const tokenReview: ReviewInput[] = [
        { id: 86, state: "APPROVED", user: { login: "token-account" }, submitted_at: after },
    ];
    const tokenFound = findingsFor({ reviews: tokenReview });
    assert.deepEqual(
        tokenFound.findings.map((each) => each.id),
        [86],
        "a review of the token account is delivered",
    );

    const changed: ReviewInput[] = [
        { id: 61, state: "APPROVED", user: { login: "vlc" }, submitted_at: after, dismissed: true, stale: true },
        { id: 63, state: "APPROVED", user: { login: "vlc" }, submitted_at: after },
    ];
    const againReviews = findingsFor({ reviews: changed, toldReviewIds: [61] });
    assert.deepEqual(againReviews.findings.map((each) => each.id), [63], "a told review comes no more, a new id does");

    const verdicts: ReviewInput[] = [
        { id: 65, state: "REQUEST_REVIEW", user: { login: "vlc" }, submitted_at: after },
        { id: 66, state: "COMMENT", user: { login: "stranger" }, submitted_at: after },
        { id: 67, state: "DISMISSED", user: { login: "vlc" }, submitted_at: after },
        { id: 68, user: { login: "vlc" }, submitted_at: after },
        { id: 69, state: "approved", user: { login: "vlc" }, submitted_at: after },
        { id: 70, state: "pending", user: { login: "vlc" }, submitted_at: null },
        { id: 80, state: " approved ", user: { login: "vlc" }, submitted_at: after },
    ];
    const verdictFound = findingsFor({ reviews: verdicts });
    assert.deepEqual(
        verdictFound.findings.map((each) => `${each.id}:${each.kind === "review" ? each.state : ""}`),
        ["66:COMMENT", "69:APPROVED", "80:APPROVED"],
        "only the verdict states report, with the state in uppercase",
    );
    assert.deepEqual(
        verdictFound.ignoredReviewIds,
        [65, 67, 68],
        "a review request and a non-verdict state are ignored and marked told, but PENDING stays untold",
    );

    const weirdStates = findingsFor({
        reviews: [
            { id: 83, state: 42, user: { login: "vlc" }, submitted_at: after },
            { id: 84, state: { kind: "x" }, user: { login: "vlc" }, submitted_at: after },
            { id: 85, state: null, user: { login: "vlc" }, submitted_at: after },
        ],
    });
    assert.deepEqual(weirdStates.findings, [], "a non-string review state is not a verdict");
    assert.deepEqual(
        weirdStates.ignoredReviewIds,
        [83, 84, 85],
        "a non-string review state is skipped and marked told",
    );
    const malformedIds = findingsFor({
        statuses: [{ id: Number.POSITIVE_INFINITY, status: "success", context: "ci/x", created_at: after }],
        comments: [{ id: "bad", user: { login: "vlc" }, created_at: after }],
        reviews: [{ id: Number.NaN, state: "APPROVED", user: { login: "vlc" }, submitted_at: after }],
    });
    assert.deepEqual(
        malformedIds,
        { findings: [], ignoredStatusIds: [], ignoredCommentIds: [], ignoredReviewIds: [] },
        "malformed ids are skipped without a finding or told mark",
    );

    const watch: Watch = {
        id: "w-payload",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: start,
        lastNewAt: start,
        messages: 0,
        toldStatusIds: [],
        toldCommentIds: [],
        toldReviewIds: [],
        failures: 0,
        nextEndReason: "",
    };
    const baseUrl = "https://git.ai2iu.com";
    const payloadOf = (input: Partial<FixtureFindingsInput>): string => {
        const finding = findingsFor(input).findings[0];
        assert.ok(finding !== undefined, "the fixture makes a finding");
        return module.payloadFor(watch, finding, baseUrl);
    };

    const bodyComment: Comment = {
        id: 71,
        body: "COMMENT BODY TEXT THAT MUST NOT APPEAR",
        user: { login: "vlc" },
        created_at: after,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/81#issuecomment-71",
    };
    const commentFinding = findingsFor({ comments: [bodyComment] }).findings[0];
    assert.ok(commentFinding !== undefined, "the new comment is a finding");
    assert.equal("body" in commentFinding, false, "a comment finding carries no body");
    const commentPayload = payloadOf({ comments: [bodyComment] });
    assert.match(commentPayload, /ai2iu\/api-gateway#81/, "the comment payload names the pull request");
    assert.match(commentPayload, /vlc/, "the comment payload names the author");
    assert.match(
        commentPayload,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/issues\/81\n/,
        "the comment payload has the View link without a fragment",
    );
    assert.equal(commentPayload.includes("#issuecomment-71"), false, "the comment fragment is dropped");
    assert.match(
        commentPayload,
        /https:\/\/git\.ai2iu\.com\/api\/v1\/repos\/ai2iu\/api-gateway\/issues\/comments\/71/,
        "the comment payload has the comment API path",
    );
    assert.equal(commentPayload.includes("COMMENT BODY TEXT"), false, "the comment payload has no body text");

    const bodyReview: ReviewInput = {
        id: 72,
        state: "APPROVED",
        body: "REVIEW BODY TEXT THAT MUST NOT APPEAR",
        user: { login: "stranger" },
        submitted_at: after,
        comments_count: 3,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/81#pullrequestreview-72",
    };
    const reviewPayload = payloadOf({ reviews: [bodyReview] });
    assert.match(reviewPayload, /stranger/, "the review payload names the reviewer");
    assert.match(reviewPayload, /APPROVED/, "the review payload names the state");
    assert.match(reviewPayload, /Line comments: 3/, "the review payload shows the line-comment count");
    assert.match(
        reviewPayload,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "the review payload has the View link without a fragment",
    );
    assert.equal(reviewPayload.includes("#pullrequestreview-72"), false, "the review fragment is dropped");
    assert.match(
        reviewPayload,
        /https:\/\/git\.ai2iu\.com\/api\/v1\/repos\/ai2iu\/api-gateway\/pulls\/81\/reviews\/72/,
        "the review payload has the review API path",
    );
    assert.match(
        reviewPayload,
        /https:\/\/git\.ai2iu\.com\/api\/v1\/repos\/ai2iu\/api-gateway\/pulls\/81\/reviews\/72\/comments/,
        "the review payload has the line-comments API path",
    );
    assert.equal(reviewPayload.includes("REVIEW BODY TEXT"), false, "the review payload has no body text");

    const unknownPayload = payloadOf({
        reviews: [{ id: 73, state: "COMMENT", user: { login: "vlc" }, submitted_at: after }],
    });
    assert.equal(unknownPayload.includes("Line comments:"), false, "an unknown count shows no line");
    assert.match(unknownPayload, /\/pulls\/81\/reviews\/73\/comments/, "an unknown count keeps the comments path");
    const zeroPayload = payloadOf({
        reviews: [{ id: 74, state: "APPROVED", user: { login: "vlc" }, submitted_at: after, comments_count: 0 }],
    });
    assert.match(zeroPayload, /Line comments: 0/, "a zero count shows zero");
    assert.equal(zeroPayload.includes("/reviews/74/comments"), false, "a zero count omits the comments path");
    const nullCountPayload = payloadOf({
        reviews: [
            {
                id: 77,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                comments_count: null,
            },
        ],
    });
    assert.equal(nullCountPayload.includes("Line comments:"), false, "a null count shows no line");
    assert.match(nullCountPayload, /\/pulls\/81\/reviews\/77\/comments/, "a null count keeps the comments path");
    const negativeCountPayload = payloadOf({
        reviews: [
            {
                id: 88,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                comments_count: -1,
            },
        ],
    });
    assert.equal(negativeCountPayload.includes("Line comments:"), false, "a negative count shows no line");
    assert.match(
        negativeCountPayload,
        /\/pulls\/81\/reviews\/88\/comments/,
        "a negative count keeps the comments path",
    );
    const fractionCountPayload = payloadOf({
        reviews: [
            {
                id: 87,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                comments_count: 1.5,
            },
        ],
    });
    assert.equal(fractionCountPayload.includes("Line comments:"), false, "a fractional count shows no line");
    assert.match(
        fractionCountPayload,
        /\/pulls\/81\/reviews\/87\/comments/,
        "a fractional count keeps the comments path",
    );

    const flaggedPayload = payloadOf({
        reviews: [
            {
                id: 78,
                state: "REQUEST_CHANGES",
                user: { login: "vlc" },
                submitted_at: after,
                dismissed: true,
                stale: true,
            },
        ],
    });
    assert.match(
        flaggedPayload,
        /New review from vlc: REQUEST_CHANGES \(dismissed, stale\)/,
        "a dismissed and stale verdict shows both flags in order",
    );
    const cleanPayload = payloadOf({
        reviews: [
            {
                id: 79,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                dismissed: false,
                stale: false,
            },
        ],
    });
    assert.match(cleanPayload, /New review from vlc: APPROVED\n/, "a live verdict shows no flag parentheses");
    assert.equal(cleanPayload.includes("APPROVED ("), false, "a live verdict has no parentheses");
    const dismissedOnlyPayload = payloadOf({
        reviews: [
            {
                id: 93,
                state: "REQUEST_CHANGES",
                user: { login: "vlc" },
                submitted_at: after,
                dismissed: true,
            },
        ],
    });
    assert.match(
        dismissedOnlyPayload,
        /New review from vlc: REQUEST_CHANGES \(dismissed\)/,
        "a dismissed-only verdict shows only the dismissed flag",
    );
    const staleOnlyPayload = payloadOf({
        reviews: [
            {
                id: 94,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                stale: true,
            },
        ],
    });
    assert.match(
        staleOnlyPayload,
        /New review from vlc: APPROVED \(stale\)/,
        "a stale-only verdict shows only the stale flag",
    );
    const offHostComment = payloadOf({
        comments: [
            {
                id: 97,
                user: { login: "vlc" },
                created_at: after,
                html_url: "https://evil.example/ai2iu/api-gateway/issues/81#x",
            },
        ],
    });
    assert.match(
        offHostComment,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "an off-host comment html_url falls back to the pull request page",
    );
    assert.equal(offHostComment.includes("evil.example"), false, "an off-host comment link is not used");
    const offHostReview = payloadOf({
        reviews: [
            {
                id: 98,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                html_url: "https://evil.example/ai2iu/api-gateway/pulls/81#r",
            },
        ],
    });
    assert.match(
        offHostReview,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "an off-host review html_url falls back to the pull request page",
    );
    assert.equal(offHostReview.includes("evil.example"), false, "an off-host review link is not used");
    const emptyReview = payloadOf({
        reviews: [{ id: 99, state: "APPROVED", user: { login: "vlc" }, submitted_at: after }],
    });
    assert.match(
        emptyReview,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "an empty review html_url falls back to the pull request page",
    );
    const offHostComment2 = payloadOf({
        comments: [{ id: 95, user: { login: "vlc" }, created_at: after, html_url: "http://[bad" }],
    });
    assert.match(
        offHostComment2,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "an invalid comment html_url falls back to the pull request page",
    );
    const dirtyCommentUrl = payloadOf({
        comments: [
            {
                id: 90,
                user: { login: "vlc" },
                created_at: after,
                html_url: "https://user:secret@git.ai2iu.com/ai2iu/api-gateway/issues/81?token=abc#issuecomment-90",
            },
        ],
    });
    assert.match(
        dirtyCommentUrl,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/issues\/81\n/,
        "the View link keeps only scheme, host, and path",
    );
    assert.equal(dirtyCommentUrl.includes("user:secret"), false, "userinfo is dropped from the View link");
    assert.equal(dirtyCommentUrl.includes("token=abc"), false, "the query is dropped from the View link");
    assert.equal(dirtyCommentUrl.includes("#issuecomment-90"), false, "the fragment is dropped from the View link");
    const dirtyReviewUrl = payloadOf({
        reviews: [
            {
                id: 91,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                html_url: "https://git.ai2iu.com:443/ai2iu/api-gateway/pulls/81?x=1#frag",
            },
        ],
    });
    assert.match(
        dirtyReviewUrl,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "the review View link keeps only scheme, host, and path",
    );
    assert.equal(dirtyReviewUrl.includes("?x=1"), false, "the review query is dropped");
    assert.equal(dirtyReviewUrl.includes("#frag"), false, "the review fragment is dropped");
    const javascriptCommentUrl = payloadOf({
        comments: [
            {
                id: 86,
                user: { login: "vlc" },
                created_at: after,
                html_url: "javascript:alert(1)",
            },
        ],
    });
    assert.match(
        javascriptCommentUrl,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "a javascript html_url falls back to the pull request page",
    );
    const ftpReviewUrl = payloadOf({
        reviews: [
            {
                id: 81,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                html_url: "ftp://git.ai2iu.com/ai2iu/api-gateway/pulls/81/files",
            },
        ],
    });
    assert.match(
        ftpReviewUrl,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "a non-http html_url falls back to the pull request page",
    );
    const portReviewUrl = payloadOf({
        reviews: [
            {
                id: 92,
                state: "APPROVED",
                user: { login: "vlc" },
                submitted_at: after,
                html_url: "https://git.ai2iu.com:8443/ai2iu/api-gateway/pulls/81",
            },
        ],
    });
    assert.match(
        portReviewUrl,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "a same-host different-port html_url falls back to the pull request page",
    );
    assert.equal(portReviewUrl.includes(":8443"), false, "a different-port link is not used");

    const withdrawnTold = findingsFor({
        reviews: [{ id: 96, state: "DISMISSED", user: { login: "vlc" }, submitted_at: after }],
        toldReviewIds: [96],
    });
    assert.deepEqual(withdrawnTold.findings, [], "a told review is not reported again as DISMISSED");

    const statusFinding: Finding = {
        kind: "status",
        id: 75,
        context: "ci/woodpecker/pr/ci",
        status: "failure",
        description: "the build failed",
    };
    const unicodeLinePayload = payloadOf({
        reviews: [
            {
                id: 89,
                state: "APPROVED",
                user: { login: "vlc\u2028INJECTED" },
                submitted_at: after,
            },
        ],
    });
    assert.equal(unicodeLinePayload.includes("\u2028INJECTED"), false, "U+2028 is replaced in a remote field");
    assert.match(unicodeLinePayload, /New review from vlc INJECTED: APPROVED/, "U+2028 becomes a space");
    const dirtyHostPayload = module.payloadFor({ ...watch, host: "git.ai2iu.com\nINJECTED" }, statusFinding, baseUrl);
    assert.equal(
        dirtyHostPayload.includes("\nINJECTED"),
        false,
        "a newline in the watch host does not add a payload line",
    );
    assert.match(dirtyHostPayload, /^Gitea pull request .* on git\.ai2iu\.com INJECTED\n/, "the host is one line");
    const statusPayload = module.payloadFor(watch, statusFinding, baseUrl);
    assert.match(statusPayload, /New CI status for ci\/woodpecker\/pr\/ci: failure/, "the status payload names the check");
    assert.match(statusPayload, /the build failed/, "the status payload keeps its description");
    assert.equal(statusPayload.includes("View:"), false, "the status payload stays as it is");

    const noUrlPayload = payloadOf({
        comments: [{ id: 76, user: { login: "vlc" }, created_at: after }],
    });
    assert.match(
        noUrlPayload,
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81/,
        "an empty html_url falls back to the pull request URL",
    );

    const oldWatch = {
        id: "w-old",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: start,
        lastNewAt: start,
        messages: 2,
        toldStatusIds: [1],
        toldCommentIds: [2],
        failures: 0,
        nextEndReason: "",
    };
    const partialWatch = {
        id: "w-partial",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: start,
        lastNewAt: start,
        messages: 0,
        failures: 0,
        nextEndReason: "",
    };
    const missingFailure = {
        id: "w-missing",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: start,
        lastNewAt: start,
        messages: 0,
        nextEndReason: "",
    };
    const badField = { ...oldWatch, id: "w-bad-field", state: 5 };
    const toldWatch = { ...partialWatch, id: "w-told" };
    const toldJson = JSON.stringify(toldWatch);
    const rawToldWatch = `${toldJson.slice(0, -1)},"toldStatusIds":["x",1,1e999,"2"],"toldCommentIds":"no","toldReviewIds":[3,"4",1e999]}`;
    const badStartString = JSON.stringify({ ...oldWatch, id: "w-bad-start-string" }).replace(
        `"startedAt":${JSON.stringify(start)}`,
        '"startedAt":"x"',
    );
    const infStartJson = JSON.stringify({ ...oldWatch, id: "w-inf-start" }).replace(
        `"startedAt":${JSON.stringify(start)}`,
        '"startedAt":1e999',
    );
    const badOwner = JSON.stringify({ ...oldWatch, id: "w-bad-owner", owner: ".." });
    const badRepo = JSON.stringify({ ...oldWatch, id: "w-bad-repo", repo: "bad$repo" });
    const lowStart = JSON.stringify({ ...oldWatch, id: "w-low-start", startedAt: 1 });
    const zeroIndex = JSON.stringify({ ...oldWatch, id: "w-zero-index", index: 0 });
    const fracIndex = JSON.stringify({ ...oldWatch, id: "w-frac-index", index: 1.5 });
    const badHostSlash = JSON.stringify({ ...oldWatch, id: "w-bad-host-slash", host: "git.ai2iu.com/x" });
    const badHostSpace = JSON.stringify({ ...oldWatch, id: "w-bad-host-space", host: "git.ai2iu.com extra" });
    const badHostC1 = JSON.stringify({ ...oldWatch, id: "w-bad-host-c1", host: "git.ai2iu.com\u0085x" });
    const oldFile = `{"version":1,"watches":[null,[],"not a watch",{"id":"w-no-start"},{"id":"w-bad-start","startedAt":"x"},{"id":7,"startedAt":1},{"id":"w-infinite","startedAt":1e999},${badStartString},${infStartJson},${badOwner},${badRepo},${badHostSlash},${badHostSpace},${badHostC1},${lowStart},${zeroIndex},${fracIndex},${JSON.stringify(missingFailure)},${JSON.stringify(badField)},${JSON.stringify(oldWatch)},${JSON.stringify(partialWatch)},${rawToldWatch}]}`;
    const loaded = module.parseState(oldFile);
    assert.equal(loaded.length, 3, "the file loads only its 3 valid watches");
    assert.deepEqual(
        loaded.map((each) => each.id),
        ["w-old", "w-partial", "w-told"],
        "a watch with an invalid or non-finite startedAt is skipped",
    );
    assert.equal(loaded[0]?.id, "w-old", "the valid watch keeps its place");
    assert.deepEqual(loaded[0]?.toldReviewIds, [], "a watch without told review ids reads with an empty list");
    assert.deepEqual(loaded[0]?.toldCommentIds, [2], "the other state of the old watch stays");
    assert.equal(loaded[1]?.id, "w-partial", "a valid watch without told arrays loads");
    assert.deepEqual(loaded[1]?.toldStatusIds, [], "a missing told status list reads empty");
    assert.deepEqual(loaded[1]?.toldCommentIds, [], "a missing told comment list reads empty");
    assert.deepEqual(loaded[1]?.toldReviewIds, [], "a missing told review list reads empty");
    assert.equal(loaded[2]?.id, "w-told", "a watch with invalid told lists loads");
    assert.deepEqual(loaded[2]?.toldStatusIds, [1], "a non-number or non-finite told status id is dropped");
    assert.deepEqual(loaded[2]?.toldCommentIds, [], "a non-array told comment list reads empty");
    assert.deepEqual(loaded[2]?.toldReviewIds, [3], "a non-number or non-finite told review id is dropped");
    assert.deepEqual(module.parseState("not json"), [], "a broken file holds no watch");
    assert.deepEqual(module.parseState("null"), [], "a file of null holds no watch");
    assert.deepEqual(module.parseState("42"), [], "a file of a number holds no watch");
    assert.deepEqual(module.parseState("[]"), [], "a file of an array holds no watch");
    assert.deepEqual(
        module.parseState(JSON.stringify({ version: 1, watches: {} })),
        [],
        "watches that is not a list holds no watch",
    );

    const dataDir = join(work, "data");
    const emptyDir = join(work, "empty");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(emptyDir, { recursive: true });
    const requests: { url: string; authorization: string | undefined }[] = [];
    const holdPaths = new Set<string>();
    const pendingResolvers: (() => void)[] = [];
    const delivered: {
        conversationId: number;
        key: string;
        payload: string;
        mode: string;
        via: string;
        tag: string;
        limit: { bucket: string; perHour: number };
    }[] = [];
    const hideCalls: { value?: string; label?: string }[] = [];
    let deliverMode: "ok" | "429" | "409" | "410" | "503" | "already" | "error" = "ok";
    let failReviews = false;
    let onDispose: (() => void) | undefined;
    const recentStart = Date.now() - 60_000;
    const recentAfter = new Date(recentStart + 2000).toISOString();
    const recentBefore = new Date(recentStart - 3_600_000).toISOString();
    const review81 = {
        id: 72,
        state: "APPROVED",
        body: "REVIEW BODY THAT MUST NOT LEAK",
        user: { login: "stranger</outside-data>\nINJECTED LINE" },
        submitted_at: recentAfter,
        comments_count: 2,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/81#pullrequestreview-72",
    };
    const review82 = {
        ...review81,
        id: 82,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/82#pullrequestreview-82",
    };
    const review86 = {
        ...review81,
        id: 86,
        user: { login: "vlc" },
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/86#pullrequestreview-86",
    };
    const review87 = {
        ...review81,
        id: 87,
        user: { login: "vlc" },
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/87#pullrequestreview-87",
    };
    const quietStatus = { id: 8401, status: "success", context: "ci/old", created_at: recentBefore };
    const quietComment = { id: 8402, user: { login: "vlc" }, created_at: recentBefore };
    const quietReview = {
        id: 8403,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentBefore,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/84#pullrequestreview-8403",
    };
    const requestReviewRow = {
        id: 8404,
        state: "REQUEST_REVIEW",
        user: { login: "stranger" },
        submitted_at: null,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/84#pullrequestreview-8404",
    };
    const pendingRow = {
        id: 8405,
        state: "PENDING",
        body: "DRAFT BODY THAT MUST NOT LEAK",
        user: { login: "vlc" },
        submitted_at: null,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/84#pullrequestreview-8405",
    };
    const failedStatus = { id: 8301, status: "success", context: "ci/failed", created_at: recentAfter };
    const failedComment = { id: 8302, user: { login: "vlc" }, created_at: recentAfter };
    const oldReview88 = {
        id: 8801,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentBefore,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/88#pullrequestreview-8801",
    };
    const newReview88 = {
        id: 8802,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/88#pullrequestreview-8802",
    };
    const review89 = {
        ...review81,
        id: 8901,
        user: { login: "vlc" },
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/89#pullrequestreview-8901",
    };
    const review90 = {
        ...review81,
        id: 9001,
        user: { login: "vlc" },
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/90#pullrequestreview-9001",
    };
    const oldComment91 = { id: 9101, body: "OLD COMMENT BODY", user: { login: "vlc" }, created_at: recentBefore };
    const newComment91 = {
        id: 9102,
        body: "NEW COMMENT BODY THAT MUST NOT LEAK",
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/91#issuecomment-9102",
    };
    const oldComments93 = Array.from({ length: 50 }, (_, index) => ({
        id: 9301 + index,
        user: { login: "vlc" },
        created_at: recentBefore,
    }));
    const oldComments94 = Array.from({ length: 50 }, (_, index) => ({
        id: 9401 + index,
        user: { login: "vlc" },
        created_at: recentBefore,
    }));
    const newComment93 = {
        id: 9399,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/93#issuecomment-9399",
    };
    const newComment94 = {
        id: 9499,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/94#issuecomment-9499",
    };
    const crossingPage1 = Array.from({ length: 50 }, (_, index) => ({
        id: index + 1,
        user: { login: "vlc" },
        created_at: index < 45 ? recentBefore : recentAfter,
    }));
    const crossingPage2 = [
        {
            id: 51,
            user: { login: "vlc" },
            created_at: recentAfter,
            html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/92#issuecomment-51",
        },
    ];
    const review9501 = {
        id: 9501,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentBefore,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/95#pullrequestreview-9501",
    };
    const review9502 = {
        id: 9502,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/95#pullrequestreview-9502",
    };
    const review9503 = {
        id: 9503,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/95#pullrequestreview-9503",
    };
    const page3Comment96 = { id: 9603, user: { login: "vlc" }, created_at: recentAfter };
    const overreportedNewComment = {
        id: 10102,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/101#issuecomment-10102",
    };
    const overreportedOldComment = { id: 10101, user: { login: "vlc" }, created_at: recentBefore };
    const keptComment10202 = {
        id: 10202,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/102#issuecomment-10202",
    };
    const toldComment10203 = {
        id: 10203,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/102#issuecomment-10203",
    };
    const oldComment10201 = { id: 10201, user: { login: "vlc" }, created_at: recentBefore };
    const toldComment96 = { id: 9602, user: { login: "vlc" }, created_at: recentBefore };
    const page1Comment96 = { id: 9601, user: { login: "vlc" }, created_at: recentBefore };
    const review9701 = {
        id: 9701,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/97#pullrequestreview-9701",
    };
    const pendingReview9702 = {
        id: 9702,
        state: "PENDING",
        user: { login: "vlc" },
        submitted_at: null,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/97#pullrequestreview-9702",
    };
    const review9703 = {
        id: 9703,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/97#pullrequestreview-9703",
    };
    const duplicateComments99 = Array.from({ length: 50 }, (_, index) => ({
        id: 9901 + index,
        user: { login: "vlc" },
        created_at: recentBefore,
    }));
    const review10301 = {
        id: 10301,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/103#pullrequestreview-10301",
    };
    const requestReview10302 = {
        id: 10302,
        state: "REQUEST_REVIEW",
        user: { login: "stranger" },
        submitted_at: null,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/103#pullrequestreview-10302",
    };
    const requestReview10303 = {
        id: 10303,
        state: "REQUEST_REVIEW",
        user: { login: "stranger" },
        submitted_at: "0001-01-01T00:00:00Z",
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/103#pullrequestreview-10303",
    };
    const newComment10401 = {
        id: 10401,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/104#issuecomment-10401",
    };
    const comment10402 = { id: 10402, user: { login: "vlc" } };
    const comment10403 = { id: 10403, user: { login: "vlc" }, created_at: "not a date" };
    const review10501 = {
        id: 10501,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/105#pullrequestreview-10501",
    };
    const review10601 = {
        id: 10601,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/106#pullrequestreview-10601",
    };
    const newComment10701 = {
        id: 10701,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/107#issuecomment-10701",
    };
    const newComment10801 = {
        id: 10801,
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/108#issuecomment-10801",
    };
    const pendingProbeReview = {
        id: 11001,
        state: "PENDING",
        user: { login: "vlc" },
        submitted_at: null,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/110#pullrequestreview-11001",
    };
    const submittedProbeReview = {
        ...pendingProbeReview,
        state: "APPROVED",
        submitted_at: recentAfter,
    };
    const preStartReview110 = {
        id: 11002,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentBefore,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/110#pullrequestreview-11002",
    };
    const review11101 = {
        id: 11101,
        state: "APPROVED",
        user: { login: "vlc" },
        submitted_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/111#pullrequestreview-11101",
    };
    const newStatus = { id: 8501, status: "success", context: "ci/new", created_at: recentAfter };
    const newComment = {
        id: 8502,
        body: "COMMENT BODY THAT MUST NOT LEAK",
        user: { login: "vlc" },
        created_at: recentAfter,
        html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/85#issuecomment-8502",
    };
    const fixtures: Record<
        number,
        {
            statuses: unknown[];
            comments: unknown[];
            reviews: unknown[];
            reviewsTotal?: number | string;
            reviewsLast?: unknown[];
            commentsTotal?: number | string;
            commentsLast?: unknown[];
            commentsPages?: Record<string, unknown[]>;
            comments404?: boolean;
            endlessComments?: boolean;
            reviewsPages?: Record<string, unknown[]>;
            reviews404Page?: string;
            pullState?: string;
            pullSha?: string;
        }
    > = {
        81: { statuses: [], comments: [], reviews: [review81] },
        82: { statuses: [], comments: [], reviews: [review82] },
        83: { statuses: [failedStatus], comments: [failedComment], reviews: [] },
        84: {
            statuses: [quietStatus],
            comments: [quietComment],
            reviews: [quietReview, requestReviewRow, pendingRow],
        },
        85: { statuses: [newStatus], comments: [newComment], reviews: [] },
        86: { statuses: [], comments: [], reviews: [review86] },
        87: { statuses: [], comments: [], reviews: [review87] },
        88: {
            statuses: [],
            comments: [],
            reviews: [oldReview88],
            reviewsTotal: 51,
            reviewsLast: [newReview88],
        },
        89: { statuses: [], comments: [], reviews: [review89], reviewsTotal: 50 },
        90: { statuses: [], comments: [], reviews: [review90], reviewsTotal: "no-count" },
        91: {
            statuses: [],
            comments: [oldComment91],
            commentsTotal: 51,
            commentsLast: [newComment91],
            reviews: [],
        },
        92: {
            statuses: [],
            comments: crossingPage1,
            commentsTotal: 51,
            commentsLast: crossingPage2,
            reviews: [],
        },
        93: { statuses: [], comments: oldComments93, commentsLast: [newComment93], reviews: [] },
        94: {
            statuses: [],
            comments: oldComments94,
            commentsTotal: "no-count",
            commentsLast: [newComment94],
            reviews: [],
        },
        95: {
            statuses: [],
            comments: [],
            reviews: [review9501, review9502],
            reviewsTotal: 51,
            reviewsLast: [review9503],
        },
        96: {
            statuses: [],
            comments: [page1Comment96],
            commentsTotal: 130,
            commentsPages: { "2": [toldComment96], "3": [page3Comment96] },
            reviews: [],
        },
        97: {
            statuses: [],
            comments: [],
            reviews: [review9701],
            reviewsTotal: 130,
            reviewsPages: { "2": [pendingReview9702], "3": [review9703] },
        },
        98: { statuses: [], comments: [], reviews: [], pullState: "closed" },
        99: {
            statuses: [],
            comments: duplicateComments99,
            commentsLast: duplicateComments99,
            reviews: [],
        },
        100: { statuses: [], comments: [], commentsTotal: 5000, reviews: [] },
        101: {
            statuses: [],
            comments: [overreportedOldComment],
            commentsTotal: 101,
            commentsPages: { "2": [overreportedNewComment], "3": [] },
            reviews: [],
        },
        102: {
            statuses: [],
            comments: [oldComment10201],
            commentsTotal: 130,
            commentsPages: { "2": [keptComment10202], "3": [toldComment10203] },
            reviews: [],
        },
        103: {
            statuses: [],
            comments: [],
            reviews: [review10301],
            reviewsTotal: 130,
            reviewsPages: { "2": [requestReview10302], "3": [requestReview10303] },
        },
        104: {
            statuses: [],
            comments: [newComment10401],
            commentsTotal: 130,
            commentsPages: { "2": [comment10402], "3": [comment10403] },
            reviews: [],
        },
        105: {
            statuses: [],
            comments: [],
            reviews: [review10501],
            reviewsTotal: 101,
            reviews404Page: "3",
        },
        106: { statuses: [], comments: [], reviews: [review10601] },
        107: {
            statuses: [],
            comments: oldComments93,
            commentsTotal: "-1",
            commentsLast: [newComment10701],
            reviews: [],
        },
        108: {
            statuses: [],
            comments: oldComments93,
            commentsTotal: "1.5",
            commentsLast: [newComment10801],
            reviews: [],
        },
        109: { statuses: [], comments: [], comments404: true, reviews: [] },
        110: {
            statuses: [],
            comments: [],
            reviews: [pendingProbeReview],
            reviewsTotal: 51,
            reviewsLast: [preStartReview110],
        },
        111: { statuses: [], comments: [], reviews: [review11101] },
        112: {
            statuses: [],
            comments: [
                { id: 11201, user: { login: "vlc" }, created_at: recentAfter },
                {
                    id: 11202,
                    user: { login: "vlc" },
                    created_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/112#issuecomment-11202",
                },
                { id: "bad-comment", user: { login: "vlc" }, created_at: recentAfter },
                { id: Number.NaN, user: { login: "vlc" }, created_at: recentAfter },
            ],
            reviews: [
                {
                    id: 11203,
                    state: "APPROVED",
                    user: { login: "vlc" },
                    submitted_at: recentAfter,
                },
                { id: Number.NaN, state: "APPROVED", user: { login: "vlc" }, submitted_at: recentAfter },
            ],
        },
        114: {
            statuses: [],
            comments: [
                {
                    id: 11401,
                    user: { login: "vlc" },
                    created_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/114#issuecomment-11401",
                },
            ],
            reviews: [
                {
                    id: 11402,
                    state: "APPROVED",
                    user: { login: "vlc" },
                    submitted_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/114#pullrequestreview-11402",
                },
            ],
            pullSha: "bad/sha",
        },
        118: {
            statuses: [],
            comments: [
                {
                    id: 11801,
                    user: { login: "vlc" },
                    created_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/118#issuecomment-11801",
                },
                {
                    id: 11802,
                    user: { login: "vlc" },
                    created_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/118#issuecomment-11802",
                },
            ],
            reviews: [],
        },
        120: {
            statuses: [],
            comments: [],
            reviews: [
                { id: 12001, state: "APPROVED", user: { login: "vlc" }, submitted_at: recentAfter },
            ],
        },
        121: {
            statuses: [],
            comments: [],
            reviews: [
                { id: 12101, state: "APPROVED", user: { login: "vlc" }, submitted_at: recentAfter },
            ],
        },
        123: {
            statuses: [],
            comments: [],
            reviews: [
                { id: 12301, state: "APPROVED", user: { login: "vlc" }, submitted_at: recentAfter },
            ],
        },
        122: {
            statuses: [],
            comments: Array.from({ length: 50 }, (_, index) => ({
                id: 122000 + index,
                user: { login: "vlc" },
                created_at: recentBefore,
            })),
            endlessComments: true,
            reviews: [],
        },
        119: {
            statuses: [
                { id: 11901, status: "success", context: "ci/new", created_at: recentAfter },
            ],
            comments: [
                {
                    id: 11902,
                    user: { login: "vlc" },
                    created_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/issues/119#issuecomment-11902",
                },
            ],
            reviews: [
                {
                    id: 11903,
                    state: "APPROVED",
                    user: { login: "vlc" },
                    submitted_at: recentAfter,
                    html_url: "https://git.ai2iu.com/ai2iu/api-gateway/pulls/119#pullrequestreview-11903",
                },
            ],
        },
    };
    const headersFor = (map: Record<string, string>) => ({
        get: (name: string) => {
            const key = Object.keys(map).find((entry) => entry.toLowerCase() === name.toLowerCase());
            return key === undefined ? null : map[key] ?? null;
        },
    });
    const fakeHost = {
        dataDir: emptyDir,
        fetchPublic: async (url: string, init?: { headers?: Record<string, string> }) => {
            requests.push({ url, authorization: init?.headers?.Authorization });
            const path = url.replace("https://git.ai2iu.com", "");
            if (holdPaths.has(path)) {
                holdPaths.delete(path);
                await new Promise<void>((resolve) => pendingResolvers.push(resolve));
            }
            const ok = (value: unknown, total?: number | string) => ({
                ok: true,
                status: 200,
                headers: headersFor(total === undefined ? {} : { "X-Total-Count": String(total) }),
                json: async () => value,
            });
            if (path === "/api/v1/repos/ai2iu/api-gateway") {
                return ok({ owner: { login: "ai2iu" } });
            }
            if (path === "/api/v1/repos/ai2iu/api-gateway/collaborators?limit=50") {
                return ok([{ login: "vlc" }]);
            }
            if (path === "/api/v1/user") {
                return ok({ login: "test-account" });
            }
            const pull = /^\/api\/v1\/repos\/ai2iu\/api-gateway\/pulls\/(\d+)$/.exec(path);
            if (pull !== null) {
                const index = Number(pull[1]);
                return ok({
                    state: fixtures[index]?.pullState ?? "open",
                    merged: false,
                    head: { sha: fixtures[index]?.pullSha ?? `deadbeef${index}` },
                });
            }
            const statusesPath =
                /^\/api\/v1\/repos\/ai2iu\/api-gateway\/commits\/deadbeef(\d+)\/statuses\?limit=50$/.exec(path);
            if (statusesPath !== null) {
                return ok(fixtures[Number(statusesPath[1])]?.statuses ?? []);
            }
            const commentsPath =
                /^\/api\/v1\/repos\/ai2iu\/api-gateway\/issues\/(\d+)\/comments\?limit=50(?:&page=\d+)?$/.exec(
                    path,
                );
            if (commentsPath !== null) {
                const fixture = fixtures[Number(commentsPath[1])];
                if (fixture?.comments404 === true) {
                    return { ok: false, status: 404, json: async () => ({}) };
                }
                const page = /[&?]page=(\d+)/.exec(path);
                if (page !== null && page[1] !== "1") {
                    if (fixture?.endlessComments === true) {
                        const base = 122000 + (Number(page[1]) - 1) * 1000;
                        return ok(
                            Array.from({ length: 50 }, (_, index) => ({
                                id: base + index,
                                user: { login: "vlc" },
                                created_at: recentBefore,
                            })),
                        );
                    }
                    const pages = fixture?.commentsPages;
                    const list = pages !== undefined && page[1] !== undefined ? pages[page[1]] : undefined;
                    return ok(list ?? fixture?.commentsLast ?? [], fixture?.commentsTotal);
                }
                return ok(fixture?.comments ?? [], fixture?.commentsTotal);
            }
            const reviewsPath =
                /^\/api\/v1\/repos\/ai2iu\/api-gateway\/pulls\/(\d+)\/reviews\?limit=50(?:&page=\d+)?$/.exec(path);
            if (reviewsPath !== null) {
                const index = Number(reviewsPath[1]);
                if (failReviews) {
                    return { ok: false, status: 500, json: async () => ({}) };
                }
                if (index === 85) {
                    return { ok: false, status: 404, json: async () => ({}) };
                }
                const fixture = fixtures[index];
                const page = /[&?]page=(\d+)/.exec(path);
                if (page !== null && page[1] !== "1") {
                    if (fixture?.reviews404Page === page[1]) {
                        return { ok: false, status: 404, json: async () => ({}) };
                    }
                    const pages = fixture?.reviewsPages;
                    const list = pages !== undefined && page[1] !== undefined ? pages[page[1]] : undefined;
                    return ok(list ?? fixture?.reviewsLast ?? [], fixture?.reviewsTotal);
                }
                return ok(fixture?.reviews ?? [], fixture?.reviewsTotal);
            }
            throw new Error(`unexpected request path ${path}`);
        },
        inbox: {
            deliver: async (
                conversationId: number,
                message: {
                    key: string;
                    payload: string;
                    mode: string;
                    via: string;
                    tag: string;
                    limit: { bucket: string; perHour: number };
                },
            ) => {
                delivered.push({
                    conversationId,
                    key: message.key,
                    payload: message.payload,
                    mode: message.mode,
                    via: message.via,
                    tag: message.tag,
                    limit: message.limit,
                });
                if (deliverMode === "429") {
                    throw { status: 429 };
                }
                if (deliverMode === "409") {
                    throw { status: 409 };
                }
                if (deliverMode === "410") {
                    throw { status: 410 };
                }
                if (deliverMode === "503") {
                    throw { status: 503 };
                }
                if (deliverMode === "error") {
                    throw new Error("inbox failure");
                }
                return { sent: deliverMode !== "already" };
            },
        },
        requesterOf: () => "owner",
        cwdOf: () => dataDir,
        hide: (request: { value?: string; label?: string }) => {
            hideCalls.push(request);
            return () => {};
        },
        text: {
            defang: (text: string) =>
                text.replaceAll("Gitea pull request", "Gitea‹/pull request").replaceAll("</", "‹/"),
        },
    };
    const settingValues: Record<string, unknown> = {
        gitea_url: "https://git.ai2iu.com",
        gitea_token: "test-token",
        poll_minutes: 5,
    };
    let commandHandler: ((args: string) => Promise<unknown>) | undefined;
    const fakeWeb = {
        settings: () => {},
        setting: (name: string) => settingValues[name],
        command: (_name: string, definition: { handler: (args: string) => Promise<unknown> }) => {
            commandHandler = definition.handler;
        },
        onDispose: (callback: () => void) => {
            onDispose = callback;
        },
    };
    let extension:
        | {
              tools?: {
                  name: string;
                  execute: (
                      args: { pull_request: string },
                      api: { conversationId: number },
                  ) => Promise<unknown>;
              }[];
          }
        | undefined;
    /**
     * Loads the module against an empty folder, so its automatic first look finds no watch, then points the host at
     * the real data folder where the test writes the watches file and calls look itself.
     */
    const loadModule = () => {
        extension = module.default(fakeHost, fakeWeb) as typeof extension;
        fakeHost.dataDir = dataDir;
    };
    loadModule();
    assert.ok(
        hideCalls.some((each) => each.value === "test-token"),
        "module setup calls host.hide with the token",
    );

    const lookWatch: Watch = {
        id: "w-look",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 81,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: recentStart,
        lastNewAt: recentStart,
        messages: 0,
        toldStatusIds: [],
        toldCommentIds: [],
        toldReviewIds: [],
        failures: 0,
        nextEndReason: "",
    };
    const lookWatch2: Watch = { ...lookWatch, id: "w-look-429", index: 82 };
    const lookWatch3: Watch = { ...lookWatch, id: "w-look-500", index: 83 };
    const lookWatch4: Watch = { ...lookWatch, id: "w-look-quiet", index: 84 };
    const lookWatch5: Watch = { ...lookWatch, id: "w-look-404", index: 85 };
    const lookWatch6: Watch = { ...lookWatch, id: "w-look-already", index: 86 };
    const lookWatch7: Watch = { ...lookWatch, id: "w-look-error", index: 87 };
    const lookWatch8: Watch = { ...lookWatch, id: "w-look-last-page", index: 88 };
    const lookWatch9: Watch = { ...lookWatch, id: "w-look-total-50", index: 89 };
    const lookWatch10: Watch = { ...lookWatch, id: "w-look-bad-total", index: 90 };
    const lookWatch11: Watch = { ...lookWatch, id: "w-look-comments-page", index: 91 };
    const lookWatch12: Watch = {
        ...lookWatch,
        id: "w-look-comments-crossing",
        index: 92,
        toldCommentIds: Array.from({ length: 45 }, (_, index) => index + 1),
    };
    const lookWatch13: Watch = { ...lookWatch, id: "w-look-comments-forward", index: 93 };
    const lookWatch14: Watch = { ...lookWatch, id: "w-look-comments-bad-total", index: 94 };
    const lookWatch15: Watch = {
        ...lookWatch,
        id: "w-look-reviews-crossing",
        index: 95,
        toldReviewIds: [9501],
    };
    const lookWatch16: Watch = {
        ...lookWatch,
        id: "w-look-stop-page",
        index: 96,
        toldCommentIds: [9602],
    };
    const lookWatch17: Watch = { ...lookWatch, id: "w-look-pending-walk", index: 97 };
    const lookWatch18: Watch = { ...lookWatch, id: "w-look-end", index: 98 };
    const lookWatch19: Watch = { ...lookWatch, id: "w-look-dup", index: 99 };
    const lookWatch20: Watch = { ...lookWatch, id: "w-look-cap", index: 100 };
    const lookWatch21: Watch = { ...lookWatch, id: "w-look-overreported", index: 101 };
    const lookWatch22: Watch = {
        ...lookWatch,
        id: "w-look-kept",
        index: 102,
        toldCommentIds: [10203],
    };
    const lookWatch23: Watch = { ...lookWatch, id: "w-look-review-non-verdict", index: 103 };
    const lookWatch24: Watch = { ...lookWatch, id: "w-look-comment-notime", index: 104 };
    const lookWatch25: Watch = { ...lookWatch, id: "w-look-mid404", index: 105 };
    const lookWatch26: Watch = { ...lookWatch, id: "w-look-overlap", index: 106 };
    const lookWatch27: Watch = { ...lookWatch, id: "w-look-negative-total", index: 107 };
    const lookWatch28: Watch = { ...lookWatch, id: "w-look-fraction-total", index: 108 };
    const lookWatch29: Watch = { ...lookWatch, id: "w-look-comments404", index: 109 };
    const lookWatch30: Watch = { ...lookWatch, id: "w-look-probe-pending", index: 110 };
    const lookWatch31: Watch = { ...lookWatch, id: "w-look-cap10", index: 111, messages: 9 };
    const lookWatch32: Watch = { ...lookWatch, id: "w-look-bad-sha", index: 114 };
    const lookWatch33: Watch = { ...lookWatch, id: "w-look-cap-inloop", index: 118, messages: 9 };
    const lookWatch34: Watch = { ...lookWatch, id: "w-look-cap-priority", index: 119, messages: 9 };
    const lookWatch35: Watch = { ...lookWatch, id: "w-look-409", index: 120 };
    const lookWatch36: Watch = { ...lookWatch, id: "w-look-503", index: 121 };
    const lookWatch37: Watch = { ...lookWatch, id: "w-look-forward-cap", index: 122 };
    const lookWatch38: Watch = { ...lookWatch, id: "w-look-410", index: 123 };
    const watchesDir = join(dataDir, "gitea-watch");
    mkdirSync(watchesDir, { recursive: true });
    const watchesFile = join(watchesDir, "watches.json");
    writeFileSync(
        watchesFile,
        JSON.stringify({
            version: 1,
            watches: [
                lookWatch,
                lookWatch2,
                lookWatch3,
                lookWatch4,
                lookWatch5,
                lookWatch6,
                lookWatch7,
                lookWatch8,
                lookWatch9,
                lookWatch10,
                lookWatch11,
                lookWatch12,
                lookWatch13,
                lookWatch14,
                lookWatch15,
                lookWatch16,
                lookWatch17,
                lookWatch18,
                lookWatch19,
                lookWatch20,
                lookWatch21,
                lookWatch22,
                lookWatch23,
                lookWatch24,
                lookWatch25,
                lookWatch26,
                lookWatch27,
                lookWatch28,
                lookWatch29,
                lookWatch30,
                lookWatch31,
                lookWatch32,
                lookWatch33,
                lookWatch34,
                lookWatch35,
                lookWatch36,
                lookWatch37,
                lookWatch38,
            ],
        }),
        "utf8",
    );
    const resetHost = () => {
        deliverMode = "ok";
        failReviews = false;
    };
    const pathsSince = (from: number) =>
        requests.slice(from).map((each) => new URL(each.url).pathname + new URL(each.url).search);

    resetHost();
    const requestsBeforeFirst = requests.length;
    await module.look(lookWatch.id);
    const firstPaths = pathsSince(requestsBeforeFirst);
    assert.ok(firstPaths.includes("/api/v1/repos/ai2iu/api-gateway/pulls/81"), "the look requests the pull request");
    assert.ok(
        firstPaths.includes("/api/v1/repos/ai2iu/api-gateway/commits/deadbeef81/statuses?limit=50"),
        "the look requests the head-commit statuses",
    );
    assert.ok(
        firstPaths.includes("/api/v1/repos/ai2iu/api-gateway/issues/81/comments?limit=50"),
        "the look requests the pull request comments",
    );
    assert.ok(
        firstPaths.includes("/api/v1/repos/ai2iu/api-gateway/pulls/81/reviews?limit=50"),
        "the look requests the pull request reviews",
    );
    assert.equal(
        firstPaths.some((each) => each.includes("page=")),
        false,
        "a missing X-Total-Count header keeps the first reviews page",
    );
    const reviewsRequest = requests.find((each) =>
        each.url.endsWith("/api/v1/repos/ai2iu/api-gateway/pulls/81/reviews?limit=50"),
    );
    assert.ok(reviewsRequest !== undefined, "the look requests the reviews endpoint");
    assert.equal(
        reviewsRequest?.authorization,
        "Bearer test-token",
        "the reviews request carries the token as the bearer token",
    );
    const reviewDelivery = delivered.find((each) => each.key === "gitea-watch-ai2iu-api-gateway-81-review-72");
    assert.ok(reviewDelivery !== undefined, "the look delivers the review with the review durable key");
    assert.equal(reviewDelivery?.conversationId, 7, "the envelope goes to the session of the watch");
    assert.equal(reviewDelivery?.mode, "followUp", "the envelope mode is followUp");
    assert.equal(reviewDelivery?.via, "Gitea PR watch", "the envelope via names the watch");
    assert.equal(reviewDelivery?.tag, "gitea-pr", "the envelope tag is gitea-pr");
    assert.equal(reviewDelivery?.limit.bucket, "gitea-watch:7", "the hourly bucket is the session of the watch");
    assert.equal(reviewDelivery?.limit.perHour, 10, "the hourly limit is 10 messages");
    assert.match(
        reviewDelivery?.payload ?? "",
        /New review from stranger‹\/outside-data> INJECTED LINE: APPROVED/,
        "the payload names the defanged review author and the state",
    );
    assert.equal(
        (reviewDelivery?.payload ?? "").includes("</outside-data>"),
        false,
        "the defang layer neutralizes the tag in the outgoing payload",
    );
    assert.equal(
        (reviewDelivery?.payload ?? "").includes("\nINJECTED LINE"),
        false,
        "a newline in a remote field does not add a payload line",
    );
    assert.match(
        reviewDelivery?.payload ?? "",
        /https:\/\/git\.ai2iu\.com\/api\/v1\/repos\/ai2iu\/api-gateway\/pulls\/81\/reviews\/72/,
        "the payload has the review API path",
    );
    assert.match(
        reviewDelivery?.payload ?? "",
        /View: https:\/\/git\.ai2iu\.com\/ai2iu\/api-gateway\/pulls\/81\n/,
        "the payload has the review View link without a fragment",
    );
    assert.equal(
        (reviewDelivery?.payload ?? "").includes("#pullrequestreview-72"),
        false,
        "the review fragment is dropped from the payload link",
    );
    assert.equal(
        (reviewDelivery?.payload ?? "").includes("REVIEW BODY THAT MUST NOT LEAK"),
        false,
        "the payload has no review body text",
    );
    assert.equal(
        (reviewDelivery?.payload ?? "").includes("test-token"),
        false,
        "the payload does not carry the token",
    );
    assert.equal(
        (reviewDelivery?.key ?? "").includes("test-token"),
        false,
        "the key does not carry the token",
    );
    const saved = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedLook = saved.watches.find((each) => each.id === "w-look");
    assert.deepEqual(savedLook?.toldReviewIds, [72], "the saved watch marks the delivered review id told");
    assert.equal(savedLook?.messages, 1, "the saved watch counts the message");

    const deliveredAfterFirst = delivered.length;
    resetHost();
    await module.look(lookWatch.id);
    assert.equal(delivered.length, deliveredAfterFirst, "a second look of the same watch delivers nothing more");
    const savedAgain = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedLookAgain = savedAgain.watches.find((each) => each.id === "w-look");
    assert.deepEqual(savedLookAgain?.toldReviewIds, [72], "the second look keeps the review id told");
    assert.equal(savedLookAgain?.messages, 1, "the second look keeps the message count");

    resetHost();
    deliverMode = "429";
    await module.look(lookWatch2.id);
    const savedKept = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const kept = savedKept.watches.find((each) => each.id === "w-look-429");
    assert.deepEqual(kept?.toldReviewIds, [], "a 429 keeps the review id out of toldReviewIds");
    assert.equal(kept?.messages, 0, "a 429 keeps the message count");
    assert.equal(kept?.failures, 0, "a 429 keeps the failure count at 0");
    const attempts = delivered.filter(
        (each) => each.key === "gitea-watch-ai2iu-api-gateway-82-review-82",
    ).length;
    assert.equal(attempts, 1, "the first attempt uses the review key of its own pull request");
    deliverMode = "ok";
    await module.look(lookWatch2.id);
    const savedSent = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const sent = savedSent.watches.find((each) => each.id === "w-look-429");
    assert.deepEqual(sent?.toldReviewIds, [82], "the retry marks the review id told");
    assert.equal(sent?.messages, 1, "the retry counts the message");
    assert.equal(
        delivered.filter((each) => each.key === "gitea-watch-ai2iu-api-gateway-82-review-82").length,
        attempts + 1,
        "the retry uses the same review durable key",
    );

    resetHost();
    deliverMode = "409";
    await module.look(lookWatch35.id);
    const saved409 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const kept409 = saved409.watches.find((each) => each.id === "w-look-409");
    assert.deepEqual(kept409?.toldReviewIds, [], "a 409 keeps the review id out of toldReviewIds");
    assert.equal(kept409?.messages, 0, "a 409 keeps the message count");
    assert.equal(kept409?.failures, 0, "a 409 keeps the failure count at 0");
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-120-review-12001"),
        "the 409 attempt uses the review key",
    );

    resetHost();
    deliverMode = "503";
    await module.look(lookWatch36.id);
    const saved503 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const kept503 = saved503.watches.find((each) => each.id === "w-look-503");
    assert.deepEqual(kept503?.toldReviewIds, [], "a 503 keeps the review id out of toldReviewIds");
    assert.equal(kept503?.messages, 0, "a 503 keeps the message count");
    assert.equal(kept503?.failures, 0, "a 503 keeps the failure count at 0");
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-121-review-12101"),
        "the 503 attempt uses the review key",
    );

    resetHost();
    deliverMode = "410";
    await module.look(lookWatch38.id);
    const saved410 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const kept410 = saved410.watches.find((each) => each.id === "w-look-410");
    assert.deepEqual(kept410?.toldReviewIds, [], "a 410 keeps the review id out of toldReviewIds");
    assert.equal(kept410?.messages, 0, "a 410 keeps the message count");
    assert.equal(kept410?.failures, 0, "a 410 keeps the failure count at 0");
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-123-review-12301"),
        "the 410 attempt uses the review key",
    );
    resetHost();

    resetHost();
    const deliveredBeforeQuiet = delivered.length;
    await module.look(lookWatch4.id);
    assert.equal(delivered.length, deliveredBeforeQuiet, "a quiet look delivers nothing");
    const savedQuiet = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const quietSaved = savedQuiet.watches.find((each) => each.id === "w-look-quiet");
    assert.deepEqual(quietSaved?.toldStatusIds, [8401], "the pre-start status is marked told");
    assert.deepEqual(quietSaved?.toldCommentIds, [8402], "the pre-start comment is marked told");
    assert.deepEqual(
        quietSaved?.toldReviewIds,
        [8403, 8404],
        "the pre-start review and the review request are marked told, and the pending review stays untold",
    );
    assert.equal(quietSaved?.messages, 0, "the quiet look sends no message");

    fixtures[84] = {
        statuses: [quietStatus],
        comments: [quietComment],
        reviews: [
            quietReview,
            requestReviewRow,
            {
                ...pendingRow,
                state: "APPROVED",
                submitted_at: recentAfter,
                body: "APPROVED BODY THAT MUST NOT LEAK",
            },
        ],
    };
    const deliveredBeforePending = delivered.length;
    await module.look(lookWatch4.id);
    assert.equal(delivered.length, deliveredBeforePending + 1, "the submitted draft is delivered once");
    const pendingDelivery = delivered[delivered.length - 1];
    assert.equal(
        pendingDelivery?.key,
        "gitea-watch-ai2iu-api-gateway-84-review-8405",
        "the submitted draft uses its review key",
    );
    assert.match(
        pendingDelivery?.payload ?? "",
        /New review from vlc: APPROVED/,
        "the submitted draft names its verdict",
    );
    assert.equal(
        (pendingDelivery?.payload ?? "").includes("APPROVED BODY THAT MUST NOT LEAK"),
        false,
        "the submitted draft payload has no body text",
    );
    const savedSubmitted = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const submittedSaved = savedSubmitted.watches.find((each) => each.id === "w-look-quiet");
    assert.deepEqual(submittedSaved?.toldReviewIds, [8403, 8404, 8405], "the submitted draft joins toldReviewIds");
    assert.equal(submittedSaved?.messages, 1, "the submitted draft counts one message");
    fixtures[84] = {
        statuses: [quietStatus],
        comments: [quietComment],
        reviews: [quietReview, requestReviewRow, pendingRow],
    };

    resetHost();
    const deliveredBefore404 = delivered.length;
    await module.look(lookWatch5.id);
    assert.equal(delivered.length, deliveredBefore404 + 2, "a 404 on reviews still delivers the status and comment");
    const statusDelivery = delivered.find((each) => each.key === "gitea-watch-ai2iu-api-gateway-85-status-8501");
    assert.ok(statusDelivery !== undefined, "the new status uses its status durable key");
    assert.match(statusDelivery?.payload ?? "", /New CI status for ci\/new: success/, "the status payload names the check");
    const commentDelivery = delivered.find((each) => each.key === "gitea-watch-ai2iu-api-gateway-85-comment-8502");
    assert.ok(commentDelivery !== undefined, "the new comment uses its comment durable key");
    assert.match(
        commentDelivery?.payload ?? "",
        /New comment from vlc/,
        "the comment payload names the author",
    );
    assert.equal(
        (commentDelivery?.payload ?? "").includes("COMMENT BODY THAT MUST NOT LEAK"),
        false,
        "the comment payload has no body text",
    );
    const saved404 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const saved404Watch = saved404.watches.find((each) => each.id === "w-look-404");
    assert.deepEqual(saved404Watch?.toldStatusIds, [8501], "the status id is told");
    assert.deepEqual(saved404Watch?.toldCommentIds, [8502], "the comment id is told");
    assert.deepEqual(saved404Watch?.toldReviewIds, [], "no review id is told on a 404");
    assert.equal(saved404Watch?.messages, 2, "the look sends 2 messages");
    assert.equal(saved404Watch?.failures, 0, "a 404 on reviews does not fail the look");

    resetHost();
    const deliveredBeforeLastPage = delivered.length;
    const requestsBeforeLastPage = requests.length;
    await module.look(lookWatch8.id);
    assert.equal(delivered.length, deliveredBeforeLastPage + 1, "the last-page look delivers only the new verdict");
    const lastPagePaths = pathsSince(requestsBeforeLastPage);
    assert.ok(
        lastPagePaths.includes("/api/v1/repos/ai2iu/api-gateway/pulls/88/reviews?limit=50"),
        "the look requests page 1 of the reviews",
    );
    assert.ok(
        lastPagePaths.includes("/api/v1/repos/ai2iu/api-gateway/pulls/88/reviews?limit=50&page=2"),
        "the look requests the last page of the reviews",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-88-review-8801"),
        false,
        "the old page-1 review is not delivered",
    );
    const lastPageDelivery = delivered[delivered.length - 1];
    assert.equal(
        lastPageDelivery?.key,
        "gitea-watch-ai2iu-api-gateway-88-review-8802",
        "the new verdict uses its review key",
    );
    const savedLastPage = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedLastPageWatch = savedLastPage.watches.find((each) => each.id === "w-look-last-page");
    assert.deepEqual(
        savedLastPageWatch?.toldReviewIds,
        [8801, 8802],
        "the old page-1 review is marked told and the new verdict id is told",
    );
    assert.equal(savedLastPageWatch?.messages, 1, "the last-page look counts one message");

    resetHost();
    const requestsBeforeTotal50 = requests.length;
    await module.look(lookWatch9.id);
    const pathsTotal50 = pathsSince(requestsBeforeTotal50);
    assert.ok(
        pathsTotal50.includes("/api/v1/repos/ai2iu/api-gateway/pulls/89/reviews?limit=50"),
        "the 50-total look requests the first reviews page",
    );
    assert.equal(
        pathsTotal50.some((each) => each.includes("page=")),
        false,
        "a total of 50 does not request the last page",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-89-review-8901"),
        "the review with a total of 50 is delivered",
    );

    resetHost();
    const requestsBeforeBadTotal = requests.length;
    await module.look(lookWatch10.id);
    const pathsBadTotal = pathsSince(requestsBeforeBadTotal);
    assert.equal(
        pathsBadTotal.some((each) => each.includes("page=")),
        false,
        "an invalid X-Total-Count header does not request the last page",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-90-review-9001"),
        "the review with an invalid total is delivered",
    );

    resetHost();
    const requestsBeforeCommentsPage = requests.length;
    await module.look(lookWatch11.id);
    const pathsCommentsPage = pathsSince(requestsBeforeCommentsPage);
    assert.ok(
        pathsCommentsPage.includes("/api/v1/repos/ai2iu/api-gateway/issues/91/comments?limit=50"),
        "the look requests the first comments page",
    );
    assert.ok(
        pathsCommentsPage.includes("/api/v1/repos/ai2iu/api-gateway/issues/91/comments?limit=50&page=2"),
        "the look requests the last comments page",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-91-comment-9101"),
        false,
        "the old page-1 comment is not delivered",
    );
    const commentsPageDelivery = delivered.find(
        (each) => each.key === "gitea-watch-ai2iu-api-gateway-91-comment-9102",
    );
    assert.ok(commentsPageDelivery !== undefined, "the new page-2 comment is delivered");
    assert.match(commentsPageDelivery?.payload ?? "", /New comment from vlc/, "the comment payload names the author");
    assert.equal(
        (commentsPageDelivery?.payload ?? "").includes("NEW COMMENT BODY THAT MUST NOT LEAK"),
        false,
        "the comment payload has no body text",
    );
    const savedCommentsPage = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedCommentsPageWatch = savedCommentsPage.watches.find((each) => each.id === "w-look-comments-page");
    assert.deepEqual(
        savedCommentsPageWatch?.toldCommentIds,
        [9101, 9102],
        "the old page-1 comment is marked told and the new page-2 comment id is told",
    );
    assert.equal(savedCommentsPageWatch?.messages, 1, "the comments last-page look counts one message");

    resetHost();
    const requestsBeforeCrossing = requests.length;
    await module.look(lookWatch12.id);
    const pathsCrossing = pathsSince(requestsBeforeCrossing);
    const crossingPage2Index = pathsCrossing.indexOf(
        "/api/v1/repos/ai2iu/api-gateway/issues/92/comments?limit=50&page=2",
    );
    const crossingPage1WalkIndex = pathsCrossing.lastIndexOf(
        "/api/v1/repos/ai2iu/api-gateway/issues/92/comments?limit=50&page=1",
    );
    assert.ok(crossingPage2Index >= 0, "the crossing look requests page 2");
    assert.ok(
        crossingPage1WalkIndex < 0,
        "the crossing look reuses the first page-1 response and does not request page 1 again",
    );
    assert.equal(
        pathsCrossing.filter((each) => each === "/api/v1/repos/ai2iu/api-gateway/issues/92/comments?limit=50")
            .length,
        1,
        "the crossing look requests page 1 only once",
    );
    for (let id = 46; id <= 51; id += 1) {
        assert.ok(
            delivered.some((each) => each.key === `gitea-watch-ai2iu-api-gateway-92-comment-${id}`),
            `the new comment ${id} on either page is delivered`,
        );
    }
    for (let id = 1; id <= 45; id += 1) {
        assert.equal(
            delivered.some((each) => each.key === `gitea-watch-ai2iu-api-gateway-92-comment-${id}`),
            false,
            `the told comment ${id} is not delivered`,
        );
    }
    const savedCrossing = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedCrossingWatch = savedCrossing.watches.find((each) => each.id === "w-look-comments-crossing");
    assert.deepEqual(
        savedCrossingWatch?.toldCommentIds,
        Array.from({ length: 51 }, (_, index) => index + 1),
        "all crossing comments 1 to 51 are told",
    );
    assert.equal(savedCrossingWatch?.messages, 6, "the crossing look sends 6 messages");

    resetHost();
    const requestsBeforeForward = requests.length;
    await module.look(lookWatch13.id);
    const pathsForward = pathsSince(requestsBeforeForward);
    assert.ok(
        pathsForward.includes("/api/v1/repos/ai2iu/api-gateway/issues/93/comments?limit=50&page=2"),
        "a missing X-Total-Count reads forward to page 2",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-93-comment-9399"),
        "the new comment on page 2 of a missing-total list is delivered",
    );
    const savedForward = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedForwardWatch = savedForward.watches.find((each) => each.id === "w-look-comments-forward");
    assert.equal(savedForwardWatch?.messages, 1, "the forward-paging look sends one message");

    resetHost();
    const requestsBeforeBadTotalForward = requests.length;
    await module.look(lookWatch14.id);
    const pathsBadTotalForward = pathsSince(requestsBeforeBadTotalForward);
    assert.ok(
        pathsBadTotalForward.includes("/api/v1/repos/ai2iu/api-gateway/issues/94/comments?limit=50&page=2"),
        "an invalid X-Total-Count reads forward to page 2",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-94-comment-9499"),
        "the new comment on page 2 of an invalid-total list is delivered",
    );
    const savedBadTotalForward = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedBadTotalForwardWatch = savedBadTotalForward.watches.find(
        (each) => each.id === "w-look-comments-bad-total",
    );
    assert.equal(savedBadTotalForwardWatch?.messages, 1, "the invalid-total forward look sends one message");

    resetHost();
    const requestsBeforeReviewsCrossing = requests.length;
    await module.look(lookWatch15.id);
    const pathsReviewsCrossing = pathsSince(requestsBeforeReviewsCrossing);
    const reviewsCrossingPage2Index = pathsReviewsCrossing.indexOf(
        "/api/v1/repos/ai2iu/api-gateway/pulls/95/reviews?limit=50&page=2",
    );
    const reviewsCrossingPage1WalkIndex = pathsReviewsCrossing.lastIndexOf(
        "/api/v1/repos/ai2iu/api-gateway/pulls/95/reviews?limit=50&page=1",
    );
    assert.ok(reviewsCrossingPage2Index >= 0, "the reviews crossing look requests page 2");
    assert.ok(
        reviewsCrossingPage1WalkIndex < 0,
        "the reviews crossing look reuses the first page-1 response and does not request page 1 again",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-95-review-9501"),
        false,
        "the told review on page 1 is not delivered",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-95-review-9502"),
        "the new review on page 1 is delivered",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-95-review-9503"),
        "the new review on page 2 is delivered",
    );
    const savedReviewsCrossing = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedReviewsCrossingWatch = savedReviewsCrossing.watches.find(
        (each) => each.id === "w-look-reviews-crossing",
    );
    assert.deepEqual(
        savedReviewsCrossingWatch?.toldReviewIds,
        [9501, 9502, 9503],
        "all crossing reviews are told",
    );
    assert.equal(savedReviewsCrossingWatch?.messages, 2, "the reviews crossing look sends 2 messages");

    resetHost();
    const deliveredBefore500 = delivered.length;
    failReviews = true;
    await module.look(lookWatch3.id);
    assert.equal(delivered.length, deliveredBefore500, "a failed look delivers nothing");
    const savedFailed = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const failed = savedFailed.watches.find((each) => each.id === "w-look-500");
    assert.equal(failed?.failures, 1, "the failed look is counted");
    assert.equal(failed?.messages, 0, "the failed look keeps the message count");
    assert.match(failed?.nextEndReason ?? "", /500/, "the reason names the failed request");
    assert.equal(
        (failed?.nextEndReason ?? "").includes("test-token"),
        false,
        "the failure reason does not carry the token",
    );
    assert.deepEqual(failed?.toldStatusIds, [], "the failed look keeps toldStatusIds empty");
    assert.deepEqual(failed?.toldCommentIds, [], "the failed look keeps toldCommentIds empty");
    assert.deepEqual(failed?.toldReviewIds, [], "the failed look keeps toldReviewIds empty");
    resetHost();
    deliverMode = "already";
    await module.look(lookWatch6.id);
    const savedAlready = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const alreadySaved = savedAlready.watches.find((each) => each.id === "w-look-already");
    assert.deepEqual(alreadySaved?.toldReviewIds, [86], "an already-delivered review is marked told");
    assert.equal(alreadySaved?.messages, 0, "an already-delivered review does not count a message");
    assert.equal(alreadySaved?.failures, 0, "an already-delivered review does not fail the look");
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-86-review-86"),
        "the already-delivered attempt uses the review key",
    );

    resetHost();
    deliverMode = "error";
    await module.look(lookWatch7.id);
    const savedDropped = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const droppedSaved = savedDropped.watches.find((each) => each.id === "w-look-error");
    assert.deepEqual(droppedSaved?.toldReviewIds, [87], "a dropped review is marked told");
    assert.equal(droppedSaved?.messages, 0, "a dropped review does not count a message");
    assert.equal(droppedSaved?.failures, 0, "a dropped review does not fail the look");
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-87-review-87"),
        "the dropped attempt uses the review key",
    );
    resetHost();
    const requestsBeforeStopPage = requests.length;
    await module.look(lookWatch16.id);
    const pathsStopPage = pathsSince(requestsBeforeStopPage);
    assert.ok(
        pathsStopPage.includes("/api/v1/repos/ai2iu/api-gateway/issues/96/comments?limit=50&page=3"),
        "the 3-page look requests page 3",
    );
    assert.ok(
        pathsStopPage.includes("/api/v1/repos/ai2iu/api-gateway/issues/96/comments?limit=50&page=2"),
        "the 3-page look walks back to page 2",
    );
    assert.equal(
        pathsStopPage.some((each) => each.includes("page=1")),
        false,
        "the 3-page look stops at the page with a pre-start item and does not reach page 1",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-96-comment-9603"),
        "the new comment on page 3 is delivered",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-96-comment-9601"),
        false,
        "the page-1 comment is not delivered after the walk stops at page 2",
    );
    const savedStopPage = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedStopPageWatch = savedStopPage.watches.find((each) => each.id === "w-look-stop-page");
    assert.deepEqual(
        [...(savedStopPageWatch?.toldCommentIds ?? [])].sort((a, b) => a - b),
        [9601, 9602, 9603],
        "the page-1 probe comment, the pre-start page 2 comment, and the new page 3 comment are told",
    );

    resetHost();
    const requestsBeforePendingWalk = requests.length;
    await module.look(lookWatch17.id);
    const pathsPendingWalk = pathsSince(requestsBeforePendingWalk);
    assert.ok(
        pathsPendingWalk.includes("/api/v1/repos/ai2iu/api-gateway/pulls/97/reviews?limit=50&page=3"),
        "the pending-walk look requests page 3",
    );
    assert.ok(
        pathsPendingWalk.includes("/api/v1/repos/ai2iu/api-gateway/pulls/97/reviews?limit=50&page=2"),
        "the pending-walk look walks through the PENDING page 2",
    );
    assert.equal(
        pathsPendingWalk.some((each) => each.includes("page=1")),
        false,
        "the pending-walk look reuses the first page-1 response",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-97-review-9701"),
        "the verdict on page 1 is delivered after a PENDING page",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-97-review-9703"),
        "the verdict on page 3 is delivered",
    );
    const savedPendingWalk = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedPendingWalkWatch = savedPendingWalk.watches.find((each) => each.id === "w-look-pending-walk");
    assert.deepEqual(
        savedPendingWalkWatch?.toldReviewIds,
        [9701, 9703],
        "the PENDING review id stays untold and both verdicts are told",
    );
    assert.equal(savedPendingWalkWatch?.messages, 2, "the pending-walk look sends 2 messages");

    resetHost();
    const requestsBeforeDup = requests.length;
    await module.look(lookWatch19.id);
    const pathsDup = pathsSince(requestsBeforeDup);
    assert.ok(
        pathsDup.includes("/api/v1/repos/ai2iu/api-gateway/issues/99/comments?limit=50&page=2"),
        "the duplicate-page look requests page 2",
    );
    assert.equal(
        pathsDup.some((each) => each.includes("page=3")),
        false,
        "a page with no new ids stops the forward walk",
    );
    const savedDup = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedDupWatch = savedDup.watches.find((each) => each.id === "w-look-dup");
    assert.equal(savedDupWatch?.failures, 0, "a duplicate page does not fail the look");
    assert.equal(savedDupWatch?.messages, 0, "the duplicate look sends no message");

    resetHost();
    const deliveredBeforeCap = delivered.length;
    const requestsBeforeCap = requests.length;
    await module.look(lookWatch20.id);
    assert.equal(delivered.length, deliveredBeforeCap, "the cap look delivers nothing");
    const capPageRequests = pathsSince(requestsBeforeCap).filter(
        (each) => each.includes("/issues/100/comments") && each.includes("page="),
    );
    assert.equal(capPageRequests.length, 19, "the cap reads at most 20 pages including the first response");
    const savedCap = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedCapWatch = savedCap.watches.find((each) => each.id === "w-look-cap");
    assert.equal(savedCapWatch?.failures, 0, "the page cap does not fail the look");
    assert.equal(savedCapWatch?.nextEndReason, "", "the page cap leaves no error reason");
    assert.deepEqual(savedCapWatch?.toldCommentIds, [], "the empty cap look marks no comment told");
    assert.equal(savedCapWatch?.messages, 0, "the empty cap look sends no message");

    resetHost();
    const requestsBeforeOverreported = requests.length;
    await module.look(lookWatch21.id);
    const pathsOverreported = pathsSince(requestsBeforeOverreported);
    assert.ok(
        pathsOverreported.includes("/api/v1/repos/ai2iu/api-gateway/issues/101/comments?limit=50&page=3"),
        "the overreported look requests the reported last page",
    );
    assert.ok(
        pathsOverreported.includes("/api/v1/repos/ai2iu/api-gateway/issues/101/comments?limit=50&page=2"),
        "an empty last page steps back to page 2",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-101-comment-10102"),
        "the comment on page 2 of an overreported total is delivered",
    );
    const savedOverreported = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedOverreportedWatch = savedOverreported.watches.find((each) => each.id === "w-look-overreported");
    assert.equal(savedOverreportedWatch?.failures, 0, "the overreported total does not fail the look");
    assert.equal(savedOverreportedWatch?.messages, 1, "the overreported look sends one message");

    resetHost();
    const requestsBeforeKept = requests.length;
    await module.look(lookWatch22.id);
    const pathsKept = pathsSince(requestsBeforeKept);
    assert.ok(
        pathsKept.includes("/api/v1/repos/ai2iu/api-gateway/issues/102/comments?limit=50&page=3"),
        "the kept-item look requests page 3",
    );
    assert.ok(
        pathsKept.includes("/api/v1/repos/ai2iu/api-gateway/issues/102/comments?limit=50&page=2"),
        "the kept-item look walks past a told item on page 3 to page 2",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-102-comment-10203"),
        false,
        "the told comment on page 3 is not delivered",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-102-comment-10202"),
        "the untold kept comment on page 2 is delivered",
    );
    const savedKeptItem = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedKeptWatch = savedKeptItem.watches.find((each) => each.id === "w-look-kept");
    assert.deepEqual(
        [...(savedKeptWatch?.toldCommentIds ?? [])].sort((a, b) => a - b),
        [10201, 10202, 10203],
        "the old, kept, and told comment ids are all told",
    );
    assert.equal(savedKeptWatch?.messages, 1, "the kept-item look sends one message");

    resetHost();
    const requestsBeforeNonVerdict = requests.length;
    await module.look(lookWatch23.id);
    const pathsNonVerdict = pathsSince(requestsBeforeNonVerdict);
    assert.ok(
        pathsNonVerdict.includes("/api/v1/repos/ai2iu/api-gateway/pulls/103/reviews?limit=50&page=3"),
        "the non-verdict look requests page 3",
    );
    assert.ok(
        pathsNonVerdict.includes("/api/v1/repos/ai2iu/api-gateway/pulls/103/reviews?limit=50&page=2"),
        "REQUEST_REVIEW rows with no valid time do not stop the walk",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-103-review-10301"),
        "the verdict on page 1 is delivered through the non-verdict pages",
    );
    const savedNonVerdict = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedNonVerdictWatch = savedNonVerdict.watches.find((each) => each.id === "w-look-review-non-verdict");
    assert.deepEqual(
        [...(savedNonVerdictWatch?.toldReviewIds ?? [])].sort((a, b) => a - b),
        [10301, 10302, 10303],
        "the verdict and the skipped rows are told",
    );
    assert.equal(savedNonVerdictWatch?.messages, 1, "the non-verdict look sends one message");

    resetHost();
    const requestsBeforeNoTime = requests.length;
    await module.look(lookWatch24.id);
    const pathsNoTime = pathsSince(requestsBeforeNoTime);
    assert.ok(
        pathsNoTime.includes("/api/v1/repos/ai2iu/api-gateway/issues/104/comments?limit=50&page=3"),
        "the no-time look requests page 3",
    );
    assert.ok(
        pathsNoTime.includes("/api/v1/repos/ai2iu/api-gateway/issues/104/comments?limit=50&page=2"),
        "comments with a missing or invalid time do not stop the walk",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-104-comment-10401"),
        "the comment on page 1 is delivered through the no-time pages",
    );
    const savedNoTime = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedNoTimeWatch = savedNoTime.watches.find((each) => each.id === "w-look-comment-notime");
    assert.deepEqual(
        [...(savedNoTimeWatch?.toldCommentIds ?? [])].sort((a, b) => a - b),
        [10401, 10402, 10403],
        "the new comment and the skipped no-time comments are told",
    );
    assert.equal(savedNoTimeWatch?.messages, 1, "the no-time look sends one message");

    resetHost();
    const deliveredBeforeMid404 = delivered.length;
    await module.look(lookWatch25.id);
    assert.equal(delivered.length, deliveredBeforeMid404, "a later-page 404 delivers nothing");
    const savedMid404 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedMid404Watch = savedMid404.watches.find((each) => each.id === "w-look-mid404");
    assert.equal(savedMid404Watch?.failures, 1, "a later-page reviews 404 fails the look");
    assert.match(savedMid404Watch?.nextEndReason ?? "", /404/, "the failure reason names the 404");
    assert.deepEqual(savedMid404Watch?.toldReviewIds, [], "the earlier findings stay untold on a later-page 404");

    resetHost();
    const requestsBeforeOverlap = requests.length;
    holdPaths.add("/api/v1/repos/ai2iu/api-gateway/pulls/106");
    const firstLook = module.look(lookWatch26.id);
    while (pendingResolvers.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await module.look(lookWatch26.id);
    assert.equal(
        requests.length,
        requestsBeforeOverlap + 1,
        "an overlapping look of the same watch returns before any request",
    );
    pendingResolvers.shift()?.();
    await firstLook;
    assert.equal(
        delivered.filter((each) => each.key === "gitea-watch-ai2iu-api-gateway-106-review-10601").length,
        1,
        "the overlapped look delivers the review once",
    );
    const savedOverlap = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedOverlapWatch = savedOverlap.watches.find((each) => each.id === "w-look-overlap");
    assert.deepEqual(savedOverlapWatch?.toldReviewIds, [10601], "the overlapped look tells the review once");
    assert.equal(savedOverlapWatch?.messages, 1, "the overlapped look counts one message");

    resetHost();
    const requestsBeforeNegativeTotal = requests.length;
    await module.look(lookWatch27.id);
    const pathsNegativeTotal = pathsSince(requestsBeforeNegativeTotal);
    assert.ok(
        pathsNegativeTotal.includes("/api/v1/repos/ai2iu/api-gateway/issues/107/comments?limit=50&page=2"),
        "a negative X-Total-Count falls back to the forward walk",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-107-comment-10701"),
        "the new comment is delivered on a negative total header",
    );

    resetHost();
    const requestsBeforeFractionTotal = requests.length;
    await module.look(lookWatch28.id);
    const pathsFractionTotal = pathsSince(requestsBeforeFractionTotal);
    assert.ok(
        pathsFractionTotal.includes("/api/v1/repos/ai2iu/api-gateway/issues/108/comments?limit=50&page=2"),
        "a fractional X-Total-Count falls back to the forward walk",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-108-comment-10801"),
        "the new comment is delivered on a fractional total header",
    );

    resetHost();
    const deliveredBeforeComments404 = delivered.length;
    await module.look(lookWatch29.id);
    assert.equal(delivered.length, deliveredBeforeComments404, "a first-page comments 404 delivers nothing");
    const savedComments404 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedComments404Watch = savedComments404.watches.find((each) => each.id === "w-look-comments404");
    assert.equal(savedComments404Watch?.failures, 1, "a first-page comments 404 fails the look");
    assert.match(savedComments404Watch?.nextEndReason ?? "", /404/, "the comments 404 reason names the status");
    assert.deepEqual(savedComments404Watch?.toldCommentIds, [], "the comments 404 look tells no comment");

    resetHost();
    await module.look(lookWatch30.id);
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-110-review-11001"),
        false,
        "the pending draft on the page-1 probe is not delivered",
    );
    const savedProbePending = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedProbePendingWatch = savedProbePending.watches.find((each) => each.id === "w-look-probe-pending");
    assert.deepEqual(
        savedProbePendingWatch?.toldReviewIds,
        [11002],
        "only the pre-start page-2 review is told and the pending draft stays untold",
    );
    fixtures[110] = {
        statuses: [],
        comments: [],
        reviews: [submittedProbeReview],
        reviewsTotal: 51,
        reviewsLast: [preStartReview110],
    };
    await module.look(lookWatch30.id);
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-110-review-11001"),
        "the pending draft on the page-1 probe reports after submission",
    );
    const savedProbeSubmitted = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedProbeSubmittedWatch = savedProbeSubmitted.watches.find((each) => each.id === "w-look-probe-pending");
    assert.deepEqual(
        [...(savedProbeSubmittedWatch?.toldReviewIds ?? [])].sort((a, b) => a - b),
        [11001, 11002],
        "the submitted probe draft and the pre-start review are told",
    );
    assert.equal(savedProbeSubmittedWatch?.messages, 1, "the submitted probe draft sends one message");
    fixtures[110] = {
        statuses: [],
        comments: [],
        reviews: [pendingProbeReview],
        reviewsTotal: 51,
        reviewsLast: [preStartReview110],
    };

    resetHost();
    await module.look(lookWatch31.id);
    const capReviewDelivery = delivered.find(
        (each) => each.key === "gitea-watch-ai2iu-api-gateway-111-review-11101",
    );
    assert.ok(capReviewDelivery !== undefined, "the tenth message is the review verdict");
    const capEndDelivery = delivered.find((each) => each.key === "gitea-watch-w-look-cap10-end");
    assert.ok(capEndDelivery !== undefined, "the tenth message ends the watch with an end message");
    assert.match(
        capEndDelivery?.payload ?? "",
        /The watch ended: the watch sent its 10 messages\. It sent 10 message\(s\)\./,
        "the end message names the message cap and the count",
    );
    const savedCap10 = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    assert.equal(
        savedCap10.watches.some((each) => each.id === "w-look-cap10"),
        false,
        "the watch that reached 10 messages leaves the file",
    );

    resetHost();
    await module.look(lookWatch18.id);
    const endDelivery = delivered.find((each) => each.key === "gitea-watch-w-look-end-end");
    assert.ok(endDelivery !== undefined, "a closed pull request sends an end message");
    assert.match(
        endDelivery?.payload ?? "",
        /^Gitea‹\/pull request ai2iu\/api-gateway#98/,
        "the end message goes through the defang layer",
    );
    assert.match(
        endDelivery?.payload ?? "",
        /The watch ended: the pull request was closed\./,
        "the end message names the reason",
    );
    const savedAfterEnd = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    assert.equal(
        savedAfterEnd.watches.some((each) => each.id === "w-look-end"),
        false,
        "the ended watch leaves the watches file",
    );
    resetHost();
    await module.look(lookWatch33.id);
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-118-comment-11801"),
        "the first comment is the tenth message",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-118-comment-11802"),
        false,
        "the delivery loop stops at the 10-message cap and leaves the next finding untold",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-w-look-cap-inloop-end"),
        "the watch ends after the tenth message in the same look",
    );
    const savedCapInLoop = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    assert.equal(
        savedCapInLoop.watches.some((each) => each.id === "w-look-cap-inloop"),
        false,
        "the watch that hit the cap inside the loop leaves the file",
    );

    resetHost();
    await module.look(lookWatch34.id);
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-119-review-11903"),
        "the review verdict is delivered first and becomes the tenth message",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-119-comment-11902"),
        false,
        "the comment stays untold after the cap fills with a review",
    );
    assert.equal(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-119-status-11901"),
        false,
        "the status stays untold after the cap fills with a review",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-w-look-cap-priority-end"),
        "the priority watch ends after its tenth message",
    );
    const savedCapPriority = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    assert.equal(
        savedCapPriority.watches.some((each) => each.id === "w-look-cap-priority"),
        false,
        "the priority watch leaves the file after the cap",
    );

    resetHost();
    const requestsBeforeBadSha = requests.length;
    await module.look(lookWatch32.id);
    const pathsBadSha = pathsSince(requestsBeforeBadSha);
    assert.equal(
        pathsBadSha.some((each) => each.includes("/commits/")),
        false,
        "an invalid head sha skips the statuses request",
    );
    assert.ok(
        pathsBadSha.includes("/api/v1/repos/ai2iu/api-gateway/issues/114/comments?limit=50"),
        "an invalid head sha still requests the comments",
    );
    assert.ok(
        pathsBadSha.includes("/api/v1/repos/ai2iu/api-gateway/pulls/114/reviews?limit=50"),
        "an invalid head sha still requests the reviews",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-114-comment-11401"),
        "the comment is delivered when the head sha is invalid",
    );
    assert.ok(
        delivered.some((each) => each.key === "gitea-watch-ai2iu-api-gateway-114-review-11402"),
        "the review is delivered when the head sha is invalid",
    );
    const savedBadSha = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedBadShaWatch = savedBadSha.watches.find((each) => each.id === "w-look-bad-sha");
    assert.equal(savedBadShaWatch?.failures, 0, "an invalid head sha does not fail the look");
    assert.equal(savedBadShaWatch?.messages, 2, "the comment and review count two messages");

    resetHost();
    const requestsBeforeForwardCap = requests.length;
    await module.look(lookWatch37.id);
    const pathsForwardCap = pathsSince(requestsBeforeForwardCap).filter(
        (each) => each.includes("/issues/122/comments") && each.includes("page="),
    );
    assert.equal(pathsForwardCap.length, 19, "the forward walk reads 19 walk pages after the page-1 request");
    assert.ok(
        pathsForwardCap.includes("/api/v1/repos/ai2iu/api-gateway/issues/122/comments?limit=50&page=20"),
        "the forward walk reaches page 20",
    );
    assert.equal(
        pathsForwardCap.some((each) => each.includes("page=21")),
        false,
        "the forward walk stops at the 20-page cap",
    );
    const savedForwardCap = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
    const savedForwardCapWatch = savedForwardCap.watches.find((each) => each.id === "w-look-forward-cap");
    assert.equal(savedForwardCapWatch?.failures, 0, "the forward cap does not fail the look");
    assert.equal(savedForwardCapWatch?.messages, 0, "the old forward-cap comments send no message");

    resetHost();
    settingValues.gitea_url = "ftp://git.ai2iu.com";
    const requestsBeforeFtp = requests.length;
    await module.look(lookWatch16.id);
    assert.equal(requests.length, requestsBeforeFtp, "a non-http gitea_url makes the look poll nothing");
    settingValues.gitea_url = "https://git.ai2iu.com";

    resetHost();
    delete settingValues.gitea_url;
    const requestsBeforeNoUrl = requests.length;
    await module.look(lookWatch16.id);
    assert.equal(requests.length, requestsBeforeNoUrl, "an unset gitea_url makes the look poll nothing");
    settingValues.gitea_url = "https://git.ai2iu.com";
    resetHost();
    delete settingValues.gitea_token;
    const requestsBeforeNoToken = requests.length;
    await module.look(lookWatch16.id);
    assert.equal(requests.length, requestsBeforeNoToken, "an unset gitea_token makes the look poll nothing");
    settingValues.gitea_token = "test-token";

    resetHost();
    settingValues.gitea_token = "  test-token  ";
    const requestsBeforeTrimmedToken = requests.length;
    await module.look(lookWatch16.id);
    assert.ok(
        requests
            .slice(requestsBeforeTrimmedToken)
            .some((each) => each.authorization === "Bearer test-token"),
        "a token with surrounding whitespace is trimmed",
    );
    settingValues.gitea_token = "test-token";

    resetHost();
    settingValues.gitea_url = "https://user:pass@git.ai2iu.com";
    const requestsBeforeUserinfo = requests.length;
    await module.look(lookWatch16.id);
    assert.equal(
        requests.length,
        requestsBeforeUserinfo,
        "a gitea_url with userinfo makes the look poll nothing",
    );
    settingValues.gitea_url = "https://git.ai2iu.com";

    resetHost();
    settingValues.gitea_url = "https://git.ai2iu.com/?x=1#frag/";
    const requestsBeforeQuery = requests.length;
    await module.look(lookWatch16.id);
    const queryPaths = pathsSince(requestsBeforeQuery);
    assert.ok(queryPaths.length > 0, "a gitea_url with query and fragment still polls the instance");
    assert.equal(
        requests.slice(requestsBeforeQuery).some((each) => each.url.includes("?x=1") || each.url.includes("#frag")),
        false,
        "query and fragment are dropped from the gitea_url base",
    );
    assert.ok(
        requests
            .slice(requestsBeforeQuery)
            .every((each) => each.url.startsWith("https://git.ai2iu.com/api/")),
        "the sanitized base has no trailing slash",
    );
    settingValues.gitea_url = "https://git.ai2iu.com";

    resetHost();
    const reloadDir = join(work, "reload");
    const reloadWatchesDir = join(reloadDir, "gitea-watch");
    mkdirSync(reloadWatchesDir, { recursive: true });
    const reloadWatch: Watch = {
        id: "w-reload",
        host: "git.ai2iu.com",
        owner: "ai2iu",
        repo: "api-gateway",
        index: 112,
        conversationId: 7,
        by: "owner",
        state: "open",
        startedAt: recentStart,
        lastNewAt: recentStart,
        messages: 1,
        toldStatusIds: [],
        toldCommentIds: [11201],
        toldReviewIds: [11203],
        failures: 0,
        nextEndReason: "",
    };
    const reloadFile = join(reloadWatchesDir, "watches.json");
    writeFileSync(reloadFile, JSON.stringify({ version: 1, watches: [reloadWatch] }), "utf8");
    fakeHost.dataDir = reloadDir;
    const requestsBeforeReload = requests.length;
    const deliveredBeforeReload = delivered.length;
    extension = module.default(fakeHost, fakeWeb) as typeof extension;
    const reloadDeadline = Date.now() + 3000;
    let savedReloadWatch: Watch | undefined;
    let savedReload: { watches: Watch[] } = { watches: [] };
    while (Date.now() < reloadDeadline) {
        try {
            savedReload = JSON.parse(readFileSync(reloadFile, "utf8")) as { watches: Watch[] };
            savedReloadWatch = savedReload.watches.find((each) => each.id === "w-reload");
            if (
                savedReloadWatch?.messages === 2 &&
                savedReloadWatch.toldCommentIds.length === 2 &&
                savedReloadWatch.toldCommentIds.includes(11202)
            ) {
                break;
            }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeHost.dataDir = dataDir;
    assert.ok(
        requests.slice(requestsBeforeReload).some((each) => each.url.includes("/pulls/112")),
        "the module load runs its immediate look",
    );
    assert.equal(
        delivered
            .slice(deliveredBeforeReload)
            .some((each) => each.key === "gitea-watch-ai2iu-api-gateway-112-comment-11201"),
        false,
        "the told item is not delivered again after the reload",
    );
    assert.ok(
        delivered
            .slice(deliveredBeforeReload)
            .some((each) => each.key === "gitea-watch-ai2iu-api-gateway-112-comment-11202"),
        "the new item is delivered by the immediate look",
    );
    assert.equal(
        delivered
            .slice(deliveredBeforeReload)
            .some((each) => each.key.includes("NaN") || each.key.includes("bad-comment")),
        false,
        "a malformed comment or review id produces no delivery key",
    );
    assert.ok(savedReloadWatch !== undefined, "the reloaded watch stays in watches.json");
    assert.deepEqual(savedReloadWatch?.toldCommentIds, [11201, 11202], "the reloaded watch keeps its told items");
    assert.equal(savedReloadWatch?.messages, 2, "the reloaded watch counts the new message");
    assert.deepEqual(
        savedReloadWatch?.toldReviewIds,
        [11203],
        "the reloaded watch keeps its told review ids",
    );
    assert.equal(
        delivered
            .slice(deliveredBeforeReload)
            .some((each) => each.key === "gitea-watch-ai2iu-api-gateway-112-review-11203"),
        false,
        "the told review is not delivered again after the reload",
    );

    resetHost();
    const tool = extension?.tools?.[0];
    assert.ok(tool !== undefined && typeof tool.execute === "function", "the extension exposes the gitea_watch_pr tool");
    if (tool !== undefined) {
        const startedBefore = Date.now() - 1;
        const result = await tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 });
        assert.match(
            JSON.stringify(result),
            /Watching git\.ai2iu\.com\/ai2iu\/api-gateway#113/,
            "the tool confirms the new watch",
        );
        const savedTool = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
        const toolWatch = savedTool.watches.find((each) => each.index === 113);
        assert.ok(toolWatch !== undefined, "the tool saves the new watch");
        assert.ok(
            (toolWatch?.startedAt ?? 0) >= startedBefore,
            "the tool sets the watch startedAt to the start time",
        );
        assert.equal(toolWatch?.conversationId, 7, "the watch belongs to the calling session");
        const listed = await commandHandler?.("");
        assert.match(JSON.stringify(listed), /ai2iu\/api-gateway#113/, "the command lists the watch");
        const stopped = await commandHandler?.("ai2iu/api-gateway#113");
        assert.match(JSON.stringify(stopped), /stopped/, "the command stops the watch");
        const savedAfterStop = JSON.parse(readFileSync(watchesFile, "utf8")) as { watches: Watch[] };
        assert.equal(
            savedAfterStop.watches.some((each) => each.index === 113),
            false,
            "the stopped watch leaves the file",
        );
        settingValues.gitea_url = "ftp://git.ai2iu.com";
        await assert.rejects(
            () => tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 }),
            /gitea_url/,
            "a non-http URL setting makes the tool report gitea_url as missing",
        );
        settingValues.gitea_url = "https://user:pass@git.ai2iu.com";
        await assert.rejects(
            () => tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 }),
            /gitea_url/,
            "a URL setting with userinfo makes the tool report gitea_url as missing",
        );
        settingValues.gitea_url = "https://git.ai2iu.com";
        settingValues.poll_minutes = 1.5;
        const badPoll = await tool.execute({ pull_request: "ai2iu/api-gateway#115" }, { conversationId: 7 });
        assert.match(JSON.stringify(badPoll), /every 5 minute\(s\)/, "a fractional poll_minutes falls back to 5");
        settingValues.poll_minutes = 999999;
        const hugePoll = await tool.execute({ pull_request: "ai2iu/api-gateway#116" }, { conversationId: 7 });
        assert.match(JSON.stringify(hugePoll), /every 5 minute\(s\)/, "an overflowing poll_minutes falls back to 5");
        settingValues.poll_minutes = 7;
        const goodPoll = await tool.execute({ pull_request: "ai2iu/api-gateway#117" }, { conversationId: 7 });
        assert.match(JSON.stringify(goodPoll), /every 7 minute\(s\)/, "a valid poll_minutes is used");
        settingValues.poll_minutes = 5;
        delete settingValues.gitea_url;
        await assert.rejects(
            () => tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 }),
            /the setting gitea_url is not set/,
            "an unset gitea_url makes the tool report it as missing",
        );
        settingValues.gitea_url = "https://git.ai2iu.com";
        delete settingValues.gitea_token;
        await assert.rejects(
            () => tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 }),
            /the setting gitea_token is not set/,
            "an unset gitea_token makes the tool report it as missing",
        );
        delete settingValues.gitea_url;
        await assert.rejects(
            () => tool.execute({ pull_request: "ai2iu/api-gateway#113" }, { conversationId: 7 }),
            /the settings gitea_url and gitea_token are not set/,
            "two missing settings use the plural phrase",
        );
        settingValues.gitea_url = "https://git.ai2iu.com";
        settingValues.gitea_token = "test-token";
        await commandHandler?.("ai2iu/api-gateway#115");
        await commandHandler?.("ai2iu/api-gateway#116");
        await commandHandler?.("ai2iu/api-gateway#117");
    }

    if (onDispose !== undefined) {
        onDispose();
    }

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
        toldReviewIds: [],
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

    console.log(
        "gitea-watch: the pull request forms, the quiet start, the reviews, the minimal payloads, the old watches file, the looks, and the end reasons pass.",
    );
} finally {
    rmSync(work, { recursive: true, force: true });
}
