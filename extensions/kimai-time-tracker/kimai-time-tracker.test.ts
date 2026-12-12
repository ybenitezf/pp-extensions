/**
 * The fixture checks of tasks 2.1 and 2.2: the billable check, with throwaway repositories in /tmp, and the evidence
 * extraction. Run it: `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts`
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

    console.log("kimai-time-tracker: the billable check and the evidence extraction pass.");
} finally {
    rmSync(work, { recursive: true, force: true });
}
