import { fetchSource } from "./news.js";
import { SOURCE_DEFINITIONS } from "./sources.js";

const settled = await Promise.allSettled(
  SOURCE_DEFINITIONS.map((source) => fetchSource(source.id, undefined))
);
let failed = false;
for (const [index, result] of settled.entries()) {
  const source = SOURCE_DEFINITIONS[index];
  if (!source) continue;
  if (result.status === "rejected") {
    failed = true;
    const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
    console.error(`FAIL ${source.id}: ${message.replace(/[\r\n\t]+/g, " ").slice(0, 300)}`);
    continue;
  }
  if (result.value.status !== "modified" || result.value.headlines.length === 0) {
    failed = true;
    console.error(`FAIL ${source.id}: no current headlines returned`);
    continue;
  }
  console.log(`PASS ${source.id}: ${result.value.headlines.length} headline(s)`);
}
if (failed) process.exitCode = 1;
