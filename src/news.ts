import {
  MAX_HN_ITEM_BYTES,
  MAX_RESPONSE_BYTES,
  MAX_VALIDATOR_LENGTH
} from "./constants.js";
import { createHeadline, decodeXmlEntities, isLikelyTechnologyHeadline } from "./headlines.js";
import {
  ALLOWED_NEWS_HOSTS,
  getSource,
  type FeedSource,
  type SourceId
} from "./sources.js";
import type { Headline, WaitWisdomConfig } from "./types.js";

export interface FeedValidators {
  etag?: string;
  lastModified?: string;
}

export interface SourceFetchResult {
  sourceId: SourceId;
  status: "modified" | "not-modified";
  headlines: Headline[];
  validators: FeedValidators;
}

export interface SourceFetchError {
  sourceId: SourceId;
  message: string;
}

export interface FetchNewsResult {
  headlines: Headline[];
  sources: SourceFetchResult[];
  errors: SourceFetchError[];
}

interface BoundedResponse {
  status: number;
  body: string;
  contentType: string;
  validators: FeedValidators;
}

interface FeedDescriptor {
  id: SourceId;
  name: string;
  url: string;
}
type ValidatorMap = Partial<Record<SourceId, FeedValidators>>;

const XML_CONTENT_TYPES = new Set([
  "application/atom+xml",
  "application/rss+xml",
  "application/xml",
  "text/xml"
]);

export async function fetchTechnologyNews(
  config: WaitWisdomConfig,
  fetchImpl: typeof fetch = fetch,
  validators: ValidatorMap = {}
): Promise<FetchNewsResult> {
  const settled = await Promise.allSettled(
    config.sources.map((sourceId) => fetchSource(sourceId, validators[sourceId], fetchImpl))
  );
  const sources: SourceFetchResult[] = [];
  const errors: SourceFetchError[] = [];
  settled.forEach((result, index) => {
    const sourceId = config.sources[index];
    if (!sourceId) return;
    if (result.status === "fulfilled") sources.push(result.value);
    else errors.push({ sourceId, message: safeError(result.reason) });
  });
  return {
    headlines: sources.flatMap((source) => source.headlines),
    sources,
    errors
  };
}

export async function fetchSource(
  sourceId: SourceId,
  validators: FeedValidators | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<SourceFetchResult> {
  const source = getSource(sourceId);
  if (source.kind === "hacker-news") {
    return {
      sourceId,
      status: "modified",
      headlines: await fetchHackerNews(fetchImpl),
      validators: {}
    };
  }
  return fetchFeed(source, validators, fetchImpl);
}

export async function fetchHackerNews(fetchImpl: typeof fetch = fetch): Promise<Headline[]> {
  const base = getSource("hacker-news").url;
  const topText = await fetchBounded(`${base}/topstories.json`, MAX_RESPONSE_BYTES, fetchImpl);
  const ids: unknown = JSON.parse(topText);
  if (!Array.isArray(ids)) throw new Error("Hacker News returned an invalid story list");
  const selectedIds = ids.filter((id): id is number => Number.isSafeInteger(id)).slice(0, 40);
  const results = await mapConcurrent(selectedIds, 8, async (id) => {
    try {
      const body = await fetchBounded(`${base}/item/${id}.json`, MAX_HN_ITEM_BYTES, fetchImpl);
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
    } catch {
      return null;
    }
  });
  const headlines = results.filter((item): item is Headline => item !== null);
  if (headlines.length === 0) throw new Error("Hacker News returned no valid technology stories");
  return headlines;
}

export async function fetchFeed(
  source: FeedSource,
  validators: FeedValidators | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<SourceFetchResult> {
  const headers: Record<string, string> = {};
  const etag = sanitizeValidator(validators?.etag);
  const lastModified = sanitizeValidator(validators?.lastModified);
  if (etag) headers["If-None-Match"] = etag;
  if (lastModified) headers["If-Modified-Since"] = lastModified;

  const response = await fetchBoundedResponse(
    source.url,
    MAX_RESPONSE_BYTES,
    fetchImpl,
    headers
  );
  if (response.status === 304) {
    return {
      sourceId: source.id,
      status: "not-modified",
      headlines: [],
      validators: { ...validators, ...response.validators }
    };
  }
  const mimeType = response.contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!XML_CONTENT_TYPES.has(mimeType)) {
    throw new Error(`Unexpected feed content type: ${mimeType || "missing"}`);
  }
  return {
    sourceId: source.id,
    status: "modified",
    headlines:
      source.kind === "atom"
        ? parseAtom(response.body, source)
        : parseRss(response.body, source),
    validators: response.validators
  };
}

export function parseRss(xml: string, source: FeedDescriptor): Headline[] {
  rejectUnsafeXml(xml);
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
  if (headlines.length === 0) throw new Error("RSS feed contained no valid headlines");
  return headlines;
}

export function parseAtom(xml: string, source: FeedDescriptor): Headline[] {
  rejectUnsafeXml(xml);
  const entries = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  if (entries.length === 0) throw new Error("Atom feed contained no entries");
  const headlines: Headline[] = [];
  for (const match of entries.slice(0, 75)) {
    const body = match[1] ?? "";
    const title = xmlField(body, "title");
    const link = atomLink(body);
    const published = xmlField(body, "published") || xmlField(body, "updated");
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
  if (headlines.length === 0) throw new Error("Atom feed contained no valid headlines");
  return headlines;
}

export async function fetchBounded(
  rawUrl: string,
  maximumBytes: number,
  fetchImpl: typeof fetch
): Promise<string> {
  const response = await fetchBoundedResponse(rawUrl, maximumBytes, fetchImpl);
  return response.body;
}

async function fetchBoundedResponse(
  rawUrl: string,
  maximumBytes: number,
  fetchImpl: typeof fetch,
  requestHeaders: Record<string, string> = {},
  redirects = 0
): Promise<BoundedResponse> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || !ALLOWED_NEWS_HOSTS.has(url.hostname)) {
    throw new Error(`Blocked news host: ${url.hostname}`);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, {
      headers: { "User-Agent": "WaitWisdom/1.1", ...requestHeaders },
      redirect: "manual",
      signal: controller.signal
    });
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      if (redirects >= 3) throw new Error("Too many redirects");
      const location = response.headers.get("location");
      if (!location) throw new Error("Redirect had no location");
      return fetchBoundedResponse(
        new URL(location, url).toString(),
        maximumBytes,
        fetchImpl,
        new URL(location, url).hostname === url.hostname ? requestHeaders : {},
        redirects + 1
      );
    }
    const responseValidators: FeedValidators = {};
    const responseEtag = sanitizeValidator(response.headers.get("etag"));
    const responseLastModified = sanitizeValidator(response.headers.get("last-modified"));
    if (responseEtag) responseValidators.etag = responseEtag;
    if (responseLastModified) responseValidators.lastModified = responseLastModified;
    if (response.status === 304) {
      return {
        status: 304,
        body: "",
        contentType: response.headers.get("content-type") ?? "",
        validators: responseValidators
      };
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const declaredLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
      throw new Error("Response is too large");
    }
    if (!response.body) {
      return {
        status: response.status,
        body: "",
        contentType: response.headers.get("content-type") ?? "",
        validators: responseValidators
      };
    }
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
    return {
      status: response.status,
      body: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      contentType: response.headers.get("content-type") ?? "",
      validators: responseValidators
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function sanitizeValidator(value: string | null | undefined): string | undefined {
  if (!value || value.length > MAX_VALIDATOR_LENGTH || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) {
    return undefined;
  }
  return value;
}

function rejectUnsafeXml(xml: string): void {
  const declarationsOnly = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  if (/<!DOCTYPE|<!ENTITY/i.test(declarationsOnly)) {
    throw new Error("Unsafe XML declarations are not allowed");
  }
}

function atomLink(body: string): string {
  let fallback = "";
  for (const match of body.matchAll(/<link\b([^>]*)\/?\s*>/gi)) {
    const attributes = match[1] ?? "";
    const href = xmlAttribute(attributes, "href");
    if (!href) continue;
    const rel = xmlAttribute(attributes, "rel").toLowerCase();
    if (!fallback) fallback = href;
    if (!rel || rel === "alternate") return href;
  }
  return fallback || xmlField(body, "link");
}

function xmlAttribute(attributes: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(
    attributes
  );
  return decodeXmlEntities((match?.[1] ?? match?.[2] ?? "").trim());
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
  return message
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .slice(0, 200);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
