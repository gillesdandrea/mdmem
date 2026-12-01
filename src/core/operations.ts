import { existsSync, statSync } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import {
  INDEX_FILE,
  brokenProblem,
  indexHeader,
  loadMemories,
  POINTER_MAX_CHARS,
  pointerLength,
  refreshIndex,
  reindex,
} from "./check.ts";
import type { IndexChange } from "./check.ts";
import { isIgnoredByGit } from "./git.ts";
import type { Memory, MemoryType } from "./memory.ts";
import {
  isQuotingError,
  MEMORY_NAME_RE,
  YAML_QUOTING_FIX,
  memoryFileFor,
  memoryFileName,
  parseMemory,
  parseMemoryFile,
  serializeMemory,
} from "./memory.ts";
import { RefusalError } from "./refusal.ts";
import { rankDocuments } from "./search.ts";
import { assertNoSecrets } from "./secrets.ts";
import {
  locateStore,
  NEW_FILE_VERSION,
  placementOf,
  PROJECT_FILE,
  STORE_DIR,
  homeStoresDir,
  MemoryStore,
  realDir,
  storeAt,
  versionOf,
} from "./store.ts";
import type { DocumentInfo, StoreLocation } from "./store.ts";
import { messageOf, oneLine } from "./text.ts";

/**
 * Memory-level operations shared by both surfaces (CLI and MCP). They compose the
 * store's file ops with memory (de)serialization and the Check module (./check.ts),
 * which loads the memories and refreshes the index, so the two surfaces can't drift —
 * the CLI and MCP keep only their own argument parsing and output. The document
 * operations (writeDocument, deleteDocument) are the one path by which a memory is
 * written or deleted, and every validation lives there; readDocument reads one memory
 * by its path, and searchMemories ranks the memories the Check module loads with the
 * search module (./search.ts).
 */

/**
 * Why a project has no store to read, and what creates one: the first memory write
 * creates the home store (ADR 0005).
 */
export function noStoreRefusal(location: StoreLocation): RefusalError {
  return new RefusalError(
    `No store for this project yet: the first memory write (memory_write, \`mdmem add\`) creates the home store ${location.home}`
  );
}

/** The store of the project holding `startDir` (store.ts's locateStore says where it is); refused when it does not exist yet. */
export function openStore(startDir: string): MemoryStore {
  const location = locateStore(startDir);
  if (!location.exists) {
    throw noStoreRefusal(location);
  }
  return storeAt(location);
}

/** Write the store's project file, naming the project root it serves. */
export async function writeProjectFile(store: MemoryStore): Promise<void> {
  await writeFile(
    join(store.root, PROJECT_FILE),
    `${store.project}\n`,
    "utf-8"
  );
}

/**
 * Create `store`, with its project file and an index holding only its header
 * (check.ts's indexHeader). It never edits `.gitignore`: whether to ignore or
 * commit a local store is the user's choice.
 */
export async function createStore(store: MemoryStore): Promise<MemoryStore> {
  await mkdir(store.root, { recursive: true });
  await writeProjectFile(store);
  await store.create(INDEX_FILE, indexHeader(store.project));
  await reindex(store);
  return store;
}

/**
 * Whether `path` names the index. The match ignores case: on a case-insensitive
 * filesystem (macOS, Windows) `memory.md` opens `MEMORY.md`, so a write or delete
 * there would reach the index.
 */
function isIndexPath(path: string): boolean {
  return path.toLowerCase() === INDEX_FILE.toLowerCase();
}

/** How many memories the store at `dir` holds: its `*.md` files but the index; 0 when it does not exist. */
export async function memoryCountAt(dir: string): Promise<number> {
  const files = await new MemoryStore(dir).listFiles();
  return files.filter((file) => !isIndexPath(file)).length;
}

/** Move the store directory `from` to `to`, replacing `to` when it exists; across filesystems, copied then removed. */
export async function moveStoreDir(from: string, to: string): Promise<void> {
  await rm(to, { recursive: true, force: true });
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    // A home store and a project on different volumes cannot be renamed into one another.
    if (
      !(error instanceof Error && "code" in error && error.code === "EXDEV")
    ) {
      throw error;
    }
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
}

/** A home store as `mdmem store list` shows it. */
export interface HomeStoreInfo {
  key: string;
  dir: string;
  /** The project root its project file names; undefined without one. */
  project?: string;
  /** Whether its project file names a directory that no longer exists; false without a project file. */
  projectMissing: boolean;
  memoryCount: number;
}

async function readProjectFile(dir: string): Promise<string | undefined> {
  try {
    const text = await readFile(join(dir, PROJECT_FILE), "utf-8");
    return text.trim() === "" ? undefined : text.trim();
  } catch {
    return undefined;
  }
}

/** Every home store under `~/.mdmem`, by key; none when that directory does not exist. */
export async function listHomeStores(home?: string): Promise<HomeStoreInfo[]> {
  const stores = homeStoresDir(home);
  if (!existsSync(stores)) {
    return [];
  }
  const entries = await readdir(stores, { withFileTypes: true });
  const keys = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
  return await Promise.all(
    keys.map(async (key) => {
      const dir = join(stores, key);
      const [project, memoryCount] = await Promise.all([
        readProjectFile(dir),
        memoryCountAt(dir),
      ]);
      return {
        key,
        dir,
        ...(project === undefined ? {} : { project }),
        projectMissing: project !== undefined && !existsSync(project),
        memoryCount,
      };
    })
  );
}

/**
 * The directory of a second store a consolidation folds into `store`, resolved from
 * `cwd`; refused when it is not a directory, or is `store` itself.
 */
export function secondStoreDir(
  cwd: string,
  from: string,
  store: MemoryStore
): string {
  const dir = resolve(cwd, from);
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new RefusalError(
      `${dir} is not a directory: --from names the directory of a store to fold in, as \`mdmem status\` names a home store a local one hides`
    );
  }
  // Through a symlink, too: folding the store into itself would delete it.
  if (realDir(dir) === realDir(store.root)) {
    throw new RefusalError(
      `${dir} is this project's store: --from names another store to fold into it`
    );
  }
  return dir;
}

/** Whether git ignores the local store of the project at `root`; undefined outside a git work tree. */
export function localStoreIgnored(root: string): boolean | undefined {
  return isIgnoredByGit(root, STORE_DIR);
}

/**
 * The memory file a write touched, and the warnings the write leaves: a broken
 * memory met while updating MEMORY.md, MEMORY.md near or over the size a
 * session-start hook can inject, or MEMORY.md stale because it could not be updated.
 * The write landed either way, so callers report it, then each warning. The warnings
 * are worded once in ./check.ts so the CLI and MCP say the same thing.
 */
export interface WriteResult {
  file: string;
  warnings: string[];
}

/** How many documents one listing page holds; a longer listing continues from a cursor. */
export const STORE_PAGE_SIZE = 50;

/** A memory store as a stores listing shows it. */
export interface StoreInfo {
  id: string;
  description: string;
  writable: boolean;
  index: string;
}

/** mdmem serves one store per project, named after the project's root directory; its description names the placement (ADR 0005). */
export function describeStore(store: MemoryStore): StoreInfo {
  const id = basename(store.project);
  return {
    id,
    description: `Shared memory for ${id}, the ${placementOf(store)} store ${store.root}`,
    writable: true,
    index: INDEX_FILE,
  };
}

/** Accept a caller's store id: omitted or the project's store id; anything else names the valid ids. */
export function assertStoreId(
  store: MemoryStore,
  id: string | undefined
): void {
  const valid = describeStore(store).id;
  if (id !== undefined && id !== valid) {
    throw new RefusalError(`Unknown store "${id}". Valid store ids: ${valid}`);
  }
}

export interface DocumentPage {
  documents: DocumentInfo[];
  /** Set when more documents follow: pass it back as `cursor` to continue. */
  nextCursor?: string;
}

/**
 * One page of the store's memory documents, sorted by path. The store is flat, so
 * `pathPrefix` filters top-level names; `cursor` is the last path of the previous page.
 * A missing index is created first, as `readDocument` does, so the listing shows it;
 * if it can't be created, the rest is still listed.
 */
export async function listDocuments(
  store: MemoryStore,
  { pathPrefix = "", cursor }: { pathPrefix?: string; cursor?: string } = {}
): Promise<DocumentPage> {
  if (!store.exists(INDEX_FILE)) {
    await refreshIndex(store);
  }
  const all = await store.listDocuments();
  const matching = all.filter(
    ({ path }) =>
      path.startsWith(pathPrefix) && (cursor === undefined || path > cursor)
  );
  const documents = matching.slice(0, STORE_PAGE_SIZE);
  return matching.length > documents.length
    ? { documents, nextCursor: documents.at(-1)?.path }
    : { documents };
}

export interface MemoryInput {
  name: string;
  description: string;
  type: MemoryType;
  body: string;
}

export interface SearchHit {
  file: string;
  description: string;
}

/** A search's hits, and a warning for each broken memory it could not search. */
export interface SearchResult {
  hits: SearchHit[];
  warnings: string[];
}

/**
 * The memories matching `query`, best first, with their descriptions: each word of the
 * query stemmed and matched on its own, quoted text required as a phrase, function words
 * ignored (search.ts). Every hit is kept: a search applies no floor and no limit. It
 * answers from the memories that parse; each broken one is a warning, not a failure
 * (ADR 0002).
 */
export async function searchMemories(
  store: MemoryStore,
  query: string
): Promise<SearchResult> {
  const { memories, broken } = await loadMemories(store);
  const hits = rankDocuments(memories, query, { stopWords: true }).map(
    ({ document: { file, memory } }) => ({
      file,
      description: memory.frontmatter.description,
    })
  );
  return { hits, warnings: broken.map(brokenProblem) };
}

/** The index text, creating it first if it doesn't exist yet. */
export async function readIndex(store: MemoryStore): Promise<string> {
  if (!store.exists(INDEX_FILE)) {
    await reindex(store);
  }
  return store.view(INDEX_FILE);
}

/** A memory document's content and the version token naming it. */
export interface VersionedDocument {
  content: string;
  version: string;
}

/** `readDocument`, but null when no document is at `path`. */
async function findDocument(
  store: MemoryStore,
  path: string
): Promise<VersionedDocument | null> {
  let content: string;
  if (isIndexPath(path)) {
    content = await readIndex(store);
  } else if (path.endsWith(".md") && store.exists(path)) {
    content = await store.view(path);
  } else {
    return null;
  }
  return { content, version: versionOf(content) };
}

/** A memory document by its path in the store; the index is created first if it doesn't exist yet. */
export async function readDocument(
  store: MemoryStore,
  path: string
): Promise<VersionedDocument> {
  const document = await findDocument(store, path);
  if (!document) {
    throw new RefusalError(`No memory document at "${path}"`);
  }
  return document;
}

/** A write that landed, with the version token of the content it wrote and what it did to the memory's pointer in the index. */
export interface VersionedWriteResult extends WriteResult {
  version: string;
  index: IndexChange;
}

/** Refuse a path inside a directory, which writes and deletes alike never touch. */
function assertTopLevelPath(path: string): void {
  if (path.includes("/") || path.includes("\\")) {
    throw new RefusalError(
      `Refused "${path}": memories live at the top of the store, and nested files are never indexed or searched; use a path with no directory`
    );
  }
}

/** Refuse a memory write whose path can't hold a memory, before touching the store. */
export function assertMemoryPath(path: string): void {
  assertTopLevelPath(path);
  if (isIndexPath(path)) {
    throw new RefusalError(
      `Refused "${path}": that is the index's path (${INDEX_FILE}), and mdmem keeps the index up to date from the memories; write a memory instead`
    );
  }
  if (!path.endsWith(".md")) {
    throw new RefusalError(`Refused "${path}": a memory's path is <name>.md`);
  }
}

/** The description of the memory at `path` before a write, or undefined when it is new or does not parse. */
async function previousDescription(
  store: MemoryStore,
  path: string
): Promise<string | undefined> {
  if (!store.exists(path)) {
    return undefined;
  }
  try {
    return parseMemory(await store.view(path)).frontmatter.description;
  } catch {
    return undefined;
  }
}

/**
 * Parse the content of a write; content that is not a memory is refused. Frontmatter
 * whose quoting is the likely mistake gets the fix, which only the writer can apply.
 */
function parseWrittenMemory(path: string, content: string): Memory {
  try {
    return parseMemoryFile(path, content);
  } catch (error) {
    const fix = isQuotingError(error) ? `. ${YAML_QUOTING_FIX}` : "";
    throw new RefusalError(`${messageOf(error)}${fix}`, { cause: error });
  }
}

/** Each run of characters other than lowercase letters and digits. */
const NON_NAME_RUN_RE = /[^a-z0-9]+/gu;
const EDGE_DASH_RE = /^-|-$/gu;

/** `name` in kebab-case, the form a refused file name is offered instead; `memory` when nothing of it is left. */
function kebabCase(name: string): string {
  return (
    name
      .toLowerCase()
      .replaceAll(NON_NAME_RUN_RE, "-")
      .replaceAll(EDGE_DASH_RE, "") || "memory"
  );
}

/** `count` characters, in words. */
function characters(count: number): string {
  return `${count} character${count === 1 ? "" : "s"}`;
}

/**
 * Refuse a memory whose pointer in the index would run over POINTER_MAX_CHARS, saying
 * how long its description may be, or that its name is too long for any, so the
 * writer can fix it in one retry.
 */
function assertPointerFits(
  path: string,
  frontmatter: Memory["frontmatter"]
): void {
  const length = pointerLength({ file: path, frontmatter });
  if (length <= POINTER_MAX_CHARS) {
    return;
  }
  const descriptionChars = [...oneLine(frontmatter.description)].length;
  const fits = POINTER_MAX_CHARS - (length - descriptionChars);
  const fix =
    fits > 0
      ? `Shorten the description to ${characters(fits)} or fewer.`
      : `Shorten the name: it leaves no room for a description.`;
  throw new RefusalError(
    `Refused "${path}": its description is ${characters(descriptionChars)}, so its pointer in ${INDEX_FILE} would be ${length}, over ${POINTER_MAX_CHARS}. ${fix}`
  );
}

/**
 * Refuse a memory write that no store would take, before touching any: the content
 * must parse as a memory named after its file, in kebab-case or snake_case, with a
 * pointer that fits the index, and hold no secret. Returns the memory's frontmatter.
 * A caller that creates the store on the write checks it first, so a refused write
 * creates nothing.
 */
export function checkMemoryWrite(
  path: string,
  content: string
): Memory["frontmatter"] {
  assertMemoryPath(path);
  const { frontmatter } = parseWrittenMemory(path, content);
  const { name } = frontmatter;
  const expected = path.slice(0, -".md".length);
  if (!MEMORY_NAME_RE.test(expected)) {
    throw new RefusalError(
      `Refused "${path}": mdmem writes only memories named in kebab-case or snake_case (lowercase letters and digits, words joined by - or _), and "${expected}" is neither. Write it at "${kebabCase(expected)}.md" instead.`
    );
  }
  if (name !== expected) {
    throw new RefusalError(
      `Refused "${path}": its name is "${name}", but a memory's name must equal its file name without .md. Set the name to "${expected}".`
    );
  }
  assertPointerFits(path, frontmatter);
  assertNoSecrets(path, content);
  return frontmatter;
}

/**
 * Write a whole memory document under the store's version guard: `ifVersion` is the
 * version last read or written at `path`, or `new` for a file that must not exist
 * yet. The content is checked as `checkMemoryWrite` checks it, and stored as given,
 * unknown fields included. Updates the index as `reindex` does (./check.ts).
 */
export async function writeDocument(
  store: MemoryStore,
  path: string,
  content: string,
  ifVersion: string
): Promise<VersionedWriteResult> {
  const { description } = checkMemoryWrite(path, content);
  const previous = await previousDescription(store, path);
  await store.create(path, content, ifVersion);
  const { warnings, index } = await refreshIndex(store, {
    file: path,
    description,
    previousDescription: previous,
  });
  return { file: path, warnings, version: versionOf(content), index };
}

/** Refuse deleting a nested file or the index, before touching the store. */
function assertDeletablePath(path: string): void {
  assertTopLevelPath(path);
  if (isIndexPath(path)) {
    throw new RefusalError(
      `Refused "${path}": that is the index's path (${INDEX_FILE}), and mdmem keeps the index up to date from the memories, so it cannot be deleted`
    );
  }
}

/**
 * Delete a memory document under the store's version guard (`ifVersion` as in
 * `writeDocument`) and update the index. The index itself cannot be deleted, nor a
 * nested file, which `writeDocument` would not have written.
 */
export async function deleteDocument(
  store: MemoryStore,
  path: string,
  ifVersion: string
): Promise<WriteResult> {
  assertDeletablePath(path);
  if (!path.endsWith(".md") || !store.exists(path)) {
    throw new RefusalError(`No memory document at "${path}"`);
  }
  await store.remove(path, ifVersion);
  const { warnings } = await refreshIndex(store);
  return { file: path, warnings };
}

/** The memory document `saveMemory` writes for `input`: its path and content. */
export function memoryDocument(input: MemoryInput): {
  file: string;
  content: string;
} {
  return {
    file: memoryFileName(input.name),
    content: serializeMemory({
      frontmatter: {
        name: input.name,
        description: input.description,
        metadata: { type: input.type },
      },
      body: input.body,
    }),
  };
}

/**
 * Save a memory at `<name>.md` through `writeDocument`, which validates it and
 * refreshes the index. Without `force`, an existing memory is refused with a
 * VersionConflictError. With `force`, it is overwritten under the version read
 * just before, so a change made in between is refused the same way, not lost.
 */
export async function saveMemory(
  store: MemoryStore,
  input: MemoryInput,
  { force = false }: { force?: boolean } = {}
): Promise<WriteResult> {
  const { file, content } = memoryDocument(input);
  // Refuse the path before the read, which would create a missing index.
  assertMemoryPath(file);
  const current = force ? await findDocument(store, file) : null;
  return writeDocument(
    store,
    file,
    content,
    current?.version ?? NEW_FILE_VERSION
  );
}

/**
 * Remove a memory by name (a name or `<name>.md`) through `deleteDocument`, under
 * the version read just before, and refresh the index. Returns the removed file
 * name and the write's warnings, or null if no such memory existed.
 */
export async function removeMemory(
  store: MemoryStore,
  name: string
): Promise<WriteResult | null> {
  const file = memoryFileFor(name);
  // Refuse a nested path and the index before the read, which would create the index if missing.
  assertDeletablePath(file);
  const current = await findDocument(store, file);
  if (!current) {
    return null;
  }
  return deleteDocument(store, file, current.version);
}
