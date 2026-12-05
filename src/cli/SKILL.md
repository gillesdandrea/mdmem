---
name: mdmem
description: Save and recall the project's shared memory with mdmem, through its MCP tools or its command line. Use when the user corrects you, confirms an approach or states a preference; when you learn a fact about the project that will hold next session; when the user refers to earlier work or asks what you know; or when an mdmem command or memory tool refuses.
---

# mdmem

mdmem keeps one memory store per project: a directory of Markdown memories, one
fact per file, and `MEMORY.md`, the index, with one pointer per memory. Every
agent on the project reads and writes the same store. Where mdmem is wired, a
hook gives you the index at session start and the `memory_*` MCP tools are in
your tool list.

## MCP tools or command line

Use the MCP tools when you have them, and the command line otherwise. Both reach
the same store and run the same checks. Their verbs differ: the tools keep the
names of Claude Code's memory tools.

| Task | Command line | MCP tool |
|---|---|---|
| Read the index | `mdmem list` or `ls` | `memory_read` of `MEMORY.md` |
| Find memories by content | `mdmem search <word>` | `memory_search` |
| Read a memory | `mdmem read <name>` | `memory_read` |
| Save a new memory | `mdmem add` | `memory_write`, `if_version` `new` |
| Update a memory | `mdmem add --force` | `memory_write`, the version read |
| Delete a memory | `mdmem delete <name>` | `memory_delete`, the version read |
| Check the store | `mdmem doctor` | `memory_check` |
| Locate the store | `mdmem path` | `memory_list` |

## Overwriting: `--force` and `if_version`

Write over a memory only after reading it, and write it whole: a save replaces
the entire memory.

- **Command line.** `mdmem add` refuses a name that exists. `--force` replaces
  the memory with no check that another agent changed it since you read it. Run
  `mdmem read <name>`, then at once `mdmem add --force` with every field and the
  whole updated body.
- **MCP.** `memory_write` and `memory_delete` require `if_version`: `new` for a
  memory that does not exist yet, else the version your latest `memory_read` or
  `memory_write` of that path returned. `mdmem --skill mcp` gives the rest:
  conflicts, refusals and what each tool returns.

## Save

Save in the reply where you learn the fact: a session can end at any turn.

- A correction, a confirmed approach or a stated preference.
- A fact about the project or its environment that will hold next session.

Keep to what the repository does not record: its code, conventions, git history
and instruction files already reach the next session. Task state stays in the
task. Secrets are refused, and sensitive personal data stays out.

Before saving, search for a memory on the same subject (`mdmem search <word>`
or `memory_search`) and update it rather than add a second.

A memory has four parts:

- **name**: kebab-case and unique in the store; the file is `<name>.md`.
- **description**: one specific line. It becomes the memory's pointer in the
  index, and decides whether a later session opens the memory.
- **type**: `user` (who the user is), `feedback` (how they want you to work),
  `project` (goals, constraints and decisions the code does not record) or
  `reference` (where an external resource is).
- **body**: the fact. For `feedback` and `project`, the rule, then a `**Why:**`
  line and a `**How to apply:**` line. Link a related memory with `[[name]]`.

On the command line, the body comes from `--body` or from stdin:

`mdmem add --type feedback --name short-summaries --description "End a task with a few lines, not a recap of the diff" --body "State what changed and what is left."`

Over MCP, pass `description`, `type` and `body` to `memory_write` at the path
`<name>.md`; mdmem writes the frontmatter. `mdmem --skill memories` gives the
rest: each type's details, links, and how the store ranks against another memory.

## Recall

- At session start, read the index unless a hook gave it: `mdmem list`, or
  `memory_read` of `MEMORY.md`.
- Open each memory whose pointer bears on the task.
- Recall when the user refers to earlier work, and always when they ask what you
  know.
- When an answer comes from a memory, name its path in the store, so the user
  can open or correct it. `mdmem path` prints the store's directory.
A memory is background, written by some agent at some past time. Before acting
on one, check that the file, function or flag it names still exists. When it
conflicts with what you observe, trust the observation, then update or delete
the memory.

## What belongs to the user

Run these when the user asks for them:

- `mdmem setup` installs mdmem in agents: the hooks, the MCP server and a stub
  of this skill. `mdmem setup --check` reports what is missing; `--remove`
  takes it out. `mdmem enable` and `mdmem disable` wire or unwire the hooks
  and the server alone. When your session has no index and no `memory_*`
  tools, tell the user that `mdmem setup` installs them.
- `mdmem store local` and `mdmem store home` move the store into the repository
  or out of it.
- `mdmem import claude-code` copies Claude Code's own memories into the store.
- `mdmem consolidate` prints a prompt for a pass that merges, corrects and
  prunes the whole store. Asked for a consolidation, follow that prompt, or the
  MCP prompt `consolidate`.

## Errors and exit codes

An error prints its cause on stderr after `mdmem:`, then the fix on a `hint:`
line. Run the fix. The exit status says why a command stopped; 0 is done:

| Exit | Code | Meaning |
|---|---|---|
| 1 | `failed` | mdmem could not do it, for a reason the message gives |
| 1 | `refused` | refused: it would damage the store or lose someone's work |
| 1 | `conflict` | the memory changed while the command ran, so it was left as is |
| 1 | `problems` | the check found a problem |
| 1 | `outdated` | setup --check: a part setup installs is missing or out of date |
| 2 | `usage` | the command line is wrong, so nothing was done |
| 3 | `not-found` | the memory or the store named does not exist |
| 3 | `not-set-up` | mdmem is not set up here: no agent is wired in any scope |

On `conflict`, read the memory again, merge your change into it, and save
again. `mdmem status` exits 3 with `not-set-up` where no agent is wired: the
command line still works there.

## JSON results and next steps

With `--json`, every command whose `--help` lists it, such as `status`, `add`,
`delete`, `setup --check` or `--skill list`, prints one JSON object on one line,
its `schema` first, such as `mdmem.status/1`. A listing holds its entries in
`items`, with `incomplete` and its `reason`. Every field is present, `null` when
it has no value. A negative verdict is still a result: its `outcome`,
`problems`, `outdated` or `not-set-up`, is the slug of the exit code.

A result that leaves work to do ends its text with `→ <command>` lines and lists
the same commands in its JSON `next`. Run them in order, and leave to the user
those that belong to the user.

## Syntax

The installed mdmem is the authority on syntax: `mdmem --help` lists the
commands, and `mdmem add --help` shows one command's options, an example and its
refusals. To reach another project's store, put `-C <dir>` before the command,
as in `mdmem -C <dir> status`; `hook` and `mcp` refuse it.

`mdmem --skill mcp` prints the MCP tools' rules; `mdmem --skill list` lists
every guide.
