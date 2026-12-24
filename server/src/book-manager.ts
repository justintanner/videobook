import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { BOOK_SLUG_ERROR, normalizeBookSlug } from "videobook-engine/book-slug";
import { bookObjectScope, scopedContentStore, type BookObjectScope } from "./book-object-scope.js";
import {
  catalogFingerprint,
  inspectOpenEngineActivity,
  probeBookRoot,
  type BookActivityFlags,
  type BookIndexEntry,
} from "./book-probe.js";
import { logger } from "./logger.js";
import { cleanRetiredGoalAndMusicData, markGoalMusicCleanupComplete } from "./retired-goal-music-cleanup.js";
import { syncActiveSequenceSetting } from "./active-sequence.js";
import {
  createEngine,
  BOOK_AUTOMATION_PAUSED_KEY,
  createBookImportWorkspace,
  cleanupBookImportWorkspaces,
  cleanupBookSnapshots,
  releaseBookImportWorkspace,
  releaseBookSnapshot,
  err,
  isUuidV7,
  ok,
  type ContentStore,
  type Engine,
  type Book,
  type BookSnapshot,
  type EngineError,
  type Result,
} from "videobook-engine";

interface BookSummary {
  bookId: string;
  name: string;
  createdAt: number;
  artifactCount: number;
  notebookCount: number;
}

export interface ManagedBook extends BookSummary {
  rootDir: string;
  engine: Engine;
}

interface BookManagerOptions {
  libraryDir: string;
  remoteObjects?: ContentStore;
  objectPrefix?: string;
  catalogBackupUrlTemplate?: string;
  catalogBackupName?: string;
}

export interface UnavailableBook {
  directory: string;
  rootDir: string;
  error: string;
}

interface DeleteBookOptions {
  confirmName: string;
  beforeDelete?: (book: ManagedBook) => Promise<void>;
}

function engineError(
  code: EngineError["code"],
  message: string,
): EngineError {
  return { code, message };
}

const MOVE_ATTEMPTS = 8;
const RETRYABLE_MOVE_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

function systemCode(cause: unknown): string | undefined {
  if (!cause || typeof cause !== "object" || !("code" in cause)) return undefined;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Windows denies renaming a directory while Defender, or a Dolt file that just
// closed, still holds a handle. Retry, then copy and drop the staging tree.
async function moveDirectory(source: string, destination: string): Promise<void> {
  let last: unknown;
  for (let attempt = 0; attempt < MOVE_ATTEMPTS; attempt += 1) {
    try {
      await rename(source, destination);
      return;
    } catch (cause) {
      last = cause;
      if (!RETRYABLE_MOVE_CODES.has(systemCode(cause) ?? "")) throw cause;
      if (attempt < MOVE_ATTEMPTS - 1) await delay(50 * 2 ** attempt);
    }
  }
  try {
    await cp(source, destination, { recursive: true });
  } catch {
    await rm(destination, { recursive: true, force: true }).catch(() => undefined);
    throw last;
  }
  await rm(source, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
}

function isInside(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path !== "" && !path.startsWith(`..${sep}`) && path !== "..";
}

function isSchemaIncompatible(cause: unknown): boolean {
  if (!cause || typeof cause !== "object" || !("error" in cause)) return false;
  const error = (cause as { error?: { code?: unknown } }).error;
  return error?.code === "SCHEMA_INCOMPATIBLE";
}

function sortBooks(
  books: BookSummary[],
  sort: "newest" | "oldest",
): BookSummary[] {
  return [...books].sort((left, right) => (
    sort === "newest"
      ? right.createdAt - left.createdAt
      : left.createdAt - right.createdAt
  ));
}

export class BookManager {
  private readonly libraryDir: string;
  private readonly options: BookManagerOptions;
  private readonly books = new Map<string, ManagedBook>();
  private readonly index = new Map<string, BookIndexEntry>();
  private readonly incompatibleSchemas = new Map<string, string>();
  private readonly knownRoots = new Set<string>();
  private readonly opening = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, UnavailableBook>();
  private readonly reservedNames = new Set<string>();
  private readonly reservedBookIds = new Set<string>();
  private readonly imports = new Map<string, { rootDir: string; book: Book; head: string; ownerPid: number }>();
  private readonly snapshots = new Map<string, BookSnapshot & { ownerPid: number }>();
  private readonly reconciled = new Set<string>();
  private readonly reconciling = new Map<string, Promise<void>>();
  private readonly activeReconcileScope = new AsyncLocalStorage<Set<string>>();
  private onFirstOpenHook: ((book: ManagedBook) => Promise<void>) | null = null;
  private scanPromise: Promise<void> | null = null;
  private preparePromise: Promise<void> | null = null;
  private indexSyncPromise: Promise<void> | null = null;
  private lastIndexSyncAt = 0;
  private readyPromise: Promise<void> | null = null;

  constructor(options: BookManagerOptions) {
    this.libraryDir = resolve(options.libraryDir);
    this.options = { ...options, libraryDir: this.libraryDir };
  }

  get rootDir(): string {
    return this.libraryDir;
  }

  setOnFirstOpen(hook: ((book: ManagedBook) => Promise<void>) | null): void {
    this.onFirstOpenHook = hook;
  }

  markReconciled(bookId: string): void {
    this.reconciled.add(bookId);
  }

  openCount(): number {
    return this.books.size;
  }

  isOpen(bookId: string): boolean {
    return this.books.has(bookId);
  }

  openBooks(): ManagedBook[] {
    return [...this.books.values()];
  }

  async prepare(): Promise<void> {
    if (!this.preparePromise) this.preparePromise = this.prepareOnce();
    return this.preparePromise;
  }

  async refreshIndex(maxAgeMs = 0): Promise<void> {
    await this.prepare();
    if (maxAgeMs > 0 && Date.now() - this.lastIndexSyncAt < maxAgeMs) return;
    await this.discoverRoots();
    await this.syncIndex();
  }

  async ready(): Promise<void> {
    if (!this.readyPromise) this.readyPromise = this.load();
    return this.readyPromise;
  }

  async discover(): Promise<string[]> {
    await this.scan();
    return [...this.knownRoots];
  }

  async ensure(bookId: string): Promise<Result<ManagedBook, EngineError>> {
    await this.scan();
    const existing = this.books.get(bookId);
    if (existing) {
      if (normalizeBookSlug(existing.name) === existing.name) {
        await this.runFirstOpenHook(existing);
        return ok(existing);
      }
      await this.ready();
      const settled = this.get(bookId);
      if (settled.ok) await this.runFirstOpenHook(settled.value);
      return settled;
    }
    if (!this.knownRoots.has(bookId) && isUuidV7(bookId)) await this.discoverRoots();
    if (!this.knownRoots.has(bookId)) {
      return err(engineError("NOT_FOUND", `Book not found: ${bookId}`));
    }
    await this.openRoot(bookId);
    const unnamed = this.books.get(bookId);
    if (unnamed && normalizeBookSlug(unnamed.name) !== unnamed.name) await this.ready();
    if (this.books.has(bookId)) await this.settleNames([bookId]);
    const opened = this.books.get(bookId);
    const failure = this.failures.get(bookId);
    if (!opened && failure) return err(engineError("IO_ERROR", `Book ${bookId} could not open: ${failure.error}`));
    if (!opened) return err(engineError("NOT_FOUND", `Book not found: ${bookId}`));
    await this.runFirstOpenHook(opened);
    return ok(opened);
  }

  async ensureByName(name: string): Promise<Result<ManagedBook, EngineError>> {
    await this.prepare();
    const wanted = normalizeBookSlug(name);
    if (!wanted) return err(engineError("NOT_FOUND", `Book not found: ${name}`));
    const open = this.getByName(wanted);
    if (open.ok) {
      await this.runFirstOpenHook(open.value);
      return open;
    }
    for (const entry of this.index.values()) {
      if (entry.name === wanted) {
        return this.ensure(entry.bookId);
      }
    }
    return err(engineError("NOT_FOUND", `Book not found: ${name}`));
  }

  async bookIdsWithPendingWork(): Promise<string[]> {
    await this.prepare();
    const pending = new Set<string>();
    for (const entry of this.index.values()) {
      if (entry.hasPendingWork) pending.add(entry.bookId);
    }
    for (const book of this.books.values()) {
      if (inspectOpenEngineActivity(book.engine).hasPendingWork) {
        pending.add(book.bookId);
      }
    }
    return [...pending].sort();
  }

  async ensureMatching(
    predicate: (flags: BookActivityFlags) => boolean,
  ): Promise<ManagedBook[]> {
    await this.refreshIndex(500);
    const toOpen: string[] = [];
    for (const entry of this.index.values()) {
      if (predicate(entry)) toOpen.push(entry.bookId);
    }
    await Promise.all(toOpen.map((bookId) => this.ensure(bookId)));
    return [...this.books.values()];
  }

  unavailable(): UnavailableBook[] {
    return [...this.failures.values()].sort((left, right) => left.directory.localeCompare(right.directory));
  }

  async reopen(): Promise<{ opened: BookSummary[]; unavailable: UnavailableBook[] }> {
    await this.prepare();
    await this.discoverRoots();
    const pending = [...this.knownRoots]
      .filter((bookId) => !this.books.has(bookId) && !this.index.has(bookId))
      .sort();
    for (const bookId of pending) this.incompatibleSchemas.delete(bookId);
    await Promise.all(pending.map((bookId) => this.openRoot(bookId)));
    await this.settleNames(pending);
    const opened: BookSummary[] = [];
    for (const bookId of pending) {
      const book = this.books.get(bookId);
      if (!book) continue;
      await this.runFirstOpenHook(book);
      opened.push(this.summary(book));
    }
    return { opened, unavailable: this.unavailable() };
  }

  list(options: { sort?: "newest" | "oldest" } = {}): BookSummary[] {
    const books = [...this.books.values()].map((book) => this.summary(book));
    return sortBooks(books, options.sort ?? "newest");
  }

  async listSummaries(options: { sort?: "newest" | "oldest" } = {}): Promise<BookSummary[]> {
    await this.prepare();
    const summaries: BookSummary[] = [
      ...[...this.books.values()].map((book) => this.summary(book)),
      ...[...this.index.values()].map((entry) => ({
        bookId: entry.bookId,
        name: entry.name,
        createdAt: entry.createdAt,
        artifactCount: entry.artifactCount,
        notebookCount: entry.notebookCount,
      })),
    ];
    return sortBooks(summaries, options.sort ?? "newest");
  }

  get(bookId: string): Result<ManagedBook, EngineError> {
    const book = this.books.get(bookId);
    return book
      ? ok(book)
      : err(engineError("NOT_FOUND", `Book not found: ${bookId}`));
  }

  getByName(name: string): Result<ManagedBook, EngineError> {
    const wanted = normalizeBookSlug(name);
    const book = [...this.books.values()].find(
      (item) => item.name === wanted,
    );
    return book
      ? ok(book)
      : err(engineError("NOT_FOUND", `Book not found: ${name}`));
  }

  async prepareExport(reference: string, ownerPid = process.pid): Promise<BookSnapshot & { token: string }> {
    await this.prepare();
    await this.releaseAbandonedArchives();
    const byId = isUuidV7(reference) ? await this.ensure(reference) : this.get(reference);
    const selected = byId.ok ? byId : await this.ensureByName(reference);
    if (!selected.ok) throw new Error(selected.error.message);
    const snapshot = await selected.value.engine.storage.snapshot({ ownerPid });
    const token = randomUUID();
    this.snapshots.set(token, { ...snapshot, ownerPid });
    return { ...snapshot, token };
  }

  async prepareImport(book: Book, head: string, ownerPid = process.pid): Promise<{ token: string; rootDir: string }> {
    await this.prepare();
    await this.releaseAbandonedArchives();
    if (!isUuidV7(book.bookId) || normalizeBookSlug(book.name) !== book.name) throw new Error("Invalid archive book identity");
    if (this.knownRoots.has(book.bookId) || this.hasBookName(book.name) || this.reservedNames.has(book.name)
      || this.reservedBookIds.has(book.bookId)) {
      throw new Error("Book ID or name already exists at the destination");
    }
    this.reservedNames.add(book.name);
    this.reservedBookIds.add(book.bookId);
    const token = randomUUID();
    try {
      const rootDir = await createBookImportWorkspace(this.libraryDir, ownerPid);
      this.imports.set(token, { rootDir, book, head, ownerPid });
      return { token, rootDir };
    } catch (error) {
      this.reservedNames.delete(book.name);
      this.reservedBookIds.delete(book.bookId);
      throw error;
    }
  }

  async commitImport(token: string): Promise<BookSummary> {
    const pending = this.imports.get(token);
    if (!pending) throw new Error("Unknown or expired book import reservation");
    let engine: Engine | undefined;
    let publishedRoot: string | undefined;
    try {
      if (this.knownRoots.has(pending.book.bookId) || this.hasBookName(pending.book.name)) throw new Error("Book already exists");
      engine = this.createEngine(pending.rootDir);
      await engine.ready;
      const actual = engine.book.get();
      if (actual.bookId !== pending.book.bookId || actual.name !== pending.book.name || engine.head !== pending.head) {
        throw new Error("Staged book does not match its import reservation");
      }
      const paused = engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
      if (!paused.ok) throw new Error(paused.error.message);
      await cleanRetiredGoalAndMusicData(engine);
      await syncActiveSequenceSetting(engine);
      engine.close();
      engine = undefined;
      const destination = this.bookRoot(actual.bookId);
      try {
        await lstat(destination);
        throw new Error("Book directory already exists");
      } catch (error) {
        if (systemCode(error) !== "ENOENT") throw error;
      }
      await moveDirectory(pending.rootDir, destination);
      publishedRoot = destination;
      engine = this.createEngine(destination);
      await engine.ready;
      const managed = this.toManagedBook(engine, destination, engine.book.get());
      this.assertUnique(managed);
      this.knownRoots.add(managed.bookId);
      this.books.set(managed.bookId, managed);
      this.index.delete(managed.bookId);
      this.reconciled.add(managed.bookId);
      engine = undefined;
      publishedRoot = undefined;
      return this.summary(managed);
    } finally {
      engine?.close();
      if (publishedRoot) await this.removeTemporaryRoot(publishedRoot);
      await this.releaseArchive(token);
    }
  }

  async releaseArchive(token: string): Promise<void> {
    const snapshot = this.snapshots.get(token);
    if (snapshot) {
      this.snapshots.delete(token);
      await releaseBookSnapshot(snapshot.rootDir);
    }
    const pending = this.imports.get(token);
    if (pending) {
      this.imports.delete(token);
      this.reservedNames.delete(pending.book.name);
      this.reservedBookIds.delete(pending.book.bookId);
      await releaseBookImportWorkspace(pending.rootDir, this.libraryDir);
    }
  }

  private async releaseAbandonedArchives(): Promise<void> {
    for (const [token, item] of [...this.snapshots, ...this.imports]) {
      try { process.kill(item.ownerPid, 0); }
      catch (error) {
        if (systemCode(error) === "ESRCH") await this.releaseArchive(token);
      }
    }
    await cleanupBookImportWorkspaces(this.libraryDir);
    await cleanupBookSnapshots();
  }

  async create(name: string): Promise<Result<BookSummary, EngineError>> {
    await this.prepare();
    const slug = normalizeBookSlug(name);
    if (!slug) {
      return err(engineError("INVALID_INPUT", BOOK_SLUG_ERROR));
    }
    if (this.hasBookName(slug) || this.reservedNames.has(slug)) {
      return err(engineError("ALREADY_EXISTS", `Book name already exists: ${slug}`));
    }

    this.reservedNames.add(slug);
    const temporaryRoot = join(this.libraryDir, `.creating-${randomUUID()}`);
    let temporaryEngine: Engine | null = null;
    let finalEngine: Engine | null = null;
    let finalRoot: string | null = null;
    try {
      await mkdir(temporaryRoot, { recursive: false });
      temporaryEngine = this.createEngine(temporaryRoot, slug);
      await temporaryEngine.ready;
      markGoalMusicCleanupComplete(temporaryEngine);
      const audioTracks = temporaryEngine.sequences.getPrimary().tracks.filter((track) => track.kind === "audio");
      for (const track of audioTracks.slice(1)) {
        const removed = await temporaryEngine.sequences.removeTrack(track.trackId);
        if (!removed.ok) throw new Error(removed.error.message);
      }
      const created = temporaryEngine.book.get();
      temporaryEngine.close();
      temporaryEngine = null;
      await delay(0);
      const destination = this.bookRoot(created.bookId);
      await moveDirectory(temporaryRoot, destination);
      finalRoot = destination;
      const engine = this.createEngine(finalRoot);
      finalEngine = engine;
      await engine.ready;
      const book = engine.book.get();
      const notebook = await engine.notebooks.create("Main");
      if (!notebook.ok) {
        engine.close();
        finalEngine = null;
        await rm(finalRoot, { recursive: true, force: true });
        return err(notebook.error);
      }
      const managed = this.toManagedBook(engine, finalRoot, book);
      this.assertUnique(managed);
      this.knownRoots.add(managed.bookId);
      this.books.set(managed.bookId, managed);
      this.index.delete(managed.bookId);
      this.reconciled.add(managed.bookId);
      return ok(this.summary(managed));
    } catch (cause) {
      temporaryEngine?.close();
      finalEngine?.close();
      await this.removeTemporaryRoot(temporaryRoot);
      if (finalRoot) await this.removeTemporaryRoot(finalRoot);
      const message = cause instanceof Error ? cause.message : String(cause);
      return err(engineError("IO_ERROR", `Could not create book: ${message}`));
    } finally {
      this.reservedNames.delete(slug);
    }
  }

  async rename(
    bookId: string,
    name: string,
  ): Promise<Result<BookSummary, EngineError>> {
    await this.prepare();
    const existingSync = this.books.get(bookId);
    if (!existingSync && !this.knownRoots.has(bookId)) {
      return err(engineError("NOT_FOUND", `Book not found: ${bookId}`));
    }
    const slug = normalizeBookSlug(name);
    if (!slug) {
      return err(engineError("INVALID_INPUT", BOOK_SLUG_ERROR));
    }
    const conflictId = this.findBookIdByName(slug);
    if (
      (conflictId && conflictId !== bookId)
      || this.reservedNames.has(slug)
    ) {
      return err(engineError("ALREADY_EXISTS", `Book name already exists: ${slug}`));
    }
    this.reservedNames.add(slug);
    try {
      const existing = existingSync ? ok(existingSync) : await this.ensure(bookId);
      if (!existing.ok) return existing;
      const renamed = await existing.value.engine.book.rename(slug);
      if (!renamed.ok) return renamed;
      const managed = this.toManagedBook(
        existing.value.engine,
        existing.value.rootDir,
        renamed.value,
      );
      this.books.set(bookId, managed);
      this.index.delete(bookId);
      return ok(this.summary(managed));
    } finally {
      this.reservedNames.delete(slug);
    }
  }

  async delete(
    bookId: string,
    options: DeleteBookOptions,
  ): Promise<Result<{ bookId: string; name: string }, EngineError>> {
    await this.prepare();
    const resolved = await this.ensure(bookId);
    if (!resolved.ok) return resolved;
    const book = resolved.value;
    if (options.confirmName.trim().toLowerCase() !== book.name.toLowerCase()) {
      return err(engineError("INVALID_INPUT", "Confirmation must match the current book name"));
    }
    const root = this.bookRoot(book.bookId);
    if (root !== book.rootDir || !isInside(this.libraryDir, root)) {
      return err(engineError("INVALID_INPUT", "Invalid book root"));
    }
    try {
      await options.beforeDelete?.(book);
      this.books.delete(book.bookId);
      this.index.delete(book.bookId);
      this.incompatibleSchemas.delete(book.bookId);
      this.knownRoots.delete(book.bookId);
      this.reconciled.delete(book.bookId);
      book.engine.close();
      await rm(root, { recursive: true, force: false });
      return ok({ bookId: book.bookId, name: book.name });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return err(engineError("IO_ERROR", `Could not delete book: ${message}`));
    }
  }

  async close(): Promise<void> {
    for (const token of [...this.snapshots.keys(), ...this.imports.keys()]) await this.releaseArchive(token);
    for (const book of this.books.values()) book.engine.close();
    this.books.clear();
    this.index.clear();
    this.incompatibleSchemas.clear();
    this.knownRoots.clear();
    this.opening.clear();
    this.failures.clear();
    this.reconciled.clear();
    this.reconciling.clear();
    this.onFirstOpenHook = null;
    this.scanPromise = null;
    this.preparePromise = null;
    this.indexSyncPromise = null;
    this.lastIndexSyncAt = 0;
    this.readyPromise = null;
  }

  private async prepareOnce(): Promise<void> {
    await this.scan();
    await this.syncIndex();
  }

  private async syncIndex(): Promise<void> {
    if (this.indexSyncPromise) {
      await this.indexSyncPromise;
      return;
    }
    const pending = this.syncIndexOnce();
    this.indexSyncPromise = pending;
    try {
      await pending;
    } finally {
      if (this.indexSyncPromise === pending) this.indexSyncPromise = null;
    }
  }

  private async syncIndexOnce(): Promise<void> {
    for (const bookId of [...this.index.keys()]) {
      if (!this.knownRoots.has(bookId) || this.books.has(bookId)) {
        this.index.delete(bookId);
      }
    }
    for (const bookId of [...this.incompatibleSchemas.keys()]) {
      if (!this.knownRoots.has(bookId) || this.books.has(bookId)) {
        this.incompatibleSchemas.delete(bookId);
      }
    }
    const candidates = [...this.knownRoots]
      .filter((bookId) => !this.books.has(bookId) && !this.failures.has(bookId))
      .sort();
    const fingerprints = await Promise.all(
      candidates.map((bookId) => catalogFingerprint(this.bookRoot(bookId))),
    );
    const needsOpen: string[] = [];
    for (let index = 0; index < candidates.length; index += 1) {
      const bookId = candidates[index]!;
      const fingerprint = fingerprints[index] ?? null;
      if (this.books.has(bookId) || this.failures.has(bookId)) continue;
      if (fingerprint !== null && this.incompatibleSchemas.get(bookId) === fingerprint) continue;
      if (fingerprint !== null && this.index.get(bookId)?.fingerprint === fingerprint) continue;
      const probed = await probeBookRoot(this.bookRoot(bookId), bookId, fingerprint ?? undefined);
      if (probed.kind === "indexed") {
        this.index.set(bookId, probed.entry);
        this.incompatibleSchemas.delete(bookId);
      } else {
        this.index.delete(bookId);
        needsOpen.push(bookId);
      }
    }
    const seenNames = new Map<string, string>();
    const allIds = [...new Set([...this.books.keys(), ...this.index.keys()])].sort();
    for (const bookId of allIds) {
      const name = this.books.get(bookId)?.name ?? this.index.get(bookId)?.name;
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenNames.has(key)) {
        if (this.index.has(bookId)) {
          this.index.delete(bookId);
          needsOpen.push(bookId);
        }
      } else {
        seenNames.set(key, bookId);
      }
    }
    if (needsOpen.length > 0) {
      const uniqueNeedsOpen = [...new Set(needsOpen)].sort();
      await Promise.all(uniqueNeedsOpen.map((bookId) => this.openRoot(bookId)));
      await this.settleNames(uniqueNeedsOpen);
    }
    this.lastIndexSyncAt = Date.now();
  }

  private async load(): Promise<void> {
    await this.scan();
    const pending = [...this.knownRoots].filter((bookId) => !this.books.has(bookId) && !this.failures.has(bookId));
    await Promise.all(pending.map((bookId) => this.openRoot(bookId)));
    await this.settleNames([...this.books.keys()]);
  }

  private async runFirstOpenHook(book: ManagedBook): Promise<void> {
    const hook = this.onFirstOpenHook;
    if (!hook || this.reconciled.has(book.bookId)) return;
    const active = this.activeReconcileScope.getStore();
    if (active?.has(book.bookId)) return;
    const inflight = this.reconciling.get(book.bookId);
    if (inflight) {
      await inflight;
      return;
    }
    const nextActive = new Set(active);
    nextActive.add(book.bookId);
    const pending = this.activeReconcileScope.run(nextActive, async () => {
      await hook(book);
      this.reconciled.add(book.bookId);
    });
    this.reconciling.set(book.bookId, pending);
    try {
      await pending;
    } finally {
      if (this.reconciling.get(book.bookId) === pending) {
        this.reconciling.delete(book.bookId);
      }
    }
  }

  private findBookIdByName(name: string): string | undefined {
    const wanted = normalizeBookSlug(name);
    if (!wanted) return undefined;
    const lower = wanted.toLowerCase();
    for (const book of this.books.values()) {
      if (book.name.toLowerCase() === lower) return book.bookId;
    }
    for (const entry of this.index.values()) {
      if (entry.name.toLowerCase() === lower) return entry.bookId;
    }
    return undefined;
  }

  private hasBookName(name: string): boolean {
    return this.findBookIdByName(name) !== undefined;
  }

  private findSettledNameHolder(name: string, unsettled: ReadonlySet<string>): string | undefined {
    const lower = name.toLowerCase();
    for (const book of this.books.values()) {
      if (!unsettled.has(book.bookId) && book.name.toLowerCase() === lower) return book.bookId;
    }
    for (const entry of this.index.values()) {
      if (!unsettled.has(entry.bookId) && entry.name.toLowerCase() === lower) return entry.bookId;
    }
    return undefined;
  }

  private async settleNames(bookIds: string[]): Promise<void> {
    const unsettled = new Set(bookIds);
    for (const bookId of [...bookIds].sort()) {
      const book = this.books.get(bookId);
      if (!book) continue;
      try {
        const named = await this.normalizeStoredBookName(book);
        const holderBookId = this.findSettledNameHolder(named.name, unsettled);
        if (holderBookId) throw new Error(`Duplicate book name: ${named.name} (already used by book ${holderBookId})`);
        unsettled.delete(bookId);
      } catch (cause) {
        this.books.delete(bookId);
        this.index.delete(bookId);
        book.engine.close();
        this.recordFailure(bookId, book.rootDir, cause);
      }
    }
  }

  private recordFailure(directory: string, rootDir: string, cause: unknown): void {
    this.failures.set(directory, { directory, rootDir, error: cause instanceof Error ? cause.message : String(cause) });
    logger.error("book-open-failed", { bookId: directory, error: cause });
  }

  private async normalizeStoredBookName(book: ManagedBook): Promise<ManagedBook> {
    const base = normalizeBookSlug(book.name) || "project";
    if (base === book.name) return book;
    let name = base;
    let suffix = 2;
    while (this.hasBookName(name) || this.reservedNames.has(name)) {
      name = `${base}-${suffix++}`;
    }
    this.reservedNames.add(name);
    try {
      const renamed = await book.engine.book.rename(name);
      if (!renamed.ok) throw new Error(renamed.error.message);
      const managed = this.toManagedBook(book.engine, book.rootDir, renamed.value);
      this.books.set(book.bookId, managed);
      this.index.delete(book.bookId);
      return managed;
    } finally {
      this.reservedNames.delete(name);
    }
  }

  private async scan(): Promise<void> {
    if (!this.scanPromise) this.scanPromise = this.scanOnce();
    return this.scanPromise;
  }

  private async scanOnce(): Promise<void> {
    await mkdir(this.libraryDir, { recursive: true });
    await cleanupBookImportWorkspaces(this.libraryDir);
    await cleanupBookSnapshots();
    await this.discoverRoots();
  }

  private async discoverRoots(): Promise<void> {
    const present = new Set<string>();
    for (const entry of await readdir(this.libraryDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const root = this.bookRoot(entry.name);
      if (!isUuidV7(entry.name) || !isInside(this.libraryDir, root)) continue;
      present.add(entry.name);
      this.knownRoots.add(entry.name);
    }
    for (const bookId of [...this.knownRoots]) {
      if (present.has(bookId) || this.books.has(bookId) || this.opening.has(bookId)) continue;
      this.knownRoots.delete(bookId);
      this.index.delete(bookId);
      this.incompatibleSchemas.delete(bookId);
      this.failures.delete(bookId);
      this.reconciled.delete(bookId);
    }
  }

  private async openRoot(bookId: string): Promise<void> {
    if (this.books.has(bookId)) return;
    const inflight = this.opening.get(bookId);
    if (inflight) {
      await inflight;
      return;
    }
    const pending = this.openRootOnce(bookId);
    this.opening.set(bookId, pending);
    try {
      await pending;
    } finally {
      this.opening.delete(bookId);
    }
  }

  private async openRootOnce(bookId: string): Promise<void> {
    if (this.books.has(bookId)) return;
    const root = this.bookRoot(bookId);
    let engine: Engine | undefined;
    try {
      const openedAt = performance.now();
      engine = this.createEngine(root);
      await engine.ready;
      const openMs = performance.now() - openedAt;
      const book = engine.book.get();
      const gc = engine.lastCatalogGc;
      if (openMs > 1_000) {
        logger.warn("book-open-slow", { bookId, durationMs: openMs });
      } else {
        logger.info("book-open", { bookId, durationMs: openMs });
      }
      if (gc) {
        logger.info("book-catalog-gc", { bookId, bytesBefore: gc.bytesBefore, bytesAfter: gc.bytesAfter });
      }
      const managed = this.toManagedBook(engine, root, book);
      if (managed.bookId !== bookId) {
        throw new Error(`Directory ${bookId} holds the catalog of book ${managed.bookId} (${managed.name}); move it to ${this.bookRoot(managed.bookId)}`);
      }
      await cleanRetiredGoalAndMusicData(engine);
      await syncActiveSequenceSetting(engine);
      this.books.set(managed.bookId, managed);
      this.index.delete(bookId);
      this.incompatibleSchemas.delete(bookId);
      this.failures.delete(bookId);
    } catch (cause) {
      engine?.close();
      this.index.delete(bookId);
      if (isSchemaIncompatible(cause)) {
        const fingerprint = await catalogFingerprint(root);
        if (fingerprint) this.incompatibleSchemas.set(bookId, fingerprint);
        return;
      }
      this.recordFailure(bookId, root, cause);
    }
  }

  objectScope(bookId: string): BookObjectScope | undefined {
    const remote = this.options.remoteObjects;
    if (!remote || !isUuidV7(bookId)) return undefined;
    return bookObjectScope(remote, this.options.objectPrefix ?? "videobook/sha256", this.bookRoot(bookId), bookId);
  }

  private createEngine(rootDir: string, initialBookName?: string): Engine {
    const scope = this.objectScope(basename(rootDir));
    const engine = createEngine({
      rootDir,
      ...(initialBookName ? { initialBookName } : {}),
      ...(scope
        ? { remoteObjects: scopedContentStore(scope), objectPrefix: scope.bookPrefix }
        : {}),
      ...(this.catalogBackup(rootDir) ? { catalogBackup: this.catalogBackup(rootDir)! } : {}),
    });
    return engine;
  }

  private catalogBackup(rootDir: string): { name: string; url: string } | undefined {
    const template = this.options.catalogBackupUrlTemplate;
    if (!template) return undefined;
    const bookId = rootDir.split(sep).at(-1);
    if (!bookId) return undefined;
    return {
      name: this.options.catalogBackupName ?? "backup",
      url: template.replaceAll("{bookId}", encodeURIComponent(bookId)),
    };
  }

  private bookRoot(bookId: string): string {
    return resolve(this.libraryDir, bookId);
  }

  private assertUnique(book: ManagedBook): void {
    const existingId = this.findBookIdByName(book.name);
    if (existingId && existingId !== book.bookId) {
      throw new Error(`Duplicate book name: ${book.name}`);
    }
  }

  private toManagedBook(
    engine: Engine,
    rootDir: string,
    book: { bookId: string; name: string; createdAt: number },
  ): ManagedBook {
    return {
      ...book,
      rootDir,
      engine,
      artifactCount: engine.artifacts.list().length,
      notebookCount: engine.notebooks.list().length,
    };
  }

  private summary(book: ManagedBook): BookSummary {
    return {
      bookId: book.bookId,
      name: book.name,
      createdAt: book.createdAt,
      artifactCount: book.engine.artifacts.list().length,
      notebookCount: book.engine.notebooks.list().length,
    };
  }

  private async removeTemporaryRoot(root: string): Promise<void> {
    try {
      const stats = await lstat(root);
      if (stats.isDirectory() && isInside(this.libraryDir, root)) {
        await rm(root, { recursive: true, force: true });
      }
    } catch {
      return;
    }
  }
}
