/**
 * Build the package npm ships: `dist/index.js`, run by Node, and the chunks it
 * loads (the MCP server's is loaded on `mdmem mcp` only). Dependencies stay
 * external, so `npm install` provides them. The commit and the build date are
 * compiled in, for `mdmem --version`. Run by `bun run build`; `--outdir <dir>`
 * writes elsewhere than dist/.
 */
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildIdentity } from "./build-identity.ts";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const { values } = parseArgs({ options: { outdir: { type: "string" } } });
const DIST =
  values.outdir === undefined ? join(ROOT, "dist") : resolve(values.outdir);
// The Bun global, a "bun" or "bun:*" import, or a Bun-only import.meta field.
const BUN_API = /\bBun\.|from "bun[:"]|import\.meta\.(?:dir|file|main|path)\b/u;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

// The built code runs on Node: a Bun API in src/ would fail there (comments included: keep them honest).
const usingBun = sourceFiles(SRC).filter((file) =>
  BUN_API.test(readFileSync(file, "utf-8"))
);
if (usingBun.length > 0) {
  throw new Error(
    `Bun APIs in ${usingBun.join(", ")}: the package runs on Node`
  );
}

const { commit, date } = buildIdentity(ROOT);
rmSync(DIST, { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: [join(SRC, "cli", "index.ts")],
  outdir: DIST,
  target: "node",
  packages: "external",
  splitting: true,
  banner: "#!/usr/bin/env node",
  define: {
    MDMEM_COMMIT: JSON.stringify(commit),
    MDMEM_BUILD_DATE: JSON.stringify(date),
  },
});
for (const output of result.outputs) {
  process.stdout.write(`${output.path} ${output.size} bytes\n`);
}
