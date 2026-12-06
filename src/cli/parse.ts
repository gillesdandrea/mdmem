import { parseArgs } from "node:util";
import type { ParseArgsOptionsConfig } from "node:util";

import { agentNames } from "../adapters/index.ts";
import { formerNames } from "../core/hook.ts";
import type { HookAgent } from "../core/hook.ts";
import { MEMORY_TYPES } from "../core/memory.ts";
import { RefusalError } from "../core/refusal.ts";

/** A usage error (exit 2): the command line is wrong, and nothing was done. */
export function usage(message: string, hint: string): RefusalError {
  return new RefusalError(message, { code: "usage", hint });
}

/** The positional arguments a command takes, and how to name a missing one. */
export interface Positionals {
  min: number;
  max: number;
  /** What a missing one is, after "mdmem <command> needs". */
  needs?: string;
  /** The command line that has them, such as `mdmem read <name>`. */
  form?: string;
  /** The values each argument takes, when only some are. The command's handler refuses another. */
  values?: readonly string[];
}

const NONE: Positionals = { min: 0, max: 0 };

/** The agent `mdmem import` imports from, the only one that keeps memories of its own per project. */
export const IMPORTED_AGENT: HookAgent = "claude";

/** The actions `mdmem store` takes. */
export const STORE_ACTIONS: readonly string[] = ["local", "home", "list"];

/** The topic of `mdmem --skill` that prints the index of the guides instead of a guide (rule G1). */
export const SKILL_INDEX = "list";

/** The topics of the guides compiled into mdmem besides the main skill: each prints as the skill mdmem-<topic>. */
export const SKILL_TOPIC_NAMES = ["mcp"] as const;

/** The edit distance between `a` and `b`: insertions, deletions and substitutions. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution =
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(
        Math.min(
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
          substitution
        )
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The candidate nearest `name`, when it is near enough to be a typo of it: one edit away, or two for a name longer than four characters. */
export function nearest(
  name: string,
  candidates: readonly string[]
): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const d = distance(name, candidate);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return bestDistance <= (name.length > 4 ? 2 : 1) ? best : undefined;
}

/** "Did you mean X? " when `name` is near a candidate, else nothing. */
export function didYouMean(
  name: string,
  candidates: readonly string[]
): string {
  const near = nearest(name, candidates);
  return near === undefined ? "" : `Did you mean ${near}? `;
}

/** The names that ran a command until mdmem 0.5.0, each with the one that replaced it. */
const REMOVED_NAMES: Readonly<
  Record<string, { refusal: string; hint: string }>
> = {
  "-v": {
    refusal: "unknown option -v",
    hint: "Run `mdmem -V` for the version.",
  },
  check: {
    refusal: 'unknown command "check"',
    hint: "Run `mdmem doctor`, which replaced check.",
  },
};

/** The usage error for `name`, which no command has: a removed name gets its replacement, any other the nearest of `candidates`. */
export function unknownCommand(
  name: string,
  candidates: readonly string[]
): RefusalError {
  const removed = Object.hasOwn(REMOVED_NAMES, name)
    ? REMOVED_NAMES[name]
    : undefined;
  return removed === undefined
    ? usage(
        `unknown command "${name}"`,
        `${didYouMean(name, candidates)}Run \`mdmem --help\` for the commands.`
      )
    : usage(removed.refusal, removed.hint);
}

/** The arguments before `--`, the only ones that can be options. */
function optionArgs(args: readonly string[]): readonly string[] {
  const end = args.indexOf("--");
  return end === -1 ? args : args.slice(0, end);
}

/**
 * Refuse --json before any `--` on a command that prints no result (rule C3), as a
 * usage error that says why: `reason` is the cause, `hint` what to run instead.
 */
export function refuseJson(
  args: readonly string[],
  reason: string,
  hint: string
): void {
  if (optionArgs(args).includes("--json")) {
    throw usage(reason, hint);
  }
}

/** The first option in `args` that `options` does not define, as typed. */
function unknownOption(
  args: readonly string[],
  options: ParseArgsOptionsConfig
): string | undefined {
  const scan = optionArgs(args);
  for (let i = 0; i < scan.length; i += 1) {
    const arg = scan[i] ?? "";
    if (!arg.startsWith("-") || arg === "-") {
      continue;
    }
    const [name = ""] = arg.replace(/^--?/u, "").split("=");
    const option = arg.startsWith("--") ? options[name] : undefined;
    if (option === undefined) {
      return arg.split("=")[0];
    }
    if (option.type === "string" && !arg.includes("=")) {
      i += 1;
    }
  }
  return undefined;
}

/** The option of `args` whose value is missing or not allowed, with what is wrong with it. */
function badValue(
  args: readonly string[],
  options: ParseArgsOptionsConfig
): string | undefined {
  const scan = optionArgs(args);
  for (const [i, arg] of scan.entries()) {
    const [name = "", value] = arg.slice(2).split("=");
    const option = arg.startsWith("--") ? options[name] : undefined;
    if (option?.type === "boolean" && value !== undefined) {
      return `--${name} takes no value`;
    }
    const next = scan[i + 1];
    if (
      option?.type === "string" &&
      value === undefined &&
      (next === undefined || next.startsWith("-"))
    ) {
      return `--${name} needs a value`;
    }
  }
  return undefined;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** The usage refusal for an error `parseArgs` threw on `args`, in mdmem's words, never the parser's. */
function parserRefusal(
  command: string,
  args: readonly string[],
  options: ParseArgsOptionsConfig,
  error: unknown
): unknown {
  const help = `Run \`mdmem ${command} --help\` for its options.`;
  if (hasCode(error, "ERR_PARSE_ARGS_UNKNOWN_OPTION")) {
    const option = unknownOption(args, options) ?? "";
    const names = Object.keys(options).map((name) => `--${name}`);
    return usage(
      `unknown option ${option} for mdmem ${command}`,
      `${didYouMean(option, names)}${help}`
    );
  }
  if (hasCode(error, "ERR_PARSE_ARGS_INVALID_OPTION_VALUE")) {
    const problem =
      badValue(args, options) ?? "an option has a value it does not take";
    return usage(`${problem} for mdmem ${command}`, help);
  }
  return error;
}

/**
 * `args` parsed for `mdmem <command>`, with the options and the count of
 * positional arguments `COMMAND_LINES` gives that command, so no handler accepts
 * what the table, and so the help and `--contract`, does not name. A wrong
 * command line is refused as a usage error, which names the command's help or the
 * form that is missing (rule A3).
 */
export function parseCommand<const C extends CommandName>(
  command: C,
  args: string[]
): {
  values: CommandValues<C>;
  positionals: string[];
} {
  const line: CommandLine = COMMAND_LINES[command];
  const { options, positionals } = line;
  let parsed: ReturnType<
    typeof parseArgs<{
      options: ParseArgsOptionsConfig;
      allowPositionals: true;
    }>
  >;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw parserRefusal(command, args, options, error);
  }
  const extra = parsed.positionals[positionals.max];
  if (extra !== undefined) {
    throw usage(
      `unexpected argument "${extra}" for mdmem ${command}`,
      `Run \`mdmem ${command} --help\` for its arguments.`
    );
  }
  if (parsed.positionals.length < positionals.min) {
    throw usage(
      `mdmem ${command} needs ${positionals.needs ?? "an argument"}`,
      `Run \`${positionals.form ?? `mdmem ${command} --help`}\`.`
    );
  }
  return {
    values: parsed.values as CommandValues<C>,
    positionals: parsed.positionals,
  };
}

/** The values `parseArgs` gives for the options of `command`. */
type CommandValues<C extends CommandName> = ReturnType<
  typeof parseArgs<{ options: (typeof COMMAND_LINES)[C]["options"] }>
>["values"];

export const ADD_OPTIONS = {
  type: { type: "string" },
  name: { type: "string" },
  description: { type: "string" },
  body: { type: "string" },
  force: { type: "boolean" },
  json: { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

export const WIRING_OPTIONS = {
  all: { type: "boolean" },
  project: { type: "boolean" },
  json: { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

export const SETUP_OPTIONS = {
  check: { type: "boolean" },
  remove: { type: "boolean" },
  "dry-run": { type: "boolean" },
  project: { type: "boolean" },
  json: { type: "boolean" },
  snippet: { type: "boolean" },
  mcp: { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

export const CONSOLIDATE_OPTIONS = {
  agent: { type: "string" },
  from: { type: "string" },
} as const satisfies ParseArgsOptionsConfig;

/** --json, on the commands that print their result as JSON (rule C3). */
export const JSON_OPTION = {
  json: { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

const ANY: Positionals = { min: 0, max: Number.POSITIVE_INFINITY };

/** The agents a wiring command names: any number, each one of the agents' names. */
const AGENTS: Positionals = { ...ANY, values: agentNames() };

/** The one positional of `read`, `edit` and `delete`: a memory's name. */
function memoryName(command: string): Positionals {
  return {
    min: 1,
    max: 1,
    needs: "a memory's name",
    form: `mdmem ${command} <name>`,
  };
}

/** What the CLI knows of one command: its command line, whether it writes, and what it prints as JSON. */
export interface CommandLine {
  options: ParseArgsOptionsConfig;
  positionals: Positionals;
  /** The values an option takes, for an option that takes only some. */
  values?: Record<string, readonly string[]>;
  /** Whether some form of the command can change a file: a memory, the index, the store's place, an agent's settings or session state. */
  writes: boolean;
  /** The schema id of each object the command prints under --json. */
  schemas: readonly string[];
}

const LIST = {
  options: JSON_OPTION,
  positionals: NONE,
  writes: false,
  schemas: ["mdmem.list/1"],
} as const satisfies CommandLine;

const DELETE = {
  options: JSON_OPTION,
  positionals: memoryName("delete"),
  writes: true,
  schemas: ["mdmem.delete/1"],
} as const satisfies CommandLine;

const DOCTOR = {
  options: JSON_OPTION,
  positionals: NONE,
  writes: false,
  schemas: ["mdmem.doctor/1"],
} as const satisfies CommandLine;

const VERSION = {
  options: JSON_OPTION,
  positionals: NONE,
  writes: false,
  schemas: ["mdmem.version/1"],
} as const satisfies CommandLine;

/**
 * Every command, an alias sharing its command's entry: the options, the values of
 * those that take only some, the count of positional arguments, whether it writes
 * and its schema ids. `parseCommand` reads it, so a handler accepts only what it
 * names; the skill's test parses every command line the skill gives with
 * `parseCommandLine` (rule G2); the help's test checks that each command's page
 * names every option and value here (rule E5); and `--contract` prints it (rule G6).
 */
export const COMMAND_LINES = {
  add: {
    options: ADD_OPTIONS,
    positionals: NONE,
    values: { type: MEMORY_TYPES },
    writes: true,
    schemas: ["mdmem.add/1"],
  },
  list: LIST,
  ls: LIST,
  read: {
    options: JSON_OPTION,
    positionals: memoryName("read"),
    writes: false,
    schemas: ["mdmem.read/1"],
  },
  edit: {
    options: {},
    positionals: memoryName("edit"),
    writes: true,
    schemas: [],
  },
  delete: DELETE,
  rm: DELETE,
  search: {
    options: JSON_OPTION,
    positionals: {
      min: 1,
      max: ANY.max,
      needs: "some words to search for",
      form: "mdmem search <word>...",
    },
    writes: false,
    schemas: ["mdmem.search/1"],
  },
  reindex: {
    options: JSON_OPTION,
    positionals: NONE,
    writes: true,
    schemas: ["mdmem.reindex/1"],
  },
  doctor: DOCTOR,
  consolidate: {
    options: CONSOLIDATE_OPTIONS,
    positionals: NONE,
    values: { agent: agentNames() },
    writes: false,
    schemas: [],
  },
  setup: {
    options: SETUP_OPTIONS,
    positionals: AGENTS,
    writes: true,
    schemas: ["mdmem.setup/1"],
  },
  enable: {
    options: WIRING_OPTIONS,
    positionals: AGENTS,
    writes: true,
    schemas: ["mdmem.enable/1"],
  },
  disable: {
    options: WIRING_OPTIONS,
    positionals: AGENTS,
    writes: true,
    schemas: ["mdmem.disable/1"],
  },
  status: {
    options: JSON_OPTION,
    positionals: NONE,
    writes: false,
    schemas: ["mdmem.status/1"],
  },
  store: {
    options: JSON_OPTION,
    positionals: { min: 0, max: 1, values: STORE_ACTIONS },
    writes: true,
    schemas: [
      "mdmem.store/1",
      "mdmem.store.local/1",
      "mdmem.store.home/1",
      "mdmem.store.list/1",
    ],
  },
  import: {
    options: JSON_OPTION,
    positionals: {
      min: 1,
      max: 1,
      needs: "the agent to import from",
      form: `mdmem import ${IMPORTED_AGENT}`,
      values: [IMPORTED_AGENT, ...formerNames(IMPORTED_AGENT)],
    },
    writes: true,
    schemas: ["mdmem.import/1"],
  },
  path: {
    options: JSON_OPTION,
    positionals: NONE,
    writes: false,
    schemas: ["mdmem.path/1"],
  },
  version: VERSION,
  "--version": VERSION,
  "-V": VERSION,
  "--skill": {
    options: JSON_OPTION,
    positionals: {
      min: 0,
      max: 1,
      values: [SKILL_INDEX, ...SKILL_TOPIC_NAMES],
    },
    writes: false,
    schemas: ["mdmem.skill.list/1"],
  },
  "--contract": {
    options: JSON_OPTION,
    positionals: NONE,
    writes: false,
    schemas: ["mdmem.contract/1"],
  },
  mcp: { options: {}, positionals: NONE, writes: true, schemas: [] },
  hook: {
    options: { global: { type: "boolean" } },
    positionals: ANY,
    writes: true,
    schemas: [],
  },
} as const satisfies Record<string, CommandLine>;

export type CommandName = keyof typeof COMMAND_LINES;

export const HELP_FLAGS: ReadonlySet<string> = new Set(["--help", "-h"]);

/** Whether `args` ask for help, before any `--` that ends the options. */
export function asksForHelp(args: readonly string[]): boolean {
  return optionArgs(args).some((arg) => HELP_FLAGS.has(arg));
}

/** The flag before the command that runs it as if mdmem were started in another directory (rules A5, B4). */
export const DIR_FLAG = "-C";

/** The commands -C does not apply to: an agent starts them in its project, and they find the project there. */
const NO_DIR_COMMANDS: ReadonlySet<string> = new Set(["hook", "mcp"]);

/** Whether `command` takes -C. */
export function takesDir(command: string): boolean {
  return !NO_DIR_COMMANDS.has(command);
}

/**
 * `argv` with the options before the command taken out: each `-C <dir>`, in
 * order, and `--json`, which moves after the command, where the command's own
 * options are. With no command, `argv` is empty.
 */
export function splitGlobalOptions(argv: readonly string[]): {
  dirs: string[];
  argv: string[];
} {
  const dirs: string[] = [];
  let json = false;
  let i = 0;
  for (; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === DIR_FLAG) {
      i += 1;
      const dir = argv[i];
      if (dir === undefined) {
        throw usage(
          `${DIR_FLAG} needs a directory`,
          `Run \`mdmem ${DIR_FLAG} <dir> <command>\`.`
        );
      }
      dirs.push(dir);
    } else {
      break;
    }
  }
  const [command, ...rest] = argv.slice(i);
  if (command === undefined) {
    return { dirs, argv: [] };
  }
  if (dirs.length > 0 && !takesDir(command)) {
    throw usage(
      `${DIR_FLAG} does not apply to mdmem ${command}`,
      `Leave ${DIR_FLAG} out: the agent starts mdmem ${command} in its project.`
    );
  }
  return { dirs, argv: [command, ...rest, ...(json ? ["--json"] : [])] };
}

/** Every flag some command accepts, with the help flags, -C and the commands spelled as flags. */
export const ACCEPTED_FLAGS: readonly string[] = [
  ...HELP_FLAGS,
  DIR_FLAG,
  ...Object.keys(COMMAND_LINES).filter((name) => name.startsWith("-")),
  ...Object.values(COMMAND_LINES).flatMap(({ options }) =>
    Object.keys(options).map((option) => `--${option}`)
  ),
];

/** `argv`, the words after `mdmem`, parsed as the CLI parses them: throws the usage error it would print. */
export function parseCommandLine(argv: readonly string[]): void {
  const [command = "", ...args] = splitGlobalOptions(argv).argv;
  // `mdmem help [<command>]` and `mdmem --help` print a page before any parsing.
  if (command === "help" || HELP_FLAGS.has(command)) {
    return;
  }
  if (!Object.hasOwn(COMMAND_LINES, command)) {
    throw unknownCommand(command, []);
  }
  if (asksForHelp(args)) {
    return;
  }
  parseCommand(command as CommandName, [...args]);
}
