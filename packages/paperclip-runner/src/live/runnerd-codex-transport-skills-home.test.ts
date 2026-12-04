import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  materializeNativeRuntimeSkills,
  releaseMaterializedNativeRuntimeSkills,
} from "../drivers/runtime-context-materializer.js";
import { createCapabilityRunnerdCodexTransport } from "./runnerd-codex-transport.js";

// The server keeps one runner state directory per native session, so a later
// run starts in a directory whose isolated Codex home still holds the sealed
// skills snapshot published for an earlier run. A fresh launch must replace
// that snapshot instead of failing with "skills home must be a fresh
// destination".
it("replaces a prior run's skills snapshot when a fresh Codex launch reuses the session state directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "runnerd-reused-skills-home-"));
  const artifact = join(root, "unexecuted-artifact");
  await writeFile(artifact, "never executed");
  const skillsHome = join(root, "codex-home", "skills");
  await mkdir(join(root, "codex-home"), { recursive: true, mode: 0o700 });
  await materializeNativeRuntimeSkills(null, skillsHome);
  const registration = vi.fn(async () => {
    throw new Error("registration reached");
  });
  const launch = vi.fn(() => {
    throw new Error("unexpected launch");
  });
  const bundle = createCapabilityRunnerdCodexTransport({
    stateDirectory: root,
    runnerBinary: artifact,
    codexCommand: artifact,
    provider: "codex",
    closeGraceMs: 1000,
    controlPlaneRegistration: registration,
    runnerProcessLauncher: launch,
  });
  try {
    const opening = bundle.transport.request("thread/start", {
      cwd: root,
      model: "gpt-test",
      dynamicTools: [],
    });
    const failure = await opening.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(failure)).not.toContain("skills home must be a fresh destination");
    expect(registration).toHaveBeenCalled();
    expect((await stat(skillsHome)).isDirectory()).toBe(true);
  } finally {
    await bundle.transport.close("test complete").catch(() => undefined);
    await releaseMaterializedNativeRuntimeSkills(skillsHome).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
