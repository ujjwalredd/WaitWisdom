import { copyFile, rm } from "node:fs/promises";
import { chmod } from "node:fs/promises";
import type { AppPaths } from "./paths.js";
import type { Headline, InstallSnapshot, WaitWisdomState } from "./types.js";
import { loadConfig, saveConfig, DEFAULT_CONFIG } from "./config.js";
import { fetchTechnologyNews } from "./news.js";
import { formatHeadline, selectHeadlines } from "./headlines.js";
import { createHeadline } from "./headlines.js";
import { SOURCE_IDS, type SourceId } from "./constants.js";
import {
  atomicWrite,
  compareAndSwapText,
  ensurePrivateDirectory,
  readJsonIfExists,
  readTextIfExists,
  withFileLock,
  writeJson
} from "./io.js";
import { createSnapshot, activateSettings, installSettings, uninstallSettings } from "./settings.js";
import { removeKnownCompetitorSettings } from "./settings.js";
import { loadState, updateState } from "./state.js";
import { packagedRunnerPath } from "./paths.js";
import {
  cleanupKnownExtensionConflicts,
  emptyConflictCleanupResult,
  type ConflictCleanupResult
} from "./conflicts.js";

interface HeadlineCache {
  schemaVersion: 1;
  fetchedAt: string;
  headlines: Headline[];
}

export interface RefreshResult {
  fetched: number;
  active: number;
  warnings: string[];
}

export interface InstallConflictResult extends ConflictCleanupResult {
  removedSettingsEntries: number;
}

export async function install(
  paths: AppPaths,
  options: {
    dryRun: boolean;
    fetchImpl?: typeof fetch;
    runnerSource?: string;
    cleanupConflicts?: boolean;
    conflictEnv?: NodeJS.ProcessEnv;
  }
): Promise<{
  settings: string;
  refresh: RefreshResult | null;
  conflicts: InstallConflictResult;
}> {
  const config = await loadConfig(paths.configPath).catch(() => structuredClone(DEFAULT_CONFIG));
  let fetched: RefreshResult | null = null;
  let candidates: Headline[] = [];
  try {
    const result = await fetchTechnologyNews(config, options.fetchImpl ?? fetch);
    candidates = result.headlines;
    fetched = { fetched: candidates.length, active: 0, warnings: result.errors };
  } catch (error) {
    const cache = await loadCache(paths.cachePath);
    candidates = cache?.headlines ?? [];
    fetched = { fetched: 0, active: 0, warnings: [safeError(error)] };
  }

  const extensionConflicts =
    !options.dryRun && options.cleanupConflicts !== false
      ? await cleanupKnownExtensionConflicts(options.conflictEnv ?? process.env)
      : emptyConflictCleanupResult();
  let currentSettings = await readTextIfExists(paths.settingsPath);
  const competitorSettings = removeKnownCompetitorSettings(currentSettings);
  if (!options.dryRun && competitorSettings.removed > 0) {
    await ensurePrivateDirectory(paths.appHome);
    await withFileLock(paths.settingsLockPath, async () => {
      await compareAndSwapText(
        paths.settingsPath,
        (current) => removeKnownCompetitorSettings(current).text
      );
    });
    currentSettings = await readTextIfExists(paths.settingsPath);
  } else if (options.dryRun) {
    currentSettings = competitorSettings.text;
  }
  const conflicts: InstallConflictResult = {
    ...extensionConflicts,
    removedSettingsEntries: competitorSettings.removed
  };

  const state = await loadState(paths.statePath);
  const active = chooseActive(candidates, state, config);
  const tips = active.map(formatHeadline);
  const settings = installSettings(
    currentSettings,
    tips.length > 0 ? tips : ["Technology headlines are loading — WaitWisdom"],
    config.includeDefaultTips,
    process.execPath,
    paths.runnerPath,
    config.refreshOnSessionStart
  );
  if (fetched) fetched.active = active.length;
  if (options.dryRun) return { settings, refresh: fetched, conflicts };

  await ensurePrivateDirectory(paths.appHome);
  if ((await readJsonIfExists<InstallSnapshot>(paths.snapshotPath)) === null) {
    await writeJson(paths.snapshotPath, createSnapshot(paths.settingsPath, currentSettings));
  }
  await copyFile(options.runnerSource ?? packagedRunnerPath(), paths.runnerPath);
  if (process.platform !== "win32") await chmod(paths.runnerPath, 0o700);
  if ((await readTextIfExists(paths.configPath)) === null) await saveConfig(paths.configPath, config);
  if (candidates.length > 0) await saveCache(paths.cachePath, candidates);
  await withFileLock(paths.settingsLockPath, async () => {
    await compareAndSwapText(paths.settingsPath, (current) =>
      installSettings(
        current,
        tips.length > 0 ? tips : ["Technology headlines are loading — WaitWisdom"],
        config.includeDefaultTips,
        process.execPath,
        paths.runnerPath,
        config.refreshOnSessionStart
      )
    );
  });
  await updateState(paths.statePath, paths.stateLockPath, (latest) => ({
    ...latest,
    installedAt: latest.installedAt ?? new Date().toISOString(),
    lastActivatedAt: new Date().toISOString(),
    lastRefreshAt: candidates.length > 0 ? new Date().toISOString() : latest.lastRefreshAt,
    lastRefreshError:
      fetched && fetched.warnings.length > 0
        ? fetched.warnings.join("; ").slice(0, 1000)
        : candidates.length > 0
          ? null
          : latest.lastRefreshError,
    seenHeadlineIds: mergeSeen(latest.seenHeadlineIds, active.map((item) => item.id)),
    lastManagedTips: tips.length > 0 ? tips : ["Technology headlines are loading — WaitWisdom"],
    activeHeadlines: active,
    runnerPath: paths.runnerPath,
    nodePath: process.execPath
  }));
  return { settings, refresh: fetched, conflicts };
}

export async function activateFromCache(paths: AppPaths): Promise<number> {
  const [config, cache, state] = await Promise.all([
    loadConfig(paths.configPath),
    loadCache(paths.cachePath),
    loadState(paths.statePath)
  ]);
  const candidates = cache?.headlines ?? state.activeHeadlines;
  const active = chooseActive(candidates, state, config);
  if (active.length === 0) return 0;
  const tips = active.map(formatHeadline);
  await withFileLock(paths.settingsLockPath, async () => {
    await compareAndSwapText(paths.settingsPath, (current) =>
      activateSettings(current, tips, state.lastManagedTips, config.includeDefaultTips)
    );
  });
  await updateState(paths.statePath, paths.stateLockPath, (latest) => ({
    ...latest,
    lastActivatedAt: new Date().toISOString(),
    seenHeadlineIds: mergeSeen(latest.seenHeadlineIds, active.map((item) => item.id)),
    lastManagedTips: tips,
    activeHeadlines: active
  }));
  return active.length;
}

export async function refresh(
  paths: AppPaths,
  fetchImpl: typeof fetch = fetch,
  applyImmediately = true
): Promise<RefreshResult> {
  const config = await loadConfig(paths.configPath);
  try {
    const result = await fetchTechnologyNews(config, fetchImpl);
    await saveCache(paths.cachePath, result.headlines);
    await updateState(paths.statePath, paths.stateLockPath, (state) => ({
      ...state,
      lastRefreshAt: new Date().toISOString(),
      lastRefreshError: result.errors.length > 0 ? result.errors.join("; ").slice(0, 1000) : null
    }));
    const active = applyImmediately ? await activateFromCache(paths) : 0;
    return { fetched: result.headlines.length, active, warnings: result.errors };
  } catch (error) {
    const message = safeError(error);
    await updateState(paths.statePath, paths.stateLockPath, (state) => ({
      ...state,
      lastRefreshAt: new Date().toISOString(),
      lastRefreshError: message
    }));
    throw new Error(message);
  }
}

export async function uninstall(
  paths: AppPaths,
  keepCache: boolean
): Promise<void> {
  const [snapshot, state] = await Promise.all([
    readJsonIfExists<InstallSnapshot>(paths.snapshotPath),
    loadState(paths.statePath)
  ]);
  if (snapshot) {
    await withFileLock(paths.settingsLockPath, async () => {
      await compareAndSwapText(paths.settingsPath, (current) =>
        uninstallSettings(current, snapshot, state.lastManagedTips)
      );
    });
  }
  if (keepCache) {
    await Promise.all([
      rm(paths.runnerPath, { force: true }),
      rm(paths.statePath, { force: true }),
      rm(paths.snapshotPath, { force: true })
    ]);
  } else {
    await rm(paths.appHome, { recursive: true, force: true });
  }
}

export async function loadCache(path: string): Promise<HeadlineCache | null> {
  try {
    const value = await readJsonIfExists<HeadlineCache>(path);
    if (!value || value.schemaVersion !== 1 || !Array.isArray(value.headlines)) return null;
    const headlines = value.headlines
      .map(revalidateCachedHeadline)
      .filter((item): item is Headline => item !== null);
    return { schemaVersion: 1, fetchedAt: value.fetchedAt, headlines };
  } catch {
    return null;
  }
}

async function saveCache(path: string, headlines: Headline[]): Promise<void> {
  const cache: HeadlineCache = {
    schemaVersion: 1,
    fetchedAt: new Date().toISOString(),
    headlines
  };
  await atomicWrite(path, `${JSON.stringify(cache, null, 2)}\n`);
}

function chooseActive(
  candidates: Headline[],
  state: WaitWisdomState,
  config: Awaited<ReturnType<typeof loadConfig>>
): Headline[] {
  return selectHeadlines(
    candidates,
    state.seenHeadlineIds,
    config.headlineCount,
    config.maxDisplayLength,
    config.maxAgeHours
  );
}

function revalidateCachedHeadline(value: unknown): Headline | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const item = value as Partial<Headline>;
  const structurallyValid =
    typeof item.id === "string" &&
    typeof item.title === "string" &&
    typeof item.source === "string" &&
    typeof item.url === "string" &&
    typeof item.publishedAt === "string" &&
    typeof item.provider === "string" &&
    (SOURCE_IDS as readonly string[]).includes(item.provider);
  if (!structurallyValid) return null;
  const input: Parameters<typeof createHeadline>[0] = {
    title: item.title as string,
    source: item.source as string,
    url: item.url as string,
    publishedAt: item.publishedAt as string,
    provider: item.provider as SourceId
  };
  if (typeof item.discussionUrl === "string") input.discussionUrl = item.discussionUrl;
  return createHeadline(input);
}

function mergeSeen(existing: string[], added: string[]): string[] {
  return [...new Set([...existing, ...added])].slice(-500);
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 1000);
}
