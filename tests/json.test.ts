import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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

import type { AdapterContext } from "../src/adapters/adapter.ts";
import { claudeProjectDir } from "../src/core/import.ts";

/**
 * The CLI's results as JSON and their next steps (brick CLI convention, rules C3
 * to C7, D5, D7 and F1), seen from outside: the CLI runs as a process in a
 * temporary project with a temporary HOME.
 */

const CLI = join(import.meta.dir, "..", "src", "cli", "index.ts");

let root = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "mdmem-json-")));
  await mkdir(join(root, "home"));
  // An mdmem on PATH, whatever the machine has: without one, the check reports a wired agent's hooks as failing.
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
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
  } as Record<string, string>;
}

function run(...args: string[]) {
  const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: root,
    env: env(),
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

/** Every file under `dir` with a digest of its content, sorted by path. */
async function checksum(dir: string): Promise<string> {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = files
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  const contents = await Promise.all(paths.map((path) => readFile(path)));
  const hash = createHash("sha256");
  for (const [i, path] of paths.entries()) {
    hash.update(`${relative(dir, path)}\0`);
    hash.update(contents[i] ?? "");
  }
  return hash.digest("hex");
}

/** A local store holding one memory and no index. */
async function storeWithoutIndex(): Promise<string> {
  const store = join(root, ".mdmem");
  await mkdir(store);
  await writeFile(
    join(store, "uses-bun.md"),
    "---\nname: uses-bun\ndescription: Run scripts with bun\nmetadata:\n  type: project\n---\n\nUse bun.\n"
  );
  return store;
}

/** The part of JSON Schema the shape files use. */
interface Shape {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Shape>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Shape;
}

const SHAPES = join(import.meta.dir, "..", "docs", "schemas");

/** The shape file of schema id `id`, such as mdmem.list/1 in docs/schemas/mdmem.list.1.json. */
async function shapeOf(id: string): Promise<Shape> {
  const file = join(SHAPES, `${id.replace("/", ".")}.json`);
  return JSON.parse(await readFile(file, "utf-8")) as Shape;
}

function typeOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (Number.isInteger(value)) {
    return "integer";
  }
  return typeof value;
}

/** Where `value` departs from `shape`, one line per difference; none when it matches. */
function mismatches(value: unknown, shape: Shape, path = "$"): string[] {
  if ("const" in shape && value !== shape.const) {
    return [
      `${path}: ${JSON.stringify(value)} is not ${JSON.stringify(shape.const)}`,
    ];
  }
  if (shape.enum !== undefined && !shape.enum.includes(value)) {
    return [
      `${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(shape.enum)}`,
    ];
  }
  const types = shape.type === undefined ? [] : [shape.type].flat();
  const type = typeOf(value);
  if (
    types.length > 0 &&
    !types.includes(type) &&
    !(type === "integer" && types.includes("number"))
  ) {
    return [`${path}: ${type}, not ${types.join(" or ")}`];
  }
  const { items, properties } = shape;
  if (type === "array" && items !== undefined) {
    return (value as unknown[]).flatMap((item, i) =>
      mismatches(item, items, `${path}[${i}]`)
    );
  }
  if (type === "object" && properties !== undefined) {
    const object = value as Record<string, unknown>;
    return [
      ...(shape.required ?? [])
        .filter((key) => !(key in object))
        .map((key) => `${path}.${key}: missing`),
      ...Object.entries(object).flatMap(([key, field]) => {
        const property = properties[key];
        return property === undefined
          ? [`${path}.${key}: not in the shape`]
          : mismatches(field, property, `${path}.${key}`);
      }),
    ];
  }
  return [];
}

/**
 * Run the command with --json: stdout is one JSON object on one line (C3), its
 * first key its schema id (C4), matching that id's shape file (C7).
 */
async function runJson(
  schema: string,
  ...args: string[]
): Promise<{ code: number; json: Record<string, unknown>; err: string }> {
  const result = run(...args, "--json");
  expect(result.out.endsWith("\n")).toBe(true);
  expect(result.out.trimEnd().split("\n")).toHaveLength(1);
  const json = JSON.parse(result.out) as Record<string, unknown>;
  expect(Object.keys(json)[0]).toBe("schema");
  expect(json.schema).toBe(schema);
  expect(mismatches(json, await shapeOf(schema))).toEqual([]);
  return { code: result.code, json, err: result.err };
}

/** Every object shape in `shape`, `path` naming where. */
function objects(shape: Shape, path = "$"): [string, Shape][] {
  return [
    ...(shape.properties === undefined
      ? []
      : [[path, shape] as [string, Shape]]),
    ...Object.entries(shape.properties ?? {}).flatMap(([key, property]) =>
      objects(property, `${path}.${key}`)
    ),
    ...(shape.items === undefined ? [] : objects(shape.items, `${path}[]`)),
  ];
}

describe("shape files (C4, C7)", () => {
  test("each object requires every field and allows no other, so a field is always present", async () => {
    const listed = await readdir(SHAPES);
    const files = listed.toSorted();
    expect(files).toEqual([
      "mdmem.doctor.1.json",
      "mdmem.list.1.json",
      "mdmem.search.1.json",
      "mdmem.status.1.json",
      "mdmem.store.list.1.json",
    ]);
    const shapes = await Promise.all(
      files.map(
        async (file) =>
          JSON.parse(await readFile(join(SHAPES, file), "utf-8")) as Shape & {
            $id: string;
          }
      )
    );
    for (const [i, shape] of shapes.entries()) {
      const file = files[i];
      expect(`${shape.$id.replace("/", ".")}.json`).toBe(file ?? "");
      for (const [path, object] of objects(shape)) {
        expect([file, path, object.required?.toSorted()]).toEqual([
          file,
          path,
          Object.keys(object.properties ?? {}).toSorted(),
        ]);
        expect([file, path, object.additionalProperties]).toEqual([
          file,
          path,
          false,
        ]);
      }
    }
  });
});

describe("help documents --json where it is accepted (E5)", () => {
  test("the pages of status, doctor, list, search and store list --json and its schema id", () => {
    for (const [command, schema] of [
      ["status", "mdmem.status/1"],
      ["doctor", "mdmem.doctor/1"],
      ["list", "mdmem.list/1"],
      ["search", "mdmem.search/1"],
      ["store", "mdmem.store.list/1"],
    ]) {
      const page = run(command ?? "", "--help").out;
      expect([command, page]).toEqual([
        command,
        expect.stringMatching(/\nOptions:\n {2}--json +\S/u),
      ]);
      expect([command, page]).toEqual([
        command,
        expect.stringContaining(schema ?? ""),
      ]);
    }
  });

  test("list's page says it writes nothing", () => {
    const page = run("list", "--help").out;
    expect(page).not.toContain("created first");
    expect(page).toContain("mdmem reindex");
  });
});

describe("list writes nothing (F1)", () => {
  test("without an index it says there is none, ends with → mdmem reindex, and leaves the store as it was", async () => {
    const store = await storeWithoutIndex();
    const before = await checksum(store);
    const list = run("list");
    expect(list.code).toBe(0);
    expect(list.out).toBe(
      `The store ${store} has no index, MEMORY.md.\n→ mdmem reindex\n`
    );
    expect(await checksum(store)).toBe(before);
  });
});

describe("list --json", () => {
  test("lists the index's pointers under items", async () => {
    const store = await storeWithoutIndex();
    await writeFile(
      join(store, "MEMORY.md"),
      "# Notes\n\n- [uses-bun](uses-bun.md) — Run scripts with bun\n- [Odd \\[title\\]](odd.md)\n"
    );
    const { code, json } = await runJson("mdmem.list/1", "list");
    expect(code).toBe(0);
    expect(json).toEqual({
      schema: "mdmem.list/1",
      store,
      items: [
        {
          file: "uses-bun.md",
          title: "uses-bun",
          description: "Run scripts with bun",
        },
        { file: "odd.md", title: "Odd [title]", description: null },
      ],
      incomplete: false,
      reason: null,
      next: [],
    });
  });

  test("without an index, the listing is incomplete and names mdmem reindex", async () => {
    const store = await storeWithoutIndex();
    const before = await checksum(store);
    const { json } = await runJson("mdmem.list/1", "--json", "list");
    expect(json).toEqual({
      schema: "mdmem.list/1",
      store,
      items: [],
      incomplete: true,
      reason: `the store ${store} has no index, MEMORY.md`,
      next: ["mdmem reindex"],
    });
    expect(await checksum(store)).toBe(before);
  });

  test("with no store yet, the listing is empty and names no store", async () => {
    const { json } = await runJson("mdmem.list/1", "list");
    expect(json).toEqual({
      schema: "mdmem.list/1",
      store: null,
      items: [],
      incomplete: false,
      reason: null,
      next: [],
    });
  });
});

describe("search --json", () => {
  test("lists the matches under items, best first", async () => {
    await storeWithoutIndex();
    const { code, json } = await runJson("mdmem.search/1", "search", "bun");
    expect(code).toBe(0);
    expect(json).toEqual({
      schema: "mdmem.search/1",
      query: "bun",
      items: [{ file: "uses-bun.md", description: "Run scripts with bun" }],
      incomplete: false,
      reason: null,
      next: [],
    });
  });

  test("a memory that does not parse makes the listing incomplete, with its warning as the reason, and nothing on stderr", async () => {
    const store = await storeWithoutIndex();
    await writeFile(join(store, "broken.md"), "no frontmatter\n");
    const { json, err } = await runJson("mdmem.search/1", "search", "bun");
    expect(json.items).toEqual([
      { file: "uses-bun.md", description: "Run scripts with bun" },
    ]);
    expect(json.incomplete).toBe(true);
    expect(json.reason).toStartWith("broken.md");
    expect(err).toBe("");
  });

  test("--json after -- is a word of the query", () => {
    const search = run("search", "--json", "--", "--json");
    expect(JSON.parse(search.out)).toMatchObject({ query: "--json" });
    expect(run("search", "--", "--json").out).toBe(
      'No memories matching "--json".\n'
    );
  });
});

describe("store list --json", () => {
  test("lists every home store under items", async () => {
    const home = join(root, "home", ".mdmem");
    await mkdir(join(home, "a-key"), { recursive: true });
    await writeFile(join(home, "a-key", "project"), "/nowhere\n");
    const { code, json } = await runJson("mdmem.store.list/1", "store", "list");
    expect(code).toBe(0);
    expect(json).toEqual({
      schema: "mdmem.store.list/1",
      items: [
        {
          key: "a-key",
          dir: join(home, "a-key"),
          project: "/nowhere",
          project_missing: true,
          memories: 0,
        },
      ],
      incomplete: false,
      reason: null,
      next: [],
    });
  });

  test("with no home store, items is empty", async () => {
    const { json } = await runJson(
      "mdmem.store.list/1",
      "--json",
      "store",
      "list"
    );
    expect(json.items).toEqual([]);
  });

  test("--json on another store action is a usage error, and the action does not run", async () => {
    const local = run("store", "local", "--json");
    expect(local.code).toBe(2);
    expect(await Bun.file(join(root, ".mdmem", "MEMORY.md")).exists()).toBe(
      false
    );
  });

  test("--json with no store action is a usage error", () => {
    const store = run("store", "--json");
    expect(store.code).toBe(2);
    expect(JSON.parse(store.err)).toMatchObject({
      error: { code: "usage" },
    });
  });
});

describe("doctor gives its verdict as a result (D5, D7)", () => {
  test("a stale index is a problem whose fix is the next step: exit 1, the text ends with → mdmem reindex", async () => {
    await storeWithoutIndex();
    const doctor = run("doctor");
    expect(doctor.code).toBe(1);
    expect(doctor.out).toContain(
      "MEMORY.md is stale: no pointer to uses-bun.md"
    );
    expect(doctor.out).toEndWith("\n→ mdmem reindex\n");
  });

  test("under --json, the verdict is the outcome, on stdout, with the same exit status", async () => {
    const store = await storeWithoutIndex();
    const { code, json, err } = await runJson("mdmem.doctor/1", "doctor");
    expect(code).toBe(1);
    expect(err).toBe("");
    expect(json).toMatchObject({
      schema: "mdmem.doctor/1",
      outcome: "problems",
      store: { placement: "local", dir: store, exists: true },
      memories: 1,
      next: ["mdmem reindex"],
    });
    expect(json.problems).toEqual([
      "MEMORY.md is stale: no pointer to uses-bun.md. Run `mdmem reindex`.",
    ]);
  });

  test("a clean store is outcome ok, exit 0, and nothing next", async () => {
    const { code, json } = await runJson("mdmem.doctor/1", "check");
    expect(code).toBe(0);
    expect(json).toMatchObject({
      outcome: "ok",
      store: { placement: "home", exists: false },
      memories: 0,
      problems: [],
      next: [],
    });
    expect(run("doctor").out).not.toContain("→");
  });

  test("a problem whose fix needs more than one command adds no next step", async () => {
    const store = await storeWithoutIndex();
    await writeFile(
      join(store, "MEMORY.md"),
      "- [uses-bun](uses-bun.md) — Run scripts with bun\n"
    );
    await writeFile(join(store, "broken.md"), "no frontmatter\n");
    const { code, json } = await runJson("mdmem.doctor/1", "doctor");
    expect(code).toBe(1);
    expect(json.next).toEqual([]);
  });
});

describe("import claude-code names what is left to do (C6)", () => {
  test("memories merged into a store that held some: → mdmem consolidate, then → mdmem enable claude-code", async () => {
    const add = run(
      "add",
      "--type",
      "user",
      "--name",
      "kept",
      "--description",
      "d"
    );
    expect(add.code).toBe(0);
    const ctx = { env: env(), home: join(root, "home") } as AdapterContext;
    const memories = join(claudeProjectDir(root, ctx), "memory");
    await mkdir(memories, { recursive: true });
    await writeFile(
      join(memories, "from-claude.md"),
      "---\nname: from-claude\ndescription: From Claude\nmetadata:\n  type: project\n---\n\nBody.\n"
    );
    const imported = run("import", "claude-code");
    expect(imported.code).toBe(0);
    expect(imported.out).toEndWith(
      "\n→ mdmem consolidate\n→ mdmem enable claude-code\n"
    );
  });
});

describe("status --json", () => {
  test("where no agent is wired, the outcome is not-set-up, exit 3, and next names enable and each fix", async () => {
    const store = await storeWithoutIndex();
    const status = run("status");
    expect(status.code).toBe(3);
    expect(status.out).toEndWith("\n→ mdmem enable --all\n→ mdmem reindex\n");
    const { code, json } = await runJson("mdmem.status/1", "status");
    expect(code).toBe(3);
    expect(json).toMatchObject({
      outcome: "not-set-up",
      store: { placement: "local", dir: store, exists: true },
      memories: 1,
      check: {
        problems: [
          "MEMORY.md is stale: no pointer to uses-bun.md. Run `mdmem reindex`.",
        ],
        notes: [],
      },
      next: ["mdmem enable --all", "mdmem reindex"],
    });
    expect((json.agents as { id: string }[]).map(({ id }) => id)).toEqual([
      "claude-code",
      "bob",
      "codex",
    ]);
  });

  test("once an agent is wired, the outcome is ok and its scopes list its entries", async () => {
    expect(run("enable", "claude-code").code).toBe(0);
    const { code, json } = await runJson("mdmem.status/1", "status");
    expect(code).toBe(0);
    expect(json.outcome).toBe("ok");
    expect(json.next).toEqual([]);
    const [claude] = json.agents as {
      enabled: boolean;
      scopes: { scope: string; entries: { present: boolean }[] }[];
    }[];
    expect(claude?.enabled).toBe(true);
    expect(claude?.scopes[0]?.scope).toBe("global");
    expect(claude?.scopes[0]?.entries.every(({ present }) => present)).toBe(
      true
    );
  });

  test("a wiring problem's enable command is a next step", async () => {
    expect(run("enable", "claude-code").code).toBe(0);
    const settings = join(root, "claude-config", "settings.json");
    const wiredSettings = JSON.parse(await readFile(settings, "utf-8")) as {
      hooks: Record<string, unknown>;
    };
    wiredSettings.hooks = {};
    await writeFile(settings, JSON.stringify(wiredSettings));
    const status = run("status");
    expect(status.out).toEndWith("\n→ mdmem enable claude-code\n");
    const { json } = await runJson("mdmem.status/1", "status");
    expect(json.next).toEqual(["mdmem enable claude-code"]);
  });

  test("a problem whose fix is not one mdmem command names mdmem doctor", async () => {
    expect(run("enable", "claude-code").code).toBe(0);
    await rm(join(root, "bin", "mdmem"));
    const status = Bun.spawnSync([process.execPath, CLI, "status", "--json"], {
      cwd: root,
      env: { ...env(), PATH: "/usr/bin:/bin" },
    });
    const json = JSON.parse(status.stdout.toString()) as {
      check: { problems: string[] };
      next: string[];
    };
    expect(json.check.problems).toEqual([
      expect.stringMatching(/^mdmem is not on PATH/u),
    ]);
    expect(json.next).toEqual(["mdmem doctor"]);
  });

  test("a local store hiding a home store with memories names the consolidation", async () => {
    const add = run(
      "add",
      "--type",
      "user",
      "--name",
      "at-home",
      "--description",
      "d"
    );
    expect(add.code).toBe(0);
    const home = run("path").out.trim();
    await storeWithoutIndex();
    expect(run("reindex").code).toBe(0);
    const status = run("status");
    expect(status.out).toEndWith(
      `\n→ mdmem enable --all\n→ mdmem consolidate --from ${home}\n`
    );
    const { json, err } = await runJson("mdmem.status/1", "status");
    expect(json.next).toEqual([
      "mdmem enable --all",
      `mdmem consolidate --from ${home}`,
    ]);
    expect(json.warnings).toEqual([expect.stringContaining(home)]);
    expect(err).toBe("");
  });
});
