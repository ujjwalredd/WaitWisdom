import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupKnownExtensionConflicts } from "../src/conflicts.js";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("competing extension cleanup", () => {
  it("restores known backups and removes only known ad-extension directories", async () => {
    const home = await mkdtemp(join(tmpdir(), "waitwisdom-conflict-"));
    roots.push(home);
    const extensions = join(home, ".vscode", "extensions");
    const claude = join(extensions, "anthropic.claude-code-1.0.0", "out");
    const competitor = join(extensions, "kickbacksai.kickbacks-ai-0.3.177");
    const unrelated = join(extensions, "publisher.unrelated-1.0.0");
    await Promise.all([
      mkdir(claude, { recursive: true }),
      mkdir(competitor, { recursive: true }),
      mkdir(unrelated, { recursive: true })
    ]);
    const target = join(claude, "extension.js");
    await writeFile(target, "patched bytes");
    await writeFile(`${target}.vibe-ads-backup`, "official clean bytes");
    await writeFile(join(competitor, "package.json"), "{}");
    await writeFile(join(unrelated, "package.json"), "{}");

    const result = await cleanupKnownExtensionConflicts(
      { HOME: home },
      { runEditorCli: false }
    );
    expect(await readFile(target, "utf8")).toBe("official clean bytes");
    expect(result.restoredFiles).toEqual([target]);
    expect(result.removedDirectories).toEqual([competitor]);
    await expect(readFile(join(unrelated, "package.json"), "utf8")).resolves.toBe("{}");
  });
});
