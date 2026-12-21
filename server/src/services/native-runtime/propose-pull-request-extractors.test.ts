import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { extractLocalWorkspaceGitPatch } from "./propose-pull-request-extractors.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];
afterAll(() => {
  return Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("extractLocalWorkspaceGitPatch", () => {
  // Regression (Soatrix): the extractor copies the repository index into a
  // temp index and stages with `add -A`, which trusts the copied stat cache.
  // A same-size rewrite whose mtime matches the cached entry (same coarse
  // timestamp tick, as observed on CI runners) used to be reported as an empty
  // workspace diff and rejected by the empty_diff safety gate. The rebuilt
  // index must content-verify the worktree instead of trusting stale stat.
  it("re-detects a same-size rewrite hidden by the copied index's stat cache", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paperclip-extract-stale-"));
    tempDirs.push(dir);
    const git = (args: string[]) =>
      execFileAsync("git", args, {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: dir,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
    await git(["init", "-b", "main"]);
    // Ignore ctime (not faking-able) so a restored mtime plus the identical
    // size make the copied index believe the rewritten file is unchanged.
    await git(["config", "core.trustctime", "false"]);
    await mkdir(path.join(dir, "src"), { recursive: true });
    const file = path.join(dir, "src/index.ts");
    await writeFile(file, "export const answer = 41;\n");
    await git(["add", "."]);
    await git(["commit", "-m", "initial commit"]);
    const cached = await stat(file);
    await writeFile(file, "export const answer = 42;\n");
    await utimes(file, cached.atime, cached.mtime);

    const extracted = await extractLocalWorkspaceGitPatch({ workspaceRoot: dir, baseBranch: "main" });

    expect(extracted.baseSha).toBeTruthy();
    expect(extracted.files.map((entry) => entry.path)).toEqual(["src/index.ts"]);
    expect(extracted.patch).toContain("answer = 42");
  });
});
