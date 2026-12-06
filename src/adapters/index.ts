import { existsSync } from "node:fs";

import { HOOK_AGENTS } from "../core/hook.ts";
import type { HookAgent } from "../core/hook.ts";
import { RefusalError } from "../core/refusal.ts";
import { which } from "../core/which.ts";
import type { Adapter, AdapterContext, AdapterFor } from "./adapter.ts";
import { bobAdapter } from "./bob.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { codexAdapter } from "./codex.ts";

// Keyed by agent, each key checked against its adapter's id.
const ADAPTERS: { readonly [K in HookAgent]: AdapterFor<K> } = {
  "claude-code": claudeCodeAdapter,
  bob: bobAdapter,
  codex: codexAdapter,
};

/** The supported agents, in HOOK_AGENTS' order: only those with session-start hooks (ADR 0003). */
const REGISTRY: readonly Adapter[] = HOOK_AGENTS.map((id) => ADAPTERS[id]);

export function listAdapters(): readonly Adapter[] {
  return REGISTRY;
}

export function getAdapter(id: string): Adapter | undefined {
  const agent = HOOK_AGENTS.find((known) => known === id);
  return agent === undefined ? undefined : ADAPTERS[agent];
}

/** Other names an agent answers to on the wiring commands' command lines: `claude`, the brick convention's name for Claude Code. */
const AGENT_ALIASES: Readonly<Record<string, HookAgent>> = {
  claude: "claude-code",
};

/** The adapter named `name` on a wiring command's command line: its id or an alias. */
export function adapterNamed(name: string): Adapter | undefined {
  return getAdapter(AGENT_ALIASES[name] ?? name);
}

export function adapterIds(): string[] {
  return REGISTRY.map((a) => a.id);
}

/** Every name a wiring command takes for an agent: each id, then each alias. */
export function agentNames(): string[] {
  return [...adapterIds(), ...Object.keys(AGENT_ALIASES)];
}

/** The refusal of an agent id no adapter has, naming the known ones. */
export function unknownAgent(
  id: string,
  known: readonly string[] = adapterIds()
): RefusalError {
  return new RefusalError(`unknown agent "${id}"`, {
    code: "usage",
    hint: `Name one of the known agents: ${known.join(", ")}.`,
  });
}

/** An agent is found on this machine when its command is on PATH or its config directory, where the environment puts it, exists. */
function isFound(
  adapter: Adapter,
  ctx: Pick<AdapterContext, "env" | "home">
): boolean {
  return (
    which(adapter.command, ctx.env.PATH ?? "") !== null ||
    existsSync(adapter.configDir(ctx))
  );
}

/** The supported agents split into those found on this machine and the rest, each in registry order: what `--all` wires. */
export function findAdapters(ctx: Pick<AdapterContext, "env" | "home">): {
  found: Adapter[];
  notFound: Adapter[];
} {
  const found: Adapter[] = [];
  const notFound: Adapter[] = [];
  for (const adapter of REGISTRY) {
    if (isFound(adapter, ctx)) {
      found.push(adapter);
    } else {
      notFound.push(adapter);
    }
  }
  return { found, notFound };
}
