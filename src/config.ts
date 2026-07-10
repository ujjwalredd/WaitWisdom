import {
  DEFAULT_SOURCE_IDS,
  SOURCE_IDS,
  V1_DEFAULT_SOURCE_IDS,
  type SourceId
} from "./sources.js";
import type { WaitWisdomConfig } from "./types.js";
import { readJsonIfExists, writeJson } from "./io.js";

export const DEFAULT_CONFIG: WaitWisdomConfig = {
  schemaVersion: 2,
  sources: [...DEFAULT_SOURCE_IDS],
  headlineCount: 25,
  maxDisplayLength: 160,
  maxAgeHours: 24,
  refreshOnSessionStart: true,
  refreshIntervalMinutes: 10,
  includeDefaultTips: false
};

export async function loadConfig(path: string): Promise<WaitWisdomConfig> {
  const value = await readJsonIfExists<unknown>(path);
  if (value === null) return structuredClone(DEFAULT_CONFIG);
  return validateConfig(value);
}

export async function saveConfig(
  path: string,
  config: WaitWisdomConfig
): Promise<void> {
  await writeJson(path, validateConfig(config));
}

export function validateConfig(value: unknown): WaitWisdomConfig {
  if (!isObject(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)) {
    throw new Error("Unsupported or invalid WaitWisdom configuration");
  }
  const parsedSources = requireSourceIds(value.sources);
  const sources =
    value.schemaVersion === 1 && arraysEqual(parsedSources, V1_DEFAULT_SOURCE_IDS)
      ? [...DEFAULT_SOURCE_IDS]
      : parsedSources;
  const headlineCount = requireInteger(value.headlineCount, 1, 50, "headlineCount");
  const maxDisplayLength = requireInteger(
    value.maxDisplayLength,
    60,
    240,
    "maxDisplayLength"
  );
  const maxAgeHours = requireInteger(value.maxAgeHours, 1, 168, "maxAgeHours");
  if (typeof value.refreshOnSessionStart !== "boolean") {
    throw new Error("refreshOnSessionStart must be a boolean");
  }
  const refreshIntervalMinutes =
    value.schemaVersion === 1
      ? 10
      : requireInteger(
          value.refreshIntervalMinutes,
          1,
          1_440,
          "refreshIntervalMinutes"
        );
  if (typeof value.includeDefaultTips !== "boolean") {
    throw new Error("includeDefaultTips must be a boolean");
  }
  return {
    schemaVersion: 2,
    sources,
    headlineCount,
    maxDisplayLength,
    maxAgeHours,
    refreshOnSessionStart: value.refreshOnSessionStart,
    refreshIntervalMinutes,
    includeDefaultTips: value.includeDefaultTips
  };
}

function requireSourceIds(value: unknown): SourceId[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("sources must contain at least one source");
  }
  const allowed = new Set<string>(SOURCE_IDS);
  const result: SourceId[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !allowed.has(entry)) {
      throw new Error(`Unknown news source: ${String(entry)}`);
    }
    if (!result.includes(entry as SourceId)) result.push(entry as SourceId);
  }
  return result;
}

function requireInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  name: string
): number {
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value as number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arraysEqual(left: SourceId[], right: SourceId[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
