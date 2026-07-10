export const SOURCE_DEFINITIONS = [
  {
    id: "hacker-news",
    name: "Hacker News",
    kind: "hacker-news",
    url: "https://hacker-news.firebaseio.com/v0",
    hostname: "hacker-news.firebaseio.com",
    defaultEnabled: true
  },
  {
    id: "bbc-technology",
    name: "BBC Technology",
    kind: "rss",
    url: "https://feeds.bbci.co.uk/news/technology/rss.xml",
    hostname: "feeds.bbci.co.uk",
    defaultEnabled: true
  },
  {
    id: "ars-technica",
    name: "Ars Technica",
    kind: "rss",
    url: "https://feeds.arstechnica.com/arstechnica/technology-lab",
    hostname: "feeds.arstechnica.com",
    defaultEnabled: true
  },
  {
    id: "techcrunch",
    name: "TechCrunch",
    kind: "rss",
    url: "https://techcrunch.com/feed/",
    hostname: "techcrunch.com",
    defaultEnabled: true
  },
  {
    id: "the-verge",
    name: "The Verge",
    kind: "atom",
    url: "https://www.theverge.com/rss/index.xml",
    hostname: "www.theverge.com",
    defaultEnabled: true
  },
  {
    id: "mit-technology-review",
    name: "MIT Technology Review",
    kind: "rss",
    url: "https://www.technologyreview.com/feed/",
    hostname: "www.technologyreview.com",
    defaultEnabled: true
  },
  {
    id: "infoq",
    name: "InfoQ",
    kind: "rss",
    url: "https://feed.infoq.com/software_development/news/",
    hostname: "feed.infoq.com",
    defaultEnabled: true
  },
  {
    id: "github-blog",
    name: "GitHub Blog",
    kind: "rss",
    url: "https://github.blog/feed/",
    hostname: "github.blog",
    defaultEnabled: true
  },
  {
    id: "cloudflare-blog",
    name: "Cloudflare Blog",
    kind: "rss",
    url: "https://blog.cloudflare.com/rss/",
    hostname: "blog.cloudflare.com",
    defaultEnabled: true
  },
  {
    id: "bbc-science",
    name: "BBC Science & Environment",
    kind: "rss",
    url: "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",
    hostname: "feeds.bbci.co.uk",
    defaultEnabled: true
  }
] as const;

export type SourceDefinition = (typeof SOURCE_DEFINITIONS)[number];
export type SourceId = SourceDefinition["id"];
export type FeedSource = Exclude<SourceDefinition, { kind: "hacker-news" }>;

export const SOURCE_IDS = SOURCE_DEFINITIONS.map((source) => source.id) as SourceId[];
export const V1_DEFAULT_SOURCE_IDS: SourceId[] = [
  "hacker-news",
  "bbc-technology",
  "ars-technica",
  "techcrunch"
];
export const DEFAULT_SOURCE_IDS: SourceId[] = SOURCE_DEFINITIONS.filter(
  (source) => source.defaultEnabled
).map((source) => source.id);

export const SOURCE_BY_ID = new Map<SourceId, SourceDefinition>(
  SOURCE_DEFINITIONS.map((source) => [source.id, source])
);

export const ALLOWED_NEWS_HOSTS = new Set<string>(
  SOURCE_DEFINITIONS.map((source) => source.hostname)
);

export function getSource(id: SourceId): SourceDefinition {
  const source = SOURCE_BY_ID.get(id);
  if (!source) throw new Error(`Unknown news source: ${id}`);
  return source;
}
