# Security policy

## Design boundaries

- No executable code is downloaded or auto-updated.
- Installation may restore byte-for-byte backup files left by known wait-state ad extensions, but never injects new code into Claude or Codex bundles.
- News hosts are compiled into an allowlist and must use HTTPS.
- Redirects are limited and every destination is checked against the allowlist.
- Responses are time-limited and size-bounded before parsing.
- XML document types and entity declarations outside inert CDATA are rejected.
- Cache validators are length-bounded and reject controls before storage or reuse as request headers.
- Concurrent refreshes use a private lock, and partial failures retain each source's last valid data.
- Headlines are display-only and cannot become shell arguments or hook commands.
- Settings writes use a private lock, compare-and-swap check, same-directory temporary file, and atomic rename.
- Internal session commands intentionally produce no output, including on failure.

## Reporting

Do not include API keys, Claude settings, private paths, or other secrets in a public report. Report the affected version, operating system, reproduction steps, and a minimal sanitized payload.
