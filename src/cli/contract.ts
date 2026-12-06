import type { ParseArgsOptionsConfig } from "node:util";

import { EXIT_CODES } from "../core/exit-codes.ts";
import type { ExitSlug } from "../core/exit-codes.ts";
import { ALIASES, commandExits } from "./help.ts";
import { COMMAND_LINES, DIR_FLAG, HELP_FLAGS, takesDir } from "./parse.ts";
import type { CommandLine } from "./parse.ts";
import { versionInfo } from "./version.ts";

/**
 * `mdmem --contract` (brick CLI convention, rule G6), schema mdmem.contract/1 in
 * docs/schemas/. Every part is read from a table the CLI itself runs on, so the
 * contract cannot say what the CLI does not do: the commands, their options,
 * arguments and the values those take, writes and schema ids from
 * `COMMAND_LINES`, which the parser reads; whether -C applies to each from
 * `takesDir`, which the CLI reads; the aliases and each command's exits from the
 * help pages; the exit codes from `EXIT_CODES`, which sets every exit status;
 * the guides from `--skill list`.
 */

interface Flag {
  names: string[];
  value: boolean;
  values: readonly string[];
}

/** A guide as `mdmem --skill list` gives it. */
export interface SkillGuide {
  topic: string | null;
  command: string;
  description: string;
}

function flags(line: CommandLine): Flag[] {
  return Object.entries(line.options as ParseArgsOptionsConfig).map(
    ([name, option]) => ({
      names: [`--${name}`],
      value: option.type === "string",
      values: line.values?.[name] ?? [],
    })
  );
}

/** The slug of each non-zero exit of `command`: a usage error, then those its page lists; none for one that always exits 0. */
function exits(command: string): ExitSlug[] {
  const page = commandExits(command);
  if (page === undefined) {
    throw new Error(`mdmem ${command} has no help page`);
  }
  return page === "always-0" ? [] : ["usage", ...page];
}

/** The contract's fields after its schema id, with `skills` the guides `--skill list` gives. */
export function contract(
  skills: readonly SkillGuide[]
): Record<string, unknown> {
  const { version, commit, built } = versionInfo();
  const commands = Object.entries(COMMAND_LINES as Record<string, CommandLine>)
    .filter(([name]) => !Object.hasOwn(ALIASES, name))
    .map(([name, line]) => ({
      name,
      aliases: Object.keys(ALIASES).filter((alias) => ALIASES[alias] === name),
      writes: line.writes,
      schemas: line.schemas,
      exits: exits(name),
      takes_dir: takesDir(name),
      arguments: {
        min: line.positionals.min,
        max: Number.isFinite(line.positionals.max)
          ? line.positionals.max
          : null,
        values: line.positionals.values ?? [],
      },
      flags: flags(line),
    }));
  return {
    name: "mdmem",
    version,
    commit,
    built,
    flags: [
      { names: [DIR_FLAG], value: true, values: [] },
      { names: ["--json"], value: false, values: [] },
      {
        names: [...HELP_FLAGS].toSorted((a, b) => a.length - b.length),
        value: false,
        values: [],
      },
    ],
    commands,
    error_schema: "mdmem.error/1",
    exit_codes: Object.entries(EXIT_CODES).map(([slug, { code, meaning }]) => ({
      code,
      slug,
      meaning,
    })),
    skills,
    next: [],
  };
}
