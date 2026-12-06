import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli", "index.ts");

/**
 * A temp directory holding the home, the agents' directories and a project, so
 * setup never touches the real ~/.claude, ~/.agents, ~/.bob or ~/.codex.
 */
let tmp = "";
let home = "";
let project = "";

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "mdmem-setup-")));
  home = join(tmp, "home");
  project = join(tmp, "project");
  await mkdir(home);
  await mkdir(project);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Run `mdmem` in the project with the temp home; `path` replaces PATH, so no real agent command is found. */
function run(args: string[], env: Record<string, string> = {}) {
  const { CLAUDE_CONFIG_DIR: _c, CODEX_HOME: _x, ...rest } = process.env;
  const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: project,
    env: { ...rest, HOME: home, PATH: join(tmp, "bin"), ...env },
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

const claudeStub = () => join(home, ".claude", "skills", "mdmem", "SKILL.md");
const codexStub = () => join(home, ".agents", "skills", "mdmem", "SKILL.md");
const bobStub = () => join(home, ".bob", "skills", "mdmem", "SKILL.md");

describe("setup", () => {
  test("setup claude installs the hooks and the skill stub, and a second run reports unchanged", async () => {
    const first = run(["setup", "claude"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toStartWith(
      [
        "claude  hooks created    ~/.claude/settings.json, ~/.claude.json",
        "        skill created    ~/.claude/skills/mdmem/SKILL.md",
      ].join("\n")
    );
    const stub = await readFile(claudeStub(), "utf-8");
    expect(stub).toContain("name: mdmem\n");
    expect(stub).toContain('mdmem-stub: "1"');
    expect(stub).toContain("Run `mdmem --skill`");
    const settings = await readFile(
      join(home, ".claude", "settings.json"),
      "utf-8"
    );
    expect(settings).toContain("mdmem hook claude-code protocol --global");
    const config = await readFile(join(home, ".claude.json"), "utf-8");
    expect(config).toContain('"mdmem"');

    const second = run(["setup", "claude"]);
    expect(second.code).toBe(0);
    expect(second.out).toBe(
      [
        "claude  hooks unchanged  ~/.claude/settings.json, ~/.claude.json",
        "        skill unchanged  ~/.claude/skills/mdmem/SKILL.md",
        "",
      ].join("\n")
    );
  });
});

describe("setup, the agents named", () => {
  test("with no agent named, setup exits 2, lists the agents found and writes nothing", async () => {
    await mkdir(join(home, ".codex"));
    await mkdir(join(home, ".bob"));
    const result = run(["setup"]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toBe(
      "mdmem: name the agents: setup claude codex bob (found: codex, bob)\nhint: Run `mdmem setup codex`, naming each agent to set up.\n"
    );
    expect(existsSync(codexStub())).toBe(false);
    expect(existsSync(bobStub())).toBe(false);
  });

  test("--remove and --dry-run need the agents too, and the hint keeps their flags", async () => {
    await mkdir(join(home, ".codex"));
    expect(run(["setup", "codex"]).code).toBe(0);
    const remove = run(["setup", "--remove"]);
    expect(remove.code).toBe(2);
    expect(remove.err).toBe(
      "mdmem: name the agents: setup claude codex bob --remove (found: codex)\nhint: Run `mdmem setup codex --remove`, naming each agent to remove mdmem from.\n"
    );
    expect(existsSync(codexStub())).toBe(true);
    const dryRun = run(["setup", "--dry-run", "--project"]);
    expect(dryRun.code).toBe(2);
    expect(dryRun.out).toBe("");
    expect(dryRun.err).toBe(
      "mdmem: name the agents: setup claude codex bob --project --dry-run (found: codex)\nhint: Run `mdmem setup codex --project --dry-run`, naming each agent to set up.\n"
    );
  });

  test("with no agent found, the message says none and the hint names claude", () => {
    const result = run(["setup"]);
    expect(result.code).toBe(2);
    expect(result.err).toBe(
      "mdmem: name the agents: setup claude codex bob (found: none)\nhint: Run `mdmem setup claude`, naming each agent to set up.\n"
    );
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  test("under --json, the refusal is mdmem.error/1 with the code usage", () => {
    const result = run(["setup", "--json"]);
    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(JSON.parse(result.err)).toEqual({
      schema: "mdmem.error/1",
      error: {
        code: "usage",
        message: "name the agents: setup claude codex bob (found: none)",
        hint: "Run `mdmem setup claude`, naming each agent to set up.",
      },
    });
  });

  test("--check with no agent named reports every agent found, and only those", async () => {
    await mkdir(join(home, ".codex"));
    await mkdir(join(home, ".bob"));
    const result = run(["setup", "--check"]);
    expect(result.code).toBe(1);
    expect(result.out).toBe(
      [
        "bob     hooks missing    ~/.bob/settings/settings.json, ~/.bob/settings/mcp.json",
        "        skill missing    ~/.bob/skills/mdmem/SKILL.md",
        "codex   hooks missing    ~/.codex/hooks.json, ~/.codex/config.toml",
        "        skill missing    ~/.agents/skills/mdmem/SKILL.md",
        "",
      ].join("\n")
    );
    expect(existsSync(codexStub())).toBe(false);
  });

  test("--check with no agent found says so, writes nothing and exits 1", () => {
    const result = run(["setup", "--check"]);
    expect(result.code).toBe(1);
    expect(result.out).toStartWith(
      "No supported agent found on this machine.\n"
    );
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });
});

describe("setup flags", () => {
  test("--dry-run reports what setup would do and writes nothing", () => {
    const result = run(["setup", "claude", "codex", "--dry-run"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toBe(
      [
        "Dry run: what setup would do. Nothing is written.",
        "claude  hooks created    ~/.claude/settings.json, ~/.claude.json",
        "        skill created    ~/.claude/skills/mdmem/SKILL.md",
        "codex   hooks created    ~/.codex/hooks.json, ~/.codex/config.toml",
        "        skill created    ~/.agents/skills/mdmem/SKILL.md",
        "",
      ].join("\n")
    );
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
    expect(existsSync(join(home, ".codex"))).toBe(false);
    expect(existsSync(join(home, ".agents"))).toBe(false);
  });

  test("--check exits 1 until every part is current, then 0, and writes nothing", () => {
    const before = run(["setup", "bob", "--check"]);
    expect(before.code).toBe(1);
    expect(before.out).toBe(
      [
        "bob     hooks missing    ~/.bob/settings/settings.json, ~/.bob/settings/mcp.json",
        "        skill missing    ~/.bob/skills/mdmem/SKILL.md",
        "",
      ].join("\n")
    );
    expect(existsSync(join(home, ".bob"))).toBe(false);
    expect(run(["setup", "bob"]).code).toBe(0);
    const after = run(["setup", "bob", "--check"]);
    expect(after.code).toBe(0);
    expect(after.out).toContain("hooks current ");
    expect(after.out).toContain("skill current ");
  });

  test("--check reports a stub of an older wording as outdated, and setup updates it", async () => {
    expect(run(["setup", "codex"]).code).toBe(0);
    const stub = await readFile(codexStub(), "utf-8");
    const old = stub.replace(
      "Run `mdmem --skill`",
      "Please run `mdmem --skill`"
    );
    await writeFile(codexStub(), old, "utf-8");
    const check = run(["setup", "codex", "--check"]);
    expect(check.code).toBe(1);
    expect(check.out).toContain("skill outdated ");
    expect(run(["setup", "codex"]).out).toContain("skill updated  ");
    expect(run(["setup", "codex", "--check"]).code).toBe(0);
  });

  test("--remove takes out the hooks and the stub, and leaves the user's own settings", async () => {
    await mkdir(join(home, ".claude"));
    await writeFile(
      join(home, ".claude", "settings.json"),
      `${JSON.stringify({ theme: "dark" })}\n`,
      "utf-8"
    );
    expect(run(["setup", "claude"]).code).toBe(0);
    const removed = run(["setup", "claude", "--remove"]);
    expect(removed.code).toBe(0);
    expect(removed.out).toBe(
      [
        "claude  hooks removed    ~/.claude/settings.json, ~/.claude.json",
        "        skill removed    ~/.claude/skills/mdmem/SKILL.md",
        "",
      ].join("\n")
    );
    expect(existsSync(join(home, ".claude", "skills", "mdmem"))).toBe(false);
    const settings = JSON.parse(
      await readFile(join(home, ".claude", "settings.json"), "utf-8")
    );
    expect(settings).toEqual({ theme: "dark" });
    expect(run(["setup", "claude", "--remove"]).out).toContain(
      "hooks unchanged "
    );
  });

  test("a skill named mdmem that setup did not install is left as it is, with a warning", async () => {
    const mine = "---\nname: mdmem\ndescription: my own copy\n---\nMine.\n";
    await mkdir(join(home, ".bob", "skills", "mdmem"), { recursive: true });
    await writeFile(bobStub(), mine, "utf-8");
    const result = run(["setup", "bob"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "        skill foreign    ~/.bob/skills/mdmem/SKILL.md\n"
    );
    expect(result.err).toContain("is a skill mdmem setup did not install");
    expect(result.err).toContain("\nhint: ");
    expect(run(["setup", "bob", "--remove"]).code).toBe(0);
    expect(await readFile(bobStub(), "utf-8")).toBe(mine);
    expect(run(["setup", "bob", "--check"]).code).toBe(1);
  });

  test("--project installs in the project's files, reported relative to its root", () => {
    const result = run(["setup", "claude", "codex", "bob", "--project"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toStartWith(
      [
        "claude  hooks created    .claude/settings.json, .mcp.json",
        "        skill created    .claude/skills/mdmem/SKILL.md",
      ].join("\n")
    );
    expect(result.out).toContain(
      "        skill created    .agents/skills/mdmem/SKILL.md\n"
    );
    expect(result.out).toContain(
      "        skill created    .bob/skills/mdmem/SKILL.md\n"
    );
    expect(
      existsSync(join(project, ".bob", "skills", "mdmem", "SKILL.md"))
    ).toBe(true);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(
      run(["setup", "--project", "claude", "codex", "bob", "--check"]).code
    ).toBe(0);
  });

  test("--snippet prints one line naming mdmem --skill, and changes nothing", () => {
    const result = run(["setup", "--snippet"]);
    expect(result.code).toBe(0);
    expect(result.out.split("\n")).toHaveLength(2);
    expect(result.out).toContain("`mdmem --skill`");
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  test("--mcp is accepted and installs what setup installs anyway", () => {
    const result = run(["setup", "claude", "--mcp", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("claude  hooks created ");
  });

  test("claude-code names Claude Code too, and an agent named twice is set up once", () => {
    const result = run(["setup", "claude-code", "claude", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.out.match(/^claude /gmu)).toHaveLength(1);
  });

  test("an unknown agent or two modes at once is a usage error, and nothing is written", () => {
    const unknown = run(["setup", "claude", "cursor"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toBe(
      'mdmem: unknown agent "cursor"\nhint: Name one of the known agents: claude, codex, bob.\n'
    );
    expect(run(["setup", "--check", "--remove"]).code).toBe(2);
    expect(run(["setup", "--snippet", "claude"]).code).toBe(2);
    expect(run(["setup", "--check", "--dry-run"]).code).toBe(2);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });
});

describe("enable keeps working", () => {
  test("enable claude wires Claude Code as enable claude-code does", () => {
    const result = run(["enable", "claude"]);
    expect(result.code).toBe(0);
    expect(result.out).toStartWith("Claude Code (global)\n");
    expect(run(["setup", "claude", "--check"]).out).toContain("hooks current ");
  });

  test("the root help lists setup beside enable and disable", () => {
    const page = run(["--help"]).out;
    for (const command of ["setup", "enable", "disable"]) {
      expect(page).toMatch(new RegExp(`^ {2}${command} `, "mu"));
    }
  });
});

describe("setup --help", () => {
  test("shows every flag setup accepts, the agents and the files per scope", () => {
    const page = run(["setup", "--help"]);
    expect(page.code).toBe(0);
    expect(page.out).toStartWith("Usage: mdmem [-C <dir>] setup <agent>… ");
    for (const flag of [
      "--check",
      "--remove",
      "--dry-run",
      "--project",
      "--snippet",
      "--mcp",
    ]) {
      expect(page.out).toMatch(new RegExp(`^ {2}${flag} `, "mu"));
    }
    expect(page.out).toContain(
      "claude, codex, bob\n  claude-code, the former name of claude, works until 1.0"
    );
    expect(page.out).toContain("~/.agents/skills/mdmem/SKILL.md");
    expect(page.out).toContain("  1  outdated ");
  });
});

/** `mdmem hook <agent> <part>` given `payload` on stdin, in the project with the temp home. */
function hook(agent: string, part: string, payload: object) {
  const { CLAUDE_CONFIG_DIR: _c, CODEX_HOME: _x, ...rest } = process.env;
  const proc = Bun.spawnSync([process.execPath, CLI, "hook", agent, part], {
    cwd: project,
    env: { ...rest, HOME: home, PATH: join(tmp, "bin") },
    stdin: Buffer.from(JSON.stringify(payload)),
  });
  return { out: proc.stdout.toString(), err: proc.stderr.toString() };
}

describe("the agent is claude; claude-code is its former name until 1.0", () => {
  test("status names the agent claude in JSON, under the same schema", () => {
    expect(run(["enable", "claude"]).code).toBe(0);
    const json = JSON.parse(run(["status", "--json"]).out);
    expect(json.schema).toBe("mdmem.status/1");
    expect(json.agents.map((agent: { id: string }) => agent.id)).toEqual([
      "claude",
      "bob",
      "codex",
    ]);
  });

  test("setup still writes the hook commands under the former name, which every mdmem release runs", async () => {
    expect(run(["setup", "claude"]).code).toBe(0);
    const settings = await readFile(
      join(home, ".claude", "settings.json"),
      "utf-8"
    );
    for (const part of ["protocol", "index", "prompt"]) {
      expect(settings).toContain(`"mdmem hook claude-code ${part} --global"`);
    }
    expect(settings).not.toContain("mdmem hook claude ");
  });

  test("hook claude prints what hook claude-code prints", () => {
    const payload = {
      cwd: project,
      hook_event_name: "SessionStart",
      source: "startup",
    };
    const current = hook("claude", "index", payload);
    expect(current.out).toContain("Store: none yet");
    expect(hook("claude-code", "index", payload)).toEqual(current);
  });

  test("import, consolidate --agent and the unknown-agent hint take claude, and claude-code too", () => {
    for (const agent of ["claude", "claude-code"]) {
      const imported = run(["import", agent]);
      expect(imported.err).toBe("");
      expect(imported.code).toBe(0);
      expect(imported.out).toEndWith("→ mdmem enable claude\n");
      const consolidate = run(["consolidate", "--agent", agent]);
      expect(consolidate.err).toBe("");
      expect(consolidate.code).toBe(0);
    }
    expect(run(["enable", "cursor"]).err).toBe(
      'mdmem: unknown agent "cursor"\nhint: Name one of the known agents: claude, bob, codex.\n'
    );
  });
});
