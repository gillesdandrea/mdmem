import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXIT_CODES } from "../src/core/exit-codes.ts";

/**
 * The exit codes and the error form of the brick CLI convention (rules A3, A4,
 * A6, D1 to D4, D6, E2, F5), seen from outside: the CLI runs as a process in a
 * temporary project with a temporary HOME.
 */

const CLI = join(import.meta.dir, "..", "src", "cli", "index.ts");

let root = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "mdmem-exit-")));
  await mkdir(join(root, "home"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}): Record<string, string> {
  const { VISUAL: _visual, EDITOR: _editor, ...rest } = process.env;
  return {
    ...rest,
    HOME: join(root, "home"),
    CLAUDE_CONFIG_DIR: join(root, "claude-config"),
    CODEX_HOME: join(root, "codex-home"),
    ...extra,
  } as Record<string, string>;
}

function run(args: string[], extra: Record<string, string> = {}) {
  const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: root,
    env: env(extra),
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

/** Run the CLI with a terminal on stdin, and stdout and stderr captured in files. */
async function runOnTerminal(args: string[], extra: Record<string, string>) {
  const out = join(root, "terminal.out");
  const err = join(root, "terminal.err");
  const proc = Bun.spawn(
    [
      "sh",
      "-c",
      'exec "$@" >"$OUT" 2>"$ERR"',
      "sh",
      process.execPath,
      CLI,
      ...args,
    ],
    { cwd: root, env: env({ ...extra, OUT: out, ERR: err }), terminal: {} }
  );
  await proc.exited;
  proc.terminal?.close();
  return {
    code: proc.exitCode,
    out: await readFile(out, "utf-8"),
    err: await readFile(err, "utf-8"),
  };
}

describe("usage errors exit 2 in mdmem's own form", () => {
  test("an unknown option names itself and the command, and points to the command's help", () => {
    const enable = run(["enable", "codex", "--global"]);
    expect(enable.code).toBe(2);
    expect(enable.out).toBe("");
    expect(enable.err).toBe(
      "mdmem: unknown option --global for mdmem enable\nhint: Run `mdmem enable --help` for its options.\n"
    );
    for (const command of ["disable", "add", "consolidate"]) {
      const result = run([command, "--bogus"]);
      expect(result.code).toBe(2);
      expect(result.err).toBe(
        `mdmem: unknown option --bogus for mdmem ${command}\nhint: Run \`mdmem ${command} --help\` for its options.\n`
      );
    }
  });

  test("an unknown option close to a valid one names the valid one", () => {
    const add = run(["add", "--forse"]);
    expect(add.code).toBe(2);
    expect(add.err).toBe(
      "mdmem: unknown option --forse for mdmem add\nhint: Did you mean --force? Run `mdmem add --help` for its options.\n"
    );
  });

  test("a command that takes no option refuses one, and a command refuses an argument it does not take", () => {
    const status = run(["status", "--bogus"]);
    expect(status.code).toBe(2);
    expect(status.err).toBe(
      "mdmem: unknown option --bogus for mdmem status\nhint: Run `mdmem status --help` for its options.\n"
    );
    const path = run(["path", "extra"]);
    expect(path.code).toBe(2);
    expect(path.err).toBe(
      'mdmem: unexpected argument "extra" for mdmem path\nhint: Run `mdmem path --help` for its arguments.\n'
    );
  });

  test("a missing argument names the form that has it", () => {
    const read = run(["read"]);
    expect(read.code).toBe(2);
    expect(read.err).toBe(
      "mdmem: mdmem read needs a memory's name\nhint: Run `mdmem read <name>`.\n"
    );
  });

  test("an unknown command names the nearest one", () => {
    const unknown = run(["stauts"]);
    expect(unknown.code).toBe(2);
    expect(unknown.out).toBe("");
    expect(unknown.err).toBe(
      'mdmem: unknown command "stauts"\nhint: Did you mean status? Run `mdmem --help` for the commands.\n'
    );
  });

  test("-v and check, removed in 0.5.0, are refused with the name that replaced each", () => {
    for (const args of [["-v"], ["-C", root, "-v"], ["help", "-v"]]) {
      const version = run(args);
      expect([args, version.code, version.out, version.err]).toEqual([
        args,
        2,
        "",
        "mdmem: unknown option -v\nhint: Run `mdmem -V` for the version.\n",
      ]);
    }
    for (const args of [["check"], ["check", "--help"], ["help", "check"]]) {
      const check = run(args);
      expect([args, check.code, check.out, check.err]).toEqual([
        args,
        2,
        "",
        'mdmem: unknown command "check"\nhint: Run `mdmem doctor`, which replaced check.\n',
      ]);
    }
    expect(JSON.parse(run(["check", "--json"]).err)).toEqual({
      schema: "mdmem.error/1",
      error: {
        code: "usage",
        message: 'unknown command "check"',
        hint: "Run `mdmem doctor`, which replaced check.",
      },
    });
  });

  test("under --json, a usage error is one JSON line on stderr and stdout is empty", () => {
    const result = run(["--json", "add", "--forse"]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err.endsWith("\n")).toBe(true);
    expect(result.err.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.err)).toEqual({
      schema: "mdmem.error/1",
      error: {
        code: "usage",
        message: "unknown option --forse for mdmem add",
        hint: "Did you mean --force? Run `mdmem add --help` for its options.",
      },
    });
  });
});

describe("mdmem hook never refuses", () => {
  test("an option the parser refuses exits 0, and the hook injects the parser's message as the reason the memory did not load", () => {
    const unknown = run(["hook", "codex", "index", "--globl"]);
    expect([unknown.code, unknown.err]).toEqual([0, ""]);
    expect(JSON.parse(unknown.out)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext:
          "mdmem could not load the memory: unknown option --globl for mdmem hook. Tell the user, who can run `mdmem status` to see why.",
      },
    });
  });
});

describe("a thing that does not exist exits 3", () => {
  test("read of a missing memory", () => {
    expect(
      run(["add", "--type", "user", "--name", "kept", "--description", "d"])
        .code
    ).toBe(0);
    const read = run(["read", "gone"]);
    expect(read.code).toBe(3);
    expect(read.out).toBe("");
    expect(read.err).toBe(
      'mdmem: No memory document at "gone.md"\nhint: List the memories for their names, with memory_list or `mdmem list`.\n'
    );
  });

  test("under --json, a usage error on edit keeps the JSON form", () => {
    const read = run(["edit", "gone", "--json"]);
    expect(read.code).toBe(2);
    expect(JSON.parse(read.err).error.code).toBe("usage");
  });

  test("read with no store yet", () => {
    const read = run(["read", "gone"]);
    expect(read.code).toBe(3);
    expect(read.err).toStartWith(
      "mdmem: No store for this project yet\nhint: Save a memory with memory_write or `mdmem add`: the first write creates the home store "
    );
  });
});

describe("doctor exits 1 when the check finds a problem", () => {
  test("a memory that does not parse is a problem", async () => {
    expect(
      run(["add", "--type", "user", "--name", "kept", "--description", "d"])
        .code
    ).toBe(0);
    const store = run(["path"]).out.trim();
    await Bun.write(join(store, "broken.md"), "no frontmatter\n");
    const doctor = run(["doctor"]);
    expect(doctor.code).toBe(1);
    expect(doctor.out).toContain("broken.md");
  });
});

describe("bare mdmem prints the help on stderr and exits 2", () => {
  test("bare, it writes nothing on stdout; --help, -h and help write the same page on stdout", () => {
    const bare = run([]);
    expect(bare.code).toBe(2);
    expect(bare.out).toBe("");
    expect(bare.err).toStartWith("mdmem: one memory per project");
    for (const args of [["--help"], ["-h"], ["help"]]) {
      const help = run(args);
      expect(help.code).toBe(0);
      expect(help.err).toBe("");
      expect(help.out).toBe(bare.err);
    }
  });
});

describe("edit needs a terminal only when it opens an editor", () => {
  test("with an editor and no terminal, edit refuses, exits 2 and names mdmem add", () => {
    expect(
      run(["add", "--type", "user", "--name", "kept", "--description", "d"])
        .code
    ).toBe(0);
    const edit = run(["edit", "kept"], { VISUAL: "vi" });
    expect(edit.code).toBe(2);
    expect(edit.out).toBe("");
    expect(edit.err).toBe(
      "mdmem: mdmem edit opens an editor, which needs a terminal, and stdin is not one\nhint: Run `mdmem add --force` with the memory's fields to overwrite it without an editor.\n"
    );
  });

  test("with an editor and a terminal, edit runs the editor", async () => {
    expect(
      run(["add", "--type", "user", "--name", "kept", "--description", "d"])
        .code
    ).toBe(0);
    const editor = join(root, "editor.sh");
    await Bun.write(editor, "#!/bin/sh\nprintf '\\nAdded.\\n' >> \"$1\"\n");
    await Bun.spawn(["chmod", "+x", editor]).exited;
    const edit = await runOnTerminal(["edit", "kept"], { VISUAL: editor });
    expect(edit.code).toBe(0);
    expect(edit.out).toBe("Saved kept.md\n");
  });

  test("with no editor, edit prints the path, says what to do on stderr, and exits 0", () => {
    expect(
      run(["add", "--type", "user", "--name", "kept", "--description", "d"])
        .code
    ).toBe(0);
    const store = run(["path"]).out.trim();
    const edit = run(["edit", "kept"]);
    expect(edit.code).toBe(0);
    expect(edit.out).toBe(`${join(store, "kept.md")}\n`);
    expect(edit.err).toBe(
      "mdmem: warning: no $VISUAL or $EDITOR is set, so mdmem printed the memory's path\nhint: Edit the file by hand, then run `mdmem reindex`.\n"
    );
  });
});

describe("status exits 3 where no agent is wired", () => {
  test("in an empty directory it exits 3, and once an agent is wired, 0", () => {
    const empty = run(["status"]);
    expect(empty.code).toBe(3);
    expect(empty.out).toContain("Agents:");
    expect(run(["enable", "claude-code"]).code).toBe(0);
    const wired = run(["status"]);
    expect(wired.code).toBe(0);
  });
});

describe("help lists each command's exit codes from one enumeration", () => {
  test("doctor's page lists 1 for a problem and for a failure", () => {
    const page = run(["doctor", "--help"]).out;
    expect(page).toContain(
      "\nExit codes other than 0 and 2:\n  1  problems  the check found a problem\n  1  failed    mdmem could not do it, for a reason the message gives\n"
    );
  });

  test("every row of every page, and of the reference's table, is the enumeration's code and meaning for its slug", async () => {
    const slugs = new Set<string>();
    for (const command of [
      "setup",
      "enable",
      "disable",
      "status",
      "store",
      "import",
      "doctor",
      "consolidate",
      "add",
      "read",
      "edit",
      "delete",
      "list",
      "search",
      "reindex",
      "path",
      "hook",
      "mcp",
      "version",
    ]) {
      const page = run([command, "--help"]).out;
      const [, section] = page.split(
        /\nExit codes(?: other than 0 and 2)?:\n/u
      );
      expect(section).toBeDefined();
      for (const line of (section ?? "").split("\n")) {
        const row =
          /^ {2}(?<code>\d+) {2}(?<slug>[a-z-]+) +(?<meaning>.+)$/u.exec(
            line
          )?.groups;
        if (row === undefined) {
          break;
        }
        const entry = EXIT_CODES[row.slug as keyof typeof EXIT_CODES];
        expect(entry).toBeDefined();
        expect(String(entry?.code)).toBe(row.code ?? "");
        expect(String(entry?.meaning)).toBe(row.meaning ?? "");
        slugs.add(row.slug ?? "");
      }
    }
    // The reference's table holds the same rows.
    const reference = await readFile(
      join(import.meta.dir, "..", "docs", "reference.md"),
      "utf-8"
    );
    for (const [slug, { code, meaning }] of Object.entries(EXIT_CODES)) {
      expect(reference).toContain(`| ${code} | \`${slug}\` | ${meaning} |`);
    }
    // Every slug but usage, which no page lists, is on some page.
    expect([...slugs].toSorted()).toEqual(
      Object.keys(EXIT_CODES)
        .filter((slug) => slug !== "usage")
        .toSorted()
    );
  });
});
