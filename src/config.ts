import { SOURCE_IDS, type SourceId } from "./constants.js";
import type { WaitWisdomConfig } from "./types.js";
import { readJsonIfExists, writeJson } from "./io.js";

export const DEFAULT_CONFIG: WaitWisdomConfig = {
  schemaVersion: 1,
  sources: [...SOURCE_IDS],
  headlineCount: 25,
  maxDisplayLength: 160,
  maxAgeHours: 48,
  refreshOnSessionStart: true,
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
  if (!isObject(value) || value.schemaVersion !== 1) {
    throw new Error("Unsupported or invalid WaitWisdom configuration");
  }
  const sources = requireSourceIds(value.sources);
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
  if (typeof value.includeDefaultTips !== "boolean") {
    throw new Error("includeDefaultTips must be a boolean");
  }
  return {
    schemaVersion: 1,
    sources,
    headlineCount,
    maxDisplayLength,
    maxAgeHours,
    refreshOnSessionStart: value.refreshOnSessionStart,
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
