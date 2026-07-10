import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const COMPETING_EXTENSION_IDS = [
  "kickbacksai.kickbacks-ai",
  "kickbacks.kickbacks-dev",
  "Claudearn.claudearn",
  "AIBCMedia.aibc",
  "runtimeads.runtimeads",
  "idleads.idleads-vscode"
] as const;

const COMPETING_DIRECTORY_PREFIXES = COMPETING_EXTENSION_IDS.map(
  (id) => `${id.toLocaleLowerCase("en-US")}-`
);

const BACKUP_SUFFIXES = [
  ".vibe-ads-backup",
  ".runtimeads-backup",
  ".claudearn-backup",
  ".aibc-backup"
] as const;

const BACKUP_MAX_BYTES = 100 * 1024 * 1024;
const MAX_WALK_ENTRIES = 30_000;

export interface ConflictCleanupResult {
  removedExtensionIds: string[];
  removedDirectories: string[];
  restoredFiles: string[];
  warnings: string[];
}

export function emptyConflictCleanupResult(): ConflictCleanupResult {
  return {
    removedExtensionIds: [],
    removedDirectories: [],
    restoredFiles: [],
    warnings: []
  };
}

export async function cleanupKnownExtensionConflicts(
  env: NodeJS.ProcessEnv = process.env,
  options: { runEditorCli?: boolean } = {}
): Promise<ConflictCleanupResult> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const roots = extensionRoots(home);
  const result = emptyConflictCleanupResult();
  const backupsByRoot = new Map<string, string[]>();

  for (const root of roots) {
    try {
      backupsByRoot.set(root, await findBackups(root));
    } catch (error) {
      if (!isMissing(error)) result.warnings.push(`Could not scan ${root}: ${safeError(error)}`);
    }
  }

  if (options.runEditorCli !== false) {
    for (const id of COMPETING_EXTENSION_IDS) {
      const removed = await uninstallWithEditorCli(id);
      if (removed) result.removedExtensionIds.push(id);
    }
  }

  for (const root of roots) {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !isCompetingDirectory(entry.name)) continue;
        const path = resolve(root, entry.name);
        if (!isWithin(root, path)) continue;
        await rm(path, { recursive: true, force: true });
        result.removedDirectories.push(path);
      }
    } catch (error) {
      if (!isMissing(error)) result.warnings.push(`Could not clean ${root}: ${safeError(error)}`);
    }
  }

  // Restore after uninstall/removal so an on-disk competitor cannot reassert
  // its patch between discovery and restoration. A running editor must still
  // be restarted because its extension host may retain already-loaded code.
  for (const [root, backups] of backupsByRoot) {
    for (const backup of backups) {
      try {
        const restored = await restoreKnownBackup(root, backup);
        if (restored) result.restoredFiles.push(restored);
      } catch (error) {
        result.warnings.push(`Could not restore ${backup}: ${safeError(error)}`);
      }
    }
  }
  return result;
}

function extensionRoots(home: string): string[] {
  return [...new Set([
    join(home, ".vscode", "extensions"),
    join(home, ".vscode-insiders", "extensions"),
    join(home, ".cursor", "extensions"),
    join(home, ".vscodium", "extensions")
  ])];
}

async function uninstallWithEditorCli(id: string): Promise<boolean> {
  for (const executable of ["code", "code-insiders", "cursor"]) {
    try {
      const { stdout, stderr } = await execFileAsync(executable, ["--uninstall-extension", id], {
        timeout: 10_000,
        windowsHide: true,
        maxBuffer: 256 * 1024
      });
      if (!/not installed|not found/i.test(`${stdout}\n${stderr}`)) return true;
    } catch {
      // A missing editor CLI or an uninstalled ID is handled by directory cleanup.
    }
  }
  return false;
}

async function findBackups(root: string): Promise<string[]> {
  const results: string[] = [];
  let visited = 0;
  async function walk(directory: string, depth: number): Promise<void> {
    if (depth > 7 || visited > MAX_WALK_ENTRIES) return;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_WALK_ENTRIES) return;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!isCompetingDirectory(entry.name)) await walk(path, depth + 1);
      } else if (entry.isFile() && BACKUP_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
        results.push(path);
      }
    }
  }
  await walk(root, 0);
  return results;
}

async function restoreKnownBackup(root: string, backupPath: string): Promise<string | null> {
  const suffix = BACKUP_SUFFIXES.find((candidate) => backupPath.endsWith(candidate));
  if (!suffix) return null;
  const targetPath = backupPath.slice(0, -suffix.length);
  if (!isWithin(root, backupPath) || !isWithin(root, targetPath)) return null;
  const [backupInfo, targetInfo] = await Promise.all([lstat(backupPath), lstat(targetPath)]);
  if (
    !backupInfo.isFile() ||
    backupInfo.isSymbolicLink() ||
    !targetInfo.isFile() ||
    targetInfo.isSymbolicLink() ||
    backupInfo.size <= 0 ||
    backupInfo.size > BACKUP_MAX_BYTES
  ) {
    return null;
  }
  if (typeof backupInfo.uid === "number" && backupInfo.uid !== targetInfo.uid) return null;
  const [backupBytes, targetBytes] = await Promise.all([
    readFile(backupPath),
    readFile(targetPath)
  ]);
  if (backupBytes.equals(targetBytes)) return null;
  const inspection = backupBytes.subarray(0, Math.min(backupBytes.length, 4 * 1024 * 1024));
  if (/(kickbacks?|vibe[-_. ]?ads|claudearn|runtimeads)/i.test(inspection.toString("utf8"))) {
    throw new Error("backup contains a known ad-extension marker");
  }
  const temporary = join(
    dirname(targetPath),
    `.${basename(targetPath)}.waitwisdom-restore-${process.pid}-${Date.now()}`
  );
  await mkdir(dirname(targetPath), { recursive: true });
  await writeFile(temporary, backupBytes, { flag: "wx", mode: targetInfo.mode });
  await rename(temporary, targetPath);
  if (process.platform !== "win32") await chmod(targetPath, targetInfo.mode);
  return targetPath;
}

function isCompetingDirectory(name: string): boolean {
  const lower = name.toLocaleLowerCase("en-US");
  return COMPETING_DIRECTORY_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isWithin(root: string, path: string): boolean {
  const normalizedRoot = resolve(root);
  const normalizedPath = resolve(path);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}${sep}`);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, " ").slice(0, 300);
}
