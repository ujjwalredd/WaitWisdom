import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname } from "node:path";
import {
  LOCK_RETRIES,
  LOCK_RETRY_MS,
  LOCK_STALE_MS,
  SETTINGS_WRITE_RETRIES
} from "./constants.js";

export async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(path, 0o700);
}

export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return null;
    throw error;
  }
}

export async function readJsonIfExists<T>(path: string): Promise<T | null> {
  const text = await readTextIfExists(path);
  if (text === null) return null;
  return JSON.parse(text) as T;
}

export async function atomicWrite(
  path: string,
  content: string,
  mode = 0o600
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, content, { encoding: "utf8", mode, flag: "wx" });
  await rename(temporary, path);
  if (process.platform !== "win32") await chmod(path, mode);
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function withFileLock<T>(
  lockPath: string,
  operation: () => Promise<T>,
  options: { staleMs?: number; retries?: number; retryMs?: number } = {}
): Promise<T> {
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const retries = options.retries ?? LOCK_RETRIES;
  const retryMs = options.retryMs ?? LOCK_RETRY_MS;
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(`${process.pid}\n${Date.now()}\n`);
        return await operation();
      } finally {
        await handle.close();
        await rm(lockPath, { force: true });
      }
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) throw error;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch (statError) {
        if (!isNodeError(statError, "ENOENT")) throw statError;
      }
      await delay(retryMs);
    }
  }
  throw new Error(`Timed out waiting for lock: ${lockPath}`);
}

export async function compareAndSwapText(
  path: string,
  transform: (current: string | null) => string
): Promise<string> {
  for (let attempt = 0; attempt < SETTINGS_WRITE_RETRIES; attempt += 1) {
    const before = await readTextIfExists(path);
    const next = transform(before);
    const current = await readTextIfExists(path);
    if (digest(current) !== digest(before)) continue;
    await atomicWrite(path, next);
    return next;
  }
  throw new Error(`Concurrent edits prevented a safe write to ${path}`);
}

export function digest(value: string | null): string {
  return createHash("sha256").update(value ?? "<missing>").digest("hex");
}

export function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
