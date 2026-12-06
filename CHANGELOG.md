# Changelog

All notable changes to mdmem are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`mdmem --skill`** prints a guide for agents as a complete `SKILL.md`:
  when to save and recall memories, the command and the MCP tool for each
  task (`mdmem add` and `memory_write`, `mdmem doctor` and `memory_check`),
  how `--force` and `if_version` guard an overwrite, and what to leave to the
  user. The guide is compiled into mdmem and prints in any directory. The
  last line of `mdmem --help` points agents to it.
- **`--json` on `status`, `doctor`, `list`, `search` and `store list`.** Each
  prints one JSON object on one line, its schema id first (`mdmem.status/1`,
  `mdmem.doctor/1`, `mdmem.list/1`, `mdmem.search/1`, `mdmem.store.list/1`).
  Listings hold their entries in `items`. `doctor` and `status` give their
  verdict as `outcome` and keep their exit codes. The JSON Schema of each is in
  `docs/schemas/`.
- **`--json` on every other command that prints a result:** `store`,
  `store local`, `store home`, `import claude`, `add`, `read`, `path`,
  `reindex`, `enable`, `disable` and `setup`, its `--check` included. Their
  schema ids are `mdmem.store/1`, `mdmem.store.local/1`, `mdmem.store.home/1`,
  `mdmem.import/1`, `mdmem.add/1`, `mdmem.read/1`, `mdmem.path/1`,
  `mdmem.reindex/1`, `mdmem.enable/1`, `mdmem.disable/1` and `mdmem.setup/1`.
  Under `--json` a command's warnings are fields of the object, not lines on
  stderr. `setup --check` gives `outcome` `outdated` and still exits 1.
  `store local` lists `git add .mdmem` in `next`, and `import claude`
  lists `mdmem consolidate` and `mdmem enable claude`, as their text ends.
- **`--json` on `delete`, `version` and `--skill list`.** Their schema ids are
  `mdmem.delete/1`, `mdmem.version/1` and `mdmem.skill.list/1`. `--version`
  and `-V` take `--json` as `version` does; run from source, `commit` and
  `built` are `null`. `consolidate`, `edit`, and `--skill` with a guide refuse
  `--json` as a usage error that gives the reason: they print a prompt, open
  an editor, or print a guide, none of which is a result. `docs/reference.md`
  explains each.
- **Next steps.** A result that leaves work to do ends its text with
  `→ <command>` lines and lists them in `next` under `--json`: `list` without
  an index, `doctor` and `status` findings that one mdmem command fixes,
  `status` with no agent wired, `store local` with the store not ignored by
  git, and `import claude` after a merge or with Claude Code not enabled.
- **`mdmem setup <agent>…`** sets up the agents named in one command: the
  hooks and the MCP server that `mdmem enable` adds, and a skill stub that
  tells the agent to run `mdmem --skill`. It prints each agent's hooks and skill as `created`,
  `updated`, `unchanged` or `foreign`. `--check` reports what is missing and
  exits 1 until everything is current, `--remove` takes it out, `--dry-run`
  shows what would change, `--project` uses the repository's files, and
  `--snippet` prints a line for a repository's `AGENTS.md`. The MCP server is
  always installed; `--mcp` is accepted and changes nothing. `mdmem enable` and
  `mdmem disable` still work.
- **`-C <dir>`** before a command runs it as if mdmem had been started in
  `<dir>`, so `mdmem -C ~/src/other status` works from any directory. A
  directory that does not exist exits 2 and names it. `hook` and `mcp` refuse
  `-C`: the agent starts them in its project.
- **`mdmem ls`** runs `mdmem list`. The top-level help shows each alias on its
  command's line: `list, ls` and `delete, rm`.
- **`mdmem --skill mcp`** prints the rules of the MCP tools: whole-document
  writes, `if_version`, conflicts, refusals and what each tool returns.
  `mdmem --skill list` lists each guide's command with its description. An
  unknown topic exits 3, and its hint names `mdmem --skill list`.
- **The MCP server sends `instructions`.** In 598 characters they say what
  the tools are for, when the command line is the better route, and which
  command prints each guide. Claude Code and Codex read them.
- **`mdmem --contract`** prints mdmem's command line as one JSON object,
  `mdmem.contract/1`, for a program that checks it: the version and commit,
  each command with its aliases, flags, argument count, the values its
  arguments take (such as the agents' names), whether it writes, whether it
  takes `-C`, its schema ids and exit slugs, the exit-code table, and the
  guides `mdmem --skill list` gives. Its JSON Schema is in `docs/schemas/`,
  beside `mdmem.error.1.json`, the shape of an error under `--json`.

### Changed

- **Claude Code is `claude`**, as in every brick: `mdmem setup claude codex`,
  `mdmem import claude`, `mdmem consolidate --agent claude`. Every output names
  it `claude`: text, help, `--contract`, and the `id` field of
  `mdmem.status/1`, `mdmem.enable/1` and `mdmem.disable/1`. A script that
  matched `"claude-code"` there now matches `"claude"`; the schema ids keep
  their version, since the field keeps its name and type. The hooks that
  `setup` and `enable` write still run `mdmem hook claude-code <part>`, which
  every release runs, so installed wiring stays current.

Scripts that read mdmem's exit status or its error text see these changes:

- **`mdmem setup` needs the agents named.** Run `mdmem setup claude codex`,
  with the agents separated by spaces, where you ran `mdmem setup`. With no
  agent named, `setup`, `setup --remove` and `setup --dry-run` exit 2, change
  nothing, and list the agents found on this machine. `setup --check` with no
  agent named still reports every agent found. When no agent is wired,
  `mdmem status` suggests `mdmem setup <agent>…`.
- **Usage errors exit 2, not 1.** An unknown command, option or argument, a
  missing argument and a bad value all exit 2, and nothing is done. An unknown
  option no longer prints Node's wording; the error names the option, the
  command and the nearest valid name.
- **A memory or store that does not exist exits 3, not 1.** For example,
  `mdmem read gone`, or `mdmem path` before the first save.
- **`mdmem status` exits 3 where no agent is wired** in either scope. It
  exited 0 everywhere before.
- **Bare `mdmem` prints its help on stderr and exits 2.** `mdmem --help`,
  `-h` and `mdmem help` still print it on stdout and exit 0.
- **An error is two lines:** the cause after `mdmem:`, then the fix after
  `hint:`. With `--json` on the command line, it is one JSON line on stderr
  with a `code` such as `usage` or `not-found`.
- **Commands that took no options now refuse one.** `mdmem status --x` and
  `mdmem path extra` used to ignore the extra argument.
- **`mdmem edit` with an editor set refuses without a terminal** and exits 2,
  naming `mdmem add --force`. An agent's run no longer hangs in the editor.
  With no editor set, it still prints the memory's path and exits 0, and now
  says on stderr to edit the file, then run `mdmem reindex`.
- **Each command's `--help` lists its exit codes.**
- **`mdmem --version` names the build.** It prints the commit and the build
  date after the version: `mdmem <version> (<commit> <date>)`. A build
  from a source tree without git prints `unknown` for the commit. A script
  that compares the whole line with `mdmem <version>` must match its start
  instead.
- **`mdmem list` writes nothing.** In a store with no index, it used to build
  one; now it says the store has no index and ends with `→ mdmem reindex`.
- **`mdmem read MEMORY.md` and `memory_read` of `MEMORY.md` write nothing.**
  In a store with no index, they used to build one; now they fail with
  `not-found` (exit 3 for `read`, an error result for `memory_read`): the
  message says the store has no index, and the hint is to run `mdmem reindex`.
- **`memory_list` writes nothing.** Listing a store's documents with no index
  used to build one. Now it lists the memories, then a line saying the store
  has no index, then `→ mdmem reindex`; `MEMORY.md` is no longer listed until
  it exists.
- **Some results gain a last line.** `mdmem status`, `doctor`, `store local`
  and `import claude` may end with `→ <command>` lines. The sentence that
  `import claude-code` printed when Claude Code is not enabled no longer names
  the command; its last line does.

`mdmem doctor` still exits 1 on a problem, and `mdmem hook` still always
exits 0.

The MCP tool descriptions are shorter. Each holds what a call needs, and
`mdmem --skill mcp` holds the rest. The six descriptions went from 4,079 to
1,247 characters (`memory_write`'s from 1,924 to 241), and `tools/list` from
9,664 to 6,554 bytes. IBM Bob loads every tool definition at the start of each
session, so each Bob session saves that much.

### Deprecated

- **`claude-code`, the former name of `claude`**, works until 1.0 wherever
  `claude` does: `setup`, `enable`, `disable`, `hook`, `import`,
  `consolidate --agent` and the MCP prompt `consolidate`. Help lists it under
  the agents.

### Removed

A script that runs either of these gets exit 2 and a hint naming the
replacement:

- **`mdmem -v`.** Run `mdmem -V` or `mdmem --version` for the version.
- **`mdmem check`.** Run `mdmem doctor`, which runs the same check. The MCP
  tool keeps its name, `memory_check`.

## [0.4.0] - 2026-12-01

### Added

- **`mdmem import claude-code`** imports the memories Claude Code kept for
  the project, whether or not Claude Code is enabled for mdmem. It creates the
  store when there is none, keeps the store's version of a file both hold,
  and imports again on every run.

### Changed

- **`memory_write` takes the memory as `description`, `type` and `body`.**
  mdmem writes them as valid YAML frontmatter, so a colon, quote or backtick
  in a description no longer breaks the file. `name` is optional and defaults
  to the path without `.md`. Passing the whole document as `content` still
  works, and a quoting mistake in it is now refused with how to fix it.
- **A pointer over 150 characters is no longer a problem.** `mdmem doctor`
  and `memory_check` stopped reporting it. The limit was a guideline from
  Claude Code, which its own memories do not follow. The index as a whole
  keeps its 9,500-character limit, the size a session-start hook can inject.
- **A YAML error in a memory's frontmatter fits on one line and gives the
  line of the file.** It used to quote the offending lines below it, and to
  count from the line after the opening `---`, one less.
- **A refusal of a memory's name says how to fix it.** It names the
  file-name form to use, or the name to set.

## [0.3.0] - 2026-11-24

0.3.0 is the first release of mdmem, on npm as `@gillesdandrea/mdmem`. It
needs Node 22 or later.

### Added

- **One memory per project**, shared by Claude Code, Codex CLI and IBM Bob:
  Markdown memories in Claude Code's format, with an index, `MEMORY.md`. A
  repository shares one store with its worktrees.
- **`mdmem enable --all`** wires the agents found on the machine, once, for
  every project. `--project` wires one repository instead, in files to commit.
  `mdmem disable` removes exactly what `enable` added.
- **The store** is created by the first save, in `~/.mdmem/`.
  `mdmem store local` moves it into the repository, to commit with the code.
- **Recall.** A session starts with the memory protocol and the index.
  `mdmem enable` wires the per-prompt hook: before each prompt, the agent gets
  pointers to the memories that changed and to up to 5 that bear on the prompt.
- **An MCP server** the agents save through: `memory_list`, `memory_read`,
  `memory_write`, `memory_delete`, `memory_search` and `memory_check`. A write
  needs the version from the agent's last read, so two agents do not overwrite
  each other.
- **Search by words**, stemmed, best match first, with `memory_search` and
  `mdmem search`. Quotes require an exact phrase.
- **Import.** A new store imports Claude Code's memories of the project.
  `enable` turns Claude Code's own auto memory off, which would compete with
  the store.
- **Commands for the shell:** `mdmem add`, `read`, `edit`, `delete`, `list`,
  `search`, `reindex` and `path`.
- **`mdmem status` and `mdmem doctor`** show and check the store and each
  agent's wiring. Each problem says how to fix it.
- **`mdmem consolidate`** prints a prompt that has an agent merge, correct and
  prune the store.

The [reference](docs/reference.md) describes each of these.

[Unreleased]: https://github.com/gillesdandrea/mdmem/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/gillesdandrea/mdmem/releases/tag/v0.4.0
[0.3.0]: https://github.com/gillesdandrea/mdmem/releases/tag/v0.3.0
