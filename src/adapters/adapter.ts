/**
 * An Adapter wires one agent to mdmem in that agent's own files, in one of two
 * scopes (ADR 0003, ADR 0004): global, in its user-wide files, so it applies in
 * every project; or project, in files committed with one repository. The wiring is
 * its session-start and per-prompt hooks and its registration of the mdmem MCP
 * server, plus whatever else the agent needs (Claude Code: its auto memory off, and
 * its memories imported when a store is created). Each adapter declares its entries
 * per scope; enable adds the missing ones, disable removes exactly mdmem's, and
 * status reports each one. Adapters are the only agent-specific code; everything else is
 * agent-neutral.
 */

import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { PROMPT_PART, SESSION_START_PARTS, WIRED_NAMES } from "../core/hook.ts";
import type {
  HookAgent,
  HookPart,
  HookSite,
  HookVerdict,
} from "../core/hook.ts";
import { isObject } from "../core/object.ts";
import type { SessionHistory } from "../core/protocol.ts";
import { RefusalError } from "../core/refusal.ts";
import { realDir } from "../core/store.ts";
import type { MemoryStore } from "../core/store.ts";

/** Where an agent's wiring lives (GLOSSARY.md): its user-wide files, or one repository's. */
export const SCOPES = ["global", "project"] as const;
export type Scope = (typeof SCOPES)[number];

/** The project an adapter works in. */
export interface ProjectContext {
  /** The work tree whose project files are wired: the working directory's own checkout, else the store's project directory. */
  root: string;
  /** The project's memory store, which may not exist yet. */
  store: MemoryStore;
}

/** What an agent's user-wide files are resolved from. */
export interface UserContext {
  /** The environment agents read their own directories from (`CLAUDE_CONFIG_DIR`, …). */
  env: Record<string, string | undefined>;
  /** The home directory agents keep their user-wide files under. */
  home: string;
}

export interface AdapterContext extends UserContext {
  /** The project holding the working directory, which every directory has since ADR 0005; undefined only for a context built without a store, where only the global scope applies. */
  project?: ProjectContext;
  /** The directory mdmem runs in: an agent launched there reads only the files it finds from there. */
  cwd: string;
  /**
   * Variables the agents may read from their own environment that `env` cannot
   * show: the agent that started this process passed it only some of its own
   * (Codex starts the MCP server without `CODEX_HOME`). A state read through one
   * of them cannot be known, so the check does not report it.
   */
  unknownEnv?: readonly string[];
}

/** The project of a context that must have one: project-scope wiring is planned only in a project. */
export function projectOf(ctx: AdapterContext): ProjectContext {
  if (ctx.project === undefined) {
    throw new Error(
      `${ctx.cwd} is in no project; project-scope wiring is planned only in one`
    );
  }
  return ctx.project;
}

/** Whether the project's root is the home directory, where the global scope is the one that wires it. */
export function projectAtHome(
  ctx: Pick<AdapterContext, "home">,
  project: ProjectContext
): boolean {
  return realDir(project.root) === realDir(ctx.home);
}

/**
 * The project whose files the project scope wires: `ctx.project`, except at the
 * home directory, which only the global scope wires (there Claude Code's and
 * Codex's project files are the global scope's own under the default config
 * directories).
 */
export function wiredProject(ctx: AdapterContext): ProjectContext | undefined {
  const { project } = ctx;
  return project === undefined || projectAtHome(ctx, project)
    ? undefined
    : project;
}

/** The project's root, resolved, when the working directory is below it; undefined at the root. */
export function rootAbove(
  ctx: AdapterContext,
  project: ProjectContext
): string | undefined {
  const root = realDir(project.root);
  return realDir(ctx.cwd) === root ? undefined : root;
}

/** The directory project files resolve against: the project's work tree, else the working directory (only absolute files are read there). */
export function rootOf(ctx: AdapterContext): string {
  return ctx.project?.root ?? ctx.cwd;
}

/** What enable or disable did, as the CLI prints it. */
export interface WiringResult {
  title: string;
  /** What happened to each file, one line each; an entry's line is indented under its file's. Printed as they are. */
  actions: string[];
  /** Sentences on what the change means and what to do next, which the CLI wraps. */
  notes: string[];
  /** Printed as warnings: they do not mean the wiring failed. */
  warnings: string[];
}

/**
 * What enable or disable will do: every file read and every refusal raised, nothing
 * written yet. No two adapters write the same file, so one adapter's plan stays
 * valid while another's is written: that is what lets the CLI plan every agent
 * before writing any.
 */
export interface WiringPlan {
  /** Write the planned changes and report them. */
  write: () => Promise<WiringResult>;
}

/** What enable (`add`) or disable (`remove`) does to mdmem's entries. */
export type WiringMode = "add" | "remove";

/** One piece of an agent's wiring, in one of its files. */
export interface WiringEntry {
  label: string;
  /** The file holding it, relative to the project root, or absolute when it lives outside the project. */
  file: string;
  present: boolean;
  /** Its file exists but cannot be read, so the entry counts as missing and the check reports the file instead. */
  unreadable?: boolean;
}

/** An agent config file that exists but cannot be read as the document mdmem expects. */
export interface UnreadableFile {
  /** Relative to the project root, or absolute when it lives outside the project. */
  file: string;
  /** Why, after the file's name: "is not valid JSON (<the parser's reason>)", "does not hold a JSON object", … */
  reason: string;
}

/** The refusal of a file that cannot be read, as enable and disable raise it: fix it, then run the command again. */
export function unreadableRefusal(file: UnreadableFile): RefusalError {
  return new RefusalError(`${file.file} ${file.reason}`, {
    hint: FIX_AND_RERUN,
  });
}

/** The same, as the one-line warning status prints when the check leaves the file out. */
export function unreadableWarning({ file, reason }: UnreadableFile): string {
  return `${file} ${reason}: fix it, then run the command again`;
}

/** The hint of a refusal whose file the user must fix first. */
export const FIX_AND_RERUN = "Fix it, then run the command again.";

/** An agent's wiring in one scope. */
export interface ScopeStatus {
  scope: Scope;
  /** Every entry of the scope is present. */
  wired: boolean;
  /** The agent is wired in this scope, wholly or in part: some of mdmem's own entries of the scope are present. */
  enabled: boolean;
  entries: WiringEntry[];
}

export interface AgentStatus {
  /** The adapter's id. */
  id: HookAgent;
  title: string;
  /** Every entry of at least one scope is present. */
  wired: boolean;
  /** Some scope is enabled for the agent. */
  enabled: boolean;
  /** The global scope, then the project scope when status runs in a project. */
  scopes: ScopeStatus[];
  /**
   * What keeps the wiring from working, as far as mdmem can see: the check reports
   * each one. A project file of the agent's that cannot be read is one whether or
   * not the agent is enabled; everything else only when some scope is.
   */
  problems: string[];
  /** Status only, as warnings: a user-wide file that could not be read while the check leaves it out, or a state that depends on where status runs. */
  warnings: string[];
  /** Status only, under the agent: what the agent decides that mdmem cannot read, such as folder trust. */
  notes: string[];
}

/** The mdmem MCP server, as every agent's config registers it (Claude Code's adds its transport type). */
export const MCP_SERVER = { command: "mdmem", args: ["mcp"] };

/**
 * What makes a value at a key mdmem owns mdmem's, whatever else the user added to
 * it, and how the user makes room for mdmem's when the key holds another value.
 */
export interface KeyIdentity {
  matches: (value: unknown) => boolean;
  /** The fix a refusal of the other value names, such as "remove it or set it to false". */
  fix: string;
}

/** An MCP server entry is mdmem's when it runs MCP_SERVER's command and args; its other fields (type, env, timeouts, …) are the user's. */
export const MCP_SERVER_IDENTITY: KeyIdentity = {
  matches: (value) =>
    isObject(value) &&
    value.command === MCP_SERVER.command &&
    isDeepStrictEqual(value.args, MCP_SERVER.args),
  fix: `remove or rename it, or set its command to ${JSON.stringify(MCP_SERVER.command)} and its args to ${JSON.stringify(MCP_SERVER.args)}`,
};

/** The marker of a global hook entry, which project entries leave out: a hook run without it is the project's own and never defers (ADR 0004). */
export const GLOBAL_HOOK_FLAG = "--global";

/** The command of the agent's hook that injects `part`, under the agent's wired name; a global entry's carries GLOBAL_HOOK_FLAG. */
export function hookCommand(
  agent: HookAgent,
  part: HookPart,
  global = false
): string {
  return `mdmem hook ${WIRED_NAMES[agent]} ${part}${global ? ` ${GLOBAL_HOOK_FLAG}` : ""}`;
}

/** The commands of the agent's session-start hooks, one per part; the prompt part's entry is the agent's UserPromptSubmit group. */
export function hookCommands(agent: HookAgent, global = false): string[] {
  return SESSION_START_PARTS.map((part) => hookCommand(agent, part, global));
}

/** Why a global hook entry for `part` stays silent: `file`, the project's settings, holds the project's own entry. */
export function globalSilence(file: string, part: HookPart): string {
  return `this --global entry stays silent because ${file} holds the project's own mdmem hook for the ${part} part, which injects it instead.`;
}

/** The label of an entry holding the per-prompt hook that runs `command`. */
export function promptHookLabel(command: string): string {
  return `UserPromptSubmit hook "${command}"`;
}

/** The label of an entry holding the session-start hooks that run `commands`. */
export function hooksLabel(commands: readonly string[]): string {
  const quoted = commands.map((command) => `"${command}"`).join(", ");
  return `SessionStart ${commands.length === 1 ? "hook" : "hooks"} ${quoted}`;
}

/**
 * The action line of enable telling the user to commit the agent's project files
 * `files`, which `what` ("they wire …"), and what the agent then requires `after`.
 */
export function commitLine(
  files: readonly string[],
  what: string,
  after?: string
): string {
  const tail = after === undefined ? "" : ` ${after}`;
  return `Commit ${files.join(" and ")}: ${what} for everyone working in the repository, who then needs mdmem on PATH.${tail}`;
}

/** What an agent's status holds only when some scope is enabled for it. */
export interface EnabledStatus {
  problems: string[];
  /** User-wide files read only for an enabled agent that cannot be read: a problem each, before `problems`. */
  unreadable?: UnreadableFile[];
  /** After the warnings about the agent's files. */
  warnings?: string[];
  notes: string[];
}

/** The command that wires `agent` in `scope`. */
export function enableCommand(agent: HookAgent, scope: Scope): string {
  return `mdmem enable ${agent}${scope === "project" ? " --project" : ""}`;
}

/**
 * How a check problem that `mdmem enable <agent>` fixes in `scope` ends; while
 * files that enable refuses on cannot be read, it says to fix them first.
 */
export function enableAdvice(
  agent: HookAgent,
  scope: Scope,
  fixFirst: readonly string[] = []
): string {
  const command = `\`${enableCommand(agent, scope)}\``;
  return fixFirst.length === 0
    ? `. Run ${command}.`
    : `. Fix ${fixFirst.join(" and ")}, then run ${command}.`;
}

/** The check's problem for an agent file that cannot be read: it replaces the problems of the entries and values in it. */
function unreadableProblem(
  adapter: Pick<Adapter, "title">,
  { file, reason }: UnreadableFile
): string {
  return `${adapter.title}: ${file} ${reason}: fix it, then run the check again`;
}

/** Whether an agent is wired in both scopes, every entry of each present, which status and the check note. */
export function wiredInBothScopes({
  scopes,
}: Pick<AgentStatus, "scopes">): boolean {
  return scopes.filter(({ wired }) => wired).length === SCOPES.length;
}

/** The note of an agent wired in both scopes: not a problem, since each part is injected once. */
export function bothScopesNote(title: string): string {
  return `${title} is wired in both scopes: where its project hooks run, its global ones stay silent, so a session gets the protocol and the index once.`;
}

/**
 * An agent's status from its scopes: wired when every entry of some scope is
 * present, and with the problems, notes and further warnings of `whenEnabled`,
 * which runs only when some scope is enabled and gets those scopes. Of the
 * `unreadable` files, a project file is a problem whatever is enabled, since mdmem
 * cannot tell what it wires; a user-wide file (an absolute path) is one only for an
 * enabled agent, and a warning otherwise. While a file holding a scope's entries,
 * which enable reads and refuses on, cannot be read, each other problem ending in
 * that scope's `enableAdvice` says to fix that file first.
 */
export async function agentStatus(
  adapter: Pick<Adapter, "id" | "title">,
  {
    scopes,
    unreadable,
    warnings,
  }: {
    scopes: ScopeStatus[];
    unreadable: readonly UnreadableFile[];
    warnings: string[];
  },
  whenEnabled: (
    enabled: ReadonlySet<Scope>
  ) => EnabledStatus | Promise<EnabledStatus>
): Promise<AgentStatus> {
  const enabledScopes = new Set(
    scopes.filter(({ enabled }) => enabled).map(({ scope }) => scope)
  );
  const enabled = enabledScopes.size > 0;
  const more: EnabledStatus = enabled
    ? await whenEnabled(enabledScopes)
    : { problems: [], notes: [] };
  const reported = (file: UnreadableFile): boolean =>
    enabled || !isAbsolute(file.file);
  const unreadableProblems = [
    ...unreadable.filter(reported),
    ...(more.unreadable ?? []),
  ];
  const problems = more.problems.map((problem) => {
    for (const { scope, entries } of scopes) {
      const advice = enableAdvice(adapter.id, scope);
      if (!problem.endsWith(advice)) {
        continue;
      }
      const entryFiles = new Set(entries.map(({ file }) => file));
      const refusedByEnable = unreadableProblems
        .map(({ file }) => file)
        .filter((file) => entryFiles.has(file));
      return refusedByEnable.length === 0
        ? problem
        : `${problem.slice(0, -advice.length)}${enableAdvice(adapter.id, scope, refusedByEnable)}`;
    }
    return problem;
  });
  return {
    id: adapter.id,
    title: adapter.title,
    wired: scopes.some((scope) => scope.wired),
    enabled,
    scopes,
    problems: [
      ...unreadableProblems.map((file) => unreadableProblem(adapter, file)),
      ...problems,
    ],
    warnings: [
      ...unreadable.filter((file) => !reported(file)).map(unreadableWarning),
      ...warnings,
      ...(more.warnings ?? []),
    ],
    notes: [
      ...(wiredInBothScopes({ scopes }) ? [bothScopesNote(adapter.title)] : []),
      ...more.notes,
    ],
  };
}

/** A scope's status from its entries: wired when every one is present, enabled as the adapter decides. */
export function scopeStatus(
  scope: Scope,
  entries: WiringEntry[],
  enabled: boolean
): ScopeStatus {
  return {
    scope,
    wired: entries.every(({ present }) => present),
    enabled,
    entries,
  };
}

/**
 * What an agent's sessions miss while the hooks injecting `parts` do not run:
 * they start without what those hooks inject or, when only the prompt part is
 * among them, are not told at each prompt which memories changed or bear on it.
 */
export function missedParts(parts: readonly HookPart[]): string {
  if (parts.every((part) => part === PROMPT_PART)) {
    return "its sessions are not told at each prompt which memories changed or bear on the prompt";
  }
  const injected = [
    ...(parts.includes("protocol") ? ["the memory protocol"] : []),
    ...(parts.includes("index") ? ["the index"] : []),
  ];
  return `its sessions start without ${injected.join(" and ")}`;
}

/**
 * The problem of an enabled agent whose hooks are missing: its sessions start
 * without the protocol, the index or both, or, when only the prompt part's entry is
 * missing, are not told at each prompt which memories changed or bear on it.
 * `partsIn` says which parts an entry's hooks inject, none for an entry that is
 * not a hook.
 */
export function missingHooksProblem(
  adapter: Pick<Adapter, "id" | "title">,
  scope: Scope,
  entries: readonly WiringEntry[],
  partsIn: (entry: WiringEntry) => readonly HookPart[]
): string[] {
  // An entry in a file that cannot be read is reported as that file instead.
  const missing = entries.filter(
    (entry) => partsIn(entry).length > 0 && !entry.present && !entry.unreadable
  );
  if (missing.length === 0) {
    return [];
  }
  const where = missing.map(({ label, file }) => `${label} (${file})`);
  return [
    `${adapter.title}: missing ${where.join(", ")}, so ${missedParts(missing.flatMap(partsIn))}${enableAdvice(adapter.id, scope)}`,
  ];
}

/** What `disable --project` says of an agent's project files when no project holds the working directory, so it leaves them alone. */
export const OUTSIDE_PROJECT_LINE =
  "not in a project (no repository, no store here), so no project files were changed: run the command in the project's checkout";

/** The plan of `disable --project` outside a project: it changes nothing. */
export function outsideProjectPlan(title: string): WiringPlan {
  const result: WiringResult = {
    title,
    actions: [],
    notes: [OUTSIDE_PROJECT_LINE],
    warnings: [],
  };
  return { write: () => Promise.resolve(result) };
}

/** What an agent's own memories are imported for: a store being created, and where the agent keeps its directories. */
export interface ImportContext extends UserContext {
  store: MemoryStore;
}

/** An import planned, nothing written yet: writing it returns the lines to report (none when nothing was imported) and the warnings. */
export type PlannedMemoryImport = () => Promise<{
  lines: string[];
  warnings: string[];
}>;

export interface Adapter {
  readonly id: HookAgent;
  readonly title: string;
  /** The agent's command: on PATH, it counts the agent as found on this machine for `--all`. */
  readonly command: string;
  /** The agent's config directory, as the agent resolves it from the environment (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`): when it exists, the agent counts as found too. */
  readonly configDir: (ctx: UserContext) => string;
  /**
   * Plan adding the scope's entries that are missing, merging into the agent's
   * files and leaving their other content as it was; running it again changes
   * nothing. The project scope needs `ctx.project`. A refusal (an unparseable
   * file, a key holding another value) throws a RefusalError while planning,
   * before any file is written.
   */
  enable: (ctx: AdapterContext, scope: Scope) => Promise<WiringPlan>;
  /**
   * Plan removing exactly mdmem's entries of the scope; a file left holding nothing
   * else is deleted. The store is untouched. The project scope outside a project
   * changes nothing.
   */
  disable: (ctx: AdapterContext, scope: Scope) => Promise<WiringPlan>;
  /** Both scopes' entries, the project's only in a project. */
  status: (ctx: AdapterContext) => Promise<AgentStatus>;
  /**
   * What an agent started in a submodule of a project wired for it misses beyond
   * the protocol, the index and the tools: a clause of status's submodule warning.
   */
  readonly submoduleClause?: string;
  /**
   * Whether the agent's hook (any part) speaks at `site`: a global entry stays
   * silent where the project's own entries run, saying why in one line naming the
   * file that decides it, and may speak with a note where they are present but do
   * not run. Absent for an agent whose hook always speaks.
   */
  hookVerdict?: (ctx: UserContext, site: HookSite) => Promise<HookVerdict>;
  /**
   * Plan importing the memories the agent kept in its own directories into a store
   * being created, for an agent wired in either scope with its own memory off.
   * Absent for an agent with nothing to import.
   */
  importMemories?: (ctx: ImportContext) => Promise<PlannedMemoryImport>;
  /**
   * Where the agent keeps its past sessions of the project at `projectRoot`, and how
   * to search them, as the consolidation prompt names them: its directories resolved
   * from the environment, as `configDir` resolves them. Absent for an agent whose
   * history is not files to grep (Bob's database), which keeps the prompt's generic line.
   */
  readonly sessionHistory?: (
    ctx: UserContext & { projectRoot: string }
  ) => SessionHistory;
}

/** The adapter of agent `K`: its id is `K` itself, so a registry keyed by agent can check each key against its adapter. */
export type AdapterFor<K extends HookAgent> = Adapter & { readonly id: K };
