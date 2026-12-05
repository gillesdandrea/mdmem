import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";

/** What `mdmem --version` names after the version: the commit built and the day it was built. */
export interface BuildIdentity {
  /** The short commit hash, or `unknown` when `root` is not the top of a git checkout. */
  commit: string;
  /** The build's date in UTC, YYYY-MM-DD. */
  date: string;
}

/**
 * The identity of a build of the checkout at `root`. A source tree with no git of
 * its own, such as an unpacked archive, names its commit `unknown`, even inside
 * another repository, whose commit is not the one built.
 */
export function buildIdentity(root: string, now = new Date()): BuildIdentity {
  const date = now.toISOString().slice(0, 10);
  const proc = spawnSync(
    "git",
    ["rev-parse", "--show-toplevel", "--short", "HEAD"],
    { cwd: root, encoding: "utf-8" }
  );
  const [top, commit] = proc.status === 0 ? proc.stdout.trim().split("\n") : [];
  if (
    top === undefined ||
    commit === undefined ||
    realpathSync(top) !== realpathSync(root)
  ) {
    return { commit: "unknown", date };
  }
  return { commit, date };
}
