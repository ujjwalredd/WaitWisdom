import { describe, expect, it } from "vitest";
import {
  createHeadline,
  formatHeadline,
  isLikelyTechnologyHeadline,
  sanitizeHeadline,
  selectHeadlines
} from "../src/headlines.js";

function headline(title: string, hoursAgo = 1) {
  const result = createHeadline({
    title,
    source: "example.com",
    url: `https://example.com/${encodeURIComponent(title)}`,
    publishedAt: Date.now() - hoursAgo * 3_600_000,
    provider: "hacker-news"
  });
  if (!result) throw new Error("fixture rejected");
  return result;
}

describe("headline sanitization", () => {
  it("formats a headline without a summary", () => {
    const item = headline("Open source database reaches version 2");
    expect(formatHeadline(item)).toBe("Open source database reaches version 2 — example.com");
  });

  it("rejects terminal controls and bidi overrides", () => {
    expect(sanitizeHeadline("Safe title\u001b[31m hacked" )).toBeNull();
    expect(sanitizeHeadline("Safe title\u202e executable.exe" )).toBeNull();
  });

  it("decodes harmless entities and strips markup", () => {
    expect(sanitizeHeadline("<b>AI</b> research &amp; open source advances")).toBe(
      "AI research & open source advances"
    );
  });
});

describe("selection", () => {
  it("prefers unseen recent items and removes normalized duplicates", () => {
    const first = headline("New AI model ships", 1);
    const duplicate = {
      ...headline("New AI model ships!", 0.5),
      id: "newer"
    };
    const second = headline("Linux security release", 2);
    const selected = selectHeadlines(
      [first, duplicate, second],
      [second.id],
      2,
      160,
      48
    );
    expect(selected.map((item) => item.id)).toEqual(["newer", second.id]);
  });

  it("drops stale and overlong display items", () => {
    const stale = headline("Old software release", 72);
    const long = headline(`AI ${"platform ".repeat(15)}`, 1);
    expect(selectHeadlines([stale, long], [], 25, 100, 48)).toEqual([]);
  });

  it("classifies Hacker News items as technology", () => {
    expect(isLikelyTechnologyHeadline(headline("Linux kernel security update"))).toBe(true);
    expect(isLikelyTechnologyHeadline(headline("Why ambulance rides cost so much"))).toBe(false);
  });
});
