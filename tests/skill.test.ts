import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import { ACCEPTED_FLAGS, parseCommandLine } from "../src/cli/parse.ts";
import { EXIT_CODES } from "../src/core/exit-codes.ts";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "src", "cli", "index.ts");
const SKILL_FILE = join(ROOT, "src", "cli", "SKILL.md");
const FRONTMATTER = /^---\n(?<yaml>[\s\S]*?)\n---\n/u;
const CODE_SPAN = /`(?<code>[^`\n]+)`/gu;
const WORD = /"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>\S+)/gu;
const FLAG = /^--?[A-Za-z][\w-]*$/u;
/** A row of an exit-code table: | <exit> | `<slug>` | <meaning> |. */
const EXIT_ROW = /^\| \d+ \| `[a-z-]+` \| .+ \|$/u;

const skill = await readFile(SKILL_FILE, "utf-8");

/** Every inline code span of the skill. */
const spans = [...skill.matchAll(CODE_SPAN)].map(
  (match) => match.groups?.code ?? ""
);

/** A command line split into words as a shell would, quotes removed. */
function words(line: string): string[] {
  return [...line.matchAll(WORD)].map(
    ({ groups }) => groups?.double ?? groups?.single ?? groups?.bare ?? ""
  );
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
  test("mdmem --skill prints the skill byte for byte in an empty directory, and exits 0", async () => {
    const printed = await runInEmptyDir("--skill");
    expect(printed.err).toBe("");
    expect(printed.code).toBe(0);
    expect(printed.out).toBe(skill);
  });

  test("its frontmatter names mdmem and says when to use it, in 1,024 characters at most", () => {
    const yaml = FRONTMATTER.exec(skill)?.groups?.yaml;
    expect(yaml).toBeDefined();
    const { name, description } = parseYaml(yaml ?? "") as Record<
      string,
      unknown
    >;
    expect(name).toBe("mdmem");
    expect(typeof description).toBe("string");
    expect((description as string).length).toBeGreaterThan(0);
    expect((description as string).length).toBeLessThanOrEqual(1024);
  });

  test("it fits the budget of 150 lines and 8 KB", () => {
    expect(skill.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(8 * 1024);
  });

  test("every mdmem command line it gives parses with the CLI's parser", () => {
    const lines = spans
      .filter((span) => span.startsWith("mdmem "))
      .map((span) => words(span).slice(1));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    for (const argv of lines) {
      expect(() => parseCommandLine(argv), argv.join(" ")).not.toThrow();
    }
  });

  test("every flag it names is one an mdmem command accepts", () => {
    const flags = spans.flatMap(words).filter((word) => FLAG.test(word));
    expect(flags).toContain("--force");
    for (const flag of flags) {
      expect(ACCEPTED_FLAGS, flag).toContain(flag);
    }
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

  test("a topic after --skill is not found: mdmem has one skill", async () => {
    const topic = await runInEmptyDir("--skill", "flows");
    expect(topic.out).toBe("");
    expect(topic.code).toBe(3);
    expect(topic.err).toBe(
      'mdmem: no skill topic "flows": mdmem has one skill\nhint: Run `mdmem --skill`.\n'
    );
  });
});
