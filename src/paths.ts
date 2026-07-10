import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_DIR_NAME } from "./constants.js";

export interface AppPaths {
  appHome: string;
  settingsPath: string;
  configPath: string;
  statePath: string;
  snapshotPath: string;
  cachePath: string;
  runnerPath: string;
  settingsLockPath: string;
  stateLockPath: string;
  refreshLockPath: string;
}

export function getPaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const appHome = resolve(env.WAITWISDOM_HOME ?? join(home, APP_DIR_NAME));
  const settingsPath = resolve(
    env.WAITWISDOM_CLAUDE_SETTINGS ?? join(home, ".claude", "settings.json")
  );
  return {
    appHome,
    settingsPath,
    configPath: join(appHome, "config.json"),
    statePath: join(appHome, "state.json"),
    snapshotPath: join(appHome, "settings.before.json"),
    cachePath: join(appHome, "headlines.cache.json"),
    runnerPath: join(appHome, "runner.mjs"),
    settingsLockPath: join(appHome, "settings.lock"),
    stateLockPath: join(appHome, "state.lock"),
    refreshLockPath: join(appHome, "refresh.lock")
  };
}

export function packagedRunnerPath(): string {
  return fileURLToPath(import.meta.url);
}
