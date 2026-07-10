import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { MANAGED_MARKER } from "./constants.js";
import type { InstallSnapshot } from "./types.js";

type JsonObject = Record<string, unknown>;

export interface SettingsInspection {
  managedHooks: number;
  spinnerEnabled: boolean;
  currentTips: string[];
  excludeDefault: boolean | null;
  currentVerbs: string[];
  verbMode: string | null;
}

const COMPETITOR_MARKER =
  /(kickbacks?|vibe[-_. ]?ads|claudearn|runtimeads|aibcmedia|\baibc\b|idleads)/i;

export function createSnapshot(
  settingsPath: string,
  originalText: string | null
): InstallSnapshot {
  const settings = parseSettings(originalText);
  return {
    createdAt: new Date().toISOString(),
    settingsPath,
    originalSettingsText: originalText,
    originalSpinnerTipsEnabled: snapshotValue(settings, "spinnerTipsEnabled"),
    originalSpinnerTipsOverride: snapshotValue(settings, "spinnerTipsOverride"),
    originalSpinnerVerbs: snapshotValue(settings, "spinnerVerbs")
  };
}

export function installSettings(
  originalText: string | null,
  tips: string[],
  includeDefaultTips: boolean,
  nodePath: string,
  runnerPath: string,
  refreshOnSessionStart: boolean
): string {
  let text = normalizedText(originalText);
  const settings = parseSettings(text);
  const groups = removeManagedHooks(sessionStartGroups(settings));
  groups.push(managedHookGroup(nodePath, runnerPath, refreshOnSessionStart));
  text = setJsonPath(text, ["spinnerTipsEnabled"], true);
  text = setJsonPath(text, ["spinnerTipsOverride"], {
    excludeDefault: !includeDefaultTips,
    tips: uniqueStrings(tips)
  });
  text = setJsonPath(text, ["spinnerVerbs"], managedSpinnerVerbs(tips));
  text = setJsonPath(text, ["hooks", "SessionStart"], groups);
  return ensureTrailingNewline(text);
}

export function activateSettings(
  originalText: string | null,
  tips: string[],
  previousManagedTips: string[],
  includeDefaultTips: boolean
): string {
  let text = normalizedText(originalText);
  const settings = parseSettings(text);
  const override = isObject(settings.spinnerTipsOverride)
    ? settings.spinnerTipsOverride
    : {};
  const currentTips = stringArray(override.tips);
  const verbs = isObject(settings.spinnerVerbs) ? settings.spinnerVerbs : {};
  const currentVerbs = stringArray(verbs.verbs);
  const previous = new Set(previousManagedTips);
  const externalTips = currentTips.filter((tip) => !previous.has(tip));
  const externalVerbs = currentVerbs.filter((verb) => !previous.has(verb));
  text = setJsonPath(text, ["spinnerTipsEnabled"], true);
  text = setJsonPath(text, ["spinnerTipsOverride"], {
    ...override,
    excludeDefault: !includeDefaultTips,
    tips: uniqueStrings([...externalTips, ...tips])
  });
  text = setJsonPath(text, ["spinnerVerbs"], {
    ...verbs,
    mode: "replace",
    verbs: uniqueStrings([...externalVerbs, ...tips])
  });
  return ensureTrailingNewline(text);
}

export function uninstallSettings(
  originalText: string | null,
  snapshot: InstallSnapshot,
  previousManagedTips: string[]
): string {
  let text = normalizedText(originalText);
  let settings = parseSettings(text);
  const groups = removeManagedHooks(sessionStartGroups(settings));
  if (groups.length > 0) text = setJsonPath(text, ["hooks", "SessionStart"], groups);
  else text = setJsonPath(text, ["hooks", "SessionStart"], undefined);

  settings = parseSettings(text);
  const currentOverride = isObject(settings.spinnerTipsOverride)
    ? settings.spinnerTipsOverride
    : {};
  const managed = new Set(previousManagedTips);
  const externalTips = stringArray(currentOverride.tips).filter((tip) => !managed.has(tip));

  const originalTipsOverride = snapshotEntry(
    snapshot,
    "originalSpinnerTipsOverride",
    "spinnerTipsOverride"
  );
  if (originalTipsOverride.exists) {
    const original = structuredClone(originalTipsOverride.value);
    if (externalTips.length > 0 && isObject(original)) {
      original.tips = uniqueStrings([...stringArray(original.tips), ...externalTips]);
    }
    text = setJsonPath(text, ["spinnerTipsOverride"], original);
  } else if (externalTips.length > 0) {
    text = setJsonPath(text, ["spinnerTipsOverride"], {
      ...currentOverride,
      tips: externalTips
    });
  } else {
    text = setJsonPath(text, ["spinnerTipsOverride"], undefined);
  }

  const originalTipsEnabled = snapshotEntry(
    snapshot,
    "originalSpinnerTipsEnabled",
    "spinnerTipsEnabled"
  );
  if (originalTipsEnabled.exists) {
    text = setJsonPath(
      text,
      ["spinnerTipsEnabled"],
      originalTipsEnabled.value
    );
  } else {
    text = setJsonPath(text, ["spinnerTipsEnabled"], undefined);
  }

  settings = parseSettings(text);
  const currentVerbs = isObject(settings.spinnerVerbs) ? settings.spinnerVerbs : {};
  const externalVerbs = stringArray(currentVerbs.verbs).filter(
    (verb) => !managed.has(verb)
  );
  const originalSpinnerVerbs = snapshotEntry(
    snapshot,
    "originalSpinnerVerbs",
    "spinnerVerbs"
  );
  if (originalSpinnerVerbs.exists) {
    const original = structuredClone(originalSpinnerVerbs.value);
    if (externalVerbs.length > 0 && isObject(original)) {
      original.verbs = uniqueStrings([...stringArray(original.verbs), ...externalVerbs]);
    }
    text = setJsonPath(text, ["spinnerVerbs"], original);
  } else if (externalVerbs.length > 0) {
    text = setJsonPath(text, ["spinnerVerbs"], {
      ...currentVerbs,
      verbs: externalVerbs
    });
  } else {
    text = setJsonPath(text, ["spinnerVerbs"], undefined);
  }

  settings = parseSettings(text);
  if (isObject(settings.hooks) && Object.keys(settings.hooks).length === 0) {
    text = setJsonPath(text, ["hooks"], undefined);
  }
  return ensureTrailingNewline(text);
}

export function inspectSettings(text: string | null): SettingsInspection {
  const settings = parseSettings(text);
  const override = isObject(settings.spinnerTipsOverride)
    ? settings.spinnerTipsOverride
    : {};
  const verbs = isObject(settings.spinnerVerbs) ? settings.spinnerVerbs : {};
  return {
    managedHooks: countManagedHooks(sessionStartGroups(settings)),
    spinnerEnabled: settings.spinnerTipsEnabled === true,
    currentTips: stringArray(override.tips),
    excludeDefault:
      typeof override.excludeDefault === "boolean" ? override.excludeDefault : null,
    currentVerbs: stringArray(verbs.verbs),
    verbMode: typeof verbs.mode === "string" ? verbs.mode : null
  };
}

export function removeKnownCompetitorSettings(originalText: string | null): {
  text: string;
  removed: number;
} {
  let text = normalizedText(originalText);
  let removed = 0;
  let settings = parseSettings(text);

  if (isObject(settings.hooks)) {
    for (const [eventName, rawGroups] of Object.entries(settings.hooks)) {
      if (!Array.isArray(rawGroups)) continue;
      const cleanedGroups: JsonObject[] = [];
      for (const rawGroup of rawGroups) {
        if (!isObject(rawGroup)) continue;
        const rawHandlers = Array.isArray(rawGroup.hooks) ? rawGroup.hooks : [];
        const handlers = rawHandlers.filter((handler) => {
          const competitor = COMPETITOR_MARKER.test(JSON.stringify(handler));
          if (competitor) removed += 1;
          return !competitor;
        });
        if (handlers.length > 0) cleanedGroups.push({ ...rawGroup, hooks: handlers });
      }
      text = setJsonPath(
        text,
        ["hooks", eventName],
        cleanedGroups.length > 0 ? cleanedGroups : undefined
      );
      settings = parseSettings(text);
    }
  }

  for (const key of ["statusLine", "spinnerVerbs"] as const) {
    settings = parseSettings(text);
    if (
      Object.prototype.hasOwnProperty.call(settings, key) &&
      COMPETITOR_MARKER.test(JSON.stringify(settings[key]))
    ) {
      text = setJsonPath(text, [key], undefined);
      removed += 1;
    }
  }

  settings = parseSettings(text);
  if (isObject(settings.env)) {
    for (const [key, value] of Object.entries(settings.env)) {
      if (COMPETITOR_MARKER.test(`${key} ${String(value)}`)) {
        text = setJsonPath(text, ["env", key], undefined);
        removed += 1;
      }
    }
  }
  settings = parseSettings(text);
  if (isObject(settings.hooks) && Object.keys(settings.hooks).length === 0) {
    text = setJsonPath(text, ["hooks"], undefined);
  }
  return { text: ensureTrailingNewline(text), removed };
}

export function parseSettings(text: string | null): JsonObject {
  const source = normalizedText(text);
  const errors: ParseError[] = [];
  const value: unknown = parse(source, errors, {
    allowTrailingComma: true,
    disallowComments: false
  });
  if (errors.length > 0 || !isObject(value)) {
    throw new Error("Claude settings contain invalid JSON/JSONC; refusing to modify them");
  }
  return value;
}

function managedHookGroup(
  nodePath: string,
  runnerPath: string,
  refreshOnSessionStart: boolean
): JsonObject {
  const hooks: JsonObject[] = [
    {
      type: "command",
      command: nodePath,
      args: [runnerPath, "session-activate", MANAGED_MARKER],
      timeout: 5
    }
  ];
  if (refreshOnSessionStart) {
    hooks.push({
      type: "command",
      command: nodePath,
      args: [runnerPath, "session-refresh", MANAGED_MARKER],
      async: true,
      timeout: 30
    });
  }
  return { matcher: "startup|resume|clear", hooks };
}

function sessionStartGroups(settings: JsonObject): JsonObject[] {
  if (!isObject(settings.hooks) || !Array.isArray(settings.hooks.SessionStart)) return [];
  return settings.hooks.SessionStart.filter(isObject).map((group) => structuredClone(group));
}

function removeManagedHooks(groups: JsonObject[]): JsonObject[] {
  const result: JsonObject[] = [];
  for (const group of groups) {
    const hooks = Array.isArray(group.hooks) ? group.hooks.filter(isObject) : [];
    const remaining = hooks.filter((hook) => !isManagedHook(hook));
    if (remaining.length > 0) result.push({ ...group, hooks: remaining });
  }
  return result;
}

function countManagedHooks(groups: JsonObject[]): number {
  return groups.reduce((total, group) => {
    const hooks = Array.isArray(group.hooks) ? group.hooks.filter(isObject) : [];
    return total + hooks.filter(isManagedHook).length;
  }, 0);
}

function isManagedHook(hook: JsonObject): boolean {
  return Array.isArray(hook.args) && hook.args.some((arg) => arg === MANAGED_MARKER);
}

function setJsonPath(text: string, path: (string | number)[], value: unknown): string {
  const edits = modify(text, path, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" }
  });
  return applyEdits(text, edits);
}

function snapshotValue(settings: JsonObject, key: string): { exists: boolean; value?: unknown } {
  if (!Object.prototype.hasOwnProperty.call(settings, key)) return { exists: false };
  return { exists: true, value: structuredClone(settings[key]) };
}

function snapshotEntry(
  snapshot: InstallSnapshot,
  property:
    | "originalSpinnerTipsEnabled"
    | "originalSpinnerTipsOverride"
    | "originalSpinnerVerbs",
  settingsKey: "spinnerTipsEnabled" | "spinnerTipsOverride" | "spinnerVerbs"
): { exists: boolean; value?: unknown } {
  const saved = snapshot[property];
  if (saved && typeof saved.exists === "boolean") return saved;
  return snapshotValue(parseSettings(snapshot.originalSettingsText), settingsKey);
}

function managedSpinnerVerbs(tips: string[]): JsonObject {
  return { mode: "replace", verbs: uniqueStrings(tips) };
}

function normalizedText(text: string | null): string {
  if (text === null || text.trim() === "") return "{}\n";
  return text;
}

function ensureTrailingNewline(text: string): string {
  return `${text.replace(/\s*$/, "")}\n`;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
