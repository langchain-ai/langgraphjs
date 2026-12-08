import type {
  LangGraphRunnableConfig,
  CheckpointMetadata as LangGraphCheckpointMetadata,
  StateSnapshot as LangGraphStateSnapshot,
} from "@langchain/langgraph";
import type { RunCommand } from "../command.mjs";
import type { AuthContext } from "../auth/index.mjs";

export type { RunCommand } from "../command.mjs";

// Hono context object
export type StorageEnv = {
  Variables: {
    LANGGRAPH_OPS: Ops;
  };
};

export type Metadata = Record<string, unknown>;

export type AssistantSelectField =
  | "assistant_id"
  | "graph_id"
  | "name"
  | "description"
  | "config"
  | "context"
  | "created_at"
  | "updated_at"
  | "metadata"
  | "version";

export type ThreadSelectField =
  | "thread_id"
  | "created_at"
  | "updated_at"
  | "metadata"
  | "config"
  | "context"
  | "status"
  | "values"
  | "interrupts";

export type ThreadStatus = "idle" | "busy" | "interrupted" | "error";

export type RunStatus =
  | "pending"
  | "running"
  | "error"
  | "success"
  | "timeout"
  | "interrupted";

export type StreamMode =
  | "values"
  | "messages"
  | "messages-tuple"
  | "custom"
  | "updates"
  | "events"
  | "debug"
  | "tasks"
  | "checkpoints"
  | "tools"
  | "lifecycle";

export type MultitaskStrategy = "reject" | "rollback" | "interrupt" | "enqueue";

export type OnConflictBehavior = "raise" | "do_nothing";

export type IfNotExists = "create" | "reject";

export interface RunnableConfig {
  tags?: string[];

  recursion_limit?: number;

  configurable?: {
    thread_id?: string;
    thread_ts?: string;
    [key: string]: unknown;
  };

  metadata?: LangGraphRunnableConfig["metadata"];
}

export interface Assistant {
  name: string;
  description: string | null;
  assistant_id: string;
  graph_id: string;
  created_at: Date;
  updated_at: Date;
  version: number;
  config: RunnableConfig;
  context: unknown;
  metadata: Metadata;
}

export interface AssistantVersion {
  assistant_id: string;
  version: number;
  graph_id: string;
  config: RunnableConfig;
  context: unknown;
  metadata: Metadata;
  created_at: Date;
  name: string;
  description: string | null;
}

export interface RunKwargs {
  input?: unknown;
  command?: RunCommand;

  stream_mode?: Array<StreamMode>;

  interrupt_before?: "*" | string[] | undefined;
  interrupt_after?: "*" | string[] | undefined;

  config?: RunnableConfig;
  context?: unknown;

  subgraphs?: boolean;
  resumable?: boolean;

  temporary?: boolean;
  strict_resume?: boolean;

  // TODO: implement webhook
  webhook?: unknown;

  // TODO: implement feedback_keys
  feedback_keys?: string[] | undefined;

  [key: string]: unknown;
}

export interface Run {
  run_id: string;
  thread_id: string;
  assistant_id: string;
  created_at: Date;
  updated_at: Date;
  status: RunStatus;
  metadata: Metadata;
  kwargs: RunKwargs;
  multitask_strategy: MultitaskStrategy;
  langsmith_session_name?: string | null;
}

export interface Store {
  runs: Record<string, Run>;
  threads: Record<string, Thread>;
  assistants: Record<string, Assistant>;
  assistant_versions: AssistantVersion[];
  retry_counter: Record<string, number>;
}

export interface Message {
  topic:
    | `run:${string}:stream:${string}`
    | `run:${string}:control`
    | `run:${string}:checkpoint`;
  data: unknown;
  /**
   * Marks payloads that have already been converted to their protocol
   * shape by the in-process streaming layer
   * (e.g. `convertToProtocolEvent({ mode: "custom", ... })` output).
   * Carried through the run-queue so downstream consumers (protocol session)
   * can skip re-wrapping the payload.
   */
  normalized?: boolean;
}

export interface Thread {
  thread_id: string;
  created_at: Date;
  updated_at: Date;
  metadata?: Metadata;
  config?: RunnableConfig;
  status: ThreadStatus;
  values?: Record<string, unknown>;
  interrupts?: Record<string, unknown>;
}

export interface CheckpointTask {
  id: string;
  name: string;
  error?: string;
  interrupts: Record<string, unknown>;
  state?: RunnableConfig;
}

export interface CheckpointPayload {
  config?: RunnableConfig;
  metadata: LangGraphCheckpointMetadata;
  values: Record<string, unknown>;
  next: string[];
  parent_config?: RunnableConfig;
  tasks: CheckpointTask[];
}

export interface Checkpoint {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string | null;
  checkpoint_map: Record<string, unknown> | null;
}

export interface ThreadTask {
  id: string;
  name: string;
  error: string | null;
  interrupts: Record<string, unknown>[];
  checkpoint: Checkpoint | null;
  state: ThreadState | null;
  result: unknown | null;
}

export interface ThreadState {
  values: Record<string, unknown>;
  next: string[];
  checkpoint: Checkpoint | null;
  metadata: Record<string, unknown> | undefined;
  created_at: Date | null;
  parent_checkpoint: Checkpoint | null;
  tasks: ThreadTask[];
}

export interface RunsRepo {
  next(): AsyncGenerator<{
    run: Run;
    attempt: number;
    signal: AbortSignal;
  }>;

  put(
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
  ): Promise<Run[]>;

  get(
    runId: string,
    thread_id: string | undefined,
    auth: AuthContext | undefined
  ): Promise<Run | null>;

  delete(
    run_id: string,
    thread_id: string | undefined,
    auth: AuthContext | undefined
  ): Promise<string | null>;

  wait(
    runId: string,
    threadId: string | undefined,
    auth: AuthContext | undefined
  ): Promise<unknown>;

  join(
    runId: string,
    threadId: string,
    auth: AuthContext | undefined
  ): Promise<unknown>;
  setStatus(runId: string, status: RunStatus): Promise<unknown>;

  cancel(
    threadId: string | undefined,
    runIds: string[],
    options: {
      action?: "interrupt" | "rollback";
    },
    auth: AuthContext | undefined
  ): Promise<void>;

  search(
    threadId: string,
    options: {
      limit?: number | null;
      offset?: number | null;
      status?: string | null;
      metadata?: Metadata | null;
    },
    auth: AuthContext | undefined
  ): Promise<Run[]>;

  readonly stream: RunsStreamRepo;
}

export interface RunsStreamRepo {
  join(
    runId: string,
    threadId: string | undefined,
    options: {
      ignore404?: boolean;
      signal?: AbortSignal;
      cancelOnDisconnect?: boolean;
      lastEventId: string | undefined;
      /**
       * Without a Last-Event-ID, or with `-1`, the join starts right after the
       * run's last mark of this checkpoint, behind a `metadata` event for the
       * mark's attempt. A checkpoint the run never marked changes nothing.
       */
      checkpointId?: string;
      checkRunAccess?: boolean;
    },
    auth: AuthContext | undefined
  ): AsyncGenerator<{ id?: string; event: string; data: unknown }>;

  publish(payload: {
    runId: string;
    /** Also publishes the event on this thread's stream. */
    threadId?: string;
    resumable: boolean;
    event: string;
    data: unknown | Error;
  }): Promise<void>;

  /**
   * Marks the point of the run's log where it reached a root checkpoint, for
   * joins from that checkpoint. Joins never send a mark. A store without it
   * ignores the checkpoint a join names.
   */
  mark?(payload: {
    runId: string;
    checkpointId: string;
    attempt: number;
  }): Promise<void>;
}

export interface ThreadsStreamRepo {
  /**
   * Checks that the caller can read the thread before the stream starts, so
   * a thread it can't read is a 404 rather than an error event.
   */
  join(
    threadId: string,
    options: { lastEventId: string | undefined; signal?: AbortSignal },
    auth: AuthContext | undefined
  ): Promise<AsyncGenerator<{ id?: string; event: string; data: unknown }>>;

  /** Publishes an event on the thread's stream only. */
  publish(payload: {
    threadId: string;
    event: string;
    data: unknown;
  }): Promise<void>;
}

export interface ThreadsRepo {
  search(
    options: {
      metadata?: Metadata;
      ids?: string[];
      status?: ThreadStatus;
      values?: Record<string, unknown>;
      limit: number;
      offset: number;
      sort_by?: "thread_id" | "status" | "created_at" | "updated_at";
      sort_order?: "asc" | "desc";
      select?: ThreadSelectField[];
    },
    auth: AuthContext | undefined
  ): AsyncGenerator<{ thread: Thread; total: number }>;

  get(thread_id: string, auth: AuthContext | undefined): Promise<Thread>;

  put(
    thread_id: string,
    options: {
      metadata?: Metadata;
      if_exists: OnConflictBehavior;
    },
    auth: AuthContext | undefined
  ): Promise<Thread>;

  patch(
    threadId: string,
    options: { metadata?: Metadata },
    auth: AuthContext | undefined
  ): Promise<Thread>;

  setStatus(
    threadId: string,
    options: {
      checkpoint?: CheckpointPayload;
      exception?: Error;
    }
  ): Promise<void>;

  delete(thread_id: string, auth: AuthContext | undefined): Promise<string[]>;

  copy(thread_id: string, auth: AuthContext | undefined): Promise<Thread>;

  count(
    options: {
      metadata?: Metadata;
      values?: Record<string, unknown>;
      status?: ThreadStatus;
    },
    auth: AuthContext | undefined
  ): Promise<number>;

  readonly state: ThreadsStateRepo;

  /** Without it, the server has no `GET /threads/:thread_id/stream`. */
  readonly stream?: ThreadsStreamRepo;
}

export interface ThreadsStateRepo {
  get(
    config: RunnableConfig,
    options: { subgraphs?: boolean },
    auth: AuthContext | undefined
  ): Promise<LangGraphStateSnapshot>;

  post(
    config: RunnableConfig,
    values:
      | Record<string, unknown>[]
      | Record<string, unknown>
      | null
      | undefined,
    asNode: string | undefined,
    auth: AuthContext | undefined
  ): Promise<{ checkpoint: Record<string, unknown> | undefined }>;

  bulk(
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
  ): Promise<{ checkpoint: Record<string, unknown> | undefined } | unknown[]>;

  list(
    config: RunnableConfig,
    options: {
      limit?: number;
      before?: string | RunnableConfig;
      metadata?: Metadata;
    },
    auth: AuthContext | undefined
  ): Promise<LangGraphStateSnapshot[]>;
}

export interface AssistantsRepo {
  search(
    options: {
      graph_id?: string;
      name?: string;
      metadata?: Metadata;
      limit: number;
      offset: number;
      sort_by?:
        | "assistant_id"
        | "created_at"
        | "updated_at"
        | "name"
        | "graph_id";
      sort_order?: "asc" | "desc";
      select?: AssistantSelectField[];
    },
    auth: AuthContext | undefined
  ): AsyncGenerator<{ assistant: Assistant; total: number }>;

  get(assistant_id: string, auth: AuthContext | undefined): Promise<Assistant>;

  put(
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
  ): Promise<Assistant>;

  patch(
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
  ): Promise<Assistant>;

  delete(
    assistant_id: string,
    delete_threads: boolean,
    auth: AuthContext | undefined
  ): Promise<string[]>;

  count(
    options: { graph_id?: string; name?: string; metadata?: Metadata },
    auth: AuthContext | undefined
  ): Promise<number>;

  setLatest(
    assistant_id: string,
    version: number,
    auth: AuthContext | undefined
  ): Promise<Assistant>;

  getVersions(
    assistant_id: string,
    options: {
      limit: number;
      offset: number;
      metadata?: Metadata;
    },
    auth: AuthContext | undefined
  ): Promise<AssistantVersion[]>;
}

export interface Ops {
  readonly assistants: AssistantsRepo;
  readonly threads: ThreadsRepo;
  readonly runs: RunsRepo;

  truncate(flags: {
    runs?: boolean;
    threads?: boolean;
    assistants?: boolean;
    checkpointer?: boolean;
    store?: boolean;
  }): Promise<void>;
}
