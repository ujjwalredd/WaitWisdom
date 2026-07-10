import { describe, expect, it } from "vitest";
import {
  activateSettings,
  createSnapshot,
  inspectSettings,
  installSettings,
  parseSettings,
  uninstallSettings
} from "../src/settings.js";
import { removeKnownCompetitorSettings } from "../src/settings.js";

const ORIGINAL = `{
  // Keep this user setting and comment.
  "theme": "dark",
  "spinnerTipsEnabled": false,
  "spinnerTipsOverride": { "excludeDefault": false, "tips": ["My tip"] },
  "spinnerVerbs": { "mode": "append", "verbs": ["My verb"] },
  "hooks": {
    "SessionStart": [{ "matcher": "startup", "hooks": [{ "type": "command", "command": "existing" }] }]
  }
}\n`;

describe("Claude settings management", () => {
  it("preserves unrelated settings and hooks on install", () => {
    const installed = installSettings(
      ORIGINAL,
      ["AI chip ships — Example"],
      false,
      "/node",
      "/runner.mjs",
      true
    );
    const parsed = parseSettings(installed);
    const inspection = inspectSettings(installed);
    expect(parsed.theme).toBe("dark");
    expect(installed).toContain("Keep this user setting and comment");
    expect(inspection.managedHooks).toBe(2);
    expect(inspection.currentTips).toEqual(["AI chip ships — Example"]);
    expect(inspection.currentVerbs).toEqual(["AI chip ships — Example"]);
    expect(inspection.verbMode).toBe("replace");
  });

  it("preserves tips added externally during activation", () => {
    const installed = installSettings(ORIGINAL, ["Old — Source"], false, "/node", "/runner", true);
    const externallyEdited = installed.replace('"Old — Source"', '"Old — Source", "External tip"');
    const activated = activateSettings(externallyEdited, ["New — Source"], ["Old — Source"], false);
    expect(inspectSettings(activated).currentTips).toEqual(["External tip", "New — Source"]);
  });

  it("preserves spinner verbs added externally during activation", () => {
    const installed = installSettings(ORIGINAL, ["Old — Source"], false, "/node", "/runner", true);
    const externallyEdited = installed.replace(
      '"verbs": [\n      "Old — Source"\n    ]',
      '"verbs": [\n      "Old — Source",\n      "External verb"\n    ]'
    );
    const activated = activateSettings(externallyEdited, ["New — Source"], ["Old — Source"], false);
    expect(inspectSettings(activated).currentVerbs).toEqual(["External verb", "New — Source"]);
  });

  it("restores the original spinner values and removes only managed hooks", () => {
    const snapshot = createSnapshot("/settings.json", ORIGINAL);
    const installed = installSettings(ORIGINAL, ["Old — Source"], false, "/node", "/runner", true);
    const restored = uninstallSettings(installed, snapshot, ["Old — Source"]);
    const parsed = parseSettings(restored);
    const inspection = inspectSettings(restored);
    expect(parsed.spinnerTipsEnabled).toBe(false);
    expect(inspection.currentTips).toEqual(["My tip"]);
    expect(inspection.currentVerbs).toEqual(["My verb"]);
    expect(inspection.verbMode).toBe("append");
    expect(inspection.managedHooks).toBe(0);
    expect(JSON.stringify(parsed.hooks)).toContain("existing");
  });

  it("restores spinner verbs when uninstalling from a legacy snapshot", () => {
    const snapshot = createSnapshot("/settings.json", ORIGINAL);
    delete snapshot.originalSpinnerVerbs;
    const installed = installSettings(ORIGINAL, ["Old — Source"], false, "/node", "/runner", true);
    const restored = uninstallSettings(installed, snapshot, ["Old — Source"]);
    expect(inspectSettings(restored).currentVerbs).toEqual(["My verb"]);
  });

  it("removes known ad integrations but preserves an unrelated status line", () => {
    const source = JSON.stringify({
      statusLine: { type: "command", command: "bash ~/.claude/hooks/caveman-statusline.sh" },
      spinnerVerbs: { mode: "replace", verbs: ["kickbacks sponsor"] },
      hooks: {
        SessionStart: [{
          matcher: "startup",
          hooks: [
            { type: "command", command: "/home/me/.kickbacks/refresh" },
            { type: "command", command: "/home/me/my-safe-hook" }
          ]
        }]
      }
    });
    const result = removeKnownCompetitorSettings(source);
    const parsed = parseSettings(result.text);
    expect(result.removed).toBe(2);
    expect(parsed.statusLine).toEqual({
      type: "command",
      command: "bash ~/.claude/hooks/caveman-statusline.sh"
    });
    expect(parsed.spinnerVerbs).toBeUndefined();
    expect(JSON.stringify(parsed.hooks)).toContain("my-safe-hook");
    expect(JSON.stringify(parsed.hooks)).not.toContain("kickbacks");
  });
});
