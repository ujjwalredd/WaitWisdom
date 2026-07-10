import { chmod, copyFile, rm } from "node:fs/promises";
import type { AppPaths } from "./paths.js";
import type {
  Headline,
  HeadlineCache,
  InstallSnapshot,
  SourceCacheEntry,
  WaitWisdomConfig,
  WaitWisdomState
} from "./types.js";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "./config.js";
import {
  fetchTechnologyNews,
  sanitizeValidator,
  type FeedValidators,
  type FetchNewsResult
} from "./news.js";
import { createHeadline, formatHeadline, selectHeadlines } from "./headlines.js";
import {
  SOURCE_IDS,
  type SourceId
} from "./sources.js";
import {
  atomicWrite,
  compareAndSwapText,
  ensurePrivateDirectory,
  readJsonIfExists,
  readTextIfExists,
  withFileLock,
  writeJson
} from "./io.js";
import { activateSettings, createSnapshot, installSettings, uninstallSettings } from "./settings.js";
import { removeKnownCompetitorSettings } from "./settings.js";
import { loadState, updateState } from "./state.js";
import { packagedRunnerPath } from "./paths.js";
import { MAX_SEEN_HEADLINE_IDS } from "./constants.js";
import {
  cleanupKnownExtensionConflicts,
  emptyConflictCleanupResult,
  type ConflictCleanupResult
} from "./conflicts.js";

interface LegacyHeadlineCache {
  schemaVersion: 1;
  fetchedAt: string;
  headlines: unknown[];
}

interface CacheRefreshResult {
  cache: HeadlineCache;
  attemptedSources: number;
  updatedSources: number;
  notModifiedSources: number;
  skippedSources: number;
  fetchedHeadlines: number;
  warnings: string[];
}

export interface RefreshResult {
  fetched: number;
  active: number;
  attemptedSources: number;
  updatedSources: number;
  notModifiedSources: number;
  skippedSources: number;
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
  const fetchImpl = options.fetchImpl ?? fetch;
  const extensionConflicts =
    !options.dryRun && options.cleanupConflicts !== false
      ? await cleanupKnownExtensionConflicts(options.conflictEnv ?? process.env)
      : emptyConflictCleanupResult();
  let currentSettings = await readTextIfExists(paths.settingsPath);
  const competitorSettings = removeKnownCompetitorSettings(currentSettings);
  if (!options.dryRun && competitorSettings.removed > 0) {
    await ensurePrivateDirectory(paths.appHome);
    await withFileLock(paths.settingsLockPath, async () => {
      await compareAndSwapText(paths.settingsPath, (current) =>
        removeKnownCompetitorSettings(current).text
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

  let cache = (await loadCache(paths.cachePath)) ?? emptyCache();
  let cacheRefresh: CacheRefreshResult | null = null;
  if (options.dryRun) {
    const fetched = await fetchTechnologyNews(config, fetchImpl, validatorsFromCache(cache));
    cache = applyFetchResult(cache, fetched, config.sources, new Date().toISOString());
    cacheRefresh = summarizeFetch(cache, fetched, config.sources.length, 0);
  } else {
    await ensurePrivateDirectory(paths.appHome);
    if ((await readJsonIfExists<InstallSnapshot>(paths.snapshotPath)) === null) {
      await writeJson(paths.snapshotPath, createSnapshot(paths.settingsPath, currentSettings));
    }
    await copyFile(options.runnerSource ?? packagedRunnerPath(), paths.runnerPath);
    if (process.platform !== "win32") await chmod(paths.runnerPath, 0o700);
    await saveConfig(paths.configPath, config);
    cacheRefresh = await refreshCache(paths, config, fetchImpl, true);
    cache = cacheRefresh.cache;
  }

  const state = await loadState(paths.statePath);
  const candidates = cachedHeadlines(cache, config.sources);
  const active = chooseActive(candidates, state, config);
  const tips = managedTips(active);
  const settings = installSettings(
    currentSettings,
    tips,
    config.includeDefaultTips,
    process.execPath,
    paths.runnerPath,
    config.refreshOnSessionStart
  );
  const refreshResult = cacheRefresh ? toRefreshResult(cacheRefresh, active.length) : null;
  if (options.dryRun) return { settings, refresh: refreshResult, conflicts };

  await withFileLock(paths.settingsLockPath, async () => {
    await compareAndSwapText(paths.settingsPath, (current) =>
      installSettings(
        current,
        tips,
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
    lastRefreshAt:
      cacheRefresh && cacheRefresh.attemptedSources > 0
        ? new Date().toISOString()
        : latest.lastRefreshAt,
    lastRefreshError: warningSummary(cacheRefresh?.warnings ?? []),
    seenHeadlineIds: mergeSeen(latest.seenHeadlineIds, active.map((item) => item.id)),
    lastManagedTips: tips,
    activeHeadlines: active,
    runnerPath: paths.runnerPath,
    nodePath: process.execPath
  }));
  return { settings, refresh: refreshResult, conflicts };
}

export async function activateFromCache(paths: AppPaths): Promise<number> {
  const [config, cache, state] = await Promise.all([
    loadConfig(paths.configPath),
    loadCache(paths.cachePath),
    loadState(paths.statePath)
  ]);
  const candidates = cache
    ? cachedHeadlines(cache, config.sources)
    : state.activeHeadlines;
  const active = chooseActive(candidates, state, config);
  if (active.length === 0) return 0;
  const tips = active.map(formatHeadline);
  const activatedAt = new Date().toISOString();
  await Promise.all([
    withFileLock(paths.settingsLockPath, async () => {
      await compareAndSwapText(paths.settingsPath, (current) =>
        activateSettings(current, tips, state.lastManagedTips, config.includeDefaultTips)
      );
    }),
    updateState(paths.statePath, paths.stateLockPath, (latest) => ({
      ...latest,
      lastActivatedAt: activatedAt,
      seenHeadlineIds: mergeSeen(latest.seenHeadlineIds, active.map((item) => item.id)),
      lastManagedTips: tips,
      activeHeadlines: active
    }))
  ]);
  return active.length;
}

export async function refresh(
  paths: AppPaths,
  fetchImpl: typeof fetch = fetch,
  applyImmediately = true,
  force = true,
  now = Date.now()
): Promise<RefreshResult> {
  const config = await loadConfig(paths.configPath);
  const result = await refreshCache(paths, config, fetchImpl, force, now);
  await updateState(paths.statePath, paths.stateLockPath, (state) => ({
    ...state,
    lastRefreshAt:
      result.attemptedSources > 0 ? new Date(now).toISOString() : state.lastRefreshAt,
    lastRefreshError: warningSummary(result.warnings)
  }));
  const active = applyImmediately && result.attemptedSources > 0
    ? await activateFromCache(paths)
    : 0;
  return toRefreshResult(result, active);
}

export async function uninstall(paths: AppPaths, keepCache: boolean): Promise<void> {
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
    const value = await readJsonIfExists<unknown>(path);
    if (!isObject(value)) return null;
    if (value.schemaVersion === 1) return migrateLegacyCache(value as unknown as LegacyHeadlineCache);
    if (value.schemaVersion !== 2 || !isObject(value.sources)) return null;
    const cache = emptyCache();
    for (const sourceId of SOURCE_IDS) {
      const entry = parseSourceCacheEntry(value.sources[sourceId], sourceId);
      if (entry) cache.sources[sourceId] = entry;
    }
    return cache;
  } catch {
    return null;
  }
}

export function cachedHeadlines(cache: HeadlineCache, sourceIds: SourceId[]): Headline[] {
  return sourceIds.flatMap((sourceId) => cache.sources[sourceId]?.headlines ?? []);
}

export function cacheHeadlineCount(cache: HeadlineCache | null, sourceIds?: SourceId[]): number {
  if (!cache) return 0;
  return cachedHeadlines(cache, sourceIds ?? SOURCE_IDS).length;
}

async function refreshCache(
  paths: AppPaths,
  config: WaitWisdomConfig,
  fetchImpl: typeof fetch,
  force: boolean,
  now = Date.now()
): Promise<CacheRefreshResult> {
  return withFileLock(
    paths.refreshLockPath,
    async () => {
      const cache = (await loadCache(paths.cachePath)) ?? emptyCache();
      const dueSources = config.sources.filter((sourceId) =>
        force || sourceIsDue(cache.sources[sourceId], config.refreshIntervalMinutes, now)
      );
      const skippedSources = config.sources.length - dueSources.length;
      if (dueSources.length === 0) {
        return {
          cache,
          attemptedSources: 0,
          updatedSources: 0,
          notModifiedSources: 0,
          skippedSources,
          fetchedHeadlines: 0,
          warnings: []
        };
      }
      const fetchConfig: WaitWisdomConfig = { ...config, sources: dueSources };
      const fetched = await fetchTechnologyNews(fetchConfig, fetchImpl, validatorsFromCache(cache));
      const checkedAt = new Date(now).toISOString();
      const next = applyFetchResult(cache, fetched, dueSources, checkedAt);
      await saveCache(paths.cachePath, next);
      return summarizeFetch(next, fetched, dueSources.length, skippedSources);
    },
    { staleMs: 60_000, retries: 400, retryMs: 25 }
  );
}

function applyFetchResult(
  current: HeadlineCache,
  fetched: FetchNewsResult,
  attemptedSources: SourceId[],
  checkedAt: string
): HeadlineCache {
  const next = structuredClone(current);
  for (const result of fetched.sources) {
    const previous = next.sources[result.sourceId];
    if (result.status === "not-modified") {
      next.sources[result.sourceId] = makeCacheEntry({
        previous,
        lastCheckedAt: checkedAt,
        lastUpdatedAt: previous?.lastUpdatedAt ?? null,
        lastError: null,
        headlines: previous?.headlines ?? [],
        validators: { ...validatorsForEntry(previous), ...result.validators }
      });
    } else {
      next.sources[result.sourceId] = makeCacheEntry({
        previous,
        lastCheckedAt: checkedAt,
        lastUpdatedAt: checkedAt,
        lastError: null,
        headlines: result.headlines,
        validators: result.validators
      });
    }
  }
  const errors = new Map(fetched.errors.map((error) => [error.sourceId, error.message]));
  for (const sourceId of attemptedSources) {
    const message = errors.get(sourceId);
    if (!message) continue;
    const previous = next.sources[sourceId];
    next.sources[sourceId] = makeCacheEntry({
      previous,
      lastCheckedAt: checkedAt,
      lastUpdatedAt: previous?.lastUpdatedAt ?? null,
      lastError: safeError(message),
      headlines: previous?.headlines ?? [],
      validators: validatorsForEntry(previous)
    });
  }
  return next;
}

function summarizeFetch(
  cache: HeadlineCache,
  fetched: FetchNewsResult,
  attemptedSources: number,
  skippedSources: number
): CacheRefreshResult {
  return {
    cache,
    attemptedSources,
    updatedSources: fetched.sources.filter((source) => source.status === "modified").length,
    notModifiedSources: fetched.sources.filter((source) => source.status === "not-modified").length,
    skippedSources,
    fetchedHeadlines: fetched.sources.reduce(
      (total, source) => total + source.headlines.length,
      0
    ),
    warnings: fetched.errors.map((error) => `${error.sourceId}: ${error.message}`)
  };
}

function makeCacheEntry(input: {
  previous: SourceCacheEntry | undefined;
  lastCheckedAt: string | null;
  lastUpdatedAt: string | null;
  lastError: string | null;
  headlines: Headline[];
  validators: FeedValidators;
}): SourceCacheEntry {
  const entry: SourceCacheEntry = {
    lastCheckedAt: input.lastCheckedAt,
    lastUpdatedAt: input.lastUpdatedAt,
    lastError: input.lastError,
    headlines: input.headlines
  };
  const etag = sanitizeValidator(input.validators.etag);
  const lastModified = sanitizeValidator(input.validators.lastModified);
  if (etag) entry.etag = etag;
  if (lastModified) entry.lastModified = lastModified;
  return entry;
}

function validatorsFromCache(cache: HeadlineCache): Partial<Record<SourceId, FeedValidators>> {
  const validators: Partial<Record<SourceId, FeedValidators>> = {};
  for (const sourceId of SOURCE_IDS) {
    const entry = cache.sources[sourceId];
    if (entry) validators[sourceId] = validatorsForEntry(entry);
  }
  return validators;
}

function validatorsForEntry(entry: SourceCacheEntry | undefined): FeedValidators {
  const validators: FeedValidators = {};
  if (entry?.etag) validators.etag = entry.etag;
  if (entry?.lastModified) validators.lastModified = entry.lastModified;
  return validators;
}

function sourceIsDue(
  entry: SourceCacheEntry | undefined,
  refreshIntervalMinutes: number,
  now: number
): boolean {
  if (!entry?.lastCheckedAt) return true;
  const checkedAt = Date.parse(entry.lastCheckedAt);
  if (!Number.isFinite(checkedAt)) return true;
  if (checkedAt > now + 60_000) return true;
  return now - checkedAt >= refreshIntervalMinutes * 60_000;
}

function parseSourceCacheEntry(value: unknown, sourceId: SourceId): SourceCacheEntry | null {
  if (!isObject(value)) return null;
  const headlines = Array.isArray(value.headlines)
    ? value.headlines
        .map(revalidateCachedHeadline)
        .filter((item): item is Headline => item !== null && item.provider === sourceId)
    : [];
  const entry: SourceCacheEntry = {
    lastCheckedAt: validTimestamp(value.lastCheckedAt),
    lastUpdatedAt: validTimestamp(value.lastUpdatedAt),
    lastError: typeof value.lastError === "string" ? safeError(value.lastError) : null,
    headlines
  };
  const etag = sanitizeValidator(typeof value.etag === "string" ? value.etag : undefined);
  const lastModified = sanitizeValidator(
    typeof value.lastModified === "string" ? value.lastModified : undefined
  );
  if (etag) entry.etag = etag;
  if (lastModified) entry.lastModified = lastModified;
  return entry;
}

function migrateLegacyCache(value: LegacyHeadlineCache): HeadlineCache {
  const cache = emptyCache();
  const fetchedAt = validTimestamp(value.fetchedAt);
  if (!Array.isArray(value.headlines)) return cache;
  for (const raw of value.headlines) {
    const headline = revalidateCachedHeadline(raw);
    if (!headline) continue;
    const entry = cache.sources[headline.provider] ?? {
      lastCheckedAt: fetchedAt,
      lastUpdatedAt: fetchedAt,
      lastError: null,
      headlines: []
    };
    entry.headlines.push(headline);
    cache.sources[headline.provider] = entry;
  }
  return cache;
}

function revalidateCachedHeadline(value: unknown): Headline | null {
  if (!isObject(value)) return null;
  const structurallyValid =
    typeof value.title === "string" &&
    typeof value.source === "string" &&
    typeof value.url === "string" &&
    typeof value.publishedAt === "string" &&
    typeof value.provider === "string" &&
    SOURCE_IDS.includes(value.provider as SourceId);
  if (!structurallyValid) return null;
  const input: Parameters<typeof createHeadline>[0] = {
    title: value.title as string,
    source: value.source as string,
    url: value.url as string,
    publishedAt: value.publishedAt as string,
    provider: value.provider as SourceId
  };
  if (typeof value.discussionUrl === "string") input.discussionUrl = value.discussionUrl;
  return createHeadline(input);
}

async function saveCache(path: string, cache: HeadlineCache): Promise<void> {
  await atomicWrite(path, `${JSON.stringify(cache, null, 2)}\n`);
}

function chooseActive(
  candidates: Headline[],
  state: WaitWisdomState,
  config: WaitWisdomConfig
): Headline[] {
  return selectHeadlines(
    candidates,
    state.seenHeadlineIds,
    config.headlineCount,
    config.maxDisplayLength,
    config.maxAgeHours
  );
}

function managedTips(active: Headline[]): string[] {
  return active.length > 0
    ? active.map(formatHeadline)
    : ["Technology headlines are loading — WaitWisdom"];
}

function mergeSeen(existing: string[], added: string[]): string[] {
  return [...new Set([...existing, ...added])].slice(-MAX_SEEN_HEADLINE_IDS);
}

function emptyCache(): HeadlineCache {
  return { schemaVersion: 2, sources: {} };
}

function toRefreshResult(result: CacheRefreshResult, active: number): RefreshResult {
  return {
    fetched: result.fetchedHeadlines,
    active,
    attemptedSources: result.attemptedSources,
    updatedSources: result.updatedSources,
    notModifiedSources: result.notModifiedSources,
    skippedSources: result.skippedSources,
    warnings: result.warnings
  };
}

function warningSummary(warnings: string[]): string | null {
  return warnings.length > 0 ? warnings.join("; ").slice(0, 1000) : null;
}

function validTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .slice(0, 1000);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
