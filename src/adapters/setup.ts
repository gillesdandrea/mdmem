/**
 * `mdmem setup`: the brick convention's installer (rules G3, G5). For each agent
 * it installs, checks or removes two parts in one scope: the hooks, which are
 * enable's wiring (the hooks and the MCP server, which mdmem saves through, ADR
 * 0003), and the skill stub, a short SKILL.md telling the agent to run
 * `mdmem --skill`. Every agent is planned before any file is written, so a
 * refusal leaves every file as it was.
 */

import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { HookAgent } from "../core/hook.ts";
import { claudeConfigDir } from "../core/import.ts";
import { projectOf } from "./adapter.ts";
import type {
  Adapter,
  AdapterContext,
  Scope,
  UserContext,
  WiringPlan,
  WiringResult,
} from "./adapter.ts";

/** The name of the stub's directory and of the skill it points to. */
export const SKILL_NAME = "mdmem";
/** The stub's frontmatter key marking it as mdmem's, and its version: raise it when the stub's wording changes. */
const STUB_KEY = "mdmem-stub";
const STUB_VERSION = "1";

/** The name each agent has on setup's command line and in its report (rule G3); `claude-code` names Claude Code too. */
export const SETUP_NAMES: Readonly<Record<HookAgent, string>> = {
  "claude-code": "claude",
  codex: "codex",
  bob: "bob",
};

/** Where each agent reads skills: a user-wide directory, and one relative to the project's root. */
const SKILL_DIRS: Readonly<
  Record<HookAgent, { user: (ctx: UserContext) => string; project: string }>
> = {
  "claude-code": {
    user: (ctx) => join(claudeConfigDir(ctx), "skills"),
    project: join(".claude", "skills"),
  },
  codex: {
    user: ({ home }) => join(home, ".agents", "skills"),
    project: join(".agents", "skills"),
  },
  bob: {
    user: ({ home }) => join(home, ".bob", "skills"),
    project: join(".bob", "skills"),
  },
};

/** The stub's file for `agent` in `scope`, absolute. */
export function stubFile(
  agent: HookAgent,
  scope: Scope,
  ctx: AdapterContext
): string {
  const dirs = SKILL_DIRS[agent];
  const dir =
    scope === "global"
      ? dirs.user(ctx)
      : resolve(projectOf(ctx).root, dirs.project);
  return join(dir, SKILL_NAME, "SKILL.md");
}

/** The stub, whose description is the embedded skill's, so the harness offers it at the same moments. */
export function stubText(description: string): string {
  return `---
name: ${SKILL_NAME}
description: ${description}
metadata:
  ${STUB_KEY}: "${STUB_VERSION}"
---
<!-- Installed by "mdmem setup". Remove it with "mdmem setup --remove". -->

Run \`mdmem --skill\` and follow the guide it prints. The guide comes from the
installed mdmem, so it describes the commands of that version.

If the command fails, start with \`mdmem --help\`.
`;
}

/** The line `setup --snippet` prints, for a repository's AGENTS.md (rule G5). */
export const SNIPPET =
  "Memory: this project's agents share one memory through mdmem. Before saving a fact or recalling earlier work, run `mdmem --skill` unless its guide is already in your context.";

/**
 * A part's state: `current` when it is as setup installs it, `outdated` when it is
 * there in part or in an older form, `missing` when none of it is there, and
 * `foreign` for a skill of mdmem's name that setup did not install.
 */
export type PartState = "current" | "outdated" | "missing" | "foreign";

const FRONTMATTER = /^---\n(?<yaml>[\s\S]*?)\n---\n/u;

/** The state of the stub at `file`, against the text setup would write. */
async function stubState(file: string, text: string): Promise<PartState> {
  let found: string;
  try {
    found = await readFile(file, "utf-8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return "missing";
    }
    // A file that cannot be read is not one setup wrote: leave it alone.
    return "foreign";
  }
  if (found === text) {
    return "current";
  }
  const yaml = FRONTMATTER.exec(found)?.groups?.yaml ?? "";
  return new RegExp(`^\\s+${STUB_KEY}:`, "mu").test(yaml)
    ? "outdated"
    : "foreign";
}

/** The hooks' state in `scope`: from the entries enable adds, as status reports them. */
async function hooksState(
  adapter: Adapter,
  ctx: AdapterContext,
  scope: Scope
): Promise<{ state: PartState; files: string[] }> {
  const status = await adapter.status(ctx);
  const entries =
    status.scopes.find((scoped) => scoped.scope === scope)?.entries ?? [];
  const files = [...new Set(entries.map(({ file }) => file))];
  const present = entries.filter((entry) => entry.present).length;
  if (present === entries.length && present > 0) {
    return { state: "current", files };
  }
  return { state: present === 0 ? "missing" : "outdated", files };
}

/** What setup does: install (the default), report only, or remove. */
export type SetupMode = "install" | "check" | "remove";

/** One part of an agent, as setup reports it. */
export interface PartReport {
  part: "hooks" | "skill";
  /** created, updated, unchanged, removed, or with --check the state. */
  word: string;
  /** The files holding it, absolute or relative to the project's root. */
  files: string[];
  /** Whether the part is as setup leaves it: current after install, absent after remove. */
  done: boolean;
  /** Whether running the plan writes this part. */
  changes: boolean;
}

export interface AgentReport {
  /** The agent's name on setup's command line. */
  name: string;
  title: string;
  parts: PartReport[];
}

/** An agent planned: its report, and the writes that make it true. */
export interface AgentSetup {
  report: AgentReport;
  /** Write the planned changes; returns the hooks' result when they were written. */
  write: () => Promise<WiringResult | undefined>;
}

const INSTALL_WORDS: Record<PartState, string> = {
  missing: "created",
  outdated: "updated",
  current: "unchanged",
  foreign: "foreign",
};

/** A part's report from its state, in `mode`. */
function partReport(
  part: PartReport["part"],
  state: PartState,
  files: string[],
  mode: SetupMode
): PartReport {
  if (mode === "check") {
    return {
      part,
      word: state,
      files,
      done: state === "current",
      changes: false,
    };
  }
  if (mode === "install") {
    return {
      part,
      word: INSTALL_WORDS[state],
      files,
      done: state !== "foreign",
      changes: state === "missing" || state === "outdated",
    };
  }
  // Remove: what setup installed goes, in part or whole; a foreign skill stays.
  const changes = state === "current" || state === "outdated";
  let word = changes ? "removed" : "unchanged";
  if (state === "foreign") {
    word = "foreign";
  }
  return { part, word, files, done: true, changes };
}

/** Remove the directory `dir` when it is empty; one holding anything else stays. */
async function removeIfEmpty(dir: string): Promise<void> {
  try {
    await rmdir(dir);
  } catch {
    // Not empty, or already gone: either way, nothing of setup's is left in it.
  }
}

/** Plan one agent's setup in `mode`; refusals (an unparseable file, a key holding another value) throw before anything is written. */
export async function planAgentSetup(
  adapter: Adapter,
  ctx: AdapterContext,
  scope: Scope,
  mode: SetupMode,
  description: string
): Promise<AgentSetup> {
  const text = stubText(description);
  const file = stubFile(adapter.id, scope, ctx);
  const [hooks, skill] = await Promise.all([
    hooksState(adapter, ctx, scope),
    stubState(file, text),
  ]);
  let wiring: WiringPlan | undefined;
  if (mode === "install") {
    wiring = await adapter.enable(ctx, scope);
  } else if (mode === "remove") {
    wiring = await adapter.disable(ctx, scope);
  }
  const hooksPart = partReport("hooks", hooks.state, hooks.files, mode);
  const shown =
    scope === "project" ? relative(projectOf(ctx).root, file) : file;
  const skillPart = partReport("skill", skill, [shown], mode);
  return {
    report: {
      name: SETUP_NAMES[adapter.id],
      title: adapter.title,
      parts: [hooksPart, skillPart],
    },
    write: async () => {
      if (skillPart.changes) {
        if (mode === "install") {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, text, "utf-8");
        } else {
          await rm(file, { force: true });
          // The skill's directory goes with it when nothing else is left in it.
          await removeIfEmpty(dirname(file));
        }
      }
      return hooksPart.changes ? wiring?.write() : undefined;
    },
  };
}

/** `file` as the report shows it: relative to the project's root as given, else with the home directory as `~`. */
export function displayPath(file: string, home: string): string {
  if (!file.startsWith(sep)) {
    return file;
  }
  const below = relative(home, file);
  return below === "" || below.startsWith("..") || below.startsWith(sep)
    ? file
    : `~/${below}`;
}
