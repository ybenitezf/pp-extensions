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

    console.log("kimai-time-tracker: the billable check, the evidence extraction, and the day key pass.");
} finally {
    rmSync(work, { recursive: true, force: true });
}
