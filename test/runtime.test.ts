import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, saveConfig } from "../src/config.js";
import { getPaths } from "../src/paths.js";
import {
  activateFromCache,
  cachedHeadlines,
  loadCache,
  refresh
} from "../src/runtime.js";
import { SOURCE_IDS } from "../src/sources.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(sourceIds: typeof DEFAULT_CONFIG.sources) {
  const root = await mkdtemp(join(tmpdir(), "waitwisdom-runtime-"));
  roots.push(root);
  const paths = getPaths({
    ...process.env,
    WAITWISDOM_HOME: join(root, "home"),
    WAITWISDOM_CLAUDE_SETTINGS: join(root, "claude", "settings.json")
  });
  await mkdir(join(root, "claude"), { recursive: true });
  await saveConfig(paths.configPath, { ...DEFAULT_CONFIG, sources: [...sourceIds] });
  return { root, paths };
}

function rss(title: string, publishedAt: string): string {
  return `<rss><channel><item><title>${title}</title><link>https://example.com/${encodeURIComponent(title)}</link><pubDate>${publishedAt}</pubDate></item></channel></rss>`;
}

function rssResponse(title: string, now: number, headers: Record<string, string> = {}): Response {
  return new Response(rss(title, new Date(now).toUTCString()), {
    headers: { "content-type": "application/rss+xml", ...headers }
  });
}

describe("cache migration and validation", () => {
  it("migrates a v1 aggregate cache by provider and drops hostile entries", async () => {
    const { paths } = await fixture(["bbc-technology"]);
    const fetchedAt = new Date().toISOString();
    await writeFile(paths.cachePath, JSON.stringify({
      schemaVersion: 1,
      fetchedAt,
      headlines: [
        {
          id: "legacy",
          title: "New secure AI platform",
          source: "BBC Technology",
          url: "https://example.com/valid",
          publishedAt: fetchedAt,
          provider: "bbc-technology"
        },
        {
          id: "hostile",
          title: "Unsafe AI headline\u001b[31m",
          source: "BBC Technology",
          url: "https://example.com/unsafe",
          publishedAt: fetchedAt,
          provider: "bbc-technology"
        }
      ]
    }));
    const cache = await loadCache(paths.cachePath);
    expect(cache?.schemaVersion).toBe(2);
    expect(cache?.sources["bbc-technology"]?.headlines).toHaveLength(1);
    expect(cache?.sources["bbc-technology"]?.lastUpdatedAt).toBe(fetchedAt);
  });

  it("keeps valid source entries when another v2 entry is corrupt", async () => {
    const { paths } = await fixture(["bbc-technology", "ars-technica"]);
    const now = new Date().toISOString();
    await writeFile(paths.cachePath, JSON.stringify({
      schemaVersion: 2,
      sources: {
        "bbc-technology": {
          lastCheckedAt: now,
          lastUpdatedAt: now,
          lastError: null,
          headlines: [
            {
              title: "BBC secure software release",
              source: "BBC Technology",
              url: "https://example.com/bbc",
              publishedAt: now,
              provider: "bbc-technology"
            },
            {
              title: "Mismatched cached provider release",
              source: "TechCrunch",
              url: "https://example.com/mismatch",
              publishedAt: now,
              provider: "techcrunch"
            }
          ]
        },
        "ars-technica": "corrupt"
      }
    }));
    const cache = await loadCache(paths.cachePath);
    expect(cache && cachedHeadlines(cache, SOURCE_IDS)).toHaveLength(1);
    expect(cache?.sources["ars-technica"]).toBeUndefined();
  });
});

describe("refresh behavior", () => {
  it("skips fresh session caches and uses validators on a forced refresh", async () => {
    const { paths } = await fixture(["bbc-technology"]);
    const now = Date.parse("2026-07-10T05:00:00Z");
    const mocked = vi.fn<typeof fetch>(async (_input, init) => {
      if (mocked.mock.calls.length === 1) {
        return rssResponse("BBC launches secure AI system", now, {
          etag: '"bbc-v1"',
          "last-modified": new Date(now).toUTCString()
        });
      }
      const headers = new Headers(init?.headers);
      expect(headers.get("if-none-match")).toBe('"bbc-v1"');
      return new Response(null, { status: 304, headers: { etag: '"bbc-v1"' } });
    });

    const first = await refresh(paths, mocked, false, true, now);
    expect(first.updatedSources).toBe(1);
    expect(first.fetched).toBe(1);

    const skipped = await refresh(paths, mocked, false, false, now + 60_000);
    expect(skipped.skippedSources).toBe(1);
    expect(mocked).toHaveBeenCalledTimes(1);

    const conditional = await refresh(paths, mocked, false, true, now + 120_000);
    expect(conditional.notModifiedSources).toBe(1);
    expect(mocked).toHaveBeenCalledTimes(2);
    const cache = await loadCache(paths.cachePath);
    expect(cache?.sources["bbc-technology"]?.headlines).toHaveLength(1);
  });

  it("retains a failed source while updating a healthy source", async () => {
    const { paths } = await fixture(["bbc-technology", "ars-technica"]);
    const old = Date.parse("2026-07-10T04:00:00Z");
    const now = Date.parse("2026-07-10T05:00:00Z");
    const initial = vi.fn<typeof fetch>(async (input) =>
      rssResponse(
        String(input).includes("arstechnica")
          ? "Ars reports secure Linux release"
          : "BBC reports new AI release",
        old
      )
    );
    await refresh(paths, initial, false, true, old);

    const partial = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("feeds.bbci.co.uk")) throw new Error("BBC offline");
      return rssResponse("Ars reports updated Linux release", now);
    });
    const result = await refresh(paths, partial, false, true, now);
    expect(result.updatedSources).toBe(1);
    expect(result.warnings).toEqual(["bbc-technology: BBC offline"]);
    const cache = await loadCache(paths.cachePath);
    expect(cache?.sources["bbc-technology"]?.headlines[0]?.title).toBe(
      "BBC reports new AI release"
    );
    expect(cache?.sources["bbc-technology"]?.lastError).toBe("BBC offline");
    expect(cache?.sources["ars-technica"]?.headlines[0]?.title).toContain("updated");
  });

  it("retains the last-good cache when every enabled source fails", async () => {
    const { paths } = await fixture(["bbc-technology"]);
    const now = Date.parse("2026-07-10T05:00:00Z");
    await refresh(
      paths,
      vi.fn<typeof fetch>().mockResolvedValue(rssResponse("BBC stable AI release", now)),
      false,
      true,
      now
    );
    const result = await refresh(
      paths,
      vi.fn<typeof fetch>().mockRejectedValue(new Error("network unavailable")),
      false,
      true,
      now + 60_000
    );
    expect(result.warnings).toEqual(["bbc-technology: network unavailable"]);
    const cache = await loadCache(paths.cachePath);
    expect(cache?.sources["bbc-technology"]?.headlines[0]?.title).toBe(
      "BBC stable AI release"
    );
  });

  it("serializes concurrent session refreshes and fetches once", async () => {
    const { paths } = await fixture(["bbc-technology"]);
    const now = Date.parse("2026-07-10T05:00:00Z");
    const mocked = vi.fn<typeof fetch>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return rssResponse("BBC concurrent AI release", now);
    });
    const [first, second] = await Promise.all([
      refresh(paths, mocked, false, false, now),
      refresh(paths, mocked, false, false, now)
    ]);
    expect(mocked).toHaveBeenCalledTimes(1);
    expect([first.skippedSources, second.skippedSources].sort()).toEqual([0, 1]);
    expect(JSON.parse(await readFile(paths.cachePath, "utf8")).schemaVersion).toBe(2);
  });

  it("activates a large local cache within 100 ms and performs no network work", async () => {
    const { paths } = await fixture(SOURCE_IDS);
    const now = Date.now();
    const sources: Record<string, unknown> = {};
    for (const sourceId of SOURCE_IDS) {
      sources[sourceId] = {
        lastCheckedAt: new Date(now).toISOString(),
        lastUpdatedAt: new Date(now).toISOString(),
        lastError: null,
        headlines: Array.from({ length: 50 }, (_, index) => ({
          title: `${sourceId} secure technology headline number ${index}`,
          source: sourceId,
          url: `https://example.com/${sourceId}/${index}`,
          publishedAt: new Date(now - index * 1_000).toISOString(),
          provider: sourceId
        }))
      };
    }
    await writeFile(paths.cachePath, JSON.stringify({ schemaVersion: 2, sources }));
    await writeFile(paths.settingsPath, "{}\n");
    const started = performance.now();
    expect(await activateFromCache(paths)).toBe(25);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
