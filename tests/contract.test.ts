import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { mismatches, shapeOf } from "./shape.ts";

/**
 * `mdmem --contract` (brick CLI convention, rule G6), held to real runs of the CLI
 * in a temporary project with a temporary HOME.
 */

const CLI = join(import.meta.dir, "..", "src", "cli", "index.ts");

// The tests below run every command, some more than once.
setDefaultTimeout(60_000);

let root = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "mdmem-contract-")));
  await mkdir(join(root, "home"));
  await mkdir(join(root, "bin"));
  await writeFile(join(root, "bin", "mdmem"), "#!/bin/sh\n", { mode: 0o755 });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function env(): Record<string, string> {
  const { VISUAL: _visual, EDITOR: _editor, ...rest } = process.env;
  return {
    ...rest,
    HOME: join(root, "home"),
    CLAUDE_CONFIG_DIR: join(root, "claude-config"),
    CODEX_HOME: join(root, "codex-home"),
    // The hook keeps session state there.
    XDG_CACHE_HOME: join(root, "cache"),
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
  } as Record<string, string>;
}

interface RunOptions {
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
}

function runIn(args: readonly string[], options: RunOptions = {}) {
  const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: options.cwd ?? root,
    env: { ...env(), ...options.env },
    stdin: options.stdin === undefined ? "ignore" : Buffer.from(options.stdin),
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

function run(...args: string[]) {
  return runIn(args);
}

interface Flag {
  names: string[];
  value: boolean;
  values: string[];
}

interface Command {
  name: string;
  aliases: string[];
  writes: boolean;
  schemas: string[];
  exits: string[];
  takes_dir: boolean;
  arguments: { min: number; max: number | null; values: string[] };
  flags: Flag[];
}

interface Contract {
  schema: string;
  version: string;
  commit: string | null;
  built: string | null;
  flags: Flag[];
  commands: Command[];
  error_schema: string;
  exit_codes: { code: number; slug: string; meaning: string }[];
  skills: { topic: string | null; command: string; description: string }[];
}

function contract(): Contract {
  const result = run("--contract");
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.out) as Contract;
}

describe("mdmem --contract", () => {
  test("prints one JSON object on one line, schema first, matching its shape file", async () => {
    const result = run("--contract");
    expect(result.code).toBe(0);
    expect(result.out.endsWith("\n")).toBe(true);
    expect(result.out.trimEnd().split("\n")).toHaveLength(1);
    const json = JSON.parse(result.out) as Record<string, unknown>;
    expect(Object.keys(json)[0]).toBe("schema");
    expect(json.schema).toBe("mdmem.contract/1");
    expect(mismatches(json, await shapeOf("mdmem.contract/1"))).toEqual([]);
  });

  test("gives the version, commit and build date that version --json gives", () => {
    const version = JSON.parse(run("version", "--json").out) as Record<
      string,
      unknown
    >;
    const { version: v, commit, built } = contract();
    expect({ version: v, commit, built }).toEqual({
      version: version.version as string,
      commit: version.commit as string | null,
      built: version.built as string | null,
    });
  });

  test("--json before or after it changes nothing", () => {
    const plain = run("--contract").out;
    expect(run("--json", "--contract").out).toBe(plain);
    expect(run("--contract", "--json").out).toBe(plain);
  });
});

/** Every name the contract gives a command: its own and its aliases. */
function commandNames(of: Contract): string[] {
  return of.commands.flatMap(({ name, aliases }) => [name, ...aliases]);
}

/** The flags in the Options section of a help page. */
function optionsOf(page: string): string[] {
  const lines = page.split("\n");
  const start = lines.indexOf("Options:");
  if (start === -1) {
    return [];
  }
  return lines
    .slice(start + 1, lines.indexOf("", start))
    .map((line) => /^ {2}(?<flag>--[\w-]+)/u.exec(line)?.groups?.flag)
    .filter((flag) => flag !== undefined);
}

/** `count` arguments, each "x". */
function words(count: number): string[] {
  return Array.from({ length: count }, () => "x");
}

describe("the contract names the commands the CLI runs", () => {
  test("each command and alias prints its help page", () => {
    for (const name of commandNames(contract())) {
      const result = run(name, "--help");
      expect([name, result.code, result.out]).toEqual([
        name,
        0,
        expect.stringMatching(/^Usage: mdmem /u),
      ]);
    }
  });

  test("each command and flag the root help names is in it", () => {
    const of = contract();
    const known = new Set([
      ...commandNames(of),
      ...of.flags.flatMap(({ names }) => names),
    ]);
    const rows = run("--help")
      .out.split("\n")
      .filter((line) => /^ {2}\S/u.test(line));
    expect(rows.length).toBeGreaterThan(20);
    for (const row of rows) {
      const [left = ""] = row.trim().split(/ {2,}/u);
      for (const spelling of left.split(", ")) {
        const [word = ""] = spelling.split(" ");
        expect([row, word, known.has(word)]).toEqual([row, word, true]);
      }
    }
  });
});

describe("the contract gives each command's flags and arguments", () => {
  test("its flags are those of the command's help page", () => {
    for (const command of contract().commands) {
      const page = run(command.name, "--help").out;
      expect([
        command.name,
        command.flags.flatMap(({ names }) => names).toSorted(),
      ]).toEqual([command.name, optionsOf(page).toSorted()]);
    }
  });

  test("the CLI accepts each flag", () => {
    for (const command of contract().commands) {
      for (const { names, value } of command.flags) {
        for (const name of names) {
          const result = run(command.name, name, ...(value ? ["x"] : []));
          expect([command.name, name, result.err]).toEqual([
            command.name,
            name,
            expect.not.stringContaining("unknown option"),
          ]);
        }
      }
    }
  });

  test("the CLI refuses one argument more than max, and one fewer than min", () => {
    for (const { name, arguments: count } of contract().commands) {
      if (count.max !== null) {
        const extra = run(name, ...words(count.max + 1));
        expect([name, extra.code, extra.err]).toEqual([
          name,
          2,
          expect.stringContaining('unexpected argument "x"'),
        ]);
      }
      if (count.min > 0) {
        const missing = run(name, ...words(count.min - 1));
        expect([name, missing.code, missing.err]).toEqual([
          name,
          2,
          expect.stringContaining(`mdmem ${name} needs `),
        ]);
      }
    }
  });
});

describe("the contract leaves out the names removed in 0.5.0", () => {
  test("-v is no alias of version, and check none of doctor", () => {
    const of = contract();
    expect(commandNames(of)).not.toContain("-v");
    expect(commandNames(of)).not.toContain("check");
    const aliases = Object.fromEntries(
      of.commands.map(({ name, aliases: names }) => [name, names])
    );
    expect(aliases.version).toEqual(["--version", "-V"]);
    expect(aliases.doctor).toEqual([]);
  });
});

describe("the contract says which commands take -C and which values their arguments take", () => {
  test("-C before a command that takes it runs the command, and before one that does not is refused", () => {
    const of = contract();
    expect(
      of.commands
        .filter((command) => !command.takes_dir)
        .map(({ name }) => name)
    ).toEqual(["mcp", "hook"]);
    for (const { name, takes_dir } of of.commands) {
      const result = run("-C", root, name, "--help");
      expect([name, result.code, result.err]).toEqual(
        takes_dir
          ? [name, 0, ""]
          : [
              name,
              2,
              expect.stringContaining(`-C does not apply to mdmem ${name}`),
            ]
      );
    }
  });

  test("a command accepts each value it lists for its arguments, and refuses another", () => {
    const agents = ["claude", "bob", "codex", "claude-code"];
    const of = contract();
    const listed = Object.fromEntries(
      of.commands
        .filter(({ arguments: count }) => count.values.length > 0)
        .map(({ name, arguments: count }) => [name, count.values])
    );
    expect(listed).toEqual({
      setup: agents,
      enable: agents,
      disable: agents,
      store: ["local", "home", "list"],
      import: ["claude", "claude-code"],
      "--skill": ["list", "mcp"],
    });
    for (const [name, values] of Object.entries(listed)) {
      for (const value of values) {
        const result = run(name, value);
        expect([name, value, result.err]).toEqual([
          name,
          value,
          expect.not.stringContaining(JSON.stringify(value)),
        ]);
      }
      const other = run(name, "no-such-value");
      expect([name, other.code === 0, other.err]).toEqual([
        name,
        false,
        expect.stringContaining('"no-such-value"'),
      ]);
    }
  });
});

describe("the contract's error schema has a shape file", () => {
  test("a usage error and a not-found error under --json match it", async () => {
    const shape = await shapeOf(contract().error_schema);
    for (const args of [
      ["list", "--no-such-flag", "--json"],
      ["read", "no-such-memory", "--json"],
    ]) {
      const result = run(...args);
      expect([args, result.out]).toEqual([args, ""]);
      expect([args, mismatches(JSON.parse(result.err), shape)]).toEqual([
        args,
        [],
      ]);
    }
  });
});

/** A local store in `dir` holding one memory, uses-bun, and no index. */
async function storeIn(dir: string): Promise<void> {
  await mkdir(join(dir, ".mdmem"), { recursive: true });
  await writeFile(
    join(dir, ".mdmem", "uses-bun.md"),
    "---\nname: uses-bun\ndescription: Run scripts with bun\nmetadata:\n  type: project\n---\n\nUse bun.\n"
  );
}

describe("the contract gives the exit codes real runs give", () => {
  test("each failure's code and slug are in its table, and among its command's exits", async () => {
    const of = contract();
    await storeIn(root);
    const runs: string[][] = [
      ["list", "--no-such-flag"],
      ["read", "no-such-memory"],
      ["status"],
      ["doctor"],
      ["setup", "codex", "--check"],
      [
        "add",
        "--type",
        "project",
        "--name",
        "uses-bun",
        "--description",
        "d",
        "--body",
        "b",
      ],
    ];
    const seen: string[] = [];
    for (const args of runs) {
      const result = run(...args, "--json");
      const object = JSON.parse(
        result.out === "" ? result.err : result.out
      ) as {
        outcome?: string;
        error?: { code: string };
      };
      const slug = object.error?.code ?? object.outcome ?? "";
      seen.push(slug);
      const entry = of.exit_codes.find((code) => code.slug === slug);
      expect([args, slug, entry?.code]).toEqual([args, slug, result.code]);
      const command = of.commands.find(({ name }) => name === args[0]);
      expect([args, command?.exits]).toEqual([
        args,
        expect.arrayContaining([slug]),
      ]);
    }
    expect(seen).toEqual([
      "usage",
      "not-found",
      "not-set-up",
      "problems",
      "outdated",
      "refused",
    ]);
  });

  test("every exit status the CLI sets is read from its table by slug", async () => {
    const src = join(import.meta.dir, "..", "src");
    const listed = await readdir(src, { recursive: true });
    const files = listed.filter((file) => file.endsWith(".ts"));
    const texts = await Promise.all(
      files.map((file) => readFile(join(src, file), "utf-8"))
    );
    const setters: string[] = [];
    for (const [i, file] of files.entries()) {
      for (const line of (texts[i] ?? "").split("\n")) {
        if (/process\.exit(?:Code\s*=|\s*\()/u.test(line)) {
          setters.push(`${file}: ${line.trim()}`);
        }
      }
    }
    expect(setters.length).toBeGreaterThan(0);
    for (const setter of setters) {
      expect(setter).toMatch(/process\.exitCode = exitCode\(/u);
    }
  });
});

describe("the contract gives the guides --skill list gives", () => {
  test("the same items, and each command prints its guide", () => {
    const listed = JSON.parse(run("--skill", "list", "--json").out) as {
      items: Contract["skills"];
    };
    const { skills } = contract();
    expect(skills).toEqual(listed.items);
    for (const { command, description } of skills) {
      const result = run(...command.split(" ").slice(1));
      expect([command, result.code, result.out]).toEqual([
        command,
        0,
        expect.stringContaining(`\ndescription: ${description}\n`),
      ]);
    }
  });
});

/** Every file under `dir` with a digest of its content, Bun's own cache in HOME left out. */
async function checksum(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !relative(dir, path).startsWith("home/Library/"))
    .toSorted();
  const contents = await Promise.all(paths.map((path) => readFile(path)));
  const hash = createHash("sha256");
  for (const [i, path] of paths.entries()) {
    hash.update(`${relative(dir, path)}\0`);
    hash.update(contents[i] ?? "");
  }
  return hash.digest("hex");
}

/** A run of one command in a project: what to set up first, then the command line. */
interface Sample {
  prepare?: (dir: string) => Promise<void>;
  args: string[];
  stdin?: (dir: string) => string;
  /** Run on a terminal, as `edit` requires. */
  terminal?: boolean;
}

/** Run mdmem on a terminal, its output kept in files outside the project. */
async function runOnTerminal(args: readonly string[], options: RunOptions) {
  const outputs = await mkdtemp(join(tmpdir(), "mdmem-contract-tty-"));
  const out = join(outputs, "out");
  const err = join(outputs, "err");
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
    {
      cwd: options.cwd ?? root,
      env: { ...env(), ...options.env, OUT: out, ERR: err },
      terminal: {},
    }
  );
  await proc.exited;
  proc.terminal?.close();
  const result = {
    code: proc.exitCode,
    out: await readFile(out, "utf-8"),
    err: await readFile(err, "utf-8"),
  };
  await rm(outputs, { recursive: true, force: true });
  return result;
}

const MCP_WRITE = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "contract-test", version: "1" },
    },
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "memory_write",
      arguments: {
        path: "uses-pnpm.md",
        description: "Run scripts with pnpm",
        type: "project",
        body: "No.",
        if_version: "new",
      },
    },
  },
]
  .map((message) => `${JSON.stringify(message)}\n`)
  .join("");

/**
 * One run of each command, in a project with a local store indexed and Codex
 * wired. A command the table says writes changes a file in it; one it says
 * writes nothing leaves every file as it was.
 */
const SAMPLES: Record<string, Sample> = {
  add: {
    args: [
      "add",
      "--type",
      "project",
      "--name",
      "uses-pnpm",
      "--description",
      "Run scripts with pnpm",
      "--body",
      "No.",
    ],
  },
  list: { args: ["list"] },
  read: { args: ["read", "uses-bun"] },
  edit: { args: ["edit", "uses-bun"], terminal: true },
  delete: { args: ["delete", "uses-bun"] },
  search: { args: ["search", "bun"] },
  reindex: {
    prepare: (dir) => rm(join(dir, ".mdmem", "MEMORY.md")),
    args: ["reindex"],
  },
  doctor: { args: ["doctor"] },
  consolidate: { args: ["consolidate"] },
  setup: { args: ["setup", "claude"] },
  // Not claude: setup's sample has wired it in the same HOME.
  enable: { args: ["enable", "bob"] },
  disable: { args: ["disable", "codex"] },
  status: { args: ["status"] },
  store: { args: ["store", "home"] },
  import: {
    prepare: (dir) => rm(join(dir, ".mdmem"), { recursive: true }),
    args: ["import", "claude"],
  },
  path: { args: ["path"] },
  version: { args: ["version"] },
  "--skill": { args: ["--skill"] },
  "--contract": { args: ["--contract"] },
  mcp: { args: ["mcp"], stdin: () => MCP_WRITE },
  hook: {
    args: ["hook", "codex", "index"],
    stdin: (dir) =>
      JSON.stringify({
        session_id: "contract-test",
        cwd: dir,
        hook_event_name: "SessionStart",
      }),
  },
};

/** Run `sample` in a new project at `dir`, and say whether any file under the test's root changed. */
async function runSample(
  sample: Sample,
  dir: string,
  editor: string
): Promise<{ err: string; changed: boolean }> {
  await storeIn(dir);
  expect(runIn(["reindex"], { cwd: dir }).code).toBe(0);
  expect(runIn(["enable", "codex"], { cwd: dir }).code).toBe(0);
  await sample.prepare?.(dir);
  const before = await checksum(root);
  const options = { cwd: dir, stdin: sample.stdin?.(dir) };
  const result = sample.terminal
    ? await runOnTerminal(sample.args, { ...options, env: { EDITOR: editor } })
    : runIn(sample.args, options);
  const after = await checksum(root);
  return { err: result.err, changed: after !== before };
}

describe("the contract says whether each command writes", () => {
  test("a run of a command that writes changes a file, and one of a command that does not changes none", async () => {
    const editor = join(root, "bin", "append-editor");
    await writeFile(editor, "#!/bin/sh\nprintf '\\nMore.\\n' >> \"$1\"\n", {
      mode: 0o755,
    });
    for (const [i, { name, writes }] of contract().commands.entries()) {
      const sample = SAMPLES[name];
      expect([name, sample]).toEqual([name, expect.anything()]);
      if (sample !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one run at a time: each is measured on the whole tree
        const { err, changed } = await runSample(
          sample,
          join(root, `project-${i}`),
          editor
        );
        expect([name, err]).not.toEqual([
          name,
          expect.stringContaining("mdmem: "),
        ]);
        expect([name, changed]).toEqual([name, writes]);
      }
    }
  });
});
