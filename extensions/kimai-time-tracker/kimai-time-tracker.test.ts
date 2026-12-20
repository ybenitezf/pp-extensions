/**
 * The fixture checks of tasks 2.1, 2.2, and 1.4: the billable check, with throwaway repositories in /tmp, the evidence
 * extraction, and the day key in a configured zone. Run it:
 * `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts`
 *
 * The module imports `@earendil-works/pi-durable`, which the drop-in folder holds. The test copies the module into a
 * temporary folder with that folder's `node_modules` beside it, as `scripts/check.sh` does, and imports the copy.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const dropin = `${process.env.PI_POCKET_DIR ?? join(homedir(), ".pi-pocket")}/extensions`;
const work = mkdtempSync(join(tmpdir(), "kimai-time-tracker-test."));

/** A throwaway repository: a folder with a git repository and, when given, one remote. */
function makeRepo(name: string, remote?: string): string {
    const dir = join(work, "repos", name);
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["-c", "init.defaultBranch=main", "init", dir], { stdio: "ignore" });
    if (remote !== undefined) {
        execFileSync("git", ["-C", dir, "remote", "add", "origin", remote], { stdio: "ignore" });
    }
    return dir;
}

try {
    symlinkSync(join(dropin, "node_modules"), join(work, "node_modules"), "dir");
    cpSync(join(here, "kimai-time-tracker.ts"), join(work, "kimai-time-tracker.ts"));
    const tracker = (await import(pathToFileURL(join(work, "kimai-time-tracker.ts")).href)) as {
        repoAt(cwd: string): Promise<{ repo: string; branch: string } | undefined>;
        extractRefs(branch: string, texts: readonly string[], repo: string): string[];
        dayKey(ms: number, tz?: string): string;
        needsQuestion(ids: unknown, block: unknown): boolean;
        questionCard(
            conversationId: string,
            taskId: string,
            callId: string,
        ): {
            id: string;
            title: string;
            fields?: readonly {
                choices?: readonly { label: string }[];
                other?: boolean;
                placeholder?: string;
            }[];
        };
        parseAnswer(value: string, repo: string): string | undefined;
        mapBlock(
            ids: unknown,
            block: unknown,
            reference?: string,
        ):
            | {
                  projectId?: number;
                  projectName?: string;
                  activityId?: number;
                  activityName?: string;
                  note?: string;
                  rule?: string;
              }
            | undefined;
        describe(block: unknown, mapping: unknown, reference?: string): string;
        booking(
            ids: unknown,
            block: unknown,
            reference?: string,
        ):
            | {
                  mapping: {
                      projectName?: string;
                      activityName?: string;
                      note?: string;
                  };
                  description: string;
              }
            | undefined;
        holdBlock(question: unknown, dayEnded: boolean): boolean;
        blockRemains(block: unknown, question: unknown): boolean;
        digestRows(blocks: readonly unknown[]): {
            project: string;
            activity: string;
            bookedMinutes: number;
            heldMinutes: number;
            heldReasons: string[];
        }[];
    };

    // A small Kimai catalog: a project table, a FIZZY card activity, and a Gitea issue activity.
    const ids = {
        projects: [
            { id: 1, name: "Ai2iu-OCR-MVP" },
            { id: 2, name: "Ai2iu-Infrastructure" },
        ],
        activities: [
            { id: 10, name: "FIZZY-142 parser", project: 1, visible: true },
            { id: 11, name: "api-gateway work", project: 1, visible: true },
            { id: 12, name: "api-gateway#42 fix", project: 1, visible: true },
        ],
        at: 1,
    };
    const block = {
        id: "1:1000",
        session: 1,
        repo: "api-gateway",
        branch: "main",
        begin: 1000,
        end: 2000,
        refs: [] as string[],
        state: "queued",
    };

    // ─── Task 2.1: the billable check ────────────────────────────────────────────────────────────────────────
    const ssh = await tracker.repoAt(makeRepo("ssh", "git@git.ai2iu.com:ai2iu/api-gateway.git"));
    assert.equal(ssh?.repo, "api-gateway", "a git remote under ai2iu on git.ai2iu.com is billable");
    assert.equal(ssh?.branch, "main", "the branch of the repository is the branch of the session");

    const https = await tracker.repoAt(makeRepo("https", "https://git.ai2iu.com/ai2iu/ocr-api.git"));
    assert.equal(https?.repo, "ocr-api", "the same remote over HTTPS is billable");

    const otherHost = await tracker.repoAt(makeRepo("other-host", "https://github.com/ai2iu/other.git"));
    assert.equal(otherHost, undefined, "a remote of another host is not billable");

    const otherOrg = await tracker.repoAt(makeRepo("other-org", "https://git.ai2iu.com/other-org/repo.git"));
    assert.equal(otherOrg, undefined, "a remote of another organization is not billable");

    const noRemote = await tracker.repoAt(makeRepo("no-remote"));
    assert.equal(noRemote, undefined, "a repository without a remote is not billable");

    const noRepo = join(work, "not-a-repository");
    mkdirSync(noRepo, { recursive: true });
    assert.equal(await tracker.repoAt(noRepo), undefined, "a folder that is not a repository is not billable");

    // ─── Task 2.1: a resolving card never asks the question ───────────────────────────────────────────────
    assert.equal(
        tracker.needsQuestion(ids, { ...block, refs: ["FIZZY-142"] }),
        false,
        "a session with a resolving FIZZY card reaches no question card",
    );
    assert.equal(
        tracker.needsQuestion(ids, { ...block, refs: ["FIZZY-999"] }),
        true,
        "a FIZZY reference that resolves nothing falls through to the table and asks",
    );
    assert.equal(
        tracker.needsQuestion(ids, block),
        true,
        "a block with no card or issue reference would book by rule (c) or (d) and asks",
    );

    // ─── Task 2.2: the card's choices, typed answer, and unique id ──────────────────────────────────────
    const card = tracker.questionCard("1", "task-1", "call-1");
    assert.equal(card.title, "Book this session's time?", "the card asks whether to book the session's time");
    const field = card.fields?.[0];
    assert.deepEqual(
        field?.choices?.map((choice) => choice.label),
        ["Track it", "Not billable this session"],
        "the card offers the 2 choices",
    );
    assert.equal(field?.other, true, "the card accepts a typed answer");
    assert.match(String(field?.placeholder ?? ""), /FIZZY-142|#42/, "the placeholder names a card or issue number");
    assert.notEqual(
        tracker.questionCard("1", "task-1", "call-1").id,
        tracker.questionCard("1", "task-1", "call-2").id,
        "each waiting card has a unique id",
    );

    // ─── Task 2.3: the typed answer names the card or issue ─────────────────────────────────────────────
    const parse = (value: string, repo = "api-gateway") => tracker.parseAnswer(value, repo);
    assert.equal(parse("FIZZY-142"), "FIZZY-142", "a typed FIZZY number names the card");
    assert.equal(parse("142"), "FIZZY-142", "a bare number names the FIZZY card");
    assert.equal(
        parse("https://fizzy.example.com/123/cards/142"),
        "FIZZY-142",
        "a FIZZY card link names the card by the number after cards in the link",
    );
    assert.equal(parse("#42"), "api-gateway#42", "a bare issue number names the issue of the session's repo");
    assert.equal(parse("ocr-api#42"), "ocr-api#42", "an issue of a named repository names that issue");
    assert.equal(
        parse("https://git.ai2iu.com/ai2iu/ocr-api/issues/42"),
        "ocr-api#42",
        "a Gitea issue link names the issue and repository in the link",
    );
    assert.equal(parse("nothing to see here"), undefined, "an unreadable answer yields no reference");
    assert.equal(parse("   "), undefined, "an empty answer yields no reference");

    // ─── Task 3.1: the typed answer is the first mapping rule ───────────────────────────────────────────
    const typed = tracker.mapBlock(ids, block, "FIZZY-142");
    assert.equal(typed?.activityId, 10, "the typed FIZZY card maps to the activity of FIZZY-142");
    assert.equal(typed?.activityName, "FIZZY-142 parser", "the activity is the one that carries the card");
    assert.equal(typed?.projectName, "Ai2iu-OCR-MVP", "the project is that of the resolved card");
    const typedDescription = tracker.describe(block, typed, "FIZZY-142");
    assert.match(typedDescription, /FIZZY-142/, "the description names the typed card");
    assert.match(typedDescription, /api-gateway/, "the description names the repository");
    assert.match(typedDescription, /main/, "the description names the branch");

    const issueTyped = tracker.mapBlock(ids, block, "api-gateway#42");
    assert.equal(issueTyped?.activityId, 12, "a typed Gitea issue resolves to its issue activity");

    const tableOnly = tracker.mapBlock(ids, block);
    assert.equal(tableOnly?.projectName, "Ai2iu-OCR-MVP", "with no answer the repository table maps the block");
    assert.equal(tableOnly?.activityId, 11, "the table picks the activity named like the repository");

    // ─── Task 3.2: the answer applies to its session only and stays out of the stored refs ─────────────
    const firstSession = { ...block, id: "1:1000", session: 1, refs: [] as string[] };
    const secondSession = { ...block, id: "2:1000", session: 2, refs: [] as string[] };
    const firstMap = tracker.mapBlock(ids, firstSession, "FIZZY-142");
    const firstDescription = tracker.describe(firstSession, firstMap, "FIZZY-142");
    assert.equal(firstMap?.activityId, 10, "the first session maps by its typed answer");
    assert.match(firstDescription, /FIZZY-142/, "the first session's description names its answer");
    assert.deepEqual(firstSession.refs, [], "the typed answer is not added to the block's stored refs");
    const secondMap = tracker.mapBlock(ids, secondSession);
    assert.equal(secondMap?.activityId, 11, "a second session maps by its own rules, not the first session's answer");
    const secondDescription = tracker.describe(secondSession, secondMap);
    assert.doesNotMatch(
        secondDescription,
        /FIZZY-142/,
        "the first session's answer is not in the second session's description",
    );
    assert.deepEqual(secondSession.refs, [], "the second session's refs stay empty");

    // ─── Task 4.1: a waiting card holds its session's blocks and the digest shows them held ────────────
    assert.equal(tracker.holdBlock({ state: "waiting" }, false), true, "a queued block waits while its card waits");
    assert.equal(tracker.holdBlock({ state: "waiting" }, true), false, "the day-end flush ignores the hold");
    assert.equal(tracker.holdBlock({ state: "answered", answer: "tracking" }, false), false, "an answer releases the block");
    assert.equal(tracker.holdBlock(undefined, false), false, "a session that never asked holds nothing");
    const heldRows = tracker.digestRows([
        {
            ...block,
            id: "held:1",
            session: 3,
            state: "queued",
            begin: 0,
            end: 30 * 60_000,
            project: "Ai2iu-OCR-MVP",
            activity: "api-gateway work",
        },
    ]);
    assert.equal(heldRows[0]?.bookedMinutes, 0, "a held block is not booked");
    assert.equal(heldRows[0]?.heldMinutes, 30, "the digest shows a held block's minutes as held");
    assert.ok(heldRows[0]?.heldReasons.includes("not posted yet"), "the digest says why the time is held");

    // ─── Task 4.2: a typed answer releases held blocks in live and dry-run records ─────────────────────
    assert.equal(
        tracker.holdBlock({ state: "answered", answer: { ref: "FIZZY-142" } }, false),
        false,
        "a typed answer releases the session's held blocks",
    );
    const released = tracker.booking(ids, block, "FIZZY-142");
    assert.equal(released?.mapping.activityName, "FIZZY-142 parser", "a released block maps to the typed card");
    const dryRecord = {
        ...block,
        id: "1:1000",
        session: 1,
        state: "dry",
        project: released?.mapping.projectName,
        activity: released?.mapping.activityName,
        note: released?.mapping.note,
        description: released?.description,
    };
    assert.equal(dryRecord.activity, "FIZZY-142 parser", "the dry-run record carries the typed card's activity");
    assert.match(String(dryRecord.description), /FIZZY-142/, "the dry-run record names the typed card");

    // ─── Task 4.3: the day-end flush books a waiting card's blocks by rules (c) and (d) ─────────────────
    assert.equal(
        tracker.holdBlock({ state: "waiting" }, true),
        false,
        "an ended day with a waiting card is not held",
    );
    const tableOnlyEnded = tracker.booking(ids, block);
    assert.equal(tableOnlyEnded?.mapping.projectName, "Ai2iu-OCR-MVP", "an ended day books by the repository table");
    assert.equal(tableOnlyEnded?.mapping.activityName, "api-gateway work", "the table activity is the one booked");
    const unknownRepo = { ...block, id: "1:1000", repo: "unknown-repo" };
    const fallbackEnded = tracker.booking(ids, unknownRepo);
    assert.equal(fallbackEnded?.mapping.projectName, "Ai2iu-OCR-MVP", "an unknown repo falls back to the default project");
    assert.equal(fallbackEnded?.mapping.note, "no card matched", "the fallback record says no card matched");
    assert.match(String(fallbackEnded?.description), /no card matched/, "the fallback description carries the note");

    // ─── Task 4.4: the not-billable gate removes held blocks and makes no dry-run record ─────────────────
    const notBillable = { state: "answered", answer: "not-billable" };
    assert.equal(
        tracker.blockRemains({ ...block, state: "queued" }, notBillable),
        false,
        "a not-billable answer removes the session's held queues",
    );
    assert.equal(
        tracker.blockRemains({ ...block, state: "buffered" }, notBillable),
        false,
        "a not-billable answer removes a short buffered block too",
    );
    assert.equal(
        tracker.blockRemains({ ...block, state: "dry" }, notBillable),
        false,
        "a not-billable session records no dry-run record",
    );
    assert.equal(
        tracker.blockRemains({ ...block, state: "posted" }, notBillable),
        true,
        "an entry posted before the answer stays in Kimai",
    );
    assert.equal(
        tracker.blockRemains({ ...block, state: "queued" }, { state: "answered", answer: "tracking" }),
        true,
        "the tracking answer keeps the session's blocks",
    );

    // ─── Task 2.2: the evidence extraction ────────────────────────────────────────────────────────────────
    const refs = tracker.extractRefs("FIZZY-142-parser", ["fix api-gateway#42 and #7"], "api-gateway");
    assert.deepEqual(
        refs,
        ["FIZZY-142", "api-gateway#42", "api-gateway#7"],
        "the card, the issue of the repository, and the bare issue in the repository's context",
    );

    assert.deepEqual(
        tracker.extractRefs("main", ["a commit with nothing to name"], "api-gateway"),
        [],
        "a text without a reference yields no reference",
    );

    // ─── Task 1.4: the day key in a configured zone ────────────────────────────────────────────────────────
    // 02:44 on 12 December in CET is 20:44 on 11 December in Havana: the owner's evening work.
    const earlyCet = Date.parse("2026-12-12T02:44:00+01:00");
    assert.equal(
        tracker.dayKey(earlyCet, "America/Havana"),
        "2026-12-11",
        "the day key follows the configured zone, not the server's zone",
    );

    // Local noon is the same day in every real zone, so the expected key needs no zone of its own.
    const localNoon = new Date(2026, 11, 12, 12, 0, 0).getTime();
    assert.equal(tracker.dayKey(localNoon), "2026-12-12", "without a zone the day key is the server's local day");
    assert.equal(tracker.dayKey(localNoon, "local"), "2026-12-12", "the zone local is the server's local day");
    assert.equal(
        tracker.dayKey(localNoon, "Not/AZone"),
        "2026-12-12",
        "a zone name that Intl refuses keeps the server's local day",
    );

    console.log(
        "kimai-time-tracker: the billable check, evidence, question card, mapping, hold, and day key pass.",
    );
} finally {
    rmSync(work, { recursive: true, force: true });
}
