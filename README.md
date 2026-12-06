# mdmem

One memory per project, shared by your coding agents.

mdmem gives Claude Code, Codex CLI and IBM Bob the same memory. What one agent
learns about a project, the others know in their next session, in every
worktree. Memories are Markdown files in Claude Code's format, kept in your
home directory or committed with the project.

## Install

mdmem needs Node 22 or later.

```bash
npm install -g @gillesdandrea/mdmem
mdmem setup claude codex
```

Name the agents you use, separated by spaces: `claude`, `codex`, `bob`.
`mdmem setup` sets them up once, for every project. With no agent named, it
lists the agents it finds on your machine and changes nothing. Keep `mdmem` on
your PATH, because the agents run it. Codex asks you to review mdmem's hooks at
its next interactive start, and has no memory until you do.

To update mdmem to the latest release:

```bash
npm install -g @gillesdandrea/mdmem@latest
```

An update needs no new `setup`: the agents run the `mdmem` on your PATH.

## Try it

Start a new session in your agent, in any project, and ask:

> What is your memory system?

It should describe mdmem. Then give it something to keep:

> Remember that I want a short summary at the end of each task.

Open a new session, or another agent, in the same project and ask:

> What do you remember about me and this project?

## What it does

- **One store per project.** A store is a directory of Markdown memories with
  an index, `MEMORY.md`. A repository shares one store with its worktrees and
  subdirectories. Outside git, the project is the directory you work in.
- **Recall.** Each session starts with the index and the rules for saving.
  Before each prompt, the agent is pointed at the memories that changed or bear
  on the prompt.
- **Saving.** Agents save through mdmem's MCP server. It refuses a write over a
  version the agent has not read, so two agents do not overwrite each other.
- **No setup per project.** The first save creates the store in `~/.mdmem/`.
  If Claude Code already kept memories for the project, mdmem imports them
  then. `mdmem import claude` imports them at any time, even when Claude
  Code is not enabled.

## What `setup` changes

`mdmem setup` adds mdmem's hooks, its MCP server and a skill stub to the
user-wide files of each agent you name:

| Agent | Hooks and server | Skill stub |
|---|---|---|
| Claude Code | `~/.claude/settings.json`, `~/.claude.json` | `~/.claude/skills/mdmem/SKILL.md` |
| Codex CLI | `~/.codex/hooks.json`, `~/.codex/config.toml` | `~/.agents/skills/mdmem/SKILL.md` |
| IBM Bob | `~/.bob/settings/settings.json`, `~/.bob/settings/mcp.json` | `~/.bob/skills/mdmem/SKILL.md` |

The stub tells the agent to run `mdmem --skill`, which prints the guide of the
installed mdmem. `setup` also turns Claude Code's own auto memory off on the
whole machine, because that memory and the store would compete. Codex's own memory
stays on.

`mdmem setup codex --dry-run` shows what it would change,
`mdmem setup --check` reports what is missing in every agent it finds, and
`mdmem setup codex --remove` removes exactly what `setup` added and leaves your
memories. `mdmem setup --snippet` prints a line to add to a repository's
`AGENTS.md`. `mdmem enable` and `mdmem disable` still work, for the hooks and
the server alone. The entries and each agent's rules are in the
[reference](docs/reference.md#setup).

## Share with your team

The store in your home directory is shared by your agents, not by your
teammates. `mdmem store local` moves it to `.mdmem/` in the repository. Commit
that directory and your teammates get the memories with the code. See
[Sharing mdmem with a team](docs/team.md).

## When it does not work

Run `mdmem status` in the project. It shows the store and each agent's wiring,
and each warning says how to fix what it reports. It exits 3 when no agent is
wired here, in either scope. If an agent still has no
memory, see [Troubleshooting](docs/troubleshooting.md).

## More

- [Reference](docs/reference.md): the store, the memory format, every command,
  each agent's wiring, the MCP tools and consolidation.
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md): running mdmem from a checkout, and
  releasing.

## License

[MIT](LICENSE) © Gilles d'Andrea
