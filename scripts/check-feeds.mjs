import { build } from "esbuild";
import { Buffer } from "node:buffer";

const result = await build({
  entryPoints: ["src/feed-health.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  write: false,
  logLevel: "silent"
});
const output = result.outputFiles?.[0]?.text;
if (!output) throw new Error("Feed health checker did not build");
await import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
