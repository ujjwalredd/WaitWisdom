import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPaths } from "../src/paths.js";
import { saveConfig, DEFAULT_CONFIG } from "../src/config.js";
import { cachedHeadlines, install, loadCache, uninstall } from "../src/runtime.js";
import { SOURCE_IDS } from "../src/sources.js";
import { inspectSettings, parseSettings } from "../src/settings.js";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("installation lifecycle", () => {
  it("installs, runs a silent hook, and restores previous settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "waitwisdom-test-"));
    roots.push(root);
    const home = join(root, "home");
    const settingsPath = join(root, "claude", "settings.json");
    const env = {
      ...process.env,
      WAITWISDOM_HOME: home,
      WAITWISDOM_CLAUDE_SETTINGS: settingsPath
    };
    const paths = getPaths(env);
    await mkdir(join(root, "claude"), { recursive: true });
    await writeFile(settingsPath, '{"theme":"dark","spinnerTipsEnabled":false}\n', {
      encoding: "utf8",
      flag: "wx"
    });
    await saveConfig(paths.configPath, {
      ...DEFAULT_CONFIG,
      sources: ["bbc-technology"],
      headlineCount: 2
    });
    const now = new Date().toUTCString();
    const rss = `<rss><channel>
      <item><title>AI platform releases secure API</title><link>https://example.com/one</link><pubDate>${now}</pubDate></item>
      <item><title>Linux project publishes new version</title><link>https://example.com/two</link><pubDate>${now}</pubDate></item>
    </channel></rss>`;
    const mocked = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(rss, { headers: { "content-type": "application/rss+xml" } })
    );
    await install(paths, {
      dryRun: false,
      fetchImpl: mocked,
      runnerSource: resolve("dist/cli.mjs"),
      cleanupConflicts: false
    });

    const installedText = await readFile(settingsPath, "utf8");
    const inspection = inspectSettings(installedText);
    expect(inspection.currentTips).toHaveLength(2);
    expect(inspection.currentVerbs).toHaveLength(2);
    expect(inspection.verbMode).toBe("replace");
    expect(inspection.managedHooks).toBe(2);
    expect(parseSettings(installedText).theme).toBe("dark");

    const hook = spawnSync(process.execPath, [paths.runnerPath, "session-activate", "--waitwisdom-managed=v1"], {
      env,
      encoding: "utf8",
      timeout: 2_000
    });
    expect(hook.status).toBe(0);
    expect(hook.stdout).toBe("");
    expect(hook.stderr).toBe("");

    const refreshHook = spawnSync(
      process.execPath,
      [paths.runnerPath, "session-refresh", "--waitwisdom-managed=v1"],
      { env, encoding: "utf8", timeout: 2_000 }
    );
    expect(refreshHook.status).toBe(0);
    expect(refreshHook.stdout).toBe("");
    expect(refreshHook.stderr).toBe("");

    const sources = spawnSync(process.execPath, [paths.runnerPath, "sources"], {
      env,
      encoding: "utf8",
      timeout: 2_000
    });
    expect(sources.status).toBe(0);
    expect(sources.stdout).toContain("enabled  bbc-technology");

    await uninstall(paths, false);
    const restored = parseSettings(await readFile(settingsPath, "utf8"));
    expect(restored).toEqual({ theme: "dark", spinnerTipsEnabled: false });
  });

  it("rejects hostile records loaded from a tampered cache", async () => {
    const root = await mkdtemp(join(tmpdir(), "waitwisdom-cache-test-"));
    roots.push(root);
    const cachePath = join(root, "cache.json");
    await writeFile(cachePath, JSON.stringify({
      schemaVersion: 1,
      fetchedAt: new Date().toISOString(),
      headlines: [{
        id: "forged",
        title: "AI release\u001b[31m",
        source: "example.com",
        url: "https://example.com/story",
        publishedAt: new Date().toISOString(),
        provider: "hacker-news"
      }]
    }));
    const cache = await loadCache(cachePath);
    expect(cache && cachedHeadlines(cache, SOURCE_IDS)).toEqual([]);
  });
});
