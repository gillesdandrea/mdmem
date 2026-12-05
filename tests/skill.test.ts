import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import { ACCEPTED_FLAGS, parseCommandLine } from "../src/cli/parse.ts";
import { EXIT_CODES } from "../src/core/exit-codes.ts";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "src", "cli", "index.ts");
const FRONTMATTER = /^---\n(?<yaml>[\s\S]*?)\n---\n/u;
const CODE_SPAN = /`(?<code>[^`\n]+)`/gu;
const WORD = /"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>\S+)/gu;
const FLAG = /^--?[A-Za-z][\w-]*$/u;
/** A row of an exit-code table: | <exit> | `<slug>` | <meaning> |. */
const EXIT_ROW = /^\| \d+ \| `[a-z-]+` \| .+ \|$/u;

/** Each guide `mdmem --skill` prints, the main skill first, then each topic's (rule G1), with its text. */
const GUIDES = await Promise.all(
  [
    { topic: undefined, name: "mdmem", file: "SKILL.md" },
    { topic: "mcp", name: "mdmem-mcp", file: "skills/mcp.md" },
    { topic: "memories", name: "mdmem-memories", file: "skills/memories.md" },
  ].map(async (guide) => ({
    ...guide,
    args: guide.topic === undefined ? [] : [guide.topic],
    text: await readFile(join(ROOT, "src", "cli", guide.file), "utf-8"),
  }))
);
const [MAIN] = GUIDES;
const skill = MAIN?.text ?? "";

/** Every inline code span of `text`. */
function spansOf(text: string): string[] {
  return [...text.matchAll(CODE_SPAN)].map((match) => match.groups?.code ?? "");
}

/** A command line split into words as a shell would, quotes removed. */
function words(line: string): string[] {
  return [...line.matchAll(WORD)].map(
    ({ groups }) => groups?.double ?? groups?.single ?? groups?.bare ?? ""
  );
}

/** A guide's frontmatter fields. */
function frontmatterOf(text: string): Record<string, unknown> {
  const yaml = FRONTMATTER.exec(text)?.groups?.yaml;
  expect(yaml).toBeDefined();
  return parseYaml(yaml ?? "") as Record<string, unknown>;
}

/** Run `mdmem` with `args` in an empty directory, with a temp home. */
async function runInEmptyDir(...args: string[]) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "mdmem-skill-")));
  try {
    const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
      cwd: dir,
      env: { ...process.env, HOME: join(dir, "home") },
    });
    return {
      code: proc.exitCode,
      out: proc.stdout.toString(),
      err: proc.stderr.toString(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the skill", () => {
  test("it gives at least ten mdmem command lines, each parsed below", () => {
    expect(
      spansOf(skill).filter((span) => span.startsWith("mdmem ")).length
    ).toBeGreaterThanOrEqual(10);
  });

  test("it names --force, the CLI's overwrite flag", () => {
    expect(spansOf(skill).flatMap(words)).toContain("--force");
  });

  test("the parser the skill is checked with refuses an unknown command or flag", () => {
    expect(() => parseCommandLine(["nope"])).toThrow();
    expect(() => parseCommandLine(["add", "--forse"])).toThrow();
    expect(() => parseCommandLine(["list", "--all"])).toThrow();
    expect(() => parseCommandLine(["read"])).toThrow();
    expect(() => parseCommandLine(["add", "--help"])).not.toThrow();
  });

  test("its exit-code table holds every row of the enumeration, and no other", () => {
    const rows = skill
      .split("\n")
      .filter((line) => EXIT_ROW.test(line))
      .toSorted();
    const expected = Object.entries(EXIT_CODES)
      .map(
        ([slug, { code, meaning }]) => `| ${code} | \`${slug}\` | ${meaning} |`
      )
      .toSorted();
    expect(rows).toEqual(expected);
  });

  test("it names each topic's command, so an agent never guesses a topic", () => {
    for (const { args } of GUIDES.slice(1)) {
      expect(spansOf(skill)).toContain(["mdmem", "--skill", ...args].join(" "));
    }
    expect(spansOf(skill)).toContain("mdmem --skill list");
  });
});

describe.each(GUIDES)("the guide $name", (guide) => {
  test("mdmem --skill prints it byte for byte in an empty directory, and exits 0", async () => {
    const printed = await runInEmptyDir("--skill", ...guide.args);
    expect(printed.err).toBe("");
    expect(printed.code).toBe(0);
    expect(printed.out).toBe(guide.text);
  });

  test("its frontmatter names it and says when to use it, in 1,024 characters at most", () => {
    const { name, description } = frontmatterOf(guide.text);
    expect(name).toBe(guide.name);
    expect(typeof description).toBe("string");
    expect((description as string).length).toBeGreaterThan(0);
    expect((description as string).length).toBeLessThanOrEqual(1024);
  });

  test("it fits the budget of 150 lines and 8 KB", () => {
    expect(guide.text.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
    expect(Buffer.byteLength(guide.text)).toBeLessThanOrEqual(8 * 1024);
  });

  test("every mdmem command line it gives parses with the CLI's parser", () => {
    const lines = spansOf(guide.text)
      .filter((span) => span.startsWith("mdmem "))
      .map((span) => words(span).slice(1));
    expect(lines.length).toBeGreaterThan(0);
    for (const argv of lines) {
      expect(() => parseCommandLine(argv), argv.join(" ")).not.toThrow();
    }
  });

  test("every flag it names is one an mdmem command accepts", () => {
    const flags = spansOf(guide.text)
      .flatMap(words)
      .filter((word) => FLAG.test(word));
    for (const flag of flags) {
      expect(ACCEPTED_FLAGS, flag).toContain(flag);
    }
  });
});

/** A guide's text with its hard wraps and their indentation undone, so a sentence reads across line breaks. */
function unwrapped(file: string): string {
  return (GUIDES.find((guide) => guide.file === file)?.text ?? "").replaceAll(
    /\n */gu,
    " "
  );
}

describe("the rules the memory protocol moved into the guides", () => {
  test.each([
    [
      "skills/memories.md",
      "keep a user memory to what helps, with no judgement",
      "`user`: who the user is, such as their role, expertise and preferences; keep to what helps you work with them, and leave out anything that reads as a judgement of them.",
    ],
    [
      "skills/memories.md",
      "save confirmations as well as corrections",
      "`feedback`: save confirmed approaches as well as corrections, since a confirmation is as easy to lose.",
    ],
    [
      "skills/memories.md",
      "write absolute dates in a project memory",
      '`project`: turn a relative date into an absolute one, since a later session cannot tell what "next week" meant.',
    ],
    [
      "skills/memories.md",
      "link memories liberally",
      "Link related memories with `[[name]]`, liberally: a link to a memory not written yet marks one worth writing.",
    ],
    [
      "skills/memories.md",
      "ask what was non-obvious when asked to save what stays out",
      "Asked to save something the store leaves out, ask what was non-obvious about it and save that instead.",
    ],
    [
      "skills/memories.md",
      "check a memory's claim about an external tool",
      "Check a claim a memory makes about an external tool, library or service before acting on it or repeating it, since a memory records what was believed when it was written.",
    ],
    [
      "skills/memories.md",
      "keep project knowledge in the store, and another memory under its own rules",
      "The store is the primary place for what the user wants, what is known about the project and how to work in it, saved without waiting to be asked. If you also use another memory, your harness's own or a tool's, it holds what is about you and your sessions, under its own rules for when to update it.",
    ],
    [
      "skills/memories.md",
      "put current instructions and verified facts first, then the store over another memory",
      "The user's current instructions and verified facts take precedence over any memory; on anything about the project, the store takes precedence over older notes in that other memory.",
    ],
    [
      "skills/memories.md",
      "tell the user when a home store is out of reach",
      "A home store, under `~/.mdmem/`, lies outside the project: a sandboxed agent may not reach it without the MCP tools, so tell the user when you cannot save there.",
    ],
    [
      "skills/mcp.md",
      "expect the changed-on-disk notice after a memory_write",
      "After your own `memory_write`, your harness may report that a file in the store changed on disk: that is the write you just made, and needs no re-read.",
    ],
    [
      "SKILL.md",
      "name the memory an answer comes from",
      "When an answer comes from a memory, name its path in the store, so the user can open or correct it.",
    ],
  ])("%s says to %s", (file, _behavior, sentence) => {
    expect(unwrapped(file)).toContain(sentence);
  });
});

describe("mdmem --skill list", () => {
  test("lists each guide's command with its description, in an empty directory", async () => {
    const listed = await runInEmptyDir("--skill", "list");
    expect(listed.err).toBe("");
    expect(listed.code).toBe(0);
    expect(listed.out.trimEnd().split("\n")).toEqual(
      GUIDES.map(
        ({ args, text }) =>
          `${["mdmem --skill", ...args].join(" ")} — ${frontmatterOf(text).description}`
      )
    );
  });

  test("an unknown topic is not found, and the hint names the index", async () => {
    const topic = await runInEmptyDir("--skill", "flows");
    expect(topic.out).toBe("");
    expect(topic.code).toBe(3);
    expect(topic.err).toBe(
      'mdmem: no skill topic "flows"\nhint: Run `mdmem --skill list`.\n'
    );
  });
});
