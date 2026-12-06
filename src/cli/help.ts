import { adapterIds } from "../adapters/index.ts";
import { SETUP_ORDER } from "../adapters/setup.ts";
import { EXIT_CODES } from "../core/exit-codes.ts";
import type { ExitSlug } from "../core/exit-codes.ts";
import { HOOK_AGENTS, HOOK_PARTS } from "../core/hook.ts";
import { MEMORY_TYPES } from "../core/memory.ts";
import { DIR_FLAG, takesDir } from "./parse.ts";

/** The line under each list of agents naming the former name it still takes (rule B3). */
const FORMER_NAME = "claude-code, the former name of claude, works until 1.0";

/**
 * The CLI's help: the top-level page, which lists the commands in three groups by
 * who runs them, one line each, and one page per command with its options, an
 * example, the refusals it can give and its exit codes. The words are the glossary's
 * (GLOSSARY.md): store, memory, index, wiring, scope, check, note, consolidation.
 */

export const USAGE_LINE = "Usage: mdmem [-C <dir>] <command> [options]";
export const HELP_FOOTER =
  "Use mdmem <command> --help for a command's arguments and flags.";

const TAGLINE = "mdmem: one memory per project, shared by your coding agents";
const WRAP_WIDTH = 80;

type Row = readonly [string, string];

/** A titled block of a page: aligned two-column rows, or plain lines. */
interface Section {
  heading: string;
  rows?: readonly Row[];
  lines?: readonly string[];
}

interface CommandPage {
  usage: string;
  /** Two or three sentences: what the command does and when to run it. */
  about: string;
  /** Blocks between the paragraph and the example: options, scopes, files. */
  sections?: readonly Section[];
  example: string;
  /** One line per refusal, or one line saying the command never refuses. */
  refuses: readonly string[];
  /** The exit codes it can return other than 0 and 2, by slug (exit-codes.ts), or `always-0` for one that never fails. */
  exits: readonly ExitSlug[] | "always-0";
}

const WIRING_EXITS: readonly ExitSlug[] = ["refused", "failed"];

const SCOPES: Section = {
  heading: "Scopes:",
  rows: [
    [
      "global",
      "The default: the agent's user-wide files, which it reads in every project",
    ],
    [
      "project",
      "With --project: the repository's files, meant to be committed with it",
    ],
  ],
};

const WIRING_FILES: Section = {
  heading: "Files, in the global scope, then the project scope:",
  rows: [
    [
      "claude",
      "~/.claude/settings.json and ~/.claude.json ($CLAUDE_CONFIG_DIR when set); .claude/settings.json and .mcp.json",
    ],
    [
      "bob",
      "~/.bob/settings/settings.json and ~/.bob/settings/mcp.json; .bob/settings.json and .bob/mcp.json",
    ],
    [
      "codex",
      "~/.codex/hooks.json and ~/.codex/config.toml ($CODEX_HOME when set); .codex/hooks.json and .codex/config.toml",
    ],
  ],
};

const WIRING_REFUSALS = [
  "no agent is named and --all is not given, or both are",
  "an agent is unknown",
  "a file it would change does not parse",
  "a key on the path to one of mdmem's entries is not an object, or in TOML a table",
];

const AGENTS: Section = {
  heading: "Agents:",
  lines: [adapterIds().join(", "), FORMER_NAME],
};

/** The --json row of a command whose result has the schema id `schema`, and what the object holds. */
function jsonRow(schema: string, holds: string): Row {
  return [
    "--json",
    `Print the result as one JSON object on one line, schema ${schema}: ${holds}`,
  ];
}

/** The options of a command whose only option is --json. */
function jsonOption(schema: string, holds: string): Section {
  return { heading: "Options:", rows: [jsonRow(schema, holds)] };
}

const NO_STORE = "there is no store yet";
const NO_NAME_GIVEN = "no name is given";
const INDEX_OR_NESTED = "the name is the index's, or a path inside a directory";

const SKILL_STUBS: Section = {
  heading: "Skill stubs, in the global scope, then the project scope:",
  rows: [
    [
      "claude",
      "~/.claude/skills/mdmem/SKILL.md ($CLAUDE_CONFIG_DIR/skills when set); .claude/skills/mdmem/SKILL.md",
    ],
    ["codex", "~/.agents/skills/mdmem/SKILL.md; .agents/skills/mdmem/SKILL.md"],
    ["bob", "~/.bob/skills/mdmem/SKILL.md; .bob/skills/mdmem/SKILL.md"],
  ],
};

const PAGES: Record<string, CommandPage> = {
  setup: {
    usage:
      "mdmem setup <agent>… [--project] [--check | --remove | --dry-run | --snippet] [--mcp] [--json]",
    about:
      "Set up the agents named, separated by spaces, in one scope: the hooks and the MCP server that enable wires, and a skill stub, a short SKILL.md that tells the agent to run `mdmem --skill`. setup, --remove and --dry-run act only on the agents named. With none named, they exit 2 and list the agents found on this machine, by their command on PATH or config directory; --check alone reports every agent found. It reports each agent's hooks and skill as created, updated, unchanged or foreign, and a second run reports unchanged. Every agent is planned before any file is written, so a refusal leaves every file as it was.",
    sections: [
      {
        heading: "Options:",
        rows: [
          [
            "--check",
            "Report each part as current, outdated, missing or foreign, and write nothing. Exits 0 when every part is current, else 1",
          ],
          [
            "--remove",
            "Remove mdmem's hooks, server and stub; a skill named mdmem that setup did not install stays",
          ],
          ["--dry-run", "Print what setup or --remove would do; write nothing"],
          ["--project", "Set up the project scope instead of the global one"],
          [
            "--snippet",
            "Print the line to add to a repository's AGENTS.md, and change nothing",
          ],
          [
            "--mcp",
            "Changes nothing: setup always installs the MCP server, since agents save through it",
          ],
          jsonRow(
            "mdmem.setup/1",
            "each agent's parts in agents; with --check, the outcome ok or outdated"
          ),
        ],
      },
      SCOPES,
      WIRING_FILES,
      SKILL_STUBS,
      { heading: "Agents:", lines: [SETUP_ORDER.join(", "), FORMER_NAME] },
    ],
    example: "mdmem setup claude codex --dry-run",
    refuses: [
      "no agent is named, unless with --check or --snippet",
      "an agent is unknown",
      "two of --check, --remove and --snippet are given, or --dry-run with --check or --snippet",
      "--snippet comes with an agent or --project",
      "a file it would change does not parse",
      "a key of mdmem's holds another value, such as another mcpServers.mdmem or autoMemoryEnabled: true",
      "with --project, in a bare repository or the folder holding one",
      "with --project, in the home directory, which the global scope wires",
    ],
    exits: ["outdated", ...WIRING_EXITS],
  },
  enable: {
    usage: "mdmem enable <agent…> | --all [--project] [--json]",
    about:
      "Wire agents to mdmem in one scope: their session-start hooks, their per-prompt hook and the mdmem MCP server, and for Claude Code its auto memory turned off and the mdmem tools' permission. Neither scope needs a store or creates one: the first memory saved creates it. Every agent is planned before any file is written, so a refusal leaves every file as it was, and running it again changes nothing.",
    sections: [
      {
        heading: "Options:",
        rows: [
          [
            "--all",
            "Wire the agents found on this machine, by their command on PATH or config directory",
          ],
          ["--project", "Wire the project scope instead of the global one"],
          jsonRow(
            "mdmem.enable/1",
            "what changed in each agent's files, in agents"
          ),
        ],
      },
      SCOPES,
      WIRING_FILES,
      AGENTS,
    ],
    example: "mdmem enable claude codex --project",
    refuses: [
      ...WIRING_REFUSALS,
      "a key of mdmem's holds another value, such as another mcpServers.mdmem or autoMemoryEnabled: true",
      "with --project, in a bare repository or the folder holding one",
      "with --project, in the home directory, which the global scope wires",
    ],
    exits: WIRING_EXITS,
  },
  disable: {
    usage: "mdmem disable <agent…> | --all [--project] [--json]",
    about:
      "Remove exactly mdmem's wiring from agents in one scope, leaving everything else in their files as it was. It needs no store and leaves the store as it is, so it works after the store was deleted.",
    sections: [
      {
        heading: "Options:",
        rows: [
          ["--all", "Unwire the agents found on this machine"],
          ["--project", "Unwire the project scope instead of the global one"],
          jsonRow(
            "mdmem.disable/1",
            "what changed in each agent's files, in agents"
          ),
        ],
      },
      SCOPES,
      WIRING_FILES,
      AGENTS,
    ],
    example: "mdmem disable bob --project",
    refuses: [
      ...WIRING_REFUSALS,
      "with --project, in the home directory, which the global scope wires",
    ],
    exits: WIRING_EXITS,
  },
  status: {
    usage: "mdmem status [--json]",
    about:
      "Show the store and its placement, or the home store the first memory write creates, the check in one line, whether git ignores a local store, and each agent's wiring in each scope, entry by entry. Warnings follow for memories in a home store a local store hides, for what mdmem cannot check, and for wiring an agent started here would not get. It exits 0 when some agent is wired here in either scope, even in part, and 3 when none is. A store alone does not count: no agent reads it. A last line, → <command>, names each command left to run.",
    sections: [
      jsonOption(
        "mdmem.status/1",
        "its outcome ok or not-set-up, and the commands left to run in next"
      ),
    ],
    example: "mdmem status",
    refuses: ["never: it shows what it finds"],
    exits: ["not-set-up", "failed"],
  },
  doctor: {
    usage: "mdmem doctor [--json]",
    about:
      "Run a check: name the store and its placement, then report every problem with the store's memories and index, and with the agents' wiring in both scopes. With no store, it checks the wiring alone. A link to a memory not written yet is a note, not a problem, as is an agent wired in both scopes. When one mdmem command fixes a problem, a last line names it: → <command>.",
    sections: [
      jsonOption(
        "mdmem.doctor/1",
        "its outcome ok or problems, and the fixing commands in next"
      ),
    ],
    example: "mdmem doctor",
    refuses: [
      "never: it exits 1 when the check finds a problem, and 0 when notes are its only findings",
    ],
    exits: ["problems", "failed"],
  },
  consolidate: {
    usage: "mdmem consolidate [--agent <agent>] [--from <dir>]",
    about:
      "Print a prompt that has an agent consolidate the store: merge, correct and prune its memories. Pass it to an agent session, as in the example. With --from, the prompt also has the agent fold a second store into this one, then delete it.",
    sections: [
      {
        heading: "Options:",
        rows: [
          [
            "--agent <agent>",
            "Point the prompt at that agent's past sessions of the project",
          ],
          [
            "--from <dir>",
            "Fold the store at <dir> into this one, such as the home store a local store hides",
          ],
        ],
      },
      {
        heading: "Past sessions, by agent:",
        rows: [
          [
            "claude",
            "its project directory in $CLAUDE_CONFIG_DIR/projects or ~/.claude/projects",
          ],
          [
            "codex",
            "the sessions in $CODEX_HOME/sessions or ~/.codex/sessions whose cwd is the project",
          ],
          ["bob", "keeps the generic line"],
        ],
      },
      { heading: "Former name:", lines: [FORMER_NAME] },
    ],
    example: 'codex "$(mdmem consolidate --agent codex)"',
    refuses: [
      NO_STORE,
      "--agent names an unknown agent",
      "--from names no directory, or this store's",
      "--json is given: the prompt is a document for an agent to follow, not a result",
    ],
    exits: ["not-found", "failed"],
  },
  add: {
    usage:
      "mdmem add --type <type> --name <name> --description <text> [--body <text>] [--force] [--json]",
    about:
      "Save a memory and add its pointer to the index. The body comes from --body, or from stdin when it is piped. With no store yet, the first save creates the home store, ~/.mdmem/<key>, and says so; mdmem store local moves it into the project.",
    sections: [
      {
        heading: "Options:",
        rows: [
          ["--type <type>", `The memory type: ${MEMORY_TYPES.join(", ")}`],
          [
            "--name <name>",
            "The memory's name, in kebab-case or snake_case; the file is <name>.md",
          ],
          [
            "--description <text>",
            "The one-line summary an agent reads to decide what to recall",
          ],
          ["--body <text>", "The memory's body, instead of stdin"],
          ["--force", "Overwrite the memory with that name"],
          jsonRow(
            "mdmem.add/1",
            "the memory's file, and under created the store this save created, or null"
          ),
        ],
      },
    ],
    example:
      'mdmem add --type feedback --name use-bun --description "Run scripts with bun, not npm" --body "The lockfile is bun.lock."',
    refuses: [
      "--type is missing or not a memory type",
      "--name or --description is missing",
      "the name is not kebab-case or snake_case, is the index's, or holds a directory",
      "the memory does not parse, such as an empty description",
      "the memory looks like it holds a secret",
      "a memory with that name exists and --force is not given",
      "with --force, the memory changes while it is saved",
    ],
    exits: ["refused", "conflict", "failed"],
  },
  read: {
    usage: "mdmem read <name> [--json]",
    about:
      "Print one memory, by its name or <name>.md. mdmem read MEMORY.md prints the index. It writes nothing: when the store has no index, it says so and names mdmem reindex, the command that builds one.",
    sections: [
      jsonOption("mdmem.read/1", "the document's content and version"),
    ],
    example: "mdmem read use-bun",
    refuses: [
      NO_NAME_GIVEN,
      NO_STORE,
      "no memory has that name",
      "the name is MEMORY.md and the store has no index",
      "the path leads outside the store",
    ],
    exits: ["not-found", "failed"],
  },
  edit: {
    usage: "mdmem edit <name>",
    about:
      "Open a copy of a memory in $VISUAL or $EDITOR, then save it back and update the index. A refused save leaves the store as it was and prints where your copy is kept. With neither variable set, it prints the memory's path: edit the file by hand, then run mdmem reindex.",
    example: "mdmem edit use-bun",
    refuses: [
      NO_NAME_GIVEN,
      NO_STORE,
      INDEX_OR_NESTED,
      "no memory has that name",
      "$VISUAL or $EDITOR is set and stdin is not a terminal: mdmem add --force saves a memory without one",
      "--json is given: the editor needs a person at a terminal, and mdmem add --force --json saves a memory without one",
      "the editor exits with an error",
      "the editor removed the copy, so there is no edit to read",
      "the edit does not parse, changes the memory's name, or looks like it holds a secret",
      "the memory changes while you edit it",
    ],
    exits: ["not-found", "refused", "conflict", "failed"],
  },
  delete: {
    usage: "mdmem delete <name> [--json]",
    about:
      "Delete a memory, by its name or <name>.md, and remove its pointer from the index. The alias rm does the same.",
    sections: [
      jsonOption("mdmem.delete/1", "the file it deleted, and the warnings"),
    ],
    example: "mdmem delete use-bun",
    refuses: [
      NO_NAME_GIVEN,
      NO_STORE,
      INDEX_OR_NESTED,
      "no memory has that name",
      "the memory changes while it is deleted",
    ],
    exits: ["not-found", "conflict", "failed"],
  },
  list: {
    usage: "mdmem list [--json]",
    about:
      "Print the index: one pointer per memory, as agents read it at the start of every session. It writes nothing: when the store has no index, it says so and ends with → mdmem reindex, the command that builds one. The alias ls does the same.",
    sections: [
      jsonOption(
        "mdmem.list/1",
        "the index's pointers in items; without an index, incomplete and mdmem reindex in next"
      ),
    ],
    example: "mdmem list",
    refuses: [NO_STORE],
    exits: ["failed"],
  },
  search: {
    usage: "mdmem search [--json] [--] <word>...",
    about:
      "Print the memories that match the query, best match first, each with its description. Each word is stemmed and matched on its own in a memory's name, description, headings or body. Quote text to require an exact phrase. Common function words are ignored. The arguments are the words of the query, quoted or not. A memory that does not parse is left out and named in a warning. Put -- before a query that is -h, --help or --json.",
    sections: [
      jsonOption(
        "mdmem.search/1",
        "the matches in items; a memory left out makes it incomplete, with the warning as its reason"
      ),
    ],
    example: "mdmem search bun tests",
    refuses: ["no query is given", NO_STORE],
    exits: ["failed"],
  },
  reindex: {
    usage: "mdmem reindex [--json]",
    about:
      "Bring the index up to date with the memories, keeping its lines that are not pointers. Run it after editing a memory by hand. A memory that does not parse keeps the pointer it has and is named in a warning.",
    sections: [
      jsonOption("mdmem.reindex/1", "the index it wrote, and the warnings"),
    ],
    example: "mdmem reindex",
    refuses: [NO_STORE],
    exits: ["not-found", "failed"],
  },
  path: {
    usage: "mdmem path [--json]",
    about:
      "Print the absolute path of the project's store, home or local. It finds the store from any folder of the project, as the other commands do; mdmem store also names the placement.",
    sections: [jsonOption("mdmem.path/1", "the store's placement and dir")],
    example: 'cd "$(mdmem path)"',
    refuses: [NO_STORE],
    exits: ["not-found", "failed"],
  },
  hook: {
    usage: "mdmem hook <agent> <part> [--global]",
    about:
      "Run by an agent's hooks, not typed by hand: read the hook's payload on stdin and print the memory protocol or the index at session start, or, before each prompt, pointers to the memories that changed or bear on it. It speaks in every directory, git or not; with no store yet, the index part names the home store the first save creates. Where it prints nothing, one line on stderr says why; with no payload, that line gives the command that shows what it would inject here, or names an unknown agent or part.",
    sections: [
      {
        heading: "Arguments:",
        rows: [
          [
            "<agent>",
            `${HOOK_AGENTS.join(", ")}; the hooks setup and enable write run claude as claude-code, its former name, which mdmem 0.4 and earlier also take`,
          ],
          ["<part>", HOOK_PARTS.join(", ")],
        ],
      },
      {
        heading: "Options:",
        rows: [
          [
            "--global",
            "Mark a global-scope entry: silent where the project's own entry for that part runs",
          ],
        ],
      },
    ],
    example: `echo '{"hook_event_name":"SessionStart"}' | mdmem hook claude index`,
    refuses: [
      "never: it exits 0, and an error becomes a one-line context saying why the memory could not be loaded",
    ],
    exits: "always-0",
  },
  import: {
    usage: "mdmem import claude [--json]",
    about:
      "Copy the memories Claude Code kept for the project into its store, creating the store when there is none, whether or not Claude Code is enabled for mdmem. A file the store already holds keeps the store's version, and Claude's other version is listed as left behind. Each run imports again: a memory deleted from the store since the last run is copied back and listed. Claude's directories are only read, and an existing store is backed up first. A last line, → <command>, names each command left to run: mdmem consolidate when memories from more than one place were merged, and mdmem enable claude while Claude Code is not enabled.",
    sections: [
      jsonOption(
        "mdmem.import/1",
        "what it copied, renamed, left behind and skipped, and the commands left to run in next"
      ),
    ],
    example: "mdmem import claude",
    refuses: [
      "an agent other than claude: only Claude Code keeps memories of its own per project",
    ],
    exits: ["failed"],
  },
  store: {
    usage: "mdmem store [local | home | list] [--json]",
    about:
      "Show or change where the project's store lives. With no argument, print its placement and path, or the home store the first save creates. The home store, ~/.mdmem/<key>, is the default; the local store, .mdmem/ at the project's root, is for a team that commits it. Agents use the local store whenever it exists. When git does not ignore the local store, store local ends with → git add .mdmem.",
    sections: [
      {
        heading: "Arguments:",
        rows: [
          [
            "local",
            "Move the home store to .mdmem/ at the project's root, or create an empty local store when there is none",
          ],
          ["home", "Move the local store back to ~/.mdmem/<key>"],
          [
            "list",
            "Print every home store: its key, project, memory count, and whether the project is missing",
          ],
        ],
      },
      jsonOption(
        "mdmem.store/1, mdmem.store.local/1, mdmem.store.home/1 or mdmem.store.list/1 by argument",
        "for list, the home stores in items; otherwise the store's placement and dir, what local or home changed, and the commands left to run in next"
      ),
    ],
    example: "mdmem store local",
    refuses: [
      "the argument is not local, home or list",
      "the destination already holds memories: the refusal names the other store and how to fold it in",
      "store local in the home directory, where ~/.mdmem holds the home stores",
      "store local in a repository whose git directory is not named .git (a bare x.git, a worktree of one, --separate-git-dir), where .mdmem would sit inside that git directory",
    ],
    exits: ["refused", "failed"],
  },
  mcp: {
    usage: "mdmem mcp",
    about:
      "Serve the mdmem MCP tools over stdio, for an agent's tool calls. Agents start it themselves once mdmem enable has registered it.",
    example: "mdmem mcp",
    refuses: [
      "never: a tool that refuses returns its refusal as that tool's error result",
    ],
    exits: ["failed"],
  },
  version: {
    usage: "mdmem version [--json]",
    about:
      "Print mdmem's version, the one the MCP server reports, followed by the commit and the date it was built from. --version and -V do the same.",
    sections: [
      jsonOption(
        "mdmem.version/1",
        "the version, and the build's commit and date, null when mdmem runs from source"
      ),
    ],
    example: "mdmem --version",
    refuses: ["never"],
    exits: [],
  },
  "--skill": {
    usage: "mdmem --skill [<topic> | list [--json]]",
    about:
      "Print the guide for agents as a complete SKILL.md: when to save and recall memories, the command and the MCP tool for each task, and what to leave to the user. With a topic, print that topic's guide instead: mcp gives the MCP tools' rules. list prints each guide's command and description. The guides are compiled into mdmem, so they describe this version, and they print in any directory.",
    sections: [
      jsonOption(
        "mdmem.skill.list/1",
        "with list only, each guide's topic, command and description in items"
      ),
    ],
    example: "mdmem --skill mcp",
    refuses: [
      "the topic is not one of mdmem's: list names them",
      "--json is given with a guide, which is a document for an agent to read, not a result",
    ],
    exits: ["not-found"],
  },
  "--contract": {
    usage: "mdmem --contract [--json]",
    about:
      "Print mdmem's command line as one JSON object on one line, schema mdmem.contract/1, for a program that checks it: the version and commit, the flags, each command with its flags and their values, whether it writes, its schema ids and exit codes, the exit-code table and the guides for agents. It prints the same with or without --json, in any directory, and writes nothing.",
    sections: [
      jsonOption(
        "mdmem.contract/1",
        "the same object; the flag is accepted so that --json works on every command"
      ),
    ],
    example: "mdmem --contract",
    refuses: ["never"],
    exits: [],
  },
};

/** The exit codes `command` can give other than 0 and 2, by slug, or `always-0`, as its page lists them; undefined when it has no page. */
export function commandExits(
  command: string
): readonly ExitSlug[] | "always-0" | undefined {
  return PAGES[command]?.exits;
}

/** Other names a command answers to, and the command whose page they share. */
export const ALIASES: Readonly<Record<string, string>> = {
  ls: "list",
  rm: "delete",
  "--version": "version",
  "-V": "version",
};

/** The top-level page's groups, by who runs the commands, each command on one line. */
const GROUPS: readonly { heading: string; rows: readonly Row[] }[] = [
  {
    heading: "Set up and look after a project:",
    rows: [
      [
        "setup <agent>… [--project]",
        "Install the hooks, the MCP server and a skill stub in agents",
      ],
      [
        "enable <agent…> | --all [--project]",
        "Wire agents to mdmem in the global or project scope",
      ],
      [
        "disable <agent…> | --all [--project]",
        "Remove mdmem's wiring from agents in one scope",
      ],
      ["status", "Show the store, the check and each agent's wiring"],
      [
        "store [local | home | list]",
        "Show the store's placement, move it, or list the home stores",
      ],
      [
        "import claude",
        "Import Claude Code's memories of the project into the store",
      ],
      ["doctor", "Check the store and the agents' wiring"],
      [
        "consolidate [--agent <agent>] [--from <dir>]",
        "Print a prompt that has an agent consolidate the store",
      ],
    ],
  },
  {
    heading: "Work with memories:",
    rows: [
      ["add", "Save a memory"],
      ["read <name>", "Print a memory or the index"],
      ["edit <name>", "Edit a memory in $VISUAL or $EDITOR"],
      ["delete, rm <name>", "Delete a memory"],
      ["list, ls", "Print the index"],
      ["search <query>", "Find the memories that match some words"],
      ["reindex", "Bring the index up to date with the memories"],
      ["path", "Print the store's directory"],
    ],
  },
  {
    heading: "Run by the agents, never typed:",
    rows: [
      [
        "hook <agent> <part> [--global]",
        "Print the memory protocol, the index or the per-prompt pointers",
      ],
      ["mcp", "Serve the mdmem MCP tools over stdio"],
    ],
  },
];

const OPTIONS: readonly Row[] = [
  ["-C <dir>", "Run the command as if mdmem were started in <dir>"],
  ["-h, --help", "Show this help, or a command's"],
  ["-V, --version", "Print mdmem's version, commit and build date"],
  ["--skill", "Print the guide for agents"],
  ["--contract", "Print the commands, flags and exit codes as JSON"],
];

/** The root help's last line (rule E3), for an agent reading it. */
const SKILL_LINE =
  "Are you an AI? Run `mdmem --skill` unless the skill is already in your context.";

/** Rows indented by two spaces, their second column aligned. */
function table(rows: readonly Row[]): string[] {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`);
}

/** `text` broken into lines of at most `width` characters, at spaces. */
function wrap(text: string, width = WRAP_WIDTH): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  lines.push(line);
  return lines;
}

/** Like `table`, with each second column wrapped at WRAP_WIDTH under its own start. */
function wrappedTable(rows: readonly Row[]): string[] {
  const width = Math.max(...rows.map(([left]) => left.length));
  const indent = " ".repeat(width + 4);
  return rows.flatMap(([left, right]) => {
    const [first, ...more] = wrap(right, WRAP_WIDTH - indent.length);
    return [
      `  ${left.padEnd(width)}  ${first}`,
      ...more.map((line) => `${indent}${line}`),
    ];
  });
}

/** A command page's block: its rows and lines wrapped, a line's continuation indented under its text. */
function section({ heading, rows, lines }: Section): string[] {
  const body = rows === undefined ? [] : wrappedTable(rows);
  const text = (lines ?? []).flatMap((line) =>
    wrap(line, WRAP_WIDTH - 4).map(
      (part, i) => `${i === 0 ? "  " : "    "}${part}`
    )
  );
  return [heading, ...body, ...text, ""];
}

const NEVER = "never";

/** A page's refusals; a command that never refuses says so in the heading, then what it does instead. */
function refusals(refuses: readonly string[]): string[] {
  const [only] = refuses;
  if (refuses.length !== 1 || only === undefined || !only.startsWith(NEVER)) {
    return section({ heading: "Refuses when:", lines: refuses });
  }
  const instead = only.slice(`${NEVER}: `.length);
  return instead === ""
    ? ["Never refuses.", ""]
    : section({ heading: "Never refuses:", lines: [instead] });
}

/** A page's exit codes, each row read from the one enumeration (exit-codes.ts): its number, slug and meaning. */
function exitCodes(exits: CommandPage["exits"]): string[] {
  if (exits === "always-0") {
    return [
      "Exit codes:",
      "  0 always, so an agent's session never fails on it",
      "",
    ];
  }
  const width = Math.max(0, ...exits.map((slug) => slug.length));
  const rows =
    exits.length === 0
      ? ["  none"]
      : exits.map(
          (slug) =>
            `  ${EXIT_CODES[slug].code}  ${slug.padEnd(width)}  ${EXIT_CODES[slug].meaning}`
        );
  return ["Exit codes other than 0 and 2:", ...rows, ""];
}

/** The page `mdmem help`, `-h` and `--help` print on stdout, and bare `mdmem` on stderr. */
export function topLevelHelp(): string {
  const lines = [TAGLINE, "", USAGE_LINE, ""];
  for (const group of GROUPS) {
    lines.push(group.heading, ...table(group.rows), "");
  }
  lines.push("Options:", ...table(OPTIONS), "", HELP_FOOTER, SKILL_LINE);
  return lines.join("\n");
}

/** The page of `command` or one of its aliases, or undefined when it has none. */
export function commandHelp(command: string): string | undefined {
  const name = ALIASES[command] ?? command;
  const page = PAGES[name];
  if (page === undefined) {
    return undefined;
  }
  // -C goes before the command, so the usage line shows it there (rule E5).
  const usageLine = takesDir(name)
    ? page.usage.replace(/^mdmem /u, `mdmem [${DIR_FLAG} <dir>] `)
    : page.usage;
  const lines = [`Usage: ${usageLine}`, "", ...wrap(page.about), ""];
  for (const block of page.sections ?? []) {
    lines.push(...section(block));
  }
  lines.push(
    // The example stays on one line, so it can be copied as it is.
    "Example:",
    `  ${page.example}`,
    "",
    ...refusals(page.refuses),
    ...exitCodes(page.exits)
  );
  return lines.join("\n").trimEnd();
}

/** Every name a command answers to, its aliases included. */
export function commandNames(): string[] {
  return [...Object.keys(PAGES), ...Object.keys(ALIASES), "help"];
}
