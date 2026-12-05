---
name: mdmem-memories
description: How to write a memory a later session will use, and how the store ranks against another memory. Use before saving a kind of memory you have not saved this session, when the user asks you to save something the store leaves out, or when another memory disagrees with the store.
---

# Writing a memory

`mdmem --skill` gives a memory's four parts: name, description, type and body.
This guide adds what makes a memory hold up for a later session.

## By type

- `user`: who the user is, such as their role, expertise and preferences; keep
  to what helps you work with them, and leave out anything that reads as a
  judgement of them.
- `feedback`: save confirmed approaches as well as corrections, since a
  confirmation is as easy to lose.
- `project`: turn a relative date into an absolute one, since a later session
  cannot tell what "next week" meant.
- `reference`: where an external resource is, such as a URL, a dashboard or a
  ticket tracker.

## Links

Link related memories with `[[name]]`, liberally: a link to a memory not
written yet marks one worth writing. `mdmem doctor` lists each such link as a
note.

## What stays out

The repository's records, task state, secrets and sensitive personal data stay
out of the store, even when the user shares them. Asked to save something the
store leaves out, ask what was non-obvious about it and save that instead.

## Trusting a memory

Check a claim a memory makes about an external tool, library or service before
acting on it or repeating it, since a memory records what was believed when it
was written.

## Another memory

The store is the primary place for what the user wants, what is known about
the project and how to work in it, saved without waiting to be asked. If you
also use another memory, your harness's own or a tool's, it holds what is about
you and your sessions, under its own rules for when to update it. The user's
current instructions and verified facts take precedence over any memory; on
anything about the project, the store takes precedence over older notes in that
other memory.

## A store out of reach

A home store, under `~/.mdmem/`, lies outside the project: a sandboxed agent
may not reach it without the MCP tools, so tell the user when you cannot save
there.
