import { access } from "node:fs/promises";
import { parseArgs } from "node:util";
import { SOURCE_DEFINITIONS, SOURCE_IDS, type SourceId } from "./sources.js";
import { loadConfig, saveConfig } from "./config.js";
import { readJsonIfExists, readTextIfExists } from "./io.js";
import { getPaths } from "./paths.js";
import { inspectSettings } from "./settings.js";
import { loadState } from "./state.js";
import type { InstallSnapshot, WaitWisdomConfig } from "./types.js";
import {
  activateFromCache,
  cacheHeadlineCount,
  install,
  loadCache,
  refresh,
  uninstall
} from "./runtime.js";

declare const __WAITWISDOM_VERSION__: string;

export async function runCommand(argv: string[]): Promise<number> {
  const command = argv[0] ?? "help";
  const args = argv.slice(1);
  const paths = getPaths();
  switch (command) {
    case "install": {
      const parsed = parseArgs({ args, options: { "dry-run": { type: "boolean" } } });
      const result = await install(paths, { dryRun: parsed.values["dry-run"] ?? false });
      if (parsed.values["dry-run"]) {
        process.stdout.write(result.settings);
      } else {
        console.log(`WaitWisdom installed with ${result.refresh?.active ?? 0} live headlines.`);
        printConflictCleanup(result.conflicts);
        printWarnings(result.refresh?.warnings ?? []);
      }
      return 0;
    }
    case "uninstall": {
      const parsed = parseArgs({ args, options: { "keep-cache": { type: "boolean" } } });
      await uninstall(paths, parsed.values["keep-cache"] ?? false);
      console.log("WaitWisdom removed; previous Claude spinner settings restored.");
      return 0;
    }
    case "refresh": {
      const result = await refresh(paths);
      console.log(
        `Fetched ${result.fetched} headlines from ${result.updatedSources} source(s); ` +
          `${result.notModifiedSources} unchanged; activated ${result.active}.`
      );
      printWarnings(result.warnings);
      return 0;
    }
    case "config":
      return configure(args);
    case "current": {
      const state = await loadState(paths.statePath);
      if (state.activeHeadlines.length === 0) {
        console.log("No active headlines. Run: waitwisdom refresh");
        return 1;
      }
      state.activeHeadlines.forEach((item, index) => {
        console.log(`${index + 1}. ${item.title} — ${item.source}`);
        console.log(`   ${item.url}`);
      });
      return 0;
    }
    case "sources": {
      const [config, cache] = await Promise.all([
        loadConfig(paths.configPath),
        loadCache(paths.cachePath)
      ]);
      const enabled = new Set(config.sources);
      for (const source of SOURCE_DEFINITIONS) {
        const entry = cache?.sources[source.id];
        const status = !entry ? "never checked" : entry.lastError ? `error: ${entry.lastError}` : "ok";
        console.log(
          `${enabled.has(source.id) ? "enabled " : "disabled"} ${source.id} | ` +
            `${source.name} | ${entry?.headlines.length ?? 0} cached | ` +
            `${entry?.lastUpdatedAt ?? "never"} | ${status}`
        );
      }
      return 0;
    }
    case "status": {
      const [state, config, cache, settings] = await Promise.all([
        loadState(paths.statePath),
        loadConfig(paths.configPath),
        loadCache(paths.cachePath),
        readTextIfExists(paths.settingsPath)
      ]);
      const inspection = inspectSettings(settings);
      const enabledEntries = config.sources.map((sourceId) => cache?.sources[sourceId]);
      const healthySources = enabledEntries.filter(
        (entry) => entry && entry.lastError === null
      ).length;
      console.log(`Installed: ${state.installedAt ? "yes" : "no"}`);
      console.log(`Sources: ${config.sources.join(", ")}`);
      console.log(`Source health: ${healthySources}/${config.sources.length} healthy`);
      console.log(`Refresh interval: ${config.refreshIntervalMinutes} minute(s)`);
      console.log(`Cached headlines: ${cacheHeadlineCount(cache, config.sources)}`);
      console.log(`Active headlines: ${state.activeHeadlines.length}`);
      console.log(`Last refresh: ${state.lastRefreshAt ?? "never"}`);
      console.log(`Last refresh error: ${state.lastRefreshError ?? "none"}`);
      console.log(`Managed hooks: ${inspection.managedHooks}`);
      return 0;
    }
    case "doctor": {
      const parsed = parseArgs({ args, options: { repair: { type: "boolean" } } });
      if (parsed.values.repair) {
        await install(paths, { dryRun: false });
        console.log("WaitWisdom installation repaired.");
      }
      const checks = await doctor();
      checks.forEach((check) => console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`));
      return checks.every((check) => check.ok) ? 0 : 1;
    }
    case "upgrade": {
      const result = await install(paths, { dryRun: false });
      console.log(`WaitWisdom runtime upgraded to ${__WAITWISDOM_VERSION__}.`);
      printConflictCleanup(result.conflicts);
      printWarnings(result.refresh?.warnings ?? []);
      return 0;
    }
    case "session-activate":
      await activateFromCache(paths);
      return 0;
    case "session-refresh":
      await refresh(paths, fetch, true, false);
      return 0;
    case "version":
    case "--version":
    case "-v":
      console.log(__WAITWISDOM_VERSION__);
      return 0;
    case "help":
    case "--help":
    case "-h":
      printHelp();
      return 0;
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

async function configure(args: string[]): Promise<number> {
  const paths = getPaths();
  const parsed = parseArgs({
    args,
    options: {
      sources: { type: "string" },
      headlines: { type: "string" },
      "max-length": { type: "string" },
      "max-age-hours": { type: "string" },
      "refresh-minutes": { type: "string" },
      refresh: { type: "string" },
      "include-default-tips": { type: "string" }
    }
  });
  const current = await loadConfig(paths.configPath);
  const hasChanges = Object.values(parsed.values).some((value) => value !== undefined);
  if (!hasChanges) {
    console.log(JSON.stringify(current, null, 2));
    return 0;
  }
  const next: WaitWisdomConfig = {
    ...current,
    sources: parsed.values.sources ? parseSources(parsed.values.sources) : current.sources,
    headlineCount: parsed.values.headlines
      ? parseInteger(parsed.values.headlines, "headlines")
      : current.headlineCount,
    maxDisplayLength: parsed.values["max-length"]
      ? parseInteger(parsed.values["max-length"], "max-length")
      : current.maxDisplayLength,
    maxAgeHours: parsed.values["max-age-hours"]
      ? parseInteger(parsed.values["max-age-hours"], "max-age-hours")
      : current.maxAgeHours,
    refreshIntervalMinutes: parsed.values["refresh-minutes"]
      ? parseInteger(parsed.values["refresh-minutes"], "refresh-minutes")
      : current.refreshIntervalMinutes,
    refreshOnSessionStart: parsed.values.refresh
      ? parseBoolean(parsed.values.refresh, "refresh")
      : current.refreshOnSessionStart,
    includeDefaultTips: parsed.values["include-default-tips"]
      ? parseBoolean(parsed.values["include-default-tips"], "include-default-tips")
      : current.includeDefaultTips
  };
  await saveConfig(paths.configPath, next);
  if ((await readJsonIfExists<InstallSnapshot>(paths.snapshotPath)) !== null) {
    await install(paths, { dryRun: false });
  }
  console.log("WaitWisdom configuration updated.");
  return 0;
}

async function doctor(): Promise<Array<{ name: string; ok: boolean; detail: string }>> {
  const paths = getPaths();
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  checks.push(await fileCheck("runner", paths.runnerPath));
  checks.push(await fileCheck("configuration", paths.configPath));
  checks.push(await fileCheck("install snapshot", paths.snapshotPath));
  try {
    const settings = inspectSettings(await readTextIfExists(paths.settingsPath));
    checks.push({
      name: "Claude hook",
      ok: settings.managedHooks === 2 || settings.managedHooks === 1,
      detail: `${settings.managedHooks} managed hook(s)`
    });
    checks.push({
      name: "spinner headlines",
      ok:
        settings.spinnerEnabled &&
        settings.currentTips.length > 0 &&
        settings.currentVerbs.length > 0 &&
        settings.verbMode === "replace",
      detail:
        `${settings.currentTips.length} active tip(s), ` +
        `${settings.currentVerbs.length} visible spinner headline(s)`
    });
  } catch (error) {
    checks.push({ name: "Claude settings", ok: false, detail: safeError(error) });
  }
  return checks;
}

async function fileCheck(name: string, path: string): Promise<{ name: string; ok: boolean; detail: string }> {
  try {
    await access(path);
    return { name, ok: true, detail: path };
  } catch {
    return { name, ok: false, detail: `missing: ${path}` };
  }
}

function parseSources(value: string): SourceId[] {
  const allowed = new Set<string>(SOURCE_IDS);
  const sources = value.split(",").map((item) => item.trim()).filter(Boolean);
  if (sources.length === 0 || sources.some((source) => !allowed.has(source))) {
    throw new Error(`sources must be a comma-separated subset of: ${SOURCE_IDS.join(", ")}`);
  }
  return [...new Set(sources)] as SourceId[];
}

function parseInteger(value: string, name: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer`);
  return Number.parseInt(value, 10);
}

function parseBoolean(value: string, name: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function printWarnings(warnings: string[]): void {
  warnings.forEach((warning) => console.warn(`Warning: ${warning}`));
}

function printConflictCleanup(result: {
  removedExtensionIds: string[];
  removedDirectories: string[];
  restoredFiles: string[];
  removedSettingsEntries: number;
  warnings: string[];
}): void {
  const removed = new Set([...result.removedExtensionIds, ...result.removedDirectories]);
  if (removed.size > 0 || result.restoredFiles.length > 0 || result.removedSettingsEntries > 0) {
    console.log(
      `Replaced competing wait-state integrations: ${removed.size} extension install(s), ` +
        `${result.restoredFiles.length} patched file(s), ${result.removedSettingsEntries} setting(s).`
    );
  }
  printWarnings(result.warnings);
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, " ").slice(0, 500);
}

function printHelp(): void {
  console.log(`WaitWisdom ${__WAITWISDOM_VERSION__}

Fresh technology headlines in Claude Code wait states. No model calls or token use.

Commands:
  waitwisdom install [--dry-run]
  waitwisdom uninstall [--keep-cache]
  waitwisdom refresh
  waitwisdom config [--sources LIST] [--headlines N] [--max-length N]
                    [--max-age-hours N] [--refresh-minutes N]
                    [--refresh true|false]
                    [--include-default-tips true|false]
  waitwisdom current
  waitwisdom sources
  waitwisdom status
  waitwisdom doctor [--repair]
  npx waitwisdom@latest upgrade

Sources: ${SOURCE_IDS.join(", ")}`);
}
