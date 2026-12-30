import type { StateSnapshot as LangGraphStateSnapshot } from "@langchain/langgraph";
import { HTTPException } from "hono/http-exception";
import { getDefaultProjectName } from "langsmith";
import { deploymentAgent, isTracingEnabled } from "../utils/tracing.mjs";
import { v7 as uuid7, v5 as uuid5 } from "@langchain/core/utils/uuid";
import { handleAuthEvent, isAuthMatching } from "../auth/index.mjs";
import type { AuthContext } from "../auth/index.mjs";
import { getLangGraphCommand, type RunCommand } from "../command.mjs";
import { getGraph, NAMESPACE_GRAPH } from "../graph/load.mjs";
import { logger } from "../logging.mjs";
import { serializeError } from "../utils/serde.mjs";
import { checkpointer } from "./checkpoint.mjs";
import { FileSystemPersistence } from "./persist.mjs";
import { store } from "./store.mjs";
import { RunCancellation, isCancelAction } from "../utils/cancellation.mjs";
import type {
  Metadata,
  ThreadStatus,
  RunStatus,
  MultitaskStrategy,
  OnConflictBehavior,
  IfNotExists,
  RunnableConfig,
  Assistant,
  RunKwargs,
  Run,
  Store,
  Message,
  Thread,
  CheckpointPayload,
  Ops,
  AssistantsRepo,
  RunsRepo,
  RunsStreamRepo,
  ThreadsRepo,
  ThreadsStateRepo,
  ThreadsStreamRepo,
} from "./types.mjs";

export class FileSystemOps implements Ops {
  private readonly conn: FileSystemPersistence<Store>;

  readonly assistants: FileSystemAssistants;
  readonly runs: FileSystemRuns;
  readonly threads: FileSystemThreads;

  constructor(conn: FileSystemPersistence<Store>) {
    this.conn = conn;
    this.assistants = new FileSystemAssistants(this.conn);
    this.runs = new FileSystemRuns(this.conn);
    this.threads = new FileSystemThreads(this.conn);
  }

  truncate(flags: {
    runs?: boolean;
    threads?: boolean;
    assistants?: boolean;
    checkpointer?: boolean;
    store?: boolean;
  }): Promise<void> {
    return this.conn.with((STORE) => {
      if (flags.runs) STORE.runs = {};
      if (flags.threads) {
        STORE.threads = {};
        ThreadStreamManager.clear();
      }
      if (flags.assistants) {
        STORE.assistants = Object.fromEntries(
          Object.entries(STORE.assistants).filter(
            ([key, assistant]) =>
              assistant.metadata?.created_by === "system" &&
              uuid5(assistant.graph_id, NAMESPACE_GRAPH) === key
          )
        );
      }

      if (flags.checkpointer) checkpointer.clear();
      if (flags.store) store.clear();
    });
  }
}

type CheckpointMark = { checkpoint_id: string; attempt: number };

class TimeoutError extends Error {}
class AbortError extends Error {}

class Queue {
  // Never trimmed: each reader of a run reads it from its own cursor.
  private log: Message[] = [];
  private listeners: ((idx: number) => void)[] = [];

  push(item: Message) {
    this.log.push(item);
    for (const listener of this.listeners) listener(this.log.length - 1);
  }

  findLast(
    predicate: (message: Message) => boolean
  ): [id: string, message: Message] | undefined {
    for (let idx = this.log.length - 1; idx >= 0; idx -= 1) {
      if (predicate(this.log[idx])) return [String(idx), this.log[idx]];
    }
    return undefined;
  }

  async get(options: {
    timeout: number;
    lastEventId?: string;
    signal?: AbortSignal;
  }): Promise<[id: string, message: Message]> {
    const lastEventId = options.lastEventId;

    let targetId = lastEventId != null ? +lastEventId + 1 : null;
    if (
      targetId == null ||
      isNaN(targetId) ||
      targetId < 0 ||
      targetId >= this.log.length
    ) {
      targetId = null;
    }

    if (targetId != null) return [String(targetId), this.log[targetId]];

    let timeout: NodeJS.Timeout | undefined = undefined;
    let resolver: ((idx: number) => void) | undefined = undefined;

    const clean = new AbortController();

    // listen to new item
    return await new Promise<number>((resolve, reject) => {
      timeout = setTimeout(() => reject(new TimeoutError()), options.timeout);
      resolver = resolve;

      options.signal?.addEventListener(
        "abort",
        () => reject(new AbortError()),
        { signal: clean.signal }
      );

      this.listeners.push(resolver);
    })
      .then((idx) => [String(idx), this.log[idx]] as [string, Message])
      .finally(() => {
        this.listeners = this.listeners.filter((l) => l !== resolver);
        clearTimeout(timeout);
        clean.abort();
      });
  }
}

class CancellationAbortController extends AbortController {
  abort(reason?: unknown) {
    // Only deliberate cancels carry the marker; any other reason (a timeout,
    // an error from a custom caller) is passed through untouched so it is
    // never traced as `cancelled`.
    super.abort(isCancelAction(reason) ? new RunCancellation(reason) : reason);
  }
}

// Long enough for a client that lost a finished run's stream, or reloaded its
// page, to rejoin with Last-Event-ID and replay the rest.
export const RUN_LOG_GRACE_MS = 120_000;

class StreamManagerImpl {
  readers = new Map<string, Queue>();
  control: Record<string, CancellationAbortController> = {};
  private expiry = new Map<string, NodeJS.Timeout>();

  getQueue(runId: string): Queue {
    let queue = this.readers.get(runId);
    if (queue == null) {
      queue = new Queue();
      this.readers.set(runId, queue);
    }

    return queue;
  }

  freeLater(runId: string) {
    clearTimeout(this.expiry.get(runId));
    this.expiry.set(
      runId,
      setTimeout(() => this.free(runId), RUN_LOG_GRACE_MS).unref()
    );
  }

  free(runId: string) {
    // A worker that still holds the run keeps publishing to its log, which is
    // freed a grace period after the worker lets the run go.
    if (this.isLocked(runId)) return;
    clearTimeout(this.expiry.get(runId));
    this.expiry.delete(runId);
    this.readers.delete(runId);
  }

  getControl(runId: string) {
    if (this.control[runId] == null) return undefined;
    return this.control[runId];
  }

  isLocked(runId: string): boolean {
    return this.control[runId] != null;
  }

  lock(runId: string): AbortSignal {
    if (this.control[runId] != null) {
      logger.warn("Run already locked", { run_id: runId });
    }
    this.control[runId] = new CancellationAbortController();
    return this.control[runId].signal;
  }

  unlock(runId: string) {
    delete this.control[runId];
  }
}

export const StreamManager = new StreamManagerImpl();

const ttlSeconds = Number(process.env.RESUMABLE_STREAM_TTL_SECONDS);
export const RESUMABLE_STREAM_TTL_MS = Math.min(
  (Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 120) * 1000,
  // setTimeout fires at once past this.
  2 ** 31 - 1
);

// Thread event ids count up from the time this process started, in
// microseconds, so a cursor from an earlier process, which can't have
// published an event per microsecond, is either below them or above the
// thread's last id.
let nextThreadEventId = Date.now() * 1000;

type ThreadEvent = { id?: string; event: string; data: unknown };

class ThreadLog {
  events: { id: number; event: string; data: unknown; expiresAt: number }[] =
    [];
  // How many events were dropped, which is the position of `events[0]`.
  dropped = 0;
  droppedId: number | undefined;
  lastId: number | undefined;
  closed = false;
  // Counted from `read`, not from a reader's first pull, so the log can't go
  // in between.
  private readers = 0;
  // An id below this is from an earlier process or an earlier log of the
  // thread, so events after it may be gone.
  private readonly firstId = nextThreadEventId;
  private waiters = new Set<() => void>();
  private expiry: NodeJS.Timeout | undefined;
  private idle: NodeJS.Timeout | undefined;

  constructor(private readonly onIdle: () => void) {}

  push(event: string, data: unknown) {
    clearTimeout(this.idle);
    const id = nextThreadEventId++;
    const expiresAt = Date.now() + RESUMABLE_STREAM_TTL_MS;
    this.events.push({ id, event, data, expiresAt });
    this.lastId = id;
    this.expiry ??= setTimeout(
      () => this.expire(),
      RESUMABLE_STREAM_TTL_MS
    ).unref();
    this.wake();
  }

  private expire() {
    const now = Date.now();
    const kept = this.events.findIndex((event) => event.expiresAt > now);
    const expired = this.events.splice(
      0,
      kept === -1 ? this.events.length : kept
    );
    this.dropped += expired.length;
    this.droppedId = expired.at(-1)?.id ?? this.droppedId;
    this.expiry = this.events.length
      ? setTimeout(() => this.expire(), this.events[0].expiresAt - now).unref()
      : undefined;
    this.goIfIdle();
  }

  acquire() {
    this.readers += 1;
    clearTimeout(this.idle);
  }

  release() {
    this.readers -= 1;
    this.goIfIdle();
  }

  // An empty log nobody reads goes after a TTL, so a reader that left it can
  // still resume from it without a gap until then, and a thread nobody
  // streams any more doesn't keep one for good.
  private goIfIdle() {
    if (this.closed || this.events.length > 0 || this.readers > 0) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(
      () => this.onIdle(),
      RESUMABLE_STREAM_TTL_MS
    ).unref();
  }

  start(lastEventId: string | undefined): {
    position: number;
    gap?: "expired" | "unknown_id";
  } {
    const end = this.dropped + this.events.length;
    if (lastEventId == null) return { position: end };

    const id = lastEventId === "-" ? 0 : Number(lastEventId);
    if (id <= 0) return { position: this.dropped };
    if (id < this.firstId || (this.droppedId != null && id < this.droppedId)) {
      return { position: this.dropped, gap: "expired" };
    }
    if (this.lastId == null || id > this.lastId) {
      return { position: this.dropped, gap: "unknown_id" };
    }
    const after = this.events.findIndex((event) => event.id > id);
    return { position: after === -1 ? end : this.dropped + after };
  }

  wait(signal: AbortSignal | undefined) {
    return new Promise<void>((resolve) => {
      const done = () => {
        this.waiters.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      this.waiters.add(done);
      signal?.addEventListener("abort", done);
    });
  }

  private wake() {
    for (const waiter of this.waiters) waiter();
  }

  close() {
    this.closed = true;
    clearTimeout(this.expiry);
    clearTimeout(this.idle);
    this.wake();
  }
}

// A reader is a position in its thread's log, so it gets each event once and
// in order however publishing interleaves with it, and an event dropped
// before it got there becomes a gap.
async function* followThreadLog(
  log: ThreadLog,
  start: ReturnType<ThreadLog["start"]>,
  signal: AbortSignal | undefined
): AsyncGenerator<ThreadEvent> {
  try {
    let { position } = start;
    if (start.gap != null) yield { event: "gap", data: { reason: start.gap } };

    while (!log.closed && !signal?.aborted) {
      if (position < log.dropped) {
        position = log.dropped;
        yield { event: "gap", data: { reason: "expired" } };
      } else if (position < log.dropped + log.events.length) {
        const { id, event, data } = log.events[position - log.dropped];
        position += 1;
        yield { id: String(id), event, data };
      } else {
        await log.wait(signal);
      }
    }
  } finally {
    log.release();
  }
}

class ThreadStreamManagerImpl {
  logs = new Map<string, ThreadLog>();

  private get(threadId: string) {
    let log = this.logs.get(threadId);
    if (log == null) {
      const created = new ThreadLog(() => {
        if (this.logs.get(threadId) === created) this.logs.delete(threadId);
      });
      log = created;
      this.logs.set(threadId, log);
    }
    return log;
  }

  publish(threadId: string, event: string, data: unknown) {
    this.get(threadId).push(event, data);
  }

  read(
    threadId: string,
    lastEventId: string | undefined,
    signal: AbortSignal | undefined
  ) {
    const log = this.get(threadId);
    const start = log.start(lastEventId);
    log.acquire();
    return followThreadLog(log, start, signal);
  }

  delete(threadId: string) {
    this.logs.get(threadId)?.close();
    this.logs.delete(threadId);
  }

  clear() {
    for (const log of this.logs.values()) log.close();
    this.logs.clear();
  }
}

export const ThreadStreamManager = new ThreadStreamManagerImpl();

const isObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

const isJsonbContained = (
  superset: Record<string, unknown> | undefined,
  subset: Record<string, unknown> | undefined
): boolean => {
  if (superset == null || subset == null) return true;
  for (const [key, value] of Object.entries(subset)) {
    if (superset[key] == null) return false;

    if (isObject(value) && isObject(superset[key])) {
      if (!isJsonbContained(superset[key], value)) return false;
    } else if (superset[key] !== value) {
      return false;
    }
  }

  return true;
};

export class FileSystemAssistants implements AssistantsRepo {
  private readonly conn: FileSystemPersistence<Store>;

  constructor(conn: FileSystemPersistence<Store>) {
    this.conn = conn;
  }

  async *search(
    options: Parameters<AssistantsRepo["search"]>[0],
    auth: AuthContext | undefined
  ): AsyncGenerator<{ assistant: Assistant; total: number }> {
    const [filters] = await handleAuthEvent(auth, "assistants:search", {
      graph_id: options.graph_id,
      metadata: options.metadata,
      limit: options.limit,
      offset: options.offset,
    });

    const sortBy = options.sort_by ?? "created_at";
    const direction = options.sort_order === "asc" ? 1 : -1;
    yield* this.conn.withGenerator(async function* (STORE) {
      const filtered = Object.values(STORE.assistants)
        .filter((assistant) => {
          if (
            options.graph_id != null &&
            assistant["graph_id"] !== options.graph_id
          ) {
            return false;
          }

          if (
            options.name != null &&
            !assistant["name"]
              .toLowerCase()
              .includes(options.name.toLowerCase())
          ) {
            return false;
          }

          if (
            options.metadata != null &&
            !isJsonbContained(assistant["metadata"], options.metadata)
          ) {
            return false;
          }

          if (!isAuthMatching(assistant["metadata"], filters)) {
            return false;
          }

          return true;
        })
        .sort((a, b) => {
          if (sortBy === "created_at" || sortBy === "updated_at") {
            const aTime = a[sortBy]?.getTime() ?? 0;
            const bTime = b[sortBy]?.getTime() ?? 0;
            return direction * (aTime - bTime);
          }

          const aValue = a[sortBy] ?? a.graph_id;
          const bValue = b[sortBy] ?? b.graph_id;
          return direction * aValue.localeCompare(bValue);
        });

      // Calculate total count before pagination
      const total = filtered.length;

      for (const assistant of filtered.slice(
        options.offset,
        options.offset + options.limit
      )) {
        yield {
          assistant: {
            ...assistant,
            name: assistant.name ?? assistant.graph_id,
          },
          total,
        };
      }
    });
  }

  async get(
    assistant_id: string,
    auth: AuthContext | undefined
  ): Promise<Assistant> {
    const [filters] = await handleAuthEvent(auth, "assistants:read", {
      assistant_id,
    });

    return this.conn.with((STORE) => {
      const result = STORE.assistants[assistant_id];
      if (result == null)
        throw new HTTPException(404, { message: "Assistant not found" });
      if (!isAuthMatching(result["metadata"], filters)) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }
      return { ...result, name: result.name ?? result.graph_id };
    });
  }

  async put(
    assistant_id: string,
    options: {
      config: RunnableConfig;
      context: unknown;
      graph_id: string;
      metadata?: Metadata;
      if_exists: OnConflictBehavior;
      name?: string;
      description?: string;
    },
    auth: AuthContext | undefined
  ): Promise<Assistant> {
    const [filters, mutable] = await handleAuthEvent(
      auth,
      "assistants:create",
      {
        assistant_id,
        config: options.config,
        context: options.context,
        graph_id: options.graph_id,
        metadata: options.metadata,
        if_exists: options.if_exists,
        name: options.name,
        description: options.description,
      }
    );

    return this.conn.with((STORE) => {
      if (STORE.assistants[assistant_id] != null) {
        const existingAssistant = STORE.assistants[assistant_id];

        if (!isAuthMatching(existingAssistant?.metadata, filters)) {
          throw new HTTPException(409, { message: "Assistant already exists" });
        }

        if (options.if_exists === "raise") {
          throw new HTTPException(409, { message: "Assistant already exists" });
        }

        return existingAssistant;
      }

      const now = new Date();

      STORE.assistants[assistant_id] ??= {
        assistant_id: assistant_id,
        version: 1,
        config: options.config ?? {},
        context: options.context ?? {},
        created_at: now,
        updated_at: now,
        graph_id: options.graph_id,
        metadata: mutable.metadata ?? ({} as Metadata),
        name: options.name || options.graph_id,
        description: options.description ?? null,
      };

      STORE.assistant_versions.push({
        assistant_id: assistant_id,
        version: 1,
        graph_id: options.graph_id,
        config: options.config ?? {},
        context: options.context ?? {},
        metadata: mutable.metadata ?? ({} as Metadata),
        created_at: now,
        name: options.name || options.graph_id,
        description: options.description ?? null,
      });

      return STORE.assistants[assistant_id];
    });
  }

  async patch(
    assistantId: string,
    options: {
      config?: RunnableConfig;
      context?: unknown;
      graph_id?: string;
      metadata?: Metadata;
      name?: string;
      description?: string;
    },
    auth: AuthContext | undefined
  ): Promise<Assistant> {
    const [filters, mutable] = await handleAuthEvent(
      auth,
      "assistants:update",
      {
        assistant_id: assistantId,
        graph_id: options?.graph_id,
        config: options?.config,
        metadata: options?.metadata,
        name: options?.name,
        description: options?.description,
      }
    );

    return this.conn.with((STORE) => {
      const assistant = STORE.assistants[assistantId];
      if (!assistant) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      if (!isAuthMatching(assistant["metadata"], filters)) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      const now = new Date();

      const metadata =
        mutable.metadata != null
          ? {
              ...assistant["metadata"],
              ...mutable.metadata,
            }
          : null;

      if (options?.graph_id != null) {
        assistant["graph_id"] = options?.graph_id ?? assistant["graph_id"];
      }

      if (options?.config != null) {
        assistant["config"] = options?.config ?? assistant["config"];
      }

      if (options?.context != null) {
        assistant["context"] = options?.context ?? assistant["context"];
      }

      if (options?.name != null) {
        assistant["name"] = options?.name ?? assistant["name"];
      }
      if (options?.description != null) {
        assistant["description"] =
          options?.description ?? assistant["description"];
      }

      if (metadata != null) {
        assistant["metadata"] = metadata ?? assistant["metadata"];
      }

      assistant["updated_at"] = now;

      const newVersion =
        Math.max(
          ...STORE.assistant_versions
            .filter((v) => v["assistant_id"] === assistantId)
            .map((v) => v["version"])
        ) + 1;

      assistant.version = newVersion;

      const newVersionEntry = {
        assistant_id: assistantId,
        version: newVersion,
        graph_id: options?.graph_id ?? assistant["graph_id"],
        config: options?.config ?? assistant["config"],
        context: options?.context ?? assistant["context"],
        name: options?.name ?? assistant["name"],
        description: options?.description ?? assistant["description"],
        metadata: metadata ?? assistant["metadata"],
        created_at: now,
      };

      STORE.assistant_versions.push(newVersionEntry);
      return assistant;
    });
  }

  async delete(
    assistant_id: string,
    delete_threads: boolean,
    auth: AuthContext | undefined
  ): Promise<string[]> {
    const [filters] = await handleAuthEvent(auth, "assistants:delete", {
      assistant_id,
    });

    return this.conn.with((STORE) => {
      const assistant = STORE.assistants[assistant_id];
      if (!assistant) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      if (!isAuthMatching(assistant["metadata"], filters)) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      delete STORE.assistants[assistant_id];

      // Cascade delete for assistant versions and crons and threads
      STORE.assistant_versions = STORE.assistant_versions.filter(
        (v) => v["assistant_id"] !== assistant_id
      );

      for (const run of Object.values(STORE.runs)) {
        if (run["assistant_id"] === assistant_id) {
          delete STORE.runs[run["run_id"]];
        }
      }

      if (delete_threads === true) {
        for (const thread of Object.values(STORE.threads)) {
          if (thread["metadata"]?.["assistant_id"] === assistant_id) {
            delete STORE.threads[thread["thread_id"]];
            ThreadStreamManager.delete(thread["thread_id"]);
          }
        }
      }

      return [assistant.assistant_id];
    });
  }

  async setLatest(
    assistant_id: string,
    version: number,
    auth: AuthContext | undefined
  ): Promise<Assistant> {
    const [filters] = await handleAuthEvent(auth, "assistants:update", {
      assistant_id,
      version,
    });

    return this.conn.with((STORE) => {
      const assistant = STORE.assistants[assistant_id];
      if (!assistant) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      if (!isAuthMatching(assistant["metadata"], filters)) {
        throw new HTTPException(404, { message: "Assistant not found" });
      }

      const assistantVersion = STORE.assistant_versions.find(
        (v) => v["assistant_id"] === assistant_id && v["version"] === version
      );

      if (!assistantVersion)
        throw new HTTPException(404, {
          message: "Assistant version not found",
        });

      const now = new Date();
      STORE.assistants[assistant_id] = {
        ...assistant,
        config: assistantVersion["config"],
        metadata: assistantVersion["metadata"],
        version: assistantVersion["version"],
        name: assistantVersion["name"],
        updated_at: now,
      };

      return STORE.assistants[assistant_id];
    });
  }

  async getVersions(
    assistant_id: string,
    options: {
      limit: number;
      offset: number;
      metadata?: Metadata;
    },
    auth: AuthContext | undefined
  ) {
    const [filters] = await handleAuthEvent(auth, "assistants:read", {
      assistant_id,
    });

    return this.conn.with((STORE) => {
      const versions = STORE.assistant_versions
        .filter((version) => {
          if (version["assistant_id"] !== assistant_id) return false;

          if (
            options.metadata != null &&
            !isJsonbContained(version["metadata"], options.metadata)
          ) {
            return false;
          }

          if (!isAuthMatching(version["metadata"], filters)) {
            return false;
          }

          return true;
        })
        .sort((a, b) => b["version"] - a["version"]);

      return versions.slice(options.offset, options.offset + options.limit);
    });
  }

  async count(
    options: { graph_id?: string; name?: string; metadata?: Metadata },
    auth: AuthContext | undefined
  ): Promise<number> {
    const [filters] = await handleAuthEvent(auth, "assistants:search", {
      graph_id: options.graph_id,
      metadata: options.metadata,
      limit: 0,
      offset: 0,
    });

    return this.conn.with((STORE) => {
      return Object.values(STORE.assistants).filter((assistant) => {
        if (
          options.graph_id != null &&
          assistant["graph_id"] !== options.graph_id
        ) {
          return false;
        }

        if (
          options.name != null &&
          !assistant["name"].toLowerCase().includes(options.name.toLowerCase())
        ) {
          return false;
        }

        if (
          options.metadata != null &&
          !isJsonbContained(assistant["metadata"], options.metadata)
        ) {
          return false;
        }

        if (!isAuthMatching(assistant["metadata"], filters)) {
          return false;
        }

        return true;
      }).length;
    });
  }
}

export class FileSystemThreads implements ThreadsRepo {
  private readonly conn: FileSystemPersistence<Store>;
  public readonly state: ThreadsStateRepo;
  public readonly stream: ThreadsStreamRepo;

  constructor(conn: FileSystemPersistence<Store>) {
    this.conn = conn;
    this.state = new FileSystemThreads.State(conn, this);
    this.stream = new FileSystemThreads.Stream(conn);
  }

  async *search(
    options: {
      metadata?: Metadata;
      ids?: string[];
      status?: ThreadStatus;
      values?: Record<string, unknown>;
      limit: number;
      offset: number;
      sort_by?: "thread_id" | "status" | "created_at" | "updated_at";
      sort_order?: "asc" | "desc";
    },
    auth: AuthContext | undefined
  ): AsyncGenerator<{ thread: Thread; total: number }> {
    const [filters] = await handleAuthEvent(auth, "threads:search", {
      metadata: options.metadata,
      ids: options.ids,
      status: options.status,
      values: options.values,
      limit: options.limit,
      offset: options.offset,
    });

    yield* this.conn.withGenerator(async function* (STORE) {
      const filtered = Object.values(STORE.threads)
        .filter((thread) => {
          if (options.ids != null && options.ids.length > 0) {
            if (!options.ids.includes(thread["thread_id"])) return false;
          }
          if (
            options.metadata != null &&
            !isJsonbContained(thread["metadata"], options.metadata)
          )
            return false;

          if (
            options.values != null &&
            typeof thread["values"] !== "undefined" &&
            !isJsonbContained(thread["values"], options.values)
          )
            return false;

          if (options.status != null && thread["status"] !== options.status)
            return false;

          if (!isAuthMatching(thread["metadata"], filters)) return false;

          return true;
        })
        .sort((a, b) => {
          const sortBy = options.sort_by ?? "created_at";
          const sortOrder = options.sort_order ?? "desc";

          if (sortBy === "created_at" || sortBy === "updated_at") {
            const aTime = a[sortBy].getTime();
            const bTime = b[sortBy].getTime();
            return sortOrder === "desc" ? bTime - aTime : aTime - bTime;
          }

          if (sortBy === "thread_id" || sortBy === "status") {
            const aVal = a[sortBy];
            const bVal = b[sortBy];
            return sortOrder === "desc"
              ? bVal.localeCompare(aVal)
              : aVal.localeCompare(bVal);
          }

          return 0;
        });

      // Calculate total count before pagination
      const total = filtered.length;

      for (const thread of filtered.slice(
        options.offset,
        options.offset + options.limit
      )) {
        yield { thread, total };
      }
    });
  }

  // TODO: make this accept `undefined`
  async get(thread_id: string, auth: AuthContext | undefined): Promise<Thread> {
    const [filters] = await handleAuthEvent(auth, "threads:read", {
      thread_id,
    });

    return this.conn.with((STORE) => {
      const result = STORE.threads[thread_id];
      if (result == null) {
        throw new HTTPException(404, {
          message: `Thread with ID ${thread_id} not found`,
        });
      }

      if (!isAuthMatching(result["metadata"], filters)) {
        throw new HTTPException(404, {
          message: `Thread with ID ${thread_id} not found`,
        });
      }

      return result;
    });
  }

  async put(
    thread_id: string,
    options: {
      metadata?: Metadata;
      if_exists: OnConflictBehavior;
    },
    auth: AuthContext | undefined
  ): Promise<Thread> {
    const [filters, mutable] = await handleAuthEvent(auth, "threads:create", {
      thread_id,
      metadata: options.metadata,
      if_exists: options.if_exists,
    });

    return this.conn.with((STORE) => {
      const now = new Date();

      if (STORE.threads[thread_id] != null) {
        const existingThread = STORE.threads[thread_id];

        if (!isAuthMatching(existingThread["metadata"], filters)) {
          throw new HTTPException(409, { message: "Thread already exists" });
        }

        if (options?.if_exists === "raise") {
          throw new HTTPException(409, { message: "Thread already exists" });
        }

        return existingThread;
      }

      STORE.threads[thread_id] ??= {
        thread_id: thread_id,
        created_at: now,
        updated_at: now,
        metadata: mutable?.metadata ?? {},
        status: "idle",
        config: {},
        values: undefined,
      };

      return STORE.threads[thread_id];
    });
  }

  async patch(
    threadId: string,
    options: { metadata?: Metadata },
    auth: AuthContext | undefined
  ): Promise<Thread> {
    const [filters, mutable] = await handleAuthEvent(auth, "threads:update", {
      thread_id: threadId,
      metadata: options.metadata,
    });

    return this.conn.with((STORE) => {
      const thread = STORE.threads[threadId];
      if (!thread) {
        throw new HTTPException(404, { message: "Thread not found" });
      }

      if (!isAuthMatching(thread["metadata"], filters)) {
        // TODO: is this correct status code?
        throw new HTTPException(404, { message: "Thread not found" });
      }

      const now = new Date();
      if (mutable.metadata != null) {
        thread["metadata"] = {
          ...thread["metadata"],
          ...mutable.metadata,
        };
      }

      thread["updated_at"] = now;
      return thread;
    });
  }

  async setStatus(
    threadId: string,
    options: {
      checkpoint?: CheckpointPayload;
      exception?: Error;
    }
  ) {
    return this.conn.with((STORE) => {
      const thread = STORE.threads[threadId];
      if (!thread)
        throw new HTTPException(404, { message: "Thread not found" });

      let hasNext = false;
      if (options.checkpoint != null) {
        hasNext = options.checkpoint.next.length > 0;
      }

      const hasPendingRuns = Object.values(STORE.runs).some(
        (run) => run["thread_id"] === threadId && run["status"] === "pending"
      );

      let status: ThreadStatus = "idle";

      if (options.exception != null) {
        status = "error";
      } else if (hasNext) {
        status = "interrupted";
      } else if (hasPendingRuns) {
        status = "busy";
      }

      const now = new Date();
      thread.updated_at = now;
      thread.status = status;
      thread.values =
        options.checkpoint != null ? options.checkpoint.values : undefined;
      thread.interrupts =
        options.checkpoint != null
          ? options.checkpoint.tasks.reduce<Record<string, unknown>>(
              (acc, task) => {
                if (task.interrupts) acc[task.id] = task.interrupts;
                return acc;
              },
              {}
            )
          : undefined;
    });
  }

  async delete(
    thread_id: string,
    auth: AuthContext | undefined
  ): Promise<string[]> {
    const [filters] = await handleAuthEvent(auth, "threads:delete", {
      thread_id,
    });

    return this.conn.with((STORE) => {
      const thread = STORE.threads[thread_id];
      if (!thread) {
        throw new HTTPException(404, {
          message: `Thread with ID ${thread_id} not found`,
        });
      }

      if (!isAuthMatching(thread["metadata"], filters)) {
        throw new HTTPException(404, {
          message: `Thread with ID ${thread_id} not found`,
        });
      }

      delete STORE.threads[thread_id];
      for (const run of Object.values(STORE.runs)) {
        if (run["thread_id"] === thread_id) {
          delete STORE.runs[run["run_id"]];
          StreamManager.free(run["run_id"]);
        }
      }
      ThreadStreamManager.delete(thread_id);
      checkpointer.delete(thread_id, null);

      return [thread.thread_id];
    });
  }

  async copy(
    thread_id: string,
    auth: AuthContext | undefined
  ): Promise<Thread> {
    const [filters] = await handleAuthEvent(auth, "threads:read", {
      thread_id,
    });

    const fromThread = await this.conn.with((STORE) => {
      const thread = STORE.threads[thread_id];
      if (!thread)
        throw new HTTPException(409, { message: "Thread not found" });

      if (!isAuthMatching(thread["metadata"], filters)) {
        throw new HTTPException(409, { message: "Thread not found" });
      }
      return thread;
    });

    const newThreadId = uuid7();
    const now = new Date();
    const newMetadata = { ...fromThread.metadata, thread_id: newThreadId };
    await handleAuthEvent(auth, "threads:create", {
      thread_id: newThreadId,
      metadata: newMetadata,
    });

    return this.conn.with((STORE) => {
      STORE.threads[newThreadId] = {
        thread_id: newThreadId,
        created_at: now,
        updated_at: now,
        metadata: newMetadata,
        config: {},
        status: "idle",
      };

      checkpointer.copy(thread_id, newThreadId);
      return STORE.threads[newThreadId];
    });
  }

  async count(
    options: {
      metadata?: Metadata;
      values?: Record<string, unknown>;
      status?: ThreadStatus;
    },
    auth: AuthContext | undefined
  ): Promise<number> {
    const [filters] = await handleAuthEvent(auth, "threads:search", {
      metadata: options.metadata,
      values: options.values,
      status: options.status,
      limit: 0,
      offset: 0,
    });

    return this.conn.with((STORE) => {
      return Object.values(STORE.threads).filter((thread) => {
        if (
          options.metadata != null &&
          !isJsonbContained(thread["metadata"], options.metadata)
        ) {
          return false;
        }

        if (
          options.values != null &&
          typeof thread["values"] !== "undefined" &&
          !isJsonbContained(thread["values"], options.values)
        ) {
          return false;
        }

        if (options.status != null && thread["status"] !== options.status) {
          return false;
        }

        if (!isAuthMatching(thread["metadata"], filters)) {
          return false;
        }

        return true;
      }).length;
    });
  }

  private static State = class implements ThreadsStateRepo {
    private readonly conn: FileSystemPersistence<Store>;
    private threads: FileSystemThreads;

    constructor(
      conn: FileSystemPersistence<Store>,
      threads: FileSystemThreads
    ) {
      this.conn = conn;
      this.threads = threads;
    }

    async get(
      config: RunnableConfig,
      options: { subgraphs?: boolean },
      auth: AuthContext | undefined
    ): Promise<LangGraphStateSnapshot> {
      const subgraphs = options.subgraphs ?? false;
      const threadId = config.configurable?.thread_id;
      const thread = threadId
        ? await this.threads.get(threadId, auth)
        : undefined;

      const metadata = thread?.metadata ?? {};
      const graphId = metadata?.graph_id as string | undefined | null;

      if (!thread || graphId == null) {
        return {
          values: {},
          next: [],
          config: {},
          metadata: undefined,
          createdAt: undefined,
          parentConfig: undefined,
          tasks: [],
        };
      }

      const graph = await getGraph(graphId, thread.config, {
        checkpointer,
        store,
        accessContext: "threads.read",
      });
      const result = await graph.getState(config, { subgraphs });

      if (
        result.metadata != null &&
        "checkpoint_ns" in result.metadata &&
        result.metadata["checkpoint_ns"] === ""
      ) {
        delete result.metadata["checkpoint_ns"];
      }
      return result;
    }

    async post(
      config: RunnableConfig,
      values:
        | Record<string, unknown>[]
        | Record<string, unknown>
        | null
        | undefined,
      asNode: string | undefined,
      auth: AuthContext | undefined
    ): Promise<{ checkpoint: Record<string, unknown> | undefined }> {
      const threadId = config.configurable?.thread_id;
      const [filters] = await handleAuthEvent(auth, "threads:update", {
        thread_id: threadId,
      });

      const thread = threadId
        ? await this.threads.get(threadId, auth)
        : undefined;
      if (!thread)
        throw new HTTPException(404, {
          message: `Thread ${threadId} not found`,
        });

      if (!isAuthMatching(thread["metadata"], filters)) {
        throw new HTTPException(403);
      }

      // do a check if there are no pending runs
      await this.conn.with(async (STORE) => {
        if (
          Object.values(STORE.runs).some(
            (run) =>
              run.thread_id === threadId &&
              (run.status === "pending" || run.status === "running")
          )
        ) {
          throw new HTTPException(409, { message: "Thread is busy" });
        }
      });

      const graphId = thread.metadata?.graph_id as string | undefined | null;

      if (graphId == null) {
        throw new HTTPException(400, {
          message: `Thread ${threadId} has no graph ID`,
        });
      }

      config.configurable ??= {};
      config.configurable.graph_id ??= graphId;

      const graph = await getGraph(graphId, thread.config, {
        checkpointer,
        store,
        accessContext: "threads.update",
      });

      const updateConfig = structuredClone(config);
      updateConfig.configurable ??= {};
      updateConfig.configurable.checkpoint_ns ??= "";

      const nextConfig = await graph.updateState(updateConfig, values, asNode);
      const state = await this.get(config, { subgraphs: false }, auth);

      // update thread values
      await this.conn.with(async (STORE) => {
        for (const thread of Object.values(STORE.threads)) {
          if (thread.thread_id === threadId) {
            thread.values = state.values;
            break;
          }
        }
      });

      return { checkpoint: nextConfig.configurable };
    }

    async bulk(
      config: RunnableConfig,
      supersteps: Array<{
        updates: Array<{
          values?:
            | Record<string, unknown>[]
            | Record<string, unknown>
            | unknown
            | null
            | undefined;
          command?: RunCommand | undefined | null;
          as_node?: string | undefined;
        }>;
      }>,
      auth: AuthContext | undefined
    ): Promise<
      { checkpoint: Record<string, unknown> | undefined } | unknown[]
    > {
      const threadId = config.configurable?.thread_id;
      if (!threadId) return [];

      const [filters] = await handleAuthEvent(auth, "threads:update", {
        thread_id: threadId,
      });

      const thread = await this.threads.get(threadId, auth);

      if (!isAuthMatching(thread["metadata"], filters)) {
        throw new HTTPException(403);
      }

      const graphId = thread.metadata?.graph_id as string | undefined | null;
      if (graphId == null) {
        throw new HTTPException(400, {
          message: `Thread ${threadId} has no graph ID`,
        });
      }

      config.configurable ??= {};
      config.configurable.graph_id ??= graphId;

      const graph = await getGraph(graphId, thread.config, {
        checkpointer,
        store,
        accessContext: "threads.update",
      });

      const updateConfig = structuredClone(config);
      updateConfig.configurable ??= {};
      updateConfig.configurable.checkpoint_ns ??= "";

      const nextConfig = await graph.bulkUpdateState(
        updateConfig,
        supersteps.map((i) => ({
          updates: i.updates.map((j) => ({
            values:
              j.command != null ? getLangGraphCommand(j.command) : j.values,
            asNode: j.as_node,
          })),
        }))
      );
      const state = await this.get(config, { subgraphs: false }, auth);

      // update thread values
      await this.conn.with(async (STORE) => {
        for (const thread of Object.values(STORE.threads)) {
          if (thread.thread_id === threadId) {
            thread.values = state.values;
            break;
          }
        }
      });

      return { checkpoint: nextConfig.configurable };
    }

    async list(
      config: RunnableConfig,
      options: {
        limit?: number;
        before?: string | RunnableConfig;
        metadata?: Metadata;
      },
      auth: AuthContext | undefined
    ) {
      const threadId = config.configurable?.thread_id;
      if (!threadId) return [];

      const [filters] = await handleAuthEvent(auth, "threads:read", {
        thread_id: threadId,
      });

      const thread = await this.threads.get(threadId, auth);
      if (!isAuthMatching(thread["metadata"], filters)) return [];

      const graphId = thread.metadata?.graph_id as string | undefined | null;
      if (graphId == null) return [];

      const graph = await getGraph(graphId, thread.config, {
        checkpointer,
        store,
        accessContext: "threads.read",
      });
      const before: RunnableConfig | undefined =
        typeof options?.before === "string"
          ? { configurable: { checkpoint_id: options.before } }
          : options?.before;

      const states: LangGraphStateSnapshot[] = [];
      for await (const state of graph.getStateHistory(config, {
        limit: options?.limit ?? 10,
        before,
        filter: options?.metadata,
      })) {
        states.push(state);
      }

      return states;
    }
  };

  private static Stream = class implements ThreadsStreamRepo {
    private readonly conn: FileSystemPersistence<Store>;

    constructor(conn: FileSystemPersistence<Store>) {
      this.conn = conn;
    }

    async join(
      threadId: string,
      options: { lastEventId: string | undefined; signal?: AbortSignal },
      auth: AuthContext | undefined
    ) {
      const [filters] = await handleAuthEvent(auth, "threads:read", {
        thread_id: threadId,
      });

      if (filters != null) {
        await this.conn.with((STORE) => {
          const thread = STORE.threads[threadId];
          if (thread == null || !isAuthMatching(thread["metadata"], filters)) {
            throw new HTTPException(404, {
              message: `Thread with ID ${threadId} not found`,
            });
          }
        });
      }

      return ThreadStreamManager.read(
        threadId,
        options.lastEventId,
        options.signal
      );
    }

    async publish(payload: { threadId: string; event: string; data: unknown }) {
      ThreadStreamManager.publish(
        payload.threadId,
        payload.event,
        payload.data
      );
    }
  };
}

// Each run picks its own start checkpoint. Kept on the thread, a fork's
// checkpoint_id would make every later run on that thread fork from it again.
const RUN_ONLY_CONFIGURABLE_KEYS = [
  "checkpoint_id",
  "checkpoint_ns",
  "checkpoint_map",
  "run_id",
];

const threadConfigurable = (
  ...sources: RunnableConfig["configurable"][]
): NonNullable<RunnableConfig["configurable"]> => {
  const configurable = Object.assign({}, ...sources);
  for (const key of RUN_ONLY_CONFIGURABLE_KEYS) delete configurable[key];
  return configurable;
};

export class FileSystemRuns implements RunsRepo {
  private readonly conn: FileSystemPersistence<Store>;
  private readonly threads: FileSystemThreads;
  private requeuedPreviousProcessRuns = false;

  public readonly stream: RunsStreamRepo;

  constructor(conn: FileSystemPersistence<Store>) {
    this.conn = conn;
    this.threads = new FileSystemThreads(conn);
    this.stream = new FileSystemRuns.Stream(conn, this);
  }

  async *next(): AsyncGenerator<{
    run: Run;
    attempt: number;
    signal: AbortSignal;
  }> {
    if (!this.requeuedPreviousProcessRuns) {
      this.requeuedPreviousProcessRuns = true;
      // No run is running in this process before the first claim, so a
      // `running` run was cut off by a restart (a hot reload) and would
      // otherwise block its thread for good.
      await this.conn.with((STORE) => {
        const cutOff = Object.values(STORE.runs).filter(
          (run) => run.status === "running"
        );
        for (const run of cutOff) {
          run.status = "pending";
          run.updated_at = new Date();
        }
        if (cutOff.length) {
          logger.warn("Retrying runs cut off by a server restart", {
            run_ids: cutOff.map((run) => run.run_id),
          });
        }
      });
    }

    yield* this.conn.withGenerator(async function* (STORE, options) {
      const now = new Date();
      const pendingRunIds = Object.values(STORE.runs)
        .filter((run) => run.status === "pending" && run.created_at < now)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
        .map((run) => run.run_id);

      if (!pendingRunIds.length) {
        return;
      }

      for (const runId of pendingRunIds) {
        if (StreamManager.isLocked(runId)) continue;

        try {
          const signal = StreamManager.lock(runId);
          const run = STORE.runs[runId];

          if (!run) continue;

          const threadId = run.thread_id;
          const thread = STORE.threads[threadId];

          if (!thread) {
            logger.warn(`Unexpected missing thread in Runs.next: ${threadId}`);
            continue;
          }

          // is the run still valid?
          if (run.status !== "pending") continue;
          if (
            Object.values(STORE.runs).some(
              (run) => run.thread_id === threadId && run.status === "running"
            )
          ) {
            continue;
          }

          options.schedulePersist();
          STORE.retry_counter[runId] ??= 0;
          STORE.retry_counter[runId] += 1;
          STORE.runs[runId].status = "running";

          yield { run, attempt: STORE.retry_counter[runId], signal };
          // The worker is done with the run when it asks for the next one.
          StreamManager.freeLater(runId);
        } finally {
          StreamManager.unlock(runId);
        }
      }
    });
  }

  async put(
    runId: string,
    assistantId: string,
    kwargs: RunKwargs,
    options: {
      threadId?: string;
      userId?: string;
      status?: RunStatus;
      metadata?: Metadata;
      preventInsertInInflight?: boolean;
      multitaskStrategy?: MultitaskStrategy;
      ifNotExists?: IfNotExists;
      afterSeconds?: number;
    },
    auth: AuthContext | undefined
  ): Promise<Run[]> {
    return this.conn.with(async (STORE) => {
      const assistant = STORE.assistants[assistantId];
      if (!assistant) {
        throw new HTTPException(404, {
          message: `No assistant found for "${assistantId}". Make sure the assistant ID is for a valid assistant or a valid graph ID.`,
        });
      }

      const ifNotExists = options?.ifNotExists ?? "reject";
      const multitaskStrategy = options?.multitaskStrategy ?? "reject";
      const afterSeconds = options?.afterSeconds ?? 0;
      const status = options?.status ?? "pending";

      let threadId = options?.threadId;

      const [filters, mutable] = await handleAuthEvent(
        auth,
        "threads:create_run",
        {
          thread_id: threadId,
          assistant_id: assistantId,
          run_id: runId,
          status: status,
          metadata: options?.metadata ?? {},
          prevent_insert_if_inflight: options?.preventInsertInInflight,
          multitask_strategy: multitaskStrategy,
          if_not_exists: ifNotExists,
          after_seconds: afterSeconds,
          kwargs,
        }
      );

      const metadata = mutable.metadata ?? {};
      const config: RunnableConfig = kwargs.config ?? {};

      const existingThread = Object.values(STORE.threads).find(
        (thread) => thread.thread_id === threadId
      );

      if (
        existingThread &&
        !isAuthMatching(existingThread["metadata"], filters)
      ) {
        throw new HTTPException(404);
      }

      const now = new Date();

      if (!existingThread && (threadId == null || ifNotExists === "create")) {
        threadId ??= uuid7();
        const thread: Thread = {
          thread_id: threadId,
          status: "busy",
          metadata: {
            graph_id: assistant.graph_id,
            assistant_id: assistantId,
            ...metadata,
          },
          config: Object.assign({}, assistant.config, config, {
            configurable: threadConfigurable(
              assistant.config?.configurable,
              config?.configurable
            ),
          }),
          created_at: now,
          updated_at: now,
        };
        STORE.threads[threadId] = thread;
      } else if (existingThread) {
        if (existingThread.status !== "busy") {
          existingThread.status = "busy";
          existingThread.metadata = Object.assign({}, existingThread.metadata, {
            graph_id: assistant.graph_id,
            assistant_id: assistantId,
          });

          existingThread.config = Object.assign(
            {},
            assistant.config,
            existingThread.config,
            config,
            {
              configurable: threadConfigurable(
                assistant.config?.configurable,
                existingThread?.config?.configurable,
                config?.configurable
              ),
            }
          );

          existingThread.updated_at = now;
        }
      } else {
        return [];
      }

      // if multitask_mode = reject, check for inflight runs
      // and if there are any, return them to reject putting a new run
      const inflightRuns = Object.values(STORE.runs).filter(
        (run) =>
          run.thread_id === threadId &&
          (run.status === "pending" || run.status === "running")
      );

      if (options?.preventInsertInInflight) {
        if (inflightRuns.length > 0) return inflightRuns;
      }

      // create new run
      const configurable = Object.assign(
        {},
        assistant.config?.configurable,
        threadConfigurable(existingThread?.config?.configurable),
        config?.configurable,
        {
          run_id: runId,
          thread_id: threadId,
          graph_id: assistant.graph_id,
          assistant_id: assistantId,
          user_id:
            config.configurable?.user_id ??
            existingThread?.config?.configurable?.user_id ??
            assistant.config?.configurable?.user_id ??
            options?.userId,
        }
      );

      const mergedMetadata = Object.assign(
        {},
        assistant.metadata,
        existingThread?.metadata,
        metadata
      );

      // A run that cancels the runs in flight replaces them, so refusing its
      // answer would stop the agent mid-turn: it never resumes strictly.
      const { strict_resume: strictResume, ...runKwargs } = kwargs;
      const cancelsInflight =
        (multitaskStrategy === "interrupt" ||
          multitaskStrategy === "rollback") &&
        inflightRuns.length > 0;

      const projectName = configurable.langsmith_project;
      const newRun: Run = {
        langsmith_session_name:
          typeof projectName === "string" && projectName
            ? projectName
            : // A run traced to an agent has no project name to show.
              isTracingEnabled() && !deploymentAgent()
              ? getDefaultProjectName()
              : null,
        run_id: runId,
        thread_id: threadId!,
        assistant_id: assistantId,
        metadata: mergedMetadata,
        status: status,
        kwargs: Object.assign({}, runKwargs, {
          config: Object.assign(
            {},
            assistant.config,
            config,
            { configurable },
            { metadata: mergedMetadata }
          ),
          context:
            typeof assistant.context !== "object" && assistant.context != null
              ? (assistant.context ?? kwargs.context)
              : Object.assign({}, assistant.context, kwargs.context),
          ...(strictResume && !cancelsInflight ? { strict_resume: true } : {}),
        }),
        multitask_strategy: multitaskStrategy,
        created_at: new Date(now.valueOf() + afterSeconds * 1000),
        updated_at: now,
      };

      STORE.runs[runId] = newRun;
      return [newRun, ...inflightRuns];
    });
  }

  async get(
    runId: string,
    thread_id: string | undefined,
    auth: AuthContext | undefined
  ): Promise<Run | null> {
    const [filters] = await handleAuthEvent(auth, "threads:read", {
      thread_id,
    });

    return this.conn.with(async (STORE) => {
      const run = STORE.runs[runId];
      if (
        !run ||
        run.run_id !== runId ||
        (thread_id != null && run.thread_id !== thread_id)
      )
        return null;

      if (filters != null) {
        const thread = STORE.threads[run.thread_id];
        if (!isAuthMatching(thread["metadata"], filters)) return null;
      }

      return run;
    });
  }

  async delete(
    run_id: string,
    thread_id: string | undefined,
    auth: AuthContext | undefined
  ): Promise<string | null> {
    const [filters] = await handleAuthEvent(auth, "threads:delete", {
      run_id,
      thread_id,
    });

    return this.conn.with(async (STORE) => {
      const run = STORE.runs[run_id];
      if (!run || (thread_id != null && run.thread_id !== thread_id))
        throw new HTTPException(404, { message: "Run not found" });

      if (filters != null) {
        const thread = STORE.threads[run.thread_id];
        if (!isAuthMatching(thread["metadata"], filters)) {
          throw new HTTPException(404, { message: "Run not found" });
        }
      }

      // Ends the run's open streams, which would otherwise wait out their
      // timeout and report the run as not found.
      StreamManager.readers.get(run_id)?.push({
        topic: `run:${run_id}:control`,
        data: "done",
      });
      StreamManager.free(run_id);
      if (thread_id != null) checkpointer.delete(thread_id, run_id);
      delete STORE.runs[run_id];
      return run.run_id;
    });
  }

  async wait(
    runId: string,
    threadId: string | undefined,
    auth: AuthContext | undefined
  ) {
    const runStream = this.stream.join(
      runId,
      threadId,
      { ignore404: threadId == null, lastEventId: "-1" },
      auth
    );

    const lastChunk = new Promise(async (resolve, reject) => {
      try {
        let lastChunk: unknown = null;
        for await (const { event, data } of runStream) {
          if (event === "values") {
            lastChunk = data as Record<string, unknown>;
          } else if (event === "error") {
            lastChunk = { __error__: serializeError(data) };
          }
        }

        resolve(lastChunk);
      } catch (error) {
        reject(error);
      }
    });

    return lastChunk;
  }

  async join(runId: string, threadId: string, auth: AuthContext | undefined) {
    const run = await this.get(runId, threadId, auth);
    if (run == null) throw new HTTPException(404, { message: "Run not found" });

    const lastChunk = await this.wait(runId, threadId, auth);
    if (lastChunk != null) return lastChunk;

    const thread = await this.threads.get(threadId, auth);
    return thread.values ?? null;
  }

  async cancel(
    threadId: string | undefined,
    runIds: string[],
    options: {
      action?: "interrupt" | "rollback";
    },
    auth: AuthContext | undefined
  ) {
    return this.conn.with(async (STORE) => {
      const action = options.action ?? "interrupt";
      const promises: Promise<unknown>[] = [];

      const [filters] = await handleAuthEvent(auth, "threads:update", {
        thread_id: threadId,
        action,
        metadata: { run_ids: runIds, status: "pending" },
      });

      let foundRunsCount = 0;

      for (const runId of runIds) {
        const run = STORE.runs[runId];
        if (!run || (threadId != null && run.thread_id !== threadId)) continue;

        if (filters != null) {
          const thread = STORE.threads[run.thread_id];
          if (!isAuthMatching(thread["metadata"], filters)) continue;
        }

        foundRunsCount += 1;

        // send cancellation message
        const control = StreamManager.getControl(runId);
        control?.abort(options.action ?? "interrupt");

        if (run.status === "pending") {
          // No worker will run it now, so free the log a join may have made.
          if (control == null) StreamManager.freeLater(runId);

          if (control == null && run.kwargs.temporary) {
            // No worker will run it now, so nothing else deletes it, or its
            // temporary thread once no other run is left on it.
            delete STORE.runs[runId];
            const threadHasOtherRuns = Object.values(STORE.runs).some(
              (other) => other.thread_id === run.thread_id
            );
            if (!threadHasOtherRuns) {
              promises.push(this.threads.delete(run.thread_id, undefined));
            }
          } else if (control || action !== "rollback") {
            run.status = "interrupted";
            run.updated_at = new Date();

            const thread = STORE.threads[run.thread_id];
            if (thread) {
              thread.status = "idle";
              thread.updated_at = new Date();
            }
          } else {
            logger.info(
              "Eagerly deleting unscheduled run with rollback action",
              {
                run_id: runId,
                thread_id: threadId,
              }
            );

            promises.push(this.delete(runId, threadId, auth));
          }
        } else if (run.status !== "running") {
          logger.warn("Attempted to cancel non-pending run.", {
            run_id: runId,
            status: run.status,
          });
        }
      }

      await Promise.all(promises);

      if (foundRunsCount === runIds.length) {
        logger.info("Cancelled runs", {
          run_ids: runIds,
          thread_id: threadId,
          action,
        });
      } else {
        throw new HTTPException(404, { message: "Run not found" });
      }
    });
  }

  async search(
    threadId: string,
    options: {
      limit?: number | null;
      offset?: number | null;
      status?: string | null;
      metadata?: Metadata | null;
    },
    auth: AuthContext | undefined
  ) {
    const [filters] = await handleAuthEvent(auth, "threads:search", {
      thread_id: threadId,
      metadata: options.metadata,
      status: options.status,
    });

    return this.conn.with(async (STORE) => {
      const runs = Object.values(STORE.runs).filter((run) => {
        if (run.thread_id !== threadId) return false;
        if (options?.status != null && run.status !== options.status)
          return false;
        if (
          options?.metadata != null &&
          !isJsonbContained(run.metadata, options.metadata)
        )
          return false;

        if (filters != null) {
          const thread = STORE.threads[run.thread_id];
          if (!isAuthMatching(thread["metadata"], filters)) return false;
        }
        return true;
      });

      return runs.slice(options?.offset ?? 0, options?.limit ?? 10);
    });
  }

  async setStatus(runId: string, status: RunStatus) {
    return this.conn.with(async (STORE) => {
      const run = STORE.runs[runId];
      if (!run) throw new Error(`Run ${runId} not found`);
      run.status = status;
      run.updated_at = new Date();
    });
  }

  private static Stream = class implements RunsStreamRepo {
    private readonly conn: FileSystemPersistence<Store>;
    private runs: FileSystemRuns;

    constructor(conn: FileSystemPersistence<Store>, runs: FileSystemRuns) {
      this.conn = conn;
      this.runs = runs;
    }

    async *join(
      runId: string,
      threadId: string | undefined,
      options: {
        ignore404?: boolean;
        signal?: AbortSignal;
        cancelOnDisconnect?: boolean;
        lastEventId: string | undefined;
        checkpointId?: string;
        checkRunAccess?: boolean;
      },
      auth: AuthContext | undefined
    ): AsyncGenerator<{
      id?: string;
      event: string;
      data: unknown;
      normalized?: boolean;
    }> {
      const conn = this.conn;
      const runs = this.runs;

      yield* conn.withGenerator(async function* (STORE) {
        const signal = options?.signal;

        const [filters] = await handleAuthEvent(auth, "threads:read", {
          thread_id: threadId,
        });

        // TODO: consolidate into a single function
        if (filters != null && threadId != null) {
          if (!isAuthMatching(STORE.threads[threadId]?.metadata, filters)) {
            yield {
              event: "error",
              data: { error: "Error", message: "404: Thread not found" },
            };
            return;
          }
        }

        if (threadId != null && STORE.runs[runId]?.thread_id !== threadId) {
          if (!options?.ignore404)
            yield { event: "error", data: "Run not found" };
          return;
        }

        // The requests that create a stateless run don't pass this: the run
        // and its temporary thread can be deleted before their first read, and
        // that thread's metadata comes from `threads:create_run`, which
        // `threads:read` filters may not match.
        if (options.checkRunAccess && filters != null) {
          const run = STORE.runs[runId];
          if (
            run == null ||
            !isAuthMatching(STORE.threads[run.thread_id]?.metadata, filters)
          ) {
            return;
          }
        }

        // A run that has ended or is gone has nothing more for a join to
        // read, and a log created for it might never be freed.
        const status = STORE.runs[runId]?.status;
        if (
          !StreamManager.readers.has(runId) &&
          status !== "pending" &&
          status !== "running"
        ) {
          return;
        }
        const queue = StreamManager.getQueue(runId);

        let lastEventId = options?.lastEventId;
        if (
          options.checkpointId != null &&
          (lastEventId == null || lastEventId === "-1")
        ) {
          const found = queue.findLast(
            ({ topic, data }) =>
              topic === `run:${runId}:checkpoint` &&
              (data as CheckpointMark).checkpoint_id === options.checkpointId
          );
          if (found != null) {
            const [id, { data }] = found;
            const { attempt } = data as CheckpointMark;
            yield { id, event: "metadata", data: { run_id: runId, attempt } };
            lastEventId = id;
          }
        }

        while (!signal?.aborted) {
          try {
            const [id, message] = await queue.get({
              timeout: 500,
              signal,
              lastEventId,
            });

            lastEventId = id;

            if (message.topic === `run:${runId}:control`) {
              if (message.data === "done") break;
            } else if (message.topic.startsWith(`run:${runId}:stream:`)) {
              const streamTopic = message.topic.substring(
                `run:${runId}:stream:`.length
              );

              yield {
                id,
                event: streamTopic,
                data: message.data,
                ...(message.normalized != null
                  ? { normalized: message.normalized }
                  : {}),
              };
            }
          } catch (error) {
            if (error instanceof AbortError) break;

            const run = await runs.get(runId, threadId, auth);
            if (run == null) {
              if (!options?.ignore404)
                yield { event: "error", data: "Run not found" };
              break;
            } else if (run.status !== "pending" && run.status !== "running") {
              break;
            }
          }
        }

        if (signal?.aborted && options?.cancelOnDisconnect) {
          // A stateless run is deleted with its thread as soon as it ends.
          await runs
            .cancel(threadId, [runId], { action: "interrupt" }, auth)
            .catch((error) => {
              if (!(error instanceof HTTPException) || error.status !== 404)
                throw error;
            });
        }
      });
    }

    async publish(payload: {
      runId: string;
      threadId?: string;
      event: string;
      data: unknown;
      normalized?: boolean;
    }) {
      const queue = StreamManager.getQueue(payload.runId);
      queue.push({
        topic: `run:${payload.runId}:stream:${payload.event}`,
        data: payload.data,
        ...(payload.normalized != null
          ? { normalized: payload.normalized }
          : {}),
      });
      if (payload.threadId != null) {
        ThreadStreamManager.publish(
          payload.threadId,
          payload.event,
          payload.data
        );
      }
    }

    async mark(payload: {
      runId: string;
      checkpointId: string;
      attempt: number;
    }) {
      StreamManager.getQueue(payload.runId).push({
        topic: `run:${payload.runId}:checkpoint`,
        data: {
          checkpoint_id: payload.checkpointId,
          attempt: payload.attempt,
        } satisfies CheckpointMark,
      });
    }
  };
}

export class Crons {}
