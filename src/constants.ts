export const APP_NAME = "WaitWisdom";
export const APP_DIR_NAME = ".waitwisdom";
export const MANAGED_MARKER = "--waitwisdom-managed=v1";
export const CONFIG_SCHEMA_VERSION = 1;
export const STATE_SCHEMA_VERSION = 1;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const MAX_HN_ITEM_BYTES = 64 * 1024;
export const LOCK_STALE_MS = 10_000;
export const LOCK_RETRIES = 40;
export const LOCK_RETRY_MS = 25;
export const SETTINGS_WRITE_RETRIES = 3;

export const SOURCE_IDS = [
  "hacker-news",
  "bbc-technology",
  "ars-technica",
  "techcrunch"
] as const;

export type SourceId = (typeof SOURCE_IDS)[number];

export const ALLOWED_NEWS_HOSTS = new Set([
  "hacker-news.firebaseio.com",
  "feeds.bbci.co.uk",
  "feeds.arstechnica.com",
  "techcrunch.com"
]);
