import type { SourceId } from "./sources.js";

export interface Headline {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt: string;
  provider: SourceId;
  discussionUrl?: string;
}

export interface WaitWisdomConfig {
  schemaVersion: 2;
  sources: SourceId[];
  headlineCount: number;
  maxDisplayLength: number;
  maxAgeHours: number;
  refreshOnSessionStart: boolean;
  refreshIntervalMinutes: number;
  includeDefaultTips: boolean;
}

export interface SourceCacheEntry {
  lastCheckedAt: string | null;
  lastUpdatedAt: string | null;
  etag?: string;
  lastModified?: string;
  lastError: string | null;
  headlines: Headline[];
}

export interface HeadlineCache {
  schemaVersion: 2;
  sources: Partial<Record<SourceId, SourceCacheEntry>>;
}

export interface InstallSnapshot {
  createdAt: string;
  settingsPath: string;
  originalSettingsText: string | null;
  originalSpinnerTipsEnabled: { exists: boolean; value?: unknown };
  originalSpinnerTipsOverride: { exists: boolean; value?: unknown };
  /** Optional so snapshots written by WaitWisdom 1.0.0 remain uninstallable. */
  originalSpinnerVerbs?: { exists: boolean; value?: unknown };
}

export interface WaitWisdomState {
  schemaVersion: 1;
  installedAt: string | null;
  lastActivatedAt: string | null;
  lastRefreshAt: string | null;
  lastRefreshError: string | null;
  seenHeadlineIds: string[];
  lastManagedTips: string[];
  activeHeadlines: Headline[];
  runnerPath: string | null;
  nodePath: string | null;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}
