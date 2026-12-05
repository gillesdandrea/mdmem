import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  GetPromptResult,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

import packageJson from "../../package.json" with { type: "json" };
import { CODEX_HOME_ENV } from "../adapters/codex.ts";
import { adapterIds, getAdapter, unknownAgent } from "../adapters/index.ts";
import {
  adapterContext,
  checkProject,
  creationLines,
  ensureStore,
  formatProjectCheck,
  locateContext,
} from "../adapters/report.ts";
import type { StoreCreation } from "../adapters/report.ts";
import { INDEX_CHANGES, INDEX_FILE } from "../core/check.ts";
import { MEMORY_TYPES } from "../core/memory.ts";
import {
  assertStoreId,
  checkMemoryWrite,
  deleteDocument,
  describeStore,
  listDocuments,
  memoryDocument,
  openStore,
  readDocument,
  searchMemories,
  secondStoreDir,
  writeDocument,
} from "../core/operations.ts";
import type {
  VersionedDocument,
  VersionedWriteResult,
  MemoryInput,
  WriteResult,
} from "../core/operations.ts";
import { getConsolidatePrompt } from "../core/protocol.ts";
import { RefusalError, refusalText } from "../core/refusal.ts";
import {
  locateStore,
  NEW_FILE_VERSION,
  placementOf,
  PLACEMENTS,
  storeAt,
  versionOf,
  VersionConflictError,
} from "../core/store.ts";
import type { MemoryStore } from "../core/store.ts";
import { andList, messageOf } from "../core/text.ts";

/**
 * MCP surface over the project's shared store, home or local (ADR 0005), for agents that would rather call
 * tools than read files. It mirrors Claude Code's memory-store tools (memory_list,
 * memory_read, memory_write: whole documents addressed by path, guarded by a required
 * if_version) plus memory_search, memory_check and memory_delete (docs/adr/0001). The
 * operations live in ../core/operations and ../core/check; writes update the index
 * automatically, so it stays up to date.
 * It also serves the consolidation prompt, as the MCP prompt consolidate.
 */

function text(body: string): CallToolResult {
  return { content: [{ type: "text", text: body }] };
}

function errorText(body: string): CallToolResult {
  return { ...text(body), isError: true };
}

/** The project's store, checked against the caller's store id (omitted means the project's store). */
function resolveStore(id?: string): MemoryStore {
  const store = openStore(process.cwd());
  assertStoreId(store, id);
  return store;
}

/**
 * The project's store for a listing or a search, checked against the caller's store id,
 * and whether it exists: with no store yet, the one the first memory_write creates,
 * which they read as holding no memories and never create.
 */
function locateForReading(id?: string): {
  store: MemoryStore;
  exists: boolean;
} {
  const location = locateStore(process.cwd());
  const store = storeAt(location);
  assertStoreId(store, id);
  return { store, exists: location.exists };
}

/** What a listing or a search adds to a store's line when the store does not exist yet. */
const NOT_CREATED = "not created yet: the first memory_write creates it";

const storeParam = z
  .string()
  .optional()
  .describe("the store's id; leave it out for the project's store");

/** The store that answered a read, as structured content: its id, placement and directory. */
const storeOutput = z.object({
  id: z.string(),
  placement: z.enum(PLACEMENTS),
  path: z.string(),
});

/** The store that answered a read, by the id memory_list gives it, its placement and its directory. */
function storeRef(store: MemoryStore): z.infer<typeof storeOutput> {
  return {
    id: describeStore(store).id,
    placement: placementOf(store),
    path: store.root,
  };
}

/** The line a search or read result opens with, naming the store that answered and its placement, and whether it is not created yet. */
function storeLine(store: MemoryStore, exists = true): string {
  const { id, placement, path } = storeRef(store);
  return `Store: ${id} (${placement}, ${path})${exists ? "" : `, ${NOT_CREATED}`}`;
}

function storesListing(store: MemoryStore, exists: boolean): string {
  const { id, description, writable, index } = describeStore(store);
  const created = exists ? "" : ` (${NOT_CREATED})`;
  return `${id} — ${description}${created} — ${writable ? "writable" : "read-only"} — index: ${index}`;
}

async function documentsListing(
  store: MemoryStore,
  options: { pathPrefix?: string; cursor?: string }
): Promise<string> {
  const { documents, nextCursor, indexMissing } = await listDocuments(
    store,
    options
  );
  const lines =
    documents.length === 0
      ? ["No memory documents."]
      : documents.map(
          ({ path, size, updated }) =>
            `${path} — ${size} bytes — updated ${updated.toISOString()}`
        );
  if (nextCursor !== undefined) {
    lines.push(`next cursor: ${nextCursor}`);
  }
  // Listing writes nothing (rule F1): it names a missing index and the command that builds it.
  if (indexMissing) {
    lines.push(
      `The store ${store.root} has no index, ${INDEX_FILE}.`,
      "→ mdmem reindex"
    );
  }
  return lines.join("\n");
}

/**
 * What memory_read returns as structured content: the store that answered, and the
 * document. A client that shows the agent the structured content instead of the text
 * blocks (Claude Code, when a tool declares an output schema) must still see the whole
 * document.
 */
const documentOutput = z.object({
  store: storeOutput,
  path: z.string(),
  content: z.string(),
  version: z.string(),
});

/** The store that answered, the document's content, then its version, each in a text block of its own; the structured content carries them too. */
function documentResult(
  store: MemoryStore,
  path: string,
  { content, version }: VersionedDocument
): CallToolResult {
  return {
    content: [
      { type: "text", text: storeLine(store) },
      { type: "text", text: content },
      { type: "text", text: `version: ${version}` },
    ],
    structuredContent: { store: storeRef(store), path, content, version },
  };
}

/** A result's warnings (a write's, or a search's broken memories), one line each, worded once. */
function warningLines(warnings: readonly string[]): string[] {
  return warnings.map((w) => `Warning: ${w}`);
}

/** The write landed, so it is not an error; its warnings (a broken memory, a stale or full index) ride along. */
function writeText(
  verb: string,
  { file, warnings }: WriteResult
): CallToolResult {
  return text([`${verb} ${file}`, ...warningLines(warnings)].join("\n"));
}

/** What memory_write takes for the memory itself: its fields, or the whole document as content. */
type WrittenMemory = Partial<MemoryInput> & { content?: string };

/** The fields memory_write needs to write the frontmatter itself; name defaults to the path's. */
const REQUIRED_FIELDS = ["description", "type", "body"] as const;

/** Every field of the memory, the one form memory_write refuses to mix with content. */
const MEMORY_FIELDS = ["name", ...REQUIRED_FIELDS] as const;

/** A memory path's `.md` extension. */
const MD_EXTENSION_RE = /\.md$/u;

/**
 * The document memory_write stores at `path`: `content` as given, or the fields
 * serialized as valid YAML frontmatter. Mixing the two forms, or leaving a required
 * field out, is refused with the arguments to pass instead.
 */
function writtenContent(path: string, memory: WrittenMemory): string {
  if (memory.content !== undefined) {
    const given = MEMORY_FIELDS.filter((field) => memory[field] !== undefined);
    if (given.length > 0) {
      throw new RefusalError(
        `Refused "${path}": the call passes both content and ${andList(given)}`,
        {
          code: "usage",
          hint: "Pass either the memory's fields or content, not both.",
        }
      );
    }
    return memory.content;
  }
  const {
    name = path.replace(MD_EXTENSION_RE, ""),
    description,
    type,
    body,
  } = memory;
  if (description !== undefined && type !== undefined && body !== undefined) {
    return memoryDocument({ name, description, type, body }).content;
  }
  const missing = REQUIRED_FIELDS.filter(
    (field) => memory[field] === undefined
  );
  throw new RefusalError(
    `Refused "${path}": ${andList(missing)} ${missing.length === 1 ? "is" : "are"} missing`,
    {
      code: "usage",
      hint: "Pass description, type and body, or the whole document as content.",
    }
  );
}

const ifVersionParam = z
  .string()
  .describe(
    "the version token from your most recent memory_read or memory_write of this path, or the literal word new for a file that does not exist yet"
  );

/**
 * What memory_write returns as structured content, one field per kind of line its
 * text holds: the path and new version, what the write did to the memory's pointer in
 * MEMORY.md, what creating the store did when the write created it (its path, the
 * import's lines, whether git ignores it), and every warning.
 */
const savedOutput = z.object({
  file: z.string(),
  version: z.string(),
  index: z.enum(INDEX_CHANGES),
  created: z
    .object({
      store: z.string(),
      placement: z.enum(PLACEMENTS),
      imported: z.array(z.string()),
      ignored: z.boolean().optional(),
    })
    .optional(),
  warnings: z.array(z.string()),
});

/** Saved: what creating the store did, if the write created it, then the path, the new version, what became of its pointer in MEMORY.md, and the write's warnings (the write itself landed). */
function savedResult(
  { file, warnings, version, index }: VersionedWriteResult,
  creation: StoreCreation
): CallToolResult {
  const lines = [
    ...creationLines(creation),
    ...warningLines(creation.warnings),
    `Saved ${file}`,
    `version: ${version}`,
    `${INDEX_FILE}: ${index}`,
    ...warningLines(warnings),
  ];
  const created = creation.created
    ? {
        store: creation.store.root,
        placement: creation.placement,
        imported: creation.imported,
        ignored: creation.ignored,
      }
    : undefined;
  const output: z.infer<typeof savedOutput> = {
    file,
    version,
    index,
    ...(created === undefined ? {} : { created }),
    warnings: [...creation.warnings, ...warnings],
  };
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: output,
  };
}

/** A version conflict hands back the document as it is now, in the text and the structured content, so the agent can merge and retry. */
function conflictResult({
  message,
  path,
  current,
}: VersionConflictError): CallToolResult {
  if (current === undefined) {
    return {
      content: [
        {
          type: "text",
          text: `${message}. Pass if_version new to create it.`,
        },
      ],
      isError: true,
    };
  }
  const version = versionOf(current);
  return {
    content: [
      {
        type: "text",
        text: `${message}. Its current content and version follow: merge your change into it, then retry with that version.`,
      },
      { type: "text", text: current },
      { type: "text", text: `version: ${version}` },
    ],
    structuredContent: { message, path, content: current, version },
    isError: true,
  };
}

/** `fn`'s result, every refusal and error it throws turned into an error result. */
async function asResult(
  fn: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    // A refusal (ADR 0002) says what to do next; a version conflict also hands back the current content.
    if (error instanceof VersionConflictError) {
      return conflictResult(error);
    }
    if (error instanceof RefusalError) {
      return errorText(refusalText(error));
    }
    // Anything else, such as a file the store cannot read, is still a result, never a crash.
    return errorText(messageOf(error));
  }
}

/** `fn` on the project's store, which must exist: reading or deleting a document refuses until the first memory_write creates it. */
function withStore(
  id: string | undefined,
  fn: (store: MemoryStore) => Promise<CallToolResult>
): Promise<CallToolResult> {
  return asResult(() => fn(resolveStore(id)));
}

/** What a tool does to the store: only reads it, or changes it. */
type ToolKind = "read" | "change";

/**
 * A tool's title and annotations, the title written once: the spec's place for a title
 * is the top level, but Claude Code reads annotations.title. Every hint is set, so no
 * client falls back on a default: a read-only tool changes nothing; a write or delete
 * replaces or removes a whole document, and the same call cannot land twice, since
 * its if_version no longer matches. No tool reaches past the project's store.
 */
function titled(
  title: string,
  kind: ToolKind
): { title: string; annotations: ToolAnnotations } {
  const changes = kind === "change";
  return {
    title,
    annotations: {
      title,
      readOnlyHint: !changes,
      destructiveHint: changes,
      idempotentHint: changes,
      openWorldHint: false,
    },
  };
}

/** The name Codex CLI gives its MCP client (codex-rs/codex-mcp, rust-v0.160.0). */
const CODEX_CLIENT = "codex-mcp-client";

/**
 * The variables of the agents' environment this server cannot see, by the client
 * that started it. Codex starts a stdio server with a cleared environment holding
 * only HOME, PATH and a few more (codex-rs/rmcp-client DEFAULT_ENV_VARS,
 * rust-v0.160.0), so without CODEX_HOME here its own CODEX_HOME is unknown.
 */
function unknownEnv(client: string | undefined): string[] {
  const codexHome = process.env[CODEX_HOME_ENV];
  return client === CODEX_CLIENT &&
    (codexHome === undefined || codexHome === "")
    ? [CODEX_HOME_ENV]
    : [];
}

/**
 * What the server tells the agent at initialization, which Claude Code injects and
 * Codex reads: what the tools are for, when the command line serves better, and the
 * commands that print the guides. The tools' descriptions hold only what a call needs;
 * the rest is in the guide `mdmem --skill mcp`.
 */
const INSTRUCTIONS =
  "mdmem keeps this project's memory: Markdown memories, one fact per file, indexed in MEMORY.md and shared by every agent on the project. Use these tools to recall and save memories: they reach the store even when it lies outside your sandbox. If your harness loads tools on demand, load every memory_* tool in one request. Use the mdmem command line for what the tools do not do, such as setup, moving the store, importing and consolidation, and to filter results through the shell. `mdmem --skill` prints the guide: when to save, what to save, and the command for each tool. `mdmem --skill mcp` prints the tools' rules: whole-document writes, if_version, conflicts and refusals.";

export async function startMcpServer(): Promise<void> {
  const server = new McpServer(
    { name: "mdmem", version: packageJson.version },
    { instructions: INSTRUCTIONS }
  );

  server.registerTool(
    "memory_list",
    {
      ...titled("List memory stores or documents", "read"),
      description:
        "With no arguments, list the memory stores: each one's id, placement and index. With store, path_prefix or cursor, list the store's documents by path, size and last update, without their content.",
      inputSchema: z.object({
        store: storeParam,
        path_prefix: z
          .string()
          .optional()
          .describe("list only the documents whose path starts with this"),
        cursor: z
          .string()
          .optional()
          .describe("the next cursor from a previous memory_list call"),
      }),
    },
    // With no store yet, it lists no memories and creates nothing.
    ({ store: id, path_prefix: pathPrefix, cursor }) =>
      asResult(async () => {
        const { store, exists } = locateForReading(id);
        if (
          id === undefined &&
          pathPrefix === undefined &&
          cursor === undefined
        ) {
          return text(storesListing(store, exists));
        }
        return text(
          exists
            ? await documentsListing(store, { pathPrefix, cursor })
            : "No memory documents."
        );
      })
  );

  server.registerTool(
    "memory_search",
    {
      ...titled("Search memory", "read"),
      description:
        "Find the memories whose name, description, headings or body hold the query's words, best match first. Returns each match's path and description; memory_read gives its content.",
      inputSchema: z.object({
        store: storeParam,
        query: z
          .string()
          .describe(
            "words to find, each matched on its own; quote an exact phrase"
          ),
      }),
    },
    // With no store yet, it finds nothing and creates nothing.
    ({ store: id, query }) =>
      asResult(async () => {
        const { store, exists } = locateForReading(id);
        const { hits, warnings } = await searchMemories(store, query);
        const lines =
          hits.length > 0
            ? hits.map((h) => `${h.file} — ${h.description}`)
            : [`No memories matching "${query}".`];
        // An unparseable memory is skipped and reported, not a failure (ADR 0002).
        return text(
          [storeLine(store, exists), ...lines, ...warningLines(warnings)].join(
            "\n"
          )
        );
      })
  );

  server.registerTool(
    "memory_check",
    {
      ...titled("Check a memory store and the agents' wiring", "read"),
      description:
        "Check the project's memory store and the agents' wiring, as `mdmem doctor` does: one line per problem, then the notes. A problem is a finding, not an error: fix a memory with memory_write or memory_delete, and tell the user about a wiring problem.",
      inputSchema: z.object({ store: storeParam }),
    },
    // Without a store, it checks the wiring alone (ADR 0004).
    ({ store: id }) =>
      asResult(async () => {
        assertStoreId(storeAt(locateStore(process.cwd())), id);
        return text(
          formatProjectCheck(
            await checkProject({
              ...locateContext(process.cwd()),
              unknownEnv: unknownEnv(server.server.getClientVersion()?.name),
            })
          )
        );
      })
  );

  server.registerTool(
    "memory_read",
    {
      ...titled("Read a memory document", "read"),
      description:
        "Read one document by its path: a memory such as prefers-bun.md, or the index, MEMORY.md. Returns the store that answered, the content, then its version: pass that version as if_version to memory_write or memory_delete.",
      inputSchema: z.object({
        store: storeParam,
        path: z
          .string()
          .describe(
            "the document's path in the store, e.g. prefers-bun.md or MEMORY.md"
          ),
      }),
      outputSchema: documentOutput,
    },
    ({ store: id, path }) =>
      withStore(id, async (store) =>
        documentResult(store, path, await readDocument(store, path))
      )
  );

  server.registerTool(
    "memory_write",
    {
      ...titled("Write a memory document", "change"),
      description:
        "Save one memory at the path <name>.md. Pass description, type and body, and mdmem writes the frontmatter. The write replaces the whole memory, so pass every line to keep. The rules for if_version, conflicts and refusals: `mdmem --skill mcp`.",
      inputSchema: z.object({
        store: storeParam,
        path: z
          .string()
          .describe(
            "the memory's path in the store: <name>.md, no directory, the name in kebab-case or snake_case"
          ),
        name: z
          .string()
          .optional()
          .describe(
            "the memory's name, equal to the path without .md; omitted, it is taken from the path"
          ),
        description: z
          .string()
          .optional()
          .describe(
            "one specific line saying what the memory holds; it decides whether a later session opens it"
          ),
        type: z.enum(MEMORY_TYPES).optional().describe("the memory's type"),
        body: z
          .string()
          .optional()
          .describe("the memory's Markdown body, with no frontmatter"),
        content: z
          .string()
          .optional()
          .describe(
            "in place of the fields above: the whole document, YAML frontmatter then the body"
          ),
        if_version: ifVersionParam,
      }),
      outputSchema: savedOutput,
    },
    // The first write creates the store the rule names, the home store unless a local one exists (ADR 0005); a refused one creates nothing.
    ({ store: id, path, if_version: ifVersion, ...memory }) =>
      asResult(async () => {
        const location = locateStore(process.cwd());
        assertStoreId(storeAt(location), id);
        const content = writtenContent(path, memory);
        checkMemoryWrite(path, content);
        // With no store, no document exists yet, so only a write with if_version new can succeed.
        if (!location.exists && ifVersion !== NEW_FILE_VERSION) {
          throw new VersionConflictError(
            path,
            undefined,
            "the file does not exist"
          );
        }
        const creation = await ensureStore(process.cwd());
        return savedResult(
          await writeDocument(creation.store, path, content, ifVersion),
          creation
        );
      })
  );

  server.registerTool(
    "memory_delete",
    {
      ...titled("Delete a memory document", "change"),
      description:
        "Delete one memory by its path; mdmem updates the index. If the memory changed since the version you pass, the delete is refused and returns its current content and version.",
      inputSchema: z.object({
        store: storeParam,
        path: z
          .string()
          .describe(
            "the memory's path in the store, with no directory, e.g. prefers-bun.md"
          ),
        if_version: z
          .string()
          .describe(
            "the version token from your most recent memory_read or memory_write of this path"
          ),
      }),
    },
    ({ store: id, path, if_version: ifVersion }) =>
      withStore(id, async (store) =>
        writeText("Deleted", await deleteDocument(store, path, ifVersion))
      )
  );

  server.registerPrompt(
    "consolidate",
    {
      title: "Consolidate memory",
      description:
        "A consolidation pass over the project's memory store: orient on the existing memories, gather recent signal, merge and correct memories, prune stale ones, and reconcile them with the project's instruction files. Pass agent to point it at that agent's past sessions of the project, and from to fold a second store into this one.",
      argsSchema: z.object({
        agent: z
          .string()
          .optional()
          .describe(
            `the agent running the pass (${adapterIds().join(", ")}): the prompt names where its past sessions of the project are`
          ),
        from: z
          .string()
          .optional()
          .describe(
            "the directory of a second store to fold into this one, such as the home store a local store hides"
          ),
      }),
    },
    ({ agent, from }): GetPromptResult => {
      const adapter = agent === undefined ? undefined : getAdapter(agent);
      if (agent !== undefined && adapter === undefined) {
        throw new Error(refusalText(unknownAgent(agent)));
      }
      const store = resolveStore();
      const fromDir =
        from === undefined
          ? undefined
          : secondStoreDir(process.cwd(), from, store);
      const { project, env, home } = adapterContext(process.cwd(), store);
      const history =
        project === undefined
          ? undefined
          : adapter?.sessionHistory?.({ projectRoot: project.root, env, home });
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: getConsolidatePrompt(store.root, history, fromDir),
            },
          },
        ],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("mdmem MCP server running on stdio\n");
}
