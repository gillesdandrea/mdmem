---
name: mdmem-mcp
description: The rules of mdmem's memory_* MCP tools that their descriptions leave out. Use before a memory_write that updates a memory or passes content, and when a memory tool refuses a call or returns a conflict.
---

# mdmem's MCP tools

The `memory_*` tools read and write the project's memory store. `mdmem --skill`
says when to save and recall, and gives the command line's verb for each tool.

## The store

- `store` is optional on every tool: leave it out for the project's store.
  mdmem serves one store; `memory_list` with no arguments gives its id, its
  placement (`home` or `local`), its directory and its index. An unknown id is
  refused, naming the valid one.
- Before the first save there is no store. `memory_list` and `memory_search`
  read it as empty; `memory_read` and `memory_delete` refuse. The first
  `memory_write` creates it: the home store under `~/.mdmem/`, unless the
  project has a local `.mdmem/`. Its result says which.

## Reading

- `memory_read` returns three text blocks: `Store: <id> (<placement>, <path>)`,
  the document, then `version: <token>`. The structured result holds `store`,
  `path`, `content` and `version`. `MEMORY.md` reads as any document; when it
  is missing, the error names `mdmem reindex`.
- `memory_list` with `store`, `path_prefix` or `cursor` gives one line per
  document: path, size, last update. It shows no versions. A long listing ends
  with `next cursor: <cursor>`: pass that as `cursor` for the rest. Without
  `MEMORY.md`, it still lists the memories, then says the index is missing and
  ends with `→ mdmem reindex`, which builds it; the listing writes nothing.
- `memory_search` stems each word of the query and matches it on its own;
  quote words to require them as a phrase. It matches frontmatter values, not
  keys. A memory that does not parse is skipped and named in a warning.

## Writing a memory

`memory_write` takes the memory in one of two forms:

- **Fields:** `description`, `type` and `body`, all three, and `name`, which
  defaults to the path without `.md`. mdmem writes them as valid YAML
  frontmatter, so any character is safe in them. `description` becomes the memory's
  pointer in `MEMORY.md`.
- **`content`:** the whole document, YAML frontmatter then the body, for a
  memory whose frontmatter holds other fields. Frontmatter that is not valid
  YAML is refused with its line and column.

A call that mixes the two forms, or leaves out one of the three fields, is
refused.

The path is `<name>.md` at the top of the store, with the name in kebab-case or
snake_case and equal to the frontmatter's `name`.

**A write replaces the whole document.** It is not an append and not a patch:
every line you leave out is deleted. To update a memory, `memory_read` it, then
pass every field again with the whole updated body.

The result gives the new version, then what the write did to the memory's
pointer in `MEMORY.md`: `pointer added`, `pointer updated` or `unchanged`. On
the write that creates the store, it opens with the store's path and what was
imported into it. A warning in a result is about the store, not the write: the
write landed.

After your own `memory_write`, your harness may report that a file in the store
changed on disk: that is the write you just made, and needs no re-read.

mdmem keeps `MEMORY.md` from the memories, so the tools refuse to write or
delete it.

## Versions: `if_version`

`memory_write` and `memory_delete` require `if_version`:

- `new` for a memory that does not exist yet;
- otherwise the version your latest `memory_read` or `memory_write` of that
  path returned. `memory_list` shows no versions, so `memory_read` a memory
  before you change or delete it.

The call is refused when the version no longer matches: another agent changed
the memory since you read it, or `new` names a memory that exists. The refusal
returns the memory's current content and version, in the text and in the
structured result (`message`, `path`, `content`, `version`). Merge your change
into that content, then write again with that version. For a delete, decide
again from that content.

A version given for a memory that does not exist is refused with a hint to pass
`new`.

## Refusals

A refused call is an error result whose text gives the cause, then the fix:
apply the fix and call again.

Content that looks like it holds a secret, such as an API key, a token, a
private key or a password, is refused, naming its line and kind but never the
value. The store is shared with every agent on the project: save where the
secret is kept, never the secret.

## Checking the store

`memory_check` reports what `mdmem doctor` reports: one line per problem, or
the memory count and no problems, then a `note:` line per note. A problem is a
finding, not a failed call. Fix a memory with `memory_write` or
`memory_delete`, which also bring a stale index up to date. Tell the user about
a wiring problem: its line says how to fix it.

Codex starts the server without `CODEX_HOME`, so `memory_check` from Codex
leaves Codex's user-wide files out unless `CODEX_HOME` is passed to the server.
