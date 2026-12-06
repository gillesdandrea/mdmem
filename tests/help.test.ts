import { describe, expect, test } from "bun:test";

import { commandHelp, topLevelHelp } from "../src/cli/help.ts";
import { COMMAND_LINES, takesDir } from "../src/cli/parse.ts";
import type { CommandName } from "../src/cli/parse.ts";

/** Rule E5: every flag, and every value it accepts, appears in the help of the command that takes it. */
describe("each command's help names every flag its parser accepts", () => {
  const commands = Object.keys(COMMAND_LINES) as CommandName[];

  for (const command of commands) {
    const line: {
      options: Record<string, unknown>;
      values?: Record<string, readonly string[]>;
    } = COMMAND_LINES[command];

    test(`mdmem ${command} --help`, () => {
      const page = commandHelp(command);
      expect(page, `no help page for ${command}`).toBeDefined();
      const lines = (page ?? "").split("\n");
      for (const option of Object.keys(line.options)) {
        // A flag has its own row in an Options section, where its meaning is.
        const row = lines.find((text) =>
          new RegExp(`^ {2}--${option}(?= |$)`, "u").test(text)
        );
        expect(
          row,
          `--${option} has no row on ${command}'s page`
        ).toBeDefined();
        for (const value of line.values?.[option] ?? []) {
          expect(
            page,
            `--${option}'s value ${value} is not on ${command}'s page`
          ).toMatch(new RegExp(`(?<![\\w-])${value}(?![\\w-])`, "u"));
        }
      }
      const usage = lines[0] ?? "";
      if (takesDir(command)) {
        expect(usage, `-C is not in ${command}'s usage line`).toStartWith(
          "Usage: mdmem [-C <dir>] "
        );
      } else {
        expect(usage).not.toContain("-C");
      }
    });
  }

  test("the root help names the options taken before the command", () => {
    const rows = topLevelHelp().split("\n");
    for (const flag of [
      "-C <dir>",
      "-h, --help",
      "-V, --version",
      "--skill",
      "--contract",
    ]) {
      expect(
        rows.some((row) => row.startsWith(`  ${flag} `)),
        flag
      ).toBe(true);
    }
  });
});
