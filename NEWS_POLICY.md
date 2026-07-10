# News and headline policy

WaitWisdom is a local headline reader, not a publisher and not an AI summarizer.

## Display rules

- Display only the headline supplied by the source and a source attribution.
- Never generate, paraphrase, sensationalize, or complete a headline with a language model.
- Keep the full article URL available through `waitwisdom current`.
- Reject HTML execution, terminal control characters, bidirectional overrides, malformed URLs, invalid dates, duplicate headlines, and oversized records.
- Exclude stale items and Hacker News submissions that do not pass the explicit technology-topic filter.
- Fetch only from reviewed, compiled-in HTTPS RSS, Atom, and API endpoints. WaitWisdom does not accept arbitrary feed URLs or API credentials.
- Rotate eligible stories across publishers before repeating a source, without inventing rankings or editorial scores.

## Corrections and removals

Feeds can contain corrections, changed headlines, or incorrect metadata. A successful refresh replaces that source's cache; an HTTP 304 or failure retains its last valid entries until they age out. A publisher or rights holder can request removal of a default source or specific integration by opening a content-correction issue with the source URL and reason.

WaitWisdom does not archive article bodies, descriptions, images, author biographies, or paywalled content.
