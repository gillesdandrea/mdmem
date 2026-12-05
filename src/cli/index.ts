import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { text } from "node:stream/consumers";

import { GLOBAL_HOOK_FLAG } from "../adapters/adapter.ts";
import type {
  Adapter,
  AgentStatus,
  Scope,
  WiringPlan,
} from "../adapters/adapter.ts";
import {
  adapterIds,
  adapterNamed,
  findAdapters,
  getAdapter,
  unknownAgent,
} from "../adapters/index.ts";
import {
  adapterContext,
  checkNext,
  checkProject,
  createProjectStore,
  creationLines,
  disableContext,
  enableContext,
  ensureStore,
  formatProjectCheck,
  IGNORE_NOTE,
  locateContext,
  projectStatus,
} from "../adapters/report.ts";
import type { StoreCreation } from "../adapters/report.ts";
import {
  displayPath,
  planAgentSetup,
  SETUP_NAMES,
  SNIPPET,
} from "../adapters/setup.ts";
import type { AgentReport, AgentSetup, SetupMode } from "../adapters/setup.ts";
import {
  checkSummary,
  INDEX_FILE,
  indexPointers,
  reindex,
} from "../core/check.ts";
import { exitCode } from "../core/exit-codes.ts";
import type { ExitSlug } from "../core/exit-codes.ts";
import { rootIsGitDir } from "../core/git.ts";
import { runHook, stdinPayload } from "../core/hook.ts";
import {
  formatImport,
  importMarker,
  planClaudeImport,
  writeImportMarker,
} from "../core/import.ts";
import { memoryFileFor, MEMORY_TYPES } from "../core/memory.ts";
import type { MemoryType } from "../core/memory.ts";
import {
  assertMemoryPath,
  checkMemoryWrite,
  listHomeStores,
  localStoreIgnored,
  memoryCountAt,
  memoryDocument,
  moveStoreDir,
  openStore,
  readDocument,
  removeMemory,
  saveMemory,
  searchMemories,
  secondStoreDir,
  writeDocument,
  writeProjectFile,
} from "../core/operations.ts";
import type { WriteResult } from "../core/operations.ts";
import { getConsolidatePrompt } from "../core/protocol.ts";
import { RefusalError } from "../core/refusal.ts";
import { sessionsDir } from "../core/session.ts";
import type { Placement, StoreLocation } from "../core/store.ts";
import {
  homeStoresDir,
  locateStore,
  locationLine,
  MemoryStore,
  noStoreLine,
  realDir,
  storeAt,
  VersionConflictError,
} from "../core/store.ts";
import { messageOf } from "../core/text.ts";
import { commandHelp, commandNames, topLevelHelp } from "./help.ts";
import {
  ADD_OPTIONS,
  asksForHelp,
  CONSOLIDATE_OPTIONS,
  didYouMean,
  DIR_FLAG,
  HELP_FLAGS,
  JSON_OPTION,
  parseCommand,
  SETUP_OPTIONS,
  splitGlobalOptions,
  usage,
  WIRING_OPTIONS,
} from "./parse.ts";
import type { CommandName } from "./parse.ts";
import SKILL from "./SKILL.md" with { type: "text" };
import { versionLine } from "./version.ts";

/** Everything on stdin, once it closes: a memory's body or a hook's payload piped in. */
const readStdin = (): Promise<string> => text(process.stdin);

function print(msg = ""): void {
  process.stdout.write(`${msg}\n`);
}

/**
 * A result under --json: one object on one line on stdout (rule C3), its schema id
 * first (C4). Each schema id has its shape file in docs/schemas/, which a test
 * compares with real output (C7).
 */
function printJson(schema: string, result: Record<string, unknown>): void {
  print(JSON.stringify({ schema, ...result }));
}

/** The width sentences are wrapped to, whatever the terminal's. */
const WRAP_WIDTH = 80;
/** A word of a sentence: text without spaces, a `code span` kept whole with what touches it. */
const WORD = /(?:`[^`]*`|[^\s`])+/gu;

/** `sentence` in lines of at most WRAP_WIDTH columns, each after `indent`, broken at spaces only: a longer word stays whole. */
function wrap(sentence: string, indent = ""): string[] {
  const lines: string[] = [];
  let line = "";
  for (const [word] of sentence.matchAll(WORD)) {
    if (line === "") {
      line = word;
    } else if (indent.length + line.length + 1 + word.length <= WRAP_WIDTH) {
      line += ` ${word}`;
    } else {
      lines.push(indent + line);
      line = word;
    }
  }
  return line === "" ? lines : [...lines, indent + line];
}

/** A warning on stderr, then its fix on a `hint:` line when it has one. */
function warn(msg: string, hint?: string): void {
  process.stderr.write(`mdmem: warning: ${msg}\n`);
  if (hint !== undefined) {
    process.stderr.write(`hint: ${hint}\n`);
  }
}

/** The write landed, so say so; its warnings (a broken memory, a stale or full index) are not failures. */
function reportWrite(verb: string, { file, warnings }: WriteResult): void {
  print(`${verb} ${file}`);
  for (const warning of warnings) {
    warn(warning);
  }
}

/** End the command on a refusal, which `main` prints with its hint and turns into the exit status of `code`. */
function die(
  message: string,
  { code = "refused", hint }: { code?: ExitSlug; hint?: string } = {}
): never {
  throw new RefusalError(message, { code, hint });
}

/** The project's store; without one, the refusal reaches `main`, which prints it. */
function resolveStore(): MemoryStore {
  return openStore(process.cwd());
}

/** Print what creating the store did, its lines then its warnings; nothing when it existed. */
function reportCreation(creation: StoreCreation): void {
  for (const line of creationLines(creation)) {
    print(line);
  }
  for (const warning of creation.warnings) {
    warn(warning);
  }
}

function isMemoryType(value: string | undefined): value is MemoryType {
  return (
    value !== undefined && (MEMORY_TYPES as readonly string[]).includes(value)
  );
}

async function cmdAdd(args: string[]): Promise<void> {
  const { values } = parseCommand("add", args, ADD_OPTIONS);
  if (!isMemoryType(values.type)) {
    throw usage(
      values.type === undefined
        ? "--type is missing"
        : `--type ${values.type} is not a memory type`,
      `Pass --type with one of: ${MEMORY_TYPES.join(", ")}.`
    );
  }
  const name =
    values.name ??
    die("--name is missing", {
      code: "usage",
      hint: "Pass --name with a name in kebab-case or snake_case.",
    });
  const description =
    values.description ??
    die("--description is missing", {
      code: "usage",
      hint: "Pass --description with the line an agent reads to decide what to recall.",
    });
  let { body } = values;
  if (body === undefined) {
    body = process.stdin.isTTY ? "" : await readStdin();
  }

  const input = { name, description, type: values.type, body: body.trim() };
  // A refused memory creates no store.
  const { file, content } = memoryDocument(input);
  checkMemoryWrite(file, content);
  const creation = await ensureStore(process.cwd());
  reportCreation(creation);
  const force = values.force ?? false;
  let result: WriteResult;
  try {
    result = await saveMemory(creation.store, input, { force });
  } catch (error) {
    // Without --force the write insists on a new file; with it, a conflict means the memory changed mid-write.
    if (error instanceof VersionConflictError) {
      if (force) {
        die(
          `the memory "${name}" changed while it was saved, so it was not overwritten`,
          {
            code: "conflict",
            hint: "Run the command again to overwrite the new version.",
          }
        );
      }
      die(`a memory named "${name}" already exists`, {
        hint: `Pass --force to overwrite it, or run \`mdmem delete ${name}\`.`,
      });
    }
    throw error;
  }
  reportWrite("Saved", result);
}

/** The one positional of `read`, `edit` and `delete`: a memory's name. */
function memoryName(command: string, args: string[]): string {
  const { positionals } = parseCommand(
    command,
    args,
    {},
    {
      min: 1,
      max: 1,
      needs: "a memory's name",
      form: `mdmem ${command} <name>`,
    }
  );
  return positionals[0] ?? "";
}

/** Parse the arguments of a command that takes no option and no argument. */
function noArguments(command: string, args: string[]): void {
  parseCommand(command, args, {});
}

async function cmdReindex(args: string[]): Promise<void> {
  noArguments("reindex", args);
  const store = resolveStore();
  const warnings = await reindex(store);
  print("Updated MEMORY.md");
  for (const warning of warnings) {
    warn(warning);
  }
}

/** The result's last text lines: one `→ <command>` per command left to run (rule C6). */
function printNext(next: readonly string[]): void {
  for (const command of next) {
    print(`→ ${command}`);
  }
}

/**
 * Print the index. It writes nothing (rule F1): a project with no store yet has no
 * memories, and a store with no index says so and names the command that builds it.
 */
async function cmdList(args: string[]): Promise<void> {
  const { values } = parseCommand("list", args, JSON_OPTION);
  const location = locateStore(process.cwd());
  const store = location.exists ? storeAt(location) : undefined;
  const index =
    store?.exists(INDEX_FILE) === true
      ? await store.view(INDEX_FILE)
      : undefined;
  const missing =
    store !== undefined && index === undefined
      ? `the store ${store.root} has no index, ${INDEX_FILE}`
      : null;
  const next = missing === null ? [] : ["mdmem reindex"];
  if (values.json === true) {
    printJson("mdmem.list/1", {
      store: store?.root ?? null,
      items: index === undefined ? [] : indexPointers(index),
      incomplete: missing !== null,
      reason: missing,
      next,
    });
    return;
  }
  if (store === undefined) {
    print(
      `No memories yet: the first save creates the home store ${location.home}`
    );
  } else if (index === undefined) {
    print(`The store ${store.root} has no index, ${INDEX_FILE}.`);
  } else {
    print(index);
  }
  printNext(next);
}

async function cmdRead(args: string[]): Promise<void> {
  const name = memoryName("read", args);
  const store = resolveStore();
  const { content } = await readDocument(store, memoryFileFor(name));
  print(content);
}

/** Open `path` in `editor` (a command, possibly with arguments) and wait for it to exit: its exit code, or why it could not run. */
function runEditor(
  editor: string,
  path: string
): { exitCode: number | null; failure?: string } {
  const [cmd = editor, ...editorArgs] = editor.split(" ");
  const proc = spawnSync(cmd, [...editorArgs, path], { stdio: "inherit" });
  if (proc.error !== undefined) {
    return {
      exitCode: null,
      failure: `could not run the editor ${JSON.stringify(cmd)}: ${messageOf(proc.error)}`,
    };
  }
  if (proc.signal !== null) {
    return {
      exitCode: null,
      failure: `the editor was killed by ${proc.signal}`,
    };
  }
  return { exitCode: proc.status };
}

/** End `mdmem edit` on `error`, its hint naming where the edited copy is kept so the edit is not lost. */
function dieKeepingCopy(error: unknown, copy: string): never {
  const kept = `Your edit is kept at ${copy}`;
  if (error instanceof RefusalError) {
    throw new RefusalError(error.message, {
      code: error.code,
      hint: error.hint === undefined ? kept : `${error.hint} ${kept}`,
    });
  }
  die(messageOf(error), { code: "failed", hint: kept });
}

async function cmdEdit(args: string[]): Promise<void> {
  const name = memoryName("edit", args);
  const store = resolveStore();
  const file = memoryFileFor(name);
  // Refuse a path no edit could be saved to (such as the index) before opening an editor on it.
  assertMemoryPath(file);
  const { content, version } = await readDocument(store, file);
  const editor = process.env.VISUAL ?? process.env.EDITOR;
  if (!editor) {
    // No editor to open: the path on stdout, for a script or a person to open it by hand.
    print(join(store.root, file));
    warn(
      "no $VISUAL or $EDITOR is set, so mdmem printed the memory's path",
      "Edit the file by hand, then run `mdmem reindex`."
    );
    return;
  }
  // An editor needs a terminal to read keys from; without one it would hang or fail (rule A4).
  if (process.stdin.isTTY !== true) {
    throw usage(
      "mdmem edit opens an editor, which needs a terminal, and stdin is not one",
      "Run `mdmem add --force` with the memory's fields to overwrite it without an editor."
    );
  }
  // Edit a copy, named <file> so the editor stays in Markdown mode, then write it back under the version read.
  const copyDir = await mkdtemp(join(tmpdir(), "mdmem-"));
  const copy = join(copyDir, basename(file));
  await writeFile(copy, content, "utf-8");
  const { exitCode: editorStatus, failure } = runEditor(editor, copy);
  if (failure !== undefined) {
    dieKeepingCopy(new Error(failure), copy);
  }
  if (editorStatus !== 0) {
    dieKeepingCopy(new Error(`editor exited with code ${editorStatus}`), copy);
  }
  let edited: string;
  try {
    edited = await readFile(copy, "utf-8");
  } catch (error) {
    // The editor removed the copy: there is no edit left to keep.
    await rm(copyDir, { recursive: true, force: true });
    die(`could not read the edited copy: ${messageOf(error)}`, {
      code: "failed",
    });
  }
  if (edited === content) {
    await rm(copyDir, { recursive: true, force: true });
    print(`Unchanged ${file}`);
    return;
  }
  let result: WriteResult;
  try {
    result = await writeDocument(store, file, edited, version);
  } catch (error) {
    // The store is untouched; keep the copy so the edit is not lost.
    dieKeepingCopy(error, copy);
  }
  await rm(copyDir, { recursive: true, force: true });
  reportWrite("Saved", result);
}

async function cmdDelete(args: string[]): Promise<void> {
  const name = memoryName("delete", args);
  const store = resolveStore();
  let result: WriteResult | null;
  try {
    result = await removeMemory(store, name);
  } catch (error) {
    if (error instanceof VersionConflictError) {
      if (error.current === undefined) {
        die(
          `no memory "${name}" (looked for ${memoryFileFor(name)}): it was deleted while this command ran`,
          { code: "not-found" }
        );
      }
      die(`the memory "${name}" changed while it was deleted, so it was kept`, {
        code: "conflict",
        hint: "Run the command again to delete the new version.",
      });
    }
    throw error;
  }
  if (!result) {
    die(`no memory "${name}" (looked for ${memoryFileFor(name)})`, {
      code: "not-found",
      hint: "Run `mdmem list` for the memories' names.",
    });
  }
  reportWrite("Deleted", result);
}

async function cmdSearch(args: string[]): Promise<void> {
  // `--` lets the query be -h or --help, which main otherwise takes as asking for help.
  // Every argument is a word of the query, so an unquoted query of several words searches them all.
  const needs = {
    min: 1,
    max: Number.POSITIVE_INFINITY,
    needs: "some words to search for",
    form: "mdmem search <word>...",
  };
  const { values, positionals } = parseCommand(
    "search",
    args,
    JSON_OPTION,
    needs
  );
  const query = positionals.join(" ").trim();
  if (!query) {
    throw usage(`mdmem search needs ${needs.needs}`, `Run \`${needs.form}\`.`);
  }
  // With no store yet, the store the first save creates holds nothing to find.
  const store = storeAt(locateStore(process.cwd()));
  const { hits, warnings } = await searchMemories(store, query);
  if (values.json === true) {
    // A memory left out makes the listing incomplete; its warning is the reason, so stderr stays empty.
    printJson("mdmem.search/1", {
      query,
      items: hits.map(({ file, description }) => ({ file, description })),
      incomplete: warnings.length > 0,
      reason: warnings.length > 0 ? warnings.join(" ") : null,
      next: [],
    });
    return;
  }
  if (hits.length === 0) {
    print(`No memories matching "${query}".`);
  }
  for (const hit of hits) {
    print(`${hit.file} — ${hit.description}`);
  }
  for (const warning of warnings) {
    warn(warning);
  }
}

/**
 * The agents `names` name, by id or alias, every name checked before any agent is
 * planned. An agent named twice is wired once: every plan reads the files as they
 * are now.
 */
function namedAdapters(
  names: readonly string[],
  known: readonly string[] = adapterIds()
): Adapter[] {
  const adapters = names.map((name) => {
    const adapter = adapterNamed(name);
    if (adapter === undefined) {
      throw unknownAgent(name, known);
    }
    return adapter;
  });
  return [...new Set(adapters)];
}

/** The agents to wire, and a line to print about the ones `--all` skipped. */
interface Targets {
  adapters: Adapter[];
  /** What `--all` left out, printed after the agents: a heading, then sentences under it. */
  notice?: { heading: string; notes: string[] };
}

/**
 * The agents to wire: those named, every name checked before any agent is planned,
 * or with `--all` the supported agents found on this machine.
 */
function resolveTargets(
  values: { all?: boolean },
  positionals: string[],
  mode: "enable" | "disable"
): Targets {
  if (!values.all) {
    if (positionals.length === 0) {
      throw usage(
        "no agent is named and --all is not given",
        `Name agents (${adapterIds().join(", ")}), or pass --all.`
      );
    }
    return { adapters: namedAdapters(positionals) };
  }
  if (positionals.length > 0) {
    throw usage(
      "both agent names and --all are given",
      "Pass agent names or --all, not both."
    );
  }
  const { found, notFound } = findAdapters({
    env: process.env,
    home: homedir(),
  });
  const ids = notFound.map(({ id }) => id);
  const notes = [
    "mdmem looks for each agent's command on PATH and for its config directory.",
    `To ${mode} one anyway: mdmem ${mode} ${ids[0]}`,
  ];
  if (found.length === 0) {
    return {
      adapters: [],
      notice: { heading: "No supported agent found on this machine.", notes },
    };
  }
  return {
    adapters: found,
    notice:
      notFound.length > 0
        ? { heading: `Not found, skipped: ${ids.join(", ")}`, notes }
        : undefined,
  };
}

/** Plan every agent's enable or disable; the first refusal, in the agents' order, stops the run. */
async function planWiring(
  adapters: readonly Adapter[],
  plan: (adapter: Adapter) => Promise<WiringPlan>
): Promise<WiringPlan[]> {
  const settled = await Promise.allSettled(adapters.map(plan));
  return settled.map((outcome) => {
    if (outcome.status === "rejected") {
      throw outcome.reason;
    }
    return outcome.value;
  });
}

async function cmdWiring(
  args: string[],
  mode: "enable" | "disable"
): Promise<void> {
  const { values, positionals } = parseCommand(mode, args, WIRING_OPTIONS, {
    min: 0,
    max: Number.POSITIVE_INFINITY,
  });
  const scope: Scope = values.project ? "project" : "global";
  const { adapters, notice } = resolveTargets(values, positionals, mode);
  const cwd = process.cwd();
  // The project scope of enable needs a work tree; neither command needs a store, nor creates one.
  const ctx =
    mode === "enable" ? enableContext(cwd, scope) : disableContext(cwd, scope);
  // Plan every agent before writing any, so a refusal leaves every file as it was.
  const plans = await planWiring(adapters, (adapter) =>
    mode === "enable" ? adapter.enable(ctx, scope) : adapter.disable(ctx, scope)
  );
  // One block per agent, then the agents left out and what to do next, a blank line between blocks.
  const blocks: string[][] = [];
  const printBlock = (lines: string[]): void => {
    if (blocks.length > 0) {
      print();
    }
    blocks.push(lines);
    print(lines.join("\n"));
  };
  for (const plan of plans) {
    // oxlint-disable-next-line no-await-in-loop -- writes stay in argument order
    const result = await plan.write();
    printBlock([
      `${result.title} (${scope})`,
      ...result.actions.map((action) => `  ${action}`),
      ...result.notes.flatMap((note) => wrap(note, "  ")),
    ]);
    for (const warning of result.warnings) {
      warn(warning);
    }
  }
  if (notice !== undefined) {
    printBlock([
      notice.heading,
      ...notice.notes.flatMap((note) => wrap(note, "  ")),
    ]);
  }
  if (mode === "enable" && adapters.length > 0) {
    const where =
      adapters.length === 1
        ? `a new ${adapters[0]?.title} session`
        : "a new session in each agent";
    printBlock(
      wrap(`Next: start ${where}. \`mdmem status\` shows the wiring.`)
    );
  }
}

/** The skill's description, from its frontmatter: the stub carries the same one. */
function skillDescription(): string {
  const match = /^description: (?<text>.+)$/mu.exec(SKILL);
  return match?.groups?.text ?? "";
}

/** Refuse a setup command line whose flags ask for two things at once. */
function refuseSetupCombination(
  values: Partial<Record<keyof typeof SETUP_OPTIONS, boolean>>,
  positionals: readonly string[]
): void {
  const modes = (["check", "remove", "snippet"] as const).filter(
    (flag) => values[flag]
  );
  if (modes.length > 1) {
    throw usage(
      `--${modes[0]} and --${modes[1]} cannot be given together`,
      "Pass one of --check, --remove and --snippet."
    );
  }
  if (values["dry-run"] && (values.check || values.snippet)) {
    throw usage(
      `--dry-run with --${values.check ? "check" : "snippet"}: that flag changes nothing already`,
      "Leave out --dry-run."
    );
  }
  if (values.snippet && (positionals.length > 0 || values.project)) {
    throw usage(
      "--snippet takes no agent and no --project: the line is the same for every agent",
      "Run `mdmem setup --snippet`."
    );
  }
}

/** One agent's lines in setup's report: its name, then each part's word and files. */
function setupLines(report: AgentReport): string[] {
  const home = homedir();
  return report.parts.map(({ part, word, files }, i) => {
    const name = i === 0 ? report.name : "";
    const shown = files.map((file) => displayPath(file, home)).join(", ");
    return `${name.padEnd(6)}  ${part} ${word.padEnd(9)}  ${shown}`;
  });
}

/** What setup's flags ask for: a report only, a removal, or else an install. */
function setupMode(values: { check?: boolean; remove?: boolean }): SetupMode {
  if (values.check) {
    return "check";
  }
  return values.remove ? "remove" : "install";
}

/** The agents named, or with none named, those found on this machine. */
function setupAdapters(positionals: readonly string[]): Adapter[] {
  return positionals.length > 0
    ? namedAdapters(positionals, Object.values(SETUP_NAMES))
    : findAdapters({ env: process.env, home: homedir() }).found;
}

/** Print each agent's report and, unless only reporting, write it; returns whether anything was written. */
async function writeSetup(
  plans: readonly AgentSetup[],
  mode: SetupMode,
  dryRun: boolean
): Promise<boolean> {
  let changed = false;
  for (const { report, write } of plans) {
    print(setupLines(report).join("\n"));
    const foreign = report.parts.find(({ word }) => word === "foreign");
    if (foreign !== undefined && mode !== "check") {
      warn(
        `${displayPath(foreign.files[0] ?? "", homedir())} is a skill mdmem setup did not install, so it was left as it is`,
        "Remove or rename its directory, then run the command again."
      );
    }
    if (dryRun || mode === "check") {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- writes stay in argument order
    const result = await write();
    changed ||= report.parts.some(({ changes }) => changes);
    // What enable notes on the wiring it adds (Codex's review of its hooks, …), under the agent.
    const notes = mode === "install" ? (result?.notes ?? []) : [];
    for (const note of notes) {
      print(wrap(note, "        ").join("\n"));
    }
    for (const warning of result?.warnings ?? []) {
      warn(warning);
    }
  }
  return changed;
}

async function cmdSetup(args: string[]): Promise<void> {
  const { values, positionals } = parseCommand("setup", args, SETUP_OPTIONS, {
    min: 0,
    max: Number.POSITIVE_INFINITY,
  });
  refuseSetupCombination(values, positionals);
  if (values.snippet) {
    print(SNIPPET);
    return;
  }
  // --mcp is accepted as in other bricks and changes nothing: mdmem's agents save through its MCP server (ADR 0003), so setup always installs it.
  const mode = setupMode(values);
  const scope: Scope = values.project ? "project" : "global";
  const adapters = setupAdapters(positionals);
  if (adapters.length === 0) {
    print("No supported agent found on this machine.");
    print(
      wrap(
        "mdmem looks for each agent's command on PATH and for its config directory. To set one up anyway, name it: mdmem setup claude",
        "  "
      ).join("\n")
    );
    if (mode === "check") {
      process.exitCode = exitCode("outdated");
    }
    return;
  }
  const cwd = process.cwd();
  const ctx =
    mode === "remove" ? disableContext(cwd, scope) : enableContext(cwd, scope);
  const description = skillDescription();
  // Plan every agent before writing any, so a refusal leaves every file as it was.
  const plans = await Promise.all(
    adapters.map((adapter) =>
      planAgentSetup(adapter, ctx, scope, mode, description)
    )
  );
  const dryRun = values["dry-run"] === true;
  if (dryRun) {
    print("Dry run: what setup would do. Nothing is written.");
  }
  const changed = await writeSetup(plans, mode, dryRun);
  const current = plans.every(({ report }) =>
    report.parts.every(({ done }) => done)
  );
  if (mode === "check" && !current) {
    process.exitCode = exitCode("outdated");
  }
  if (changed && mode === "install") {
    print();
    print(
      wrap(
        "Next: start a new session in each agent. `mdmem setup --check` reports what is installed."
      ).join("\n")
    );
  }
}

/** An agent's wiring, one line per scope with its entries under it, then the agent's notes. */
function printAgent(status: AgentStatus): void {
  for (const { scope, wired, entries } of status.scopes) {
    // A scope nobody wired is one line: its entries are not missing, they were never asked for.
    if (entries.every(({ present }) => !present)) {
      print(`  · ${status.title} (${scope}): not wired`);
      continue;
    }
    print(`  ${wired ? "✓" : "·"} ${status.title} (${scope})`);
    for (const { label, file, present } of entries) {
      print(`      ${present ? "✓" : "· missing:"} ${label} (${file})`);
    }
  }
  for (const note of status.notes) {
    print(`      ${note}`);
  }
}

/** An agent's status as `status --json` gives it. */
function agentJson(status: AgentStatus): Record<string, unknown> {
  return {
    id: status.id,
    title: status.title,
    enabled: status.enabled,
    wired: status.wired,
    scopes: status.scopes.map(({ scope, enabled, wired, entries }) => ({
      scope,
      enabled,
      wired,
      entries: entries.map(({ label, file, present, unreadable }) => ({
        label,
        file,
        present,
        unreadable: unreadable ?? false,
      })),
    })),
    problems: status.problems,
    warnings: status.warnings,
    notes: status.notes,
  };
}

async function cmdStatus(args: string[]): Promise<void> {
  const { values } = parseCommand("status", args, JSON_OPTION);
  const status = await projectStatus(locateContext(process.cwd()));
  const { store } = status;
  // Set up here means some agent is wired, in either scope (rule F5): a store alone is read by no agent.
  const setUp = status.agents.some(({ enabled }) => enabled);
  if (!setUp) {
    process.exitCode = exitCode("not-set-up");
  }
  if (values.json === true) {
    // Not set up is a result, not an error (rule D5): its outcome is the exit status's slug.
    printJson("mdmem.status/1", {
      outcome: setUp ? "ok" : "not-set-up",
      store: store ?? null,
      memories: status.memoryCount,
      check: { problems: status.check.problems, notes: status.check.notes },
      ignored: status.ignored ?? null,
      agents: status.agents.map(agentJson),
      warnings: status.warnings,
      next: status.next,
    });
    return;
  }
  if (store?.exists === true) {
    print(`Store: ${store.placement}, ${store.dir}`);
    // Counts the memories that parse; the check's line counts the broken ones.
    print(`Memories: ${status.memoryCount}`);
  } else if (store !== undefined) {
    print(noStoreLine(store.dir));
  }
  print(`Check: ${checkSummary(status.check)}`);
  if (status.ignored === false) {
    print(IGNORE_NOTE);
  }
  print("Agents:");
  for (const agent of status.agents) {
    printAgent(agent);
  }
  for (const warning of [
    ...status.agents.flatMap(({ warnings }) => warnings),
    ...status.warnings,
  ]) {
    warn(warning);
  }
  for (const problem of status.wiringProblems) {
    warn(problem);
  }
  printNext(status.next);
}

/** The check's verdict, a result even when negative (rules D5, D7): exit 1 only for problems found. */
async function cmdDoctor(args: string[]): Promise<void> {
  const { values } = parseCommand("doctor", args, JSON_OPTION);
  const cwd = process.cwd();
  const check = await checkProject(locateContext(cwd));
  const next = checkNext(check);
  const problems = check.problems.length > 0;
  if (problems) {
    process.exitCode = exitCode("problems");
  }
  if (values.json === true) {
    const { placement, dir, exists } = locateStore(cwd);
    printJson("mdmem.doctor/1", {
      outcome: problems ? "problems" : "ok",
      store: { placement, dir, exists },
      memories: check.memoryCount,
      problems: check.problems,
      notes: check.notes,
      next,
    });
    return;
  }
  print(formatProjectCheck(check));
  printNext(next);
}

function cmdConsolidate(args: string[]): void {
  const { values } = parseCommand("consolidate", args, CONSOLIDATE_OPTIONS);
  const adapter =
    values.agent === undefined ? undefined : getAdapter(values.agent);
  if (values.agent !== undefined && adapter === undefined) {
    throw unknownAgent(values.agent);
  }
  const store = resolveStore();
  const from =
    values.from === undefined
      ? undefined
      : secondStoreDir(process.cwd(), values.from, store);
  const { project, env, home } = adapterContext(process.cwd(), store);
  const history =
    project === undefined
      ? undefined
      : adapter?.sessionHistory?.({ projectRoot: project.root, env, home });
  process.stdout.write(getConsolidatePrompt(store.root, history, from));
}

const STORE_ACTIONS = ["local", "home", "list"];

function otherPlacement(placement: Placement): Placement {
  return placement === "local" ? "home" : "local";
}

/** The line after a store's placement changed or was confirmed: the command that moves it to the other placement. */
function reverseLine(placement: Placement): string {
  const other = otherPlacement(placement);
  return `To move it to the ${other} store: mdmem store ${other}`;
}

/** Print the local store's ignore note when git does not ignore it. */
function printIgnoreNote(root: string): void {
  if (localStoreIgnored(root) === false) {
    print(IGNORE_NOTE);
  }
}

/** After the store is moved to `to` or created there: committing it, when it is local and git does not ignore it (rule C6). */
function commitNext(location: StoreLocation, to: Placement): string[] {
  if (to !== "local" || localStoreIgnored(location.root) !== false) {
    return [];
  }
  return [`git add ${relative(process.cwd(), location.local) || "."}`];
}

/**
 * Move the project's store to the placement `to` (ADR 0005): a directory move,
 * refused when the destination already holds memories. With no store at all,
 * \`store local\` creates an empty local one.
 */
async function moveStore(to: Placement): Promise<void> {
  const cwd = process.cwd();
  const location = locateStore(cwd);
  const [from, dest] =
    to === "local"
      ? [location.home, location.local]
      : [location.local, location.home];
  if (to === "local" && realDir(location.local) === realDir(homeStoresDir())) {
    die(
      `${location.local} holds the home stores, so the home directory's project keeps its home store ${location.home}`,
      { hint: "Run `mdmem store local` in a project." }
    );
  }
  if (to === "local" && rootIsGitDir(cwd)) {
    const localExists = location.exists && location.placement === "local";
    if (localExists) {
      die(
        `the local store ${location.local} sits inside the repository's git directory ${location.root}, which no work tree holds, so it can never be committed`,
        { hint: "Move it with `mdmem store home`." }
      );
    }
    die(
      `${location.local} would sit inside the repository's git directory ${location.root}, which no work tree holds, so it could never be committed`,
      {
        hint: `Keep the home store ${location.home}, or run \`mdmem store local\` in a work tree.`,
      }
    );
  }
  const fromExists = location.exists && location.placement !== to;
  const sourceExists = to === "local" ? existsSync(from) : fromExists;
  if (!sourceExists) {
    if (to === "local" && !location.exists) {
      reportCreation(
        await createProjectStore(cwd, new MemoryStore(dest, location.root))
      );
      print(reverseLine(to));
      printNext(commitNext(location, to));
      return;
    }
    print(locationLine(location));
    print(
      `Already ${location.exists ? location.placement : "home"}. ${reverseLine(to)}`
    );
    return;
  }
  const [fromCount, destCount] = await Promise.all([
    memoryCountAt(from),
    memoryCountAt(dest),
  ]);
  if (destCount > 0 && fromCount > 0) {
    die(
      `the ${to} store ${dest} already holds memories, and so does the ${otherPlacement(to)} store ${from}`,
      {
        hint: `Fold the home store into the local one with \`mdmem consolidate --from ${location.home}\`, then run this again.`,
      }
    );
  }
  if (destCount > 0 && to === "local") {
    // The local store is used, and the home store holds nothing to move.
    print(locationLine(location));
    print(`Already local. ${reverseLine(to)}`);
    return;
  }
  if (destCount > 0) {
    die(
      `the home store ${dest} already holds memories, and the local store ${from}, which agents use while it exists, holds none`,
      { hint: `Delete ${from} to use the home store.` }
    );
  }
  await moveStoreDir(from, dest);
  // A store renamed by hand, or a local store committed from another clone, names no project or another one.
  await writeProjectFile(new MemoryStore(dest, location.root));
  print(`Moved the store from ${from} to ${dest}`);
  print(`Store: ${to}, ${dest}`);
  if (to === "local") {
    printIgnoreNote(location.root);
  }
  print(reverseLine(to));
  printNext(commitNext(location, to));
}

/** Print every home store: its key, the project its project file names, its memory count, and whether that project is gone. */
async function listStores(json: boolean): Promise<void> {
  const stores = await listHomeStores();
  if (json) {
    printJson("mdmem.store.list/1", {
      items: stores.map(
        ({ key, dir, project, projectMissing, memoryCount }) => ({
          key,
          dir,
          project: project ?? null,
          project_missing: projectMissing,
          memories: memoryCount,
        })
      ),
      incomplete: false,
      reason: null,
      next: [],
    });
    return;
  }
  if (stores.length === 0) {
    print(`No home stores in ${homeStoresDir()}.`);
    return;
  }
  for (const { key, project, projectMissing, memoryCount } of stores) {
    const memories = memoryCount === 1 ? "1 memory" : `${memoryCount} memories`;
    const missing = projectMissing ? ", project missing" : "";
    print(`${key} — ${project ?? "no project file"} — ${memories}${missing}`);
  }
}

/** The one agent whose memories mdmem imports: the only one that keeps its own per project. */
const IMPORTED_AGENT = "claude-code";

/**
 * Import the memories Claude Code kept for the project into its store, creating the
 * store when there is none, whether or not Claude Code is wired. Unlike the import
 * at store creation, it runs again on every call: the store's version of a file
 * wins, and a memory deleted from the store since is copied back and listed.
 */
async function cmdImport(args: string[]): Promise<void> {
  const {
    positionals: [agent],
  } = parseCommand(
    "import",
    args,
    {},
    {
      min: 1,
      max: 1,
      needs: "the agent to import from",
      form: `mdmem import ${IMPORTED_AGENT}`,
    }
  );
  if (agent !== IMPORTED_AGENT) {
    throw usage(
      `mdmem cannot import ${JSON.stringify(agent)}'s memories: only Claude Code keeps memories of its own per project`,
      `Run \`mdmem import ${IMPORTED_AGENT}\`.`
    );
  }
  const cwd = process.cwd();
  const environment = { env: process.env, home: homedir() };
  // Planned before the store is created, so a new store gets no backup.
  const write = await planClaudeImport(
    storeAt(locateStore(cwd, environment.home)),
    environment
  );
  // This command imports itself, so creating the store imports nothing.
  const creation = await ensureStore(cwd, { agentImports: false });
  reportCreation(creation);
  const { store } = creation;
  const result = await write();
  if (result.sources.length > 0) {
    await writeImportMarker(importMarker(store, environment), store);
  }
  for (const line of formatImport(result)) {
    print(line);
  }
  for (const warning of result.warnings) {
    warn(warning);
  }
  const status = await getAdapter(IMPORTED_AGENT)?.status(
    adapterContext(cwd, store, environment.env, environment.home)
  );
  const enable = status !== undefined && !status.enabled;
  if (enable) {
    print(
      "Claude Code is not enabled for mdmem, so it keeps saving to its own memory, and the store will fall behind it."
    );
  }
  // Merging duplicates, then wiring Claude Code so the store stops falling behind (rule C6).
  printNext([
    ...(result.merged ? ["mdmem consolidate"] : []),
    ...(enable ? [`mdmem enable ${IMPORTED_AGENT}`] : []),
  ]);
}

async function cmdStore(args: string[]): Promise<void> {
  const {
    values,
    positionals: [action],
  } = parseCommand("store", args, JSON_OPTION, { min: 0, max: 1 });
  const json = values.json === true;
  if (json && action !== "list") {
    throw usage(
      `--json is for mdmem store list only`,
      "Run `mdmem store list --json`, or drop --json."
    );
  }
  if (action === undefined) {
    print(locationLine(locateStore(process.cwd())));
    return;
  }
  if (action === "local" || action === "home") {
    await moveStore(action);
    return;
  }
  if (action === "list") {
    await listStores(json);
    return;
  }
  throw usage(
    `unknown store action "${action}"`,
    `${didYouMean(action, STORE_ACTIONS)}Run \`mdmem store\` with no argument or with one of: ${STORE_ACTIONS.join(", ")}.`
  );
}

/** Run by an agent's hooks, never by hand; it always exits 0. */
async function cmdHook(args: string[]): Promise<void> {
  const [agent = "", part = "", ...flags] = args;
  const { stdout, silence, note, stateProblem } = await runHook({
    agent,
    part,
    global: flags.includes(GLOBAL_HOOK_FLAG),
    readPayload: () => stdinPayload(process.stdin.isTTY, readStdin),
    cwd: process.cwd(),
    // The agent decides where its global entry stays silent: beside the project's own.
    verdict: async (hookAgent, site) => {
      const hookVerdict = getAdapter(hookAgent)?.hookVerdict;
      return hookVerdict === undefined
        ? undefined
        : await hookVerdict({ env: process.env, home: homedir() }, site);
    },
    sessionsDir: sessionsDir(process.env, homedir()),
  });
  if (stdout !== "") {
    print(stdout);
  }
  // stderr never reaches the agent's context: it tells whoever runs the hook by hand why it printed nothing, or why it spoke beside the project's own hook.
  if (silence !== undefined) {
    process.stderr.write(`mdmem hook printed nothing: ${silence}\n`);
  }
  for (const line of [note, stateProblem]) {
    if (line !== undefined) {
      process.stderr.write(`mdmem hook: ${line}\n`);
    }
  }
}

function cmdPath(args: string[]): void {
  noArguments("path", args);
  const store = resolveStore();
  print(store.root);
}

/** The version package.json declares, the one the MCP server reports too, then the build's commit and date. */
function cmdVersion(args: string[]): void {
  noArguments("version", args);
  print(versionLine());
}

const runMcp = async (args: string[]): Promise<void> => {
  noArguments("mcp", args);
  // Dynamic import so normal CLI commands never pay the MCP SDK load cost.
  const { startMcpServer } = await import("../mcp/server.ts");
  await startMcpServer();
};

/** Print the skill compiled into mdmem, its one guide for agents. */
function cmdSkill(args: string[]): void {
  const {
    positionals: [topic],
  } = parseCommand("--skill", args, {}, { min: 0, max: 1 });
  if (topic !== undefined) {
    die(`no skill topic ${JSON.stringify(topic)}: mdmem has one skill`, {
      code: "not-found",
      hint: "Run `mdmem --skill`.",
    });
  }
  process.stdout.write(SKILL);
}

// The keys are parse.ts's commands: a command missing from either table does not compile.
const COMMANDS: Record<CommandName, (args: string[]) => Promise<void> | void> =
  {
    add: (args) => cmdAdd(args),
    list: (args) => cmdList(args),
    ls: (args) => cmdList(args),
    read: (args) => cmdRead(args),
    edit: (args) => cmdEdit(args),
    delete: (args) => cmdDelete(args),
    rm: (args) => cmdDelete(args),
    search: (args) => cmdSearch(args),
    reindex: (args) => cmdReindex(args),
    doctor: (args) => cmdDoctor(args),
    check: (args) => cmdDoctor(args),
    consolidate: (args) => cmdConsolidate(args),
    setup: (args) => cmdSetup(args),
    enable: (args) => cmdWiring(args, "enable"),
    disable: (args) => cmdWiring(args, "disable"),
    status: (args) => cmdStatus(args),
    store: (args) => cmdStore(args),
    import: (args) => cmdImport(args),
    path: (args) => cmdPath(args),
    version: (args) => cmdVersion(args),
    "--version": (args) => cmdVersion(args),
    "-V": (args) => cmdVersion(args),
    // Unlisted, and kept until 1.0: -V is the version flag.
    "-v": (args) => cmdVersion(args),
    "--skill": (args) => cmdSkill(args),
    mcp: runMcp,
    hook: (args) => cmdHook(args),
  };

/** Whether `args` ask for JSON, before any `--`: an error is then printed as JSON, even a usage error (rule D2). */
function asksForJson(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).includes("--json");
}

/**
 * Print `error` on stderr and set the exit status from its slug (rules D1 to D4).
 * As text, the cause after `mdmem: `, then the fix on a `hint:` line; with --json,
 * one JSON line. An error that is not a refusal is `failed`: its message, never
 * a stack trace.
 */
function fail(error: unknown, json: boolean): void {
  const refusal =
    error instanceof RefusalError
      ? error
      : new RefusalError(messageOf(error), { code: "failed" });
  const { code, message, hint } = refusal;
  process.stderr.write(
    json
      ? `${JSON.stringify({ schema: "mdmem.error/1", error: { code, message, hint: hint ?? null } })}\n`
      : `mdmem: ${message}\n${hint === undefined ? "" : `hint: ${hint}\n`}`
  );
  process.exitCode = exitCode(code);
}

/** Make `dir` the current directory, so the command runs as if mdmem were started there (rule A5). */
function enterDir(dir: string): void {
  const stats = statSync(dir, { throwIfNoEntry: false });
  if (stats === undefined || !stats.isDirectory()) {
    throw usage(
      `${DIR_FLAG} ${dir}: ${stats === undefined ? "no such directory" : "not a directory"}`,
      `Pass ${DIR_FLAG} a directory that exists.`
    );
  }
  process.chdir(dir);
}

async function run(argv: string[]): Promise<void> {
  // -C and --json may come before the command; --json moves after it, where the command's own options are.
  const global = splitGlobalOptions(argv);
  for (const dir of global.dirs) {
    enterDir(dir);
  }
  const [first, ...rest] = global.argv;
  // Bare, mdmem prints its page on stderr and exits 2: a script that ran it with no argument did nothing (rule A6).
  if (first === undefined) {
    process.stderr.write(`${topLevelHelp()}\n`);
    process.exitCode = exitCode("usage");
    return;
  }
  // `mdmem help <command>` is `mdmem <command> --help`; alone, it is the top-level page.
  const named = first === "help" ? rest[0] : first;
  if (named === undefined || named === "help" || HELP_FLAGS.has(named)) {
    print(topLevelHelp());
    return;
  }
  const args = first === "help" ? ["--help"] : rest;
  const handler = Object.hasOwn(COMMANDS, named)
    ? COMMANDS[named as CommandName]
    : undefined;
  if (!handler) {
    throw usage(
      `unknown command "${named}"`,
      `${didYouMean(named, commandNames())}Run \`mdmem --help\` for the commands.`
    );
  }
  // Help is taken before any option parsing, so no parser's wording reaches the user.
  const page = asksForHelp(args) ? commandHelp(named) : undefined;
  if (page !== undefined) {
    print(page);
    return;
  }
  await handler(args);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  try {
    await run(argv);
  } catch (error) {
    // A refusal (ADR 0002) or any other error, such as a broken memory met while reading the store, ends here.
    fail(error, asksForJson(argv));
  }
}

await main();
