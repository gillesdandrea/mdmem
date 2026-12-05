import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import packageJson from "../package.json" with { type: "json" };
import { buildIdentity } from "../scripts/build-identity.ts";
import { gitRepo } from "./git-fixture.ts";

const ROOT = join(import.meta.dirname, "..");
const DAY = new Date("2026-12-05T23:30:00Z");

/** The short commit git names for HEAD in `cwd`. */
function shortHead(cwd: string): string {
  const proc = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd });
  return proc.stdout.toString().trim();
}

async function withTempDir(run: (dir: string) => Promise<void> | void) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "mdmem-build-")));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("build identity", () => {
  test("a checkout names its commit and the build's UTC date", async () => {
    await withTempDir(async (dir) => {
      await gitRepo(dir);
      expect(buildIdentity(dir, DAY)).toEqual({
        commit: shortHead(dir),
        date: "2026-12-05",
      });
    });
  });

  test("a directory outside git names the commit unknown", async () => {
    await withTempDir((dir) => {
      expect(buildIdentity(dir, DAY)).toEqual({
        commit: "unknown",
        date: "2026-12-05",
      });
    });
  });

  test("an unpacked source inside another repository does not take that repository's commit", async () => {
    await withTempDir(async (dir) => {
      await gitRepo(dir);
      const unpacked = join(dir, "mdmem-0.4.0");
      await mkdir(unpacked);
      expect(buildIdentity(unpacked, DAY).commit).toBe("unknown");
    });
  });

  test("the built mdmem prints its version, commit and build date for -V, --version and -v", async () => {
    // Under node_modules, so Node finds the dependencies the build leaves external.
    const cache = join(ROOT, "node_modules", ".cache");
    await mkdir(cache, { recursive: true });
    const out = await mkdtemp(join(cache, "mdmem-dist-"));
    try {
      const build = Bun.spawnSync(
        [process.execPath, "scripts/build.ts", "--outdir", out],
        { cwd: ROOT }
      );
      expect(build.stderr.toString()).toBe("");
      expect(build.exitCode).toBe(0);
      const today = new Date().toISOString().slice(0, 10);
      await withTempDir((empty) => {
        for (const flag of ["-V", "--version", "-v"]) {
          const run = Bun.spawnSync(["node", join(out, "index.js"), flag], {
            cwd: empty,
          });
          expect(run.stdout.toString()).toBe(
            `mdmem ${packageJson.version} (${shortHead(ROOT)} ${today})\n`
          );
          expect(run.exitCode).toBe(0);
        }
      });
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});
