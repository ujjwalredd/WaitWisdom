import {
  ALLOWED_NEWS_HOSTS,
  MAX_HN_ITEM_BYTES,
  MAX_RESPONSE_BYTES,
  type SourceId
} from "./constants.js";
import { createHeadline, decodeXmlEntities, isLikelyTechnologyHeadline } from "./headlines.js";
import type { Headline, WaitWisdomConfig } from "./types.js";

export interface FetchNewsResult {
  headlines: Headline[];
  errors: string[];
}

interface RssSource {
  id: Exclude<SourceId, "hacker-news">;
  name: string;
  url: string;
}

const RSS_SOURCES: Record<RssSource["id"], RssSource> = {
  "bbc-technology": {
    id: "bbc-technology",
    name: "BBC Technology",
    url: "https://feeds.bbci.co.uk/news/technology/rss.xml"
  },
  "ars-technica": {
    id: "ars-technica",
    name: "Ars Technica",
    url: "https://feeds.arstechnica.com/arstechnica/technology-lab"
  },
  techcrunch: {
    id: "techcrunch",
    name: "TechCrunch",
    url: "https://techcrunch.com/feed/"
  }
};

const HN_BASE = "https://hacker-news.firebaseio.com/v0";

export async function fetchTechnologyNews(
  config: WaitWisdomConfig,
  fetchImpl: typeof fetch = fetch
): Promise<FetchNewsResult> {
  const jobs: Array<Promise<Headline[]>> = [];
  const labels: string[] = [];
  for (const source of config.sources) {
    labels.push(source);
    if (source === "hacker-news") jobs.push(fetchHackerNews(fetchImpl));
    else jobs.push(fetchRss(RSS_SOURCES[source], fetchImpl));
  }

  const settled = await Promise.allSettled(jobs);
  const headlines: Headline[] = [];
  const errors: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") headlines.push(...result.value);
    else errors.push(`${labels[index] ?? "unknown"}: ${safeError(result.reason)}`);
  });
  if (headlines.length === 0 && errors.length > 0) {
    throw new Error(errors.join("; "));
  }
  return { headlines, errors };
}

export async function fetchHackerNews(fetchImpl: typeof fetch = fetch): Promise<Headline[]> {
  const topText = await fetchBounded(`${HN_BASE}/topstories.json`, MAX_RESPONSE_BYTES, fetchImpl);
  const ids: unknown = JSON.parse(topText);
  if (!Array.isArray(ids)) throw new Error("Hacker News returned an invalid story list");
  const selectedIds = ids.filter((id): id is number => Number.isSafeInteger(id)).slice(0, 40);
  const results = await mapConcurrent(selectedIds, 8, async (id) => {
    const body = await fetchBounded(`${HN_BASE}/item/${id}.json`, MAX_HN_ITEM_BYTES, fetchImpl);
    const item: unknown = JSON.parse(body);
    if (!isObject(item) || item.type !== "story" || item.deleted || item.dead) return null;
    if (typeof item.title !== "string" || typeof item.time !== "number") return null;
    const discussionUrl = `https://news.ycombinator.com/item?id=${id}`;
    const articleUrl = typeof item.url === "string" ? item.url : discussionUrl;
    const source = articleUrl === discussionUrl ? "Hacker News" : sourceNameFromUrl(articleUrl);
    const headline = createHeadline({
      title: item.title,
      source,
      url: articleUrl,
      publishedAt: item.time * 1000,
      provider: "hacker-news",
      discussionUrl
    });
    return headline && isLikelyTechnologyHeadline(headline) ? headline : null;
  });
  return results.filter((item): item is Headline => item !== null);
}

export async function fetchRss(
  source: RssSource,
  fetchImpl: typeof fetch = fetch
): Promise<Headline[]> {
  const xml = await fetchBounded(source.url, MAX_RESPONSE_BYTES, fetchImpl);
  return parseRss(xml, source);
}

export function parseRss(xml: string, source: RssSource): Headline[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Unsafe XML declarations are not allowed");
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  if (items.length === 0) throw new Error("RSS feed contained no items");
  const headlines: Headline[] = [];
  for (const match of items.slice(0, 75)) {
    const body = match[1] ?? "";
    const title = xmlField(body, "title");
    const link = xmlField(body, "link") || xmlField(body, "guid");
    const published = xmlField(body, "pubDate") || xmlField(body, "dc:date");
    if (!title || !link || !published) continue;
    const headline = createHeadline({
      title,
      source: source.name,
      url: link,
      publishedAt: published,
      provider: source.id
    });
    if (headline) headlines.push(headline);
  }
  return headlines;
}

export async function fetchBounded(
  rawUrl: string,
  maximumBytes: number,
  fetchImpl: typeof fetch,
  redirects = 0
): Promise<string> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || !ALLOWED_NEWS_HOSTS.has(url.hostname)) {
    throw new Error(`Blocked news host: ${url.hostname}`);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, {
      headers: { "User-Agent": "WaitWisdom/1.0" },
      redirect: "manual",
      signal: controller.signal
    });
    if (response.status >= 300 && response.status < 400) {
      if (redirects >= 3) throw new Error("Too many redirects");
      const location = response.headers.get("location");
      if (!location) throw new Error("Redirect had no location");
      return fetchBounded(new URL(location, url).toString(), maximumBytes, fetchImpl, redirects + 1);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const declaredLength = Number(response.headers.get("content-length") ?? "0");
    if (declaredLength > maximumBytes) throw new Error("Response is too large");
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error("Response exceeded the size limit");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    clearTimeout(timeout);
  }
}

function xmlField(body: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i").exec(body);
  if (!match) return "";
  const raw = (match[1] ?? "").trim();
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw);
  return decodeXmlEntities((cdata?.[1] ?? raw).trim());
}

function sourceNameFromUrl(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return "Hacker News";
  }
}

async function mapConcurrent<T, R>(
  values: T[],
  concurrency: number,
  worker: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      const value = values[index];
      if (value !== undefined) results[index] = await worker(value);
    }
  });
  await Promise.all(runners);
  return results;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n\t]+/g, " ").slice(0, 200);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
