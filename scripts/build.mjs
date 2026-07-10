import { build } from "esbuild";
import { chmod, mkdir, rm } from "node:fs/promises";
import process from "node:process";

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  mainFields: ["module", "main"],
  sourcemap: false,
  banner: { js: "#!/usr/bin/env node" },
  define: {
    __WAITWISDOM_VERSION__: JSON.stringify(process.env.npm_package_version ?? "1.1.1")
  }
});
await chmod("dist/cli.mjs", 0o755);
