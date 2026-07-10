import type { WaitWisdomState } from "./types.js";
import { readJsonIfExists, withFileLock, writeJson } from "./io.js";

export const EMPTY_STATE: WaitWisdomState = {
  schemaVersion: 1,
  installedAt: null,
  lastActivatedAt: null,
  lastRefreshAt: null,
  lastRefreshError: null,
  seenHeadlineIds: [],
  lastManagedTips: [],
  activeHeadlines: [],
  runnerPath: null,
  nodePath: null
};

export async function loadState(path: string): Promise<WaitWisdomState> {
  try {
    const state = await readJsonIfExists<WaitWisdomState>(path);
    if (state === null || state.schemaVersion !== 1) return structuredClone(EMPTY_STATE);
    return {
      ...structuredClone(EMPTY_STATE),
      ...state,
      seenHeadlineIds: stringArray(state.seenHeadlineIds),
      lastManagedTips: stringArray(state.lastManagedTips),
      activeHeadlines: Array.isArray(state.activeHeadlines) ? state.activeHeadlines : []
    };
  } catch {
    return structuredClone(EMPTY_STATE);
  }
}

export async function updateState(
  path: string,
  lockPath: string,
  mutate: (state: WaitWisdomState) => WaitWisdomState | Promise<WaitWisdomState>
): Promise<WaitWisdomState> {
  return withFileLock(lockPath, async () => {
    const current = await loadState(path);
    const next = await mutate(current);
    await writeJson(path, next);
    return next;
  });
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}
