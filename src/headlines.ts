import { createHash } from "node:crypto";
import type { Headline } from "./types.js";
import type { SourceId } from "./sources.js";

const UNSAFE_UNICODE = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const TAG = /<[^>]*>/g;
const BIDI_OVERRIDE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function sanitizeHeadline(value: string): string | null {
  if (typeof value !== "string") return null;
  const decoded = decodeXmlEntities(value.replace(TAG, " "));
  const normalized = decoded.normalize("NFC").replace(/\s+/g, " ").trim();
  if (
    normalized.length < 8 ||
    normalized.length > 220 ||
    UNSAFE_UNICODE.test(normalized) ||
    BIDI_OVERRIDE.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

export function sanitizeSource(value: string): string | null {
  const normalized = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (
    normalized.length < 1 ||
    normalized.length > 60 ||
    UNSAFE_UNICODE.test(normalized) ||
    BIDI_OVERRIDE.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

export function createHeadline(input: {
  title: string;
  source: string;
  url: string;
  publishedAt: string | number | Date;
  provider: SourceId;
  discussionUrl?: string;
}): Headline | null {
  const title = sanitizeHeadline(input.title);
  const source = sanitizeSource(input.source);
  const url = safeArticleUrl(input.url);
  const publishedAt = new Date(input.publishedAt);
  if (!title || !source || !url || Number.isNaN(publishedAt.getTime())) return null;
  const id = createHash("sha256")
    .update(`${normalizeForDedup(title)}\n${url}`)
    .digest("hex")
    .slice(0, 24);
  const headline: Headline = {
    id,
    title,
    source,
    url,
    publishedAt: publishedAt.toISOString(),
    provider: input.provider
  };
  if (input.discussionUrl) {
    const discussionUrl = safeArticleUrl(input.discussionUrl);
    if (discussionUrl) headline.discussionUrl = discussionUrl;
  }
  return headline;
}

export function formatHeadline(headline: Headline): string {
  return `${headline.title} — ${headline.source}`;
}

export function isLikelyTechnologyHeadline(headline: Headline): boolean {
  const title = headline.title.toLocaleLowerCase("en-US");
  const source = headline.source.toLocaleLowerCase("en-US");
  const technologyTerms = /\b(ai|api|app|apps|android|anthropic|apple|browser|chip|chips|cloud|code|coding|computer|computing|crypto|cyber|database|developer|developers|digital|ev|github|google|gpu|hardware|internet|ios|iphone|linux|llm|macos|meta|microsoft|model|models|nvidia|openai|open source|programming|quantum|robot|robotics|security|semiconductor|smartphone|software|startup|tech|technology|tesla|vulnerability|web|windows)\b/i;
  const technologyDomains = /(^|\.)(anthropic\.com|arstechnica\.com|cloudflare\.com|github\.com|googleblog\.com|mozilla\.org|openai\.com|techcrunch\.com)$/i;
  return technologyTerms.test(title) || technologyDomains.test(source);
}

export function selectHeadlines(
  candidates: Headline[],
  seenIds: string[],
  count: number,
  maxDisplayLength: number,
  maxAgeHours: number,
  now = Date.now()
): Headline[] {
  const cutoff = now - maxAgeHours * 60 * 60 * 1000;
  const byTitle = new Map<string, Headline>();
  for (const headline of candidates) {
    if (new Date(headline.publishedAt).getTime() < cutoff) continue;
    if (formatHeadline(headline).length > maxDisplayLength) continue;
    const key = normalizeForDedup(headline.title);
    const existing = byTitle.get(key);
    if (!existing || existing.publishedAt < headline.publishedAt) byTitle.set(key, headline);
  }
  const sorted = [...byTitle.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const seen = new Set(seenIds);
  const fresh = sorted.filter((item) => !seen.has(item.id));
  const repeated = sorted.filter((item) => seen.has(item.id));
  const selected = balancedByProvider(fresh, count);
  if (selected.length < count) {
    selected.push(...balancedByProvider(repeated, count - selected.length));
  }
  return selected;
}

export function normalizeForDedup(value: string): string {
  return value.toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function decodeXmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    quot: '"'
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const point = Number.parseInt(entity.slice(2), 16);
      return validCodePoint(point) ? String.fromCodePoint(point) : "";
    }
    if (entity.startsWith("#")) {
      const point = Number.parseInt(entity.slice(1), 10);
      return validCodePoint(point) ? String.fromCodePoint(point) : "";
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function balancedByProvider(headlines: Headline[], count: number): Headline[] {
  const queues = new Map<SourceId, Headline[]>();
  for (const headline of headlines) {
    const queue = queues.get(headline.provider) ?? [];
    queue.push(headline);
    queues.set(headline.provider, queue);
  }
  const providers = [...queues.keys()].sort((left, right) => {
    const leftDate = queues.get(left)?.[0]?.publishedAt ?? "";
    const rightDate = queues.get(right)?.[0]?.publishedAt ?? "";
    return rightDate.localeCompare(leftDate) || left.localeCompare(right);
  });
  const selected: Headline[] = [];
  let round = 0;
  while (selected.length < count) {
    let added = false;
    for (const provider of providers) {
      const item = queues.get(provider)?.[round];
      if (!item) continue;
      selected.push(item);
      added = true;
      if (selected.length === count) break;
    }
    if (!added) break;
    round += 1;
  }
  return selected;
}

function safeArticleUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

function validCodePoint(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
}
