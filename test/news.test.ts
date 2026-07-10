import { describe, expect, it, vi } from "vitest";
import { fetchBounded, fetchTechnologyNews, parseRss } from "../src/news.js";
import type { WaitWisdomConfig } from "../src/types.js";

const RSS = `<?xml version="1.0"?>
<rss><channel>
  <item><title><![CDATA[New AI chip launches]]></title><link>https://example.com/ai-chip</link><pubDate>Thu, 10 Jul 2026 03:00:00 GMT</pubDate></item>
  <item><title>Cloud security update &amp; analysis</title><link>https://example.com/cloud</link><pubDate>Thu, 10 Jul 2026 02:00:00 GMT</pubDate></item>
</channel></rss>`;

describe("RSS parsing", () => {
  it("extracts headline-only records", () => {
    const items = parseRss(RSS, {
      id: "bbc-technology",
      name: "BBC Technology",
      url: "https://feeds.bbci.co.uk/news/technology/rss.xml"
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: "New AI chip launches",
      source: "BBC Technology"
    });
  });

  it("rejects entity declarations", () => {
    expect(() =>
      parseRss(`<!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>${RSS}`, {
        id: "bbc-technology",
        name: "BBC Technology",
        url: "https://feeds.bbci.co.uk/news/technology/rss.xml"
      })
    ).toThrow(/Unsafe XML/);
  });
});

describe("bounded network reads", () => {
  it("blocks unapproved hosts before fetch", async () => {
    const mocked = vi.fn<typeof fetch>();
    await expect(fetchBounded("https://evil.example/feed", 100, mocked)).rejects.toThrow(
      /Blocked news host/
    );
    expect(mocked).not.toHaveBeenCalled();
  });

  it("rejects oversized streamed bodies", async () => {
    const mocked = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("x".repeat(101), { status: 200 })
    );
    await expect(
      fetchBounded("https://feeds.bbci.co.uk/news/technology/rss.xml", 100, mocked)
    ).rejects.toThrow(/size limit/);
  });
});

describe("source aggregation", () => {
  it("filters non-technology Hacker News stories", async () => {
    const config: WaitWisdomConfig = {
      schemaVersion: 1,
      sources: ["hacker-news", "bbc-technology"],
      headlineCount: 25,
      maxDisplayLength: 160,
      maxAgeHours: 48,
      refreshOnSessionStart: true,
      includeDefaultTips: false
    };
    const nowSeconds = Math.floor(Date.now() / 1000);
    const mocked = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("topstories.json")) return new Response("[1,2]");
      if (url.endsWith("item/1.json")) {
        return new Response(JSON.stringify({
          id: 1,
          type: "story",
          title: "New Linux security tool",
          time: nowSeconds,
          url: "https://example.com/linux"
        }));
      }
      if (url.endsWith("item/2.json")) {
        return new Response(JSON.stringify({
          id: 2,
          type: "story",
          title: "The economics of ambulance rides",
          time: nowSeconds,
          url: "https://example.com/ambulance"
        }));
      }
      if (url.includes("feeds.bbci.co.uk")) return new Response(RSS);
      throw new Error(`unexpected URL ${url}`);
    });
    const result = await fetchTechnologyNews(config, mocked);
    expect(result.headlines.map((item) => item.title)).toEqual([
      "New Linux security tool",
      "New AI chip launches",
      "Cloud security update & analysis"
    ]);
  });
});
