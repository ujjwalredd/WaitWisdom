import { describe, expect, it } from "vitest";
import {
  createHeadline,
  formatHeadline,
  isLikelyTechnologyHeadline,
  sanitizeHeadline,
  selectHeadlines
} from "../src/headlines.js";
import type { SourceId } from "../src/sources.js";

function headline(title: string, hoursAgo = 1, provider: SourceId = "hacker-news") {
  const result = createHeadline({
    title,
    source: provider === "hacker-news" ? "example.com" : provider,
    url: `https://example.com/${provider}/${encodeURIComponent(title)}`,
    publishedAt: Date.now() - hoursAgo * 3_600_000,
    provider
  });
  if (!result) throw new Error("fixture rejected");
  return result;
}

describe("headline sanitization", () => {
  it("formats a headline without a summary", () => {
    expect(formatHeadline(headline("Open source database reaches version 2"))).toBe(
      "Open source database reaches version 2 — example.com"
    );
  });

  it("rejects terminal controls and bidi overrides", () => {
    expect(sanitizeHeadline("Safe title\u001b[31m hacked")).toBeNull();
    expect(sanitizeHeadline("Safe title\u202e executable.exe")).toBeNull();
  });

  it("decodes harmless entities and strips markup", () => {
    expect(sanitizeHeadline("<b>AI</b> research &amp; open source advances")).toBe(
      "AI research & open source advances"
    );
  });
});

describe("selection", () => {
  it("prefers unseen recent items and removes cross-source duplicates", () => {
    const first = headline("New AI model ships", 1, "techcrunch");
    const duplicate = { ...headline("New AI model ships!", 0.5, "the-verge"), id: "newer" };
    const second = headline("Linux security release", 2, "hacker-news");
    const selected = selectHeadlines([first, duplicate, second], [second.id], 2, 160, 24);
    expect(selected.map((item) => item.id)).toEqual(["newer", second.id]);
  });

  it("balances providers round-robin while keeping each source newest-first", () => {
    const candidates = [
      headline("TechCrunch newest AI release", 0.1, "techcrunch"),
      headline("TechCrunch second AI release", 0.2, "techcrunch"),
      headline("TechCrunch third AI release", 0.3, "techcrunch"),
      headline("BBC technology platform release", 0.15, "bbc-technology"),
      headline("InfoQ software architecture release", 0.25, "infoq")
    ];
    const selected = selectHeadlines(candidates, [], 5, 160, 24);
    expect(selected.map((item) => item.provider)).toEqual([
      "techcrunch",
      "bbc-technology",
      "infoq",
      "techcrunch",
      "techcrunch"
    ]);
    expect(selected[0]?.title).toContain("newest");
    expect(selected[3]?.title).toContain("second");
  });

  it("exhausts all eligible unseen stories before using repeats", () => {
    const unseen = headline("Fresh GitHub security release", 2, "github-blog");
    const seenRecent = headline("Seen recent cloud release", 0.1, "cloudflare-blog");
    const selected = selectHeadlines([seenRecent, unseen], [seenRecent.id], 2, 160, 24);
    expect(selected.map((item) => item.id)).toEqual([unseen.id, seenRecent.id]);
  });

  it("drops stale and overlong display items", () => {
    const stale = headline("Old software release", 25);
    const long = headline(`AI ${"platform ".repeat(15)}`, 1);
    expect(selectHeadlines([stale, long], [], 25, 100, 24)).toEqual([]);
  });

  it("classifies Hacker News items as technology", () => {
    expect(isLikelyTechnologyHeadline(headline("Linux kernel security update"))).toBe(true);
    expect(isLikelyTechnologyHeadline(headline("Why ambulance rides cost so much"))).toBe(false);
  });
});
