import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, loadConfig, saveConfig, validateConfig } from "../src/config.js";
import { SOURCE_DEFINITIONS, SOURCE_IDS } from "../src/sources.js";

const V1_DEFAULT = {
  schemaVersion: 1,
  sources: ["hacker-news", "bbc-technology", "ars-technica", "techcrunch"],
  headlineCount: 25,
  maxDisplayLength: 160,
  maxAgeHours: 48,
  refreshOnSessionStart: true,
  includeDefaultTips: false
};

describe("configuration migration", () => {
  it("keeps every fixed source registry entry internally consistent", () => {
    expect(new Set(SOURCE_IDS).size).toBe(10);
    for (const source of SOURCE_DEFINITIONS) {
      expect(new URL(source.url).protocol).toBe("https:");
      expect(new URL(source.url).hostname).toBe(source.hostname);
      expect(source.defaultEnabled).toBe(true);
    }
  });

  it("uses ten sources, 24 hours, and ten-minute refreshes for new installs", () => {
    expect(DEFAULT_CONFIG.schemaVersion).toBe(2);
    expect(DEFAULT_CONFIG.sources).toEqual(SOURCE_IDS);
    expect(DEFAULT_CONFIG.sources).toHaveLength(10);
    expect(DEFAULT_CONFIG.maxAgeHours).toBe(24);
    expect(DEFAULT_CONFIG.refreshIntervalMinutes).toBe(10);
  });

  it("expands only the original v1 default source list", () => {
    const migrated = validateConfig(V1_DEFAULT);
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.sources).toEqual(SOURCE_IDS);
    expect(migrated.maxAgeHours).toBe(48);
    expect(migrated.refreshIntervalMinutes).toBe(10);
  });

  it("preserves a customized v1 source list and settings", () => {
    const migrated = validateConfig({
      ...V1_DEFAULT,
      sources: ["hacker-news", "bbc-technology"],
      headlineCount: 12,
      maxAgeHours: 6
    });
    expect(migrated.sources).toEqual(["hacker-news", "bbc-technology"]);
    expect(migrated.headlineCount).toBe(12);
    expect(migrated.maxAgeHours).toBe(6);
  });

  it("can persist a loaded v1 configuration as schema v2", async () => {
    const root = await mkdtemp(join(tmpdir(), "waitwisdom-config-"));
    const path = join(root, "config.json");
    try {
      await writeFile(path, JSON.stringify(V1_DEFAULT));
      const migrated = await loadConfig(path);
      await saveConfig(path, migrated);
      expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
        schemaVersion: 2,
        refreshIntervalMinutes: 10
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates refresh intervals from one minute through one day", () => {
    expect(() => validateConfig({ ...DEFAULT_CONFIG, refreshIntervalMinutes: 0 })).toThrow(
      /refreshIntervalMinutes/
    );
    expect(() => validateConfig({ ...DEFAULT_CONFIG, refreshIntervalMinutes: 1_441 })).toThrow(
      /refreshIntervalMinutes/
    );
  });
});
