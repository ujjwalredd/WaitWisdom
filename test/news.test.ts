import { describe, expect, it, vi } from "vitest";
import {
  fetchBounded,
  fetchFeed,
  fetchTechnologyNews,
  parseAtom,
  parseRss,
  sanitizeValidator
} from "../src/news.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { getSource, SOURCE_DEFINITIONS } from "../src/sources.js";
import type { WaitWisdomConfig } from "../src/types.js";

const RSS = `<?xml version="1.0"?>
<rss><channel>
  <item><title><![CDATA[New AI chip launches]]></title><link>https://example.com/ai-chip</link><pubDate>Thu, 10 Jul 2026 03:00:00 GMT</pubDate></item>
  <item><title>Cloud security update &amp; analysis</title><link>https://example.com/cloud</link><dc:date>2026-07-10T02:00:00Z</dc:date></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>New developer platform &amp; API</title>
    <link rel="self" href="https://www.theverge.com/self" />
    <link rel="alternate" href="https://www.theverge.com/story" />
    <published>2026-07-10T04:00:00Z</published>
  </entry>
  <entry>
    <title><![CDATA[Security research advances]]></title>
    <link href="https://www.theverge.com/security" />
    <updated>2026-07-10T03:00:00Z</updated>
  </entry>
</feed>`;

function rssResponse(body = RSS, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    headers: { "content-type": "application/rss+xml; charset=utf-8", ...headers }
  });
}

describe("feed parsing", () => {
  it("parses a representative fixture for every declared RSS and Atom source", () => {
    for (const source of SOURCE_DEFINITIONS) {
      if (source.kind === "hacker-news") continue;
      const items = source.kind === "atom" ? parseAtom(ATOM, source) : parseRss(RSS, source);
      expect(items.length, source.id).toBeGreaterThan(0);
      expect(items[0], source.id).toMatchObject({
        source: source.name,
        provider: source.id
      });
    }
  });

  it("extracts headline-only RSS records and namespaced dates", () => {
    const items = parseRss(RSS, getSource("bbc-technology"));
    expect(items.map((item) => item.title)).toEqual([
      "New AI chip launches",
      "Cloud security update & analysis"
    ]);
  });

  it("extracts Atom alternate links and published or updated dates", () => {
    const items = parseAtom(ATOM, getSource("the-verge"));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: "New developer platform & API",
      url: "https://www.theverge.com/story"
    });
    expect(items[1]?.publishedAt).toBe("2026-07-10T03:00:00.000Z");
  });

  it("rejects entity declarations in RSS and Atom", () => {
    const hostile = '<!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>';
    expect(() => parseRss(`${hostile}${RSS}`, getSource("bbc-technology"))).toThrow(
      /Unsafe XML/
    );
    expect(() => parseAtom(`${hostile}${ATOM}`, getSource("the-verge"))).toThrow(
      /Unsafe XML/
    );
  });

  it("allows inert HTML doctypes inside CDATA content", () => {
    const withHtmlBody = RSS.replace(
      "</item>",
      '<content:encoded><![CDATA[<!DOCTYPE html><p>Article body</p>]]></content:encoded></item>'
    );
    expect(parseRss(withHtmlBody, getSource("github-blog"))).toHaveLength(2);
  });

  it("rejects truncated RSS and Atom records", () => {
    expect(() =>
      parseRss("<rss><channel><item><title>Incomplete AI headline", getSource("infoq"))
    ).toThrow(/no items/);
    expect(() =>
      parseAtom("<feed><entry><title>Incomplete AI headline", getSource("the-verge"))
    ).toThrow(/no entries/);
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

  it("blocks redirects to unapproved hosts", async () => {
    const mocked = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://evil.example/feed" } })
    );
    await expect(
      fetchBounded("https://feeds.bbci.co.uk/news/technology/rss.xml", 100, mocked)
    ).rejects.toThrow(/Blocked news host/);
    expect(mocked).toHaveBeenCalledTimes(1);
  });

  it("does not forward conditional validators across approved source hosts", async () => {
    const source = getSource("bbc-technology");
    if (source.kind === "hacker-news") throw new Error("unexpected source kind");
    const mocked = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).includes("feeds.bbci.co.uk")) {
        expect(new Headers(init?.headers).get("if-none-match")).toBe('"bbc-v1"');
        return new Response(null, {
          status: 302,
          headers: { location: "https://techcrunch.com/feed/" }
        });
      }
      expect(new Headers(init?.headers).get("if-none-match")).toBeNull();
      return rssResponse();
    });
    await expect(fetchFeed(source, { etag: '"bbc-v1"' }, mocked)).resolves.toMatchObject({
      status: "modified"
    });
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it("rejects oversized streamed bodies", async () => {
    const mocked = vi.fn<typeof fetch>().mockResolvedValue(new Response("x".repeat(101)));
    await expect(
      fetchBounded("https://feeds.bbci.co.uk/news/technology/rss.xml", 100, mocked)
    ).rejects.toThrow(/size limit/);
  });

  it("rejects non-XML feed content types", async () => {
    const source = getSource("bbc-technology");
    if (source.kind === "hacker-news") throw new Error("unexpected source kind");
    const mocked = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(RSS, { headers: { "content-type": "text/html" } })
    );
    await expect(fetchFeed(source, undefined, mocked)).rejects.toThrow(/content type/);
  });
});

describe("conditional requests", () => {
  it("sends validators and accepts a 304 without parsing a body", async () => {
    const source = getSource("bbc-technology");
    if (source.kind === "hacker-news") throw new Error("unexpected source kind");
    const mocked = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("if-none-match")).toBe('"feed-v1"');
      expect(headers.get("if-modified-since")).toBe("Thu, 10 Jul 2026 03:00:00 GMT");
      return new Response(null, { status: 304, headers: { etag: '"feed-v1"' } });
    });
    const result = await fetchFeed(
      source,
      { etag: '"feed-v1"', lastModified: "Thu, 10 Jul 2026 03:00:00 GMT" },
      mocked
    );
    expect(result.status).toBe("not-modified");
    expect(result.headlines).toEqual([]);
  });

  it("bounds and sanitizes response validators", () => {
    expect(sanitizeValidator('W/"safe"')).toBe('W/"safe"');
    expect(sanitizeValidator(`bad\u001bvalue`)).toBeUndefined();
    expect(sanitizeValidator("x".repeat(513))).toBeUndefined();
  });
});

describe("source aggregation", () => {
  it("filters non-technology Hacker News stories without losing healthy feeds", async () => {
    const config: WaitWisdomConfig = {
      ...DEFAULT_CONFIG,
      sources: ["hacker-news", "bbc-technology"]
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
      if (url.includes("feeds.bbci.co.uk")) return rssResponse();
      throw new Error(`unexpected URL ${url}`);
    });
    const result = await fetchTechnologyNews(config, mocked);
    expect(result.errors).toEqual([]);
    expect(result.headlines.map((item) => item.title)).toEqual([
      "New Linux security tool",
      "New AI chip launches",
      "Cloud security update & analysis"
    ]);
  });

  it("returns one source error without discarding successful sources", async () => {
    const config: WaitWisdomConfig = {
      ...DEFAULT_CONFIG,
      sources: ["bbc-technology", "ars-technica"]
    };
    const mocked = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("arstechnica")) throw new Error("offline");
      return rssResponse();
    });
    const result = await fetchTechnologyNews(config, mocked);
    expect(result.sources).toHaveLength(1);
    expect(result.errors).toEqual([{ sourceId: "ars-technica", message: "offline" }]);
  });
});
