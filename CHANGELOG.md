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

### Changed

Scripts that read mdmem's exit status or its error text see these changes:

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
- **`-V` is the version flag in help.** `-v` still prints the version until
  1.0, but help no longer lists it.

`mdmem doctor` still exits 1 on a problem, and `mdmem hook` still always
exits 0.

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
