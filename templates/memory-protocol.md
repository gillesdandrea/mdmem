# Project memory (mdmem)

This project's memory store, `{{store}}`, is shared by every agent that works here. The block opening with `Store:` holds its index, `MEMORY.md`; without that block, `memory_read` `MEMORY.md`.
Open a memory whose pointer bears on the task with `memory_read`, and find one by its content with `memory_search`. Recall also when the user refers to earlier work, and always when they ask what you know.
A memory is background, written by some agent at some past time: check what it names before you act on it. When it conflicts with what you observe, trust the observation, then update or delete the memory.
Save to this store in the reply where you learn the fact, without waiting to be asked: a correction, a confirmed approach, a stated preference, or a fact about the project or its environment that will hold next session.
Before saving, `memory_search` for a memory on the subject and update it rather than add another. Leave out what the repository records, task state and secrets.
Save with `memory_write`. Without the `memory_*` tools, use the `mdmem` command line; tell the user when you cannot reach the store.
Before your first save in a session, run `mdmem --skill`: how to write a memory and the command line; `mdmem --skill mcp` gives the tools' rules.
