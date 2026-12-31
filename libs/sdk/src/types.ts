import type { LangChainTracer } from "@langchain/core/tracers/tracer_langchain";
import { Checkpoint, Config, Metadata } from "./schema.js";
import { StreamMode } from "./types.stream.js";
import type {
  IdleReconnectMode,
  StreamReconnectOptions,
} from "./utils/stream.js";

export type ServerRuntime<Context = unknown> =
  | {
      accessContext: "threads.create_run";
      executionRuntime: { context: Context | undefined };
    }
  | {
      accessContext: "assistants.read" | "threads.read" | "threads.update";
      executionRuntime: null;
    };

export type MultitaskStrategy = "reject" | "interrupt" | "rollback" | "enqueue";
export type OnConflictBehavior = "raise" | "do_nothing";
export type OnCompletionBehavior = "complete" | "continue";
export type DisconnectMode = "cancel" | "continue";
export type Durability = "exit" | "async" | "sync";
export type StreamProtocol = "legacy" | "v2" | "v2-websocket";
export type StreamEvent =
  | "events"
  | "metadata"
  | "debug"
  | "updates"
  | "values"
  | "messages/partial"
  | "messages/metadata"
  | "messages/complete"
  | "messages"
  | (string & {}); // eslint-disable-line @typescript-eslint/ban-types

export interface Send {
  node: string;
  input: unknown | null;
}

export interface Command {
  /**
   * An object to update the thread state with.
   */
  update?: Record<string, unknown> | [string, unknown][] | null;

  /**
   * The value to return from an `interrupt` function call.
   */
  resume?: unknown;

  /**
   * Determine the next node to navigate to. Can be one of the following:
   * - Name(s) of the node names to navigate to next.
   * - `Send` command(s) to execute node(s) with provided input.
   */
  goto?: Send | Send[] | string | string[];
}

export interface RunsInvokePayload {
  /**
   * Input to the run. Pass `null` to resume from the current state of the thread.
   */
  input?: Record<string, unknown> | null;

  /**
   * Metadata for the run.
   */
  metadata?: Metadata;

  /**
   * Additional configuration for the run.
   */
  config?: Config;

  /**
   * Static context to add to the assistant.
   * @remarks Added in LangGraph.js 0.4
   */
  context?: unknown;

  /**
   * Checkpoint ID for when creating a new run.
   */
  checkpointId?: string;

  /**
   * Checkpoint for when creating a new run.
   */
  checkpoint?: Omit<Checkpoint, "thread_id">;

  /**
   * Whether to checkpoint during the run (or only at the end/interruption).
   * @deprecated Use `durability` instead.
   */
  checkpointDuring?: boolean;

  /**
   * Whether to checkpoint during the run (or only at the end/interruption).
   * - `"async"`: Save checkpoint asynchronously while the next step executes (default).
   * - `"sync"`: Save checkpoint synchronously before the next step starts.
   * - `"exit"`: Save checkpoint only when the graph exits.
   * @default "async"
   */
  durability?: Durability;

  /**
   * Interrupt execution before entering these nodes.
   */
  interruptBefore?: "*" | string[];

  /**
   * Interrupt execution after leaving these nodes.
   */
  interruptAfter?: "*" | string[];

  /**
   * Strategy to handle concurrent runs on the same thread. Only relevant if
   * there is a pending/inflight run on the same thread. One of:
   * - "reject": Reject the new run.
   * - "interrupt": Interrupt the current run, keeping steps completed until now,
       and start a new one.
   * - "rollback": Cancel and delete the existing run, rolling back the thread to
      the state before it had started, then start the new run.
   * - "enqueue": Queue up the new run to start after the current run finishes.
   */
  multitaskStrategy?: MultitaskStrategy;

  /**
   * Abort controller signal to cancel the run.
   */
  signal?: AbortController["signal"];

  /**
   * Behavior to handle run completion. Only relevant if
   * there is a pending/inflight run on the same thread. One of:
   * - "complete": Complete the run.
   * - "continue": Continue the run.
   */
  onCompletion?: OnCompletionBehavior;

  /**
   * Webhook to call when the run is complete.
   */
  webhook?: string;

  /**
   * Behavior to handle disconnection. Only relevant if
   * there is a pending/inflight run on the same thread. One of:
   * - "cancel": Cancel the run.
   * - "continue": Continue the run.
   */
  onDisconnect?: DisconnectMode;

  /**
   * The number of seconds to wait before starting the run.
   * Use to schedule future runs.
   */
  afterSeconds?: number;

  /**
   * Behavior if the specified run doesn't exist. Defaults to "reject".
   */
  ifNotExists?: "create" | "reject";

  /**
   * One or more commands to invoke the graph with.
   */
  command?: Command;

  /**
   * Refuse a resume that answers an interrupt that isn't waiting, instead of
   * ignoring the answer: the run fails with `UnknownInterruptError` and the
   * thread stays as it was. A server without strict resume ignores it; the
   * Agent Server reports it in `/info`.
   */
  strictResume?: boolean;

  /**
   * Callback when a run is created.
   */
  onRunCreated?: (params: { run_id: string; thread_id?: string }) => void;

  /**
   * @internal
   * For LangSmith tracing purposes only. Not part of the public API.
   */
  _langsmithTracer?: LangChainTracer;
}

export interface RunsStreamPayload<
  TStreamMode extends StreamMode | StreamMode[] = [],
  TSubgraphs extends boolean = false,
>
  extends RunsInvokePayload, StreamReconnectOptions {
  /**
   * One of `"values"`, `"messages"`, `"messages-tuple"`, `"updates"`, `"events"`, `"debug"`, `"custom"`.
   */
  streamMode?: TStreamMode;

  /**
   * Stream output from subgraphs. By default, streams only the top graph.
   */
  streamSubgraphs?: TSubgraphs;

  /**
   * Stream only these namespaces of the run (`""` is the root graph), each
   * without the subagents it starts. Servers without the `stream_namespaces`
   * flag in `/info` send every event, and the client drops the others.
   */
  streamNamespaces?: string[];

  /**
   * Whether to keep the run's stream events so a client can rejoin the stream
   * later from a last event ID. Since Agent Server 0.19, the server keeps every
   * run's events for a limited time (2 minutes by default) regardless of this
   * flag. On the server side, it only takes effect on the in-memory server used
   * by `langgraph dev`.
   *
   * The client reads it too. When a stream drops and its response had no
   * `Location` header to reconnect to, `runs.stream` rejoins the run's stream
   * only if this is `true`. Otherwise the stream ends or throws without
   * reconnecting.
   */
  streamResumable?: boolean;

  /**
   * Idle-reconnect policy guarding against half-open sockets that hang
   * indefinitely with no error or close (e.g. a platform revision rollover
   * that hard-kills the serving pod). On idle the read is aborted and
   * re-issued with `Last-Event-ID`, resuming from the persisted buffer
   * (without a `Location` header on the response, this requires
   * `streamResumable: true`, as does the in-memory server used by
   * `langgraph dev`).
   *
   * - `"auto"` (default): the client watches for the server's SSE keep-alive
   *   heartbeats (LangGraph Platform sends `: heartbeat` every ~5s) and only
   *   arms idle detection once it has observed them, sizing the window from
   *   the observed cadence. Because heartbeats keep flowing while the agent
   *   is merely quiet (long tool calls, HITL pauses), this is independent of
   *   agent activity and won't false-fire. On a server that never sends
   *   heartbeats it stays dormant.
   * - a `number`: a fixed idle window in milliseconds (arms from the first
   *   byte; does not depend on heartbeats).
   * - `0`: disables it.
   */
  streamIdleReconnect?: IdleReconnectMode;

  /**
   * Pass one or more feedbackKeys if you want to request short-lived signed URLs
   * for submitting feedback to LangSmith with this key for this run.
   */
  feedbackKeys?: string[];
}

export interface RunsCreatePayload extends RunsInvokePayload {
  /**
   * One of `"values"`, `"messages"`, `"messages-tuple"`, `"updates"`, `"events"`, `"debug"`, `"custom"`.
   */
  streamMode?: StreamMode | Array<StreamMode>;

  /**
   * Stream output from subgraphs. By default, streams only the top graph.
   */
  streamSubgraphs?: boolean;

  /**
   * Whether to keep the run's stream events so a client can rejoin the stream
   * later from a last event ID. Since Agent Server 0.19, the server keeps every
   * run's events for a limited time (2 minutes by default) regardless of this
   * flag. It only takes effect on the in-memory server used by `langgraph dev`.
   */
  streamResumable?: boolean;

  /**
   * Pass one or more feedbackKeys if you want to request short-lived signed URLs
   * for submitting feedback to LangSmith with this key for this run.
   */
  feedbackKeys?: string[];
}

export interface CronsCreatePayload extends RunsCreatePayload {
  /**
   * Schedule for running the Cron Job. Schedules are interpreted in UTC unless
   * a timezone is specified.
   */
  schedule: string;

  /**
   * IANA timezone string for interpreting the schedule (e.g. "America/New_York").
   * If not provided, the schedule is interpreted in UTC.
   */
  timezone?: string;

  /**
   * What to do with the thread after the run completes.
   * - "delete" (default): Automatically deletes the thread after the run completes.
   * - "keep": Preserves the thread after the run completes, allowing you to retrieve run results later.
   *   You are responsible for cleaning up kept threads.
   */
  onRunCompleted?: "delete" | "keep";

  /**
   * Whether the cron is enabled.
   */
  enabled?: boolean;

  /**
   * The end date to stop running the cron job (ISO 8601 datetime string).
   */
  endTime?: string;
}

export interface CronsUpdatePayload extends RunsInvokePayload {
  schedule?: string;
  /**
   * ISO 8601 timestamp after which the cron stops scheduling runs.
   * Pass `null` to clear a previously set end time; omit to leave it unchanged.
   */
  endTime?: string | null;

  /**
   * IANA timezone string for interpreting the schedule (e.g. "America/New_York").
   */
  timezone?: string;

  /**
   * One of `"values"`, `"messages"`, `"messages-tuple"`, `"updates"`, `"events"`, `"debug"`, `"custom"`.
   */
  streamMode?: StreamMode | Array<StreamMode>;

  /**
   * Stream output from subgraphs. By default, streams only the top graph.
   */
  streamSubgraphs?: boolean;

  /**
   * Whether to keep the run's stream events so a client can rejoin the stream
   * later from a last event ID. Since Agent Server 0.19, the server keeps every
   * run's events for a limited time (2 minutes by default) regardless of this
   * flag. It only takes effect on the in-memory server used by `langgraph dev`.
   */
  streamResumable?: boolean;

  /**
   * What to do with the thread after the run completes.
   * - "delete" (default): Automatically deletes the thread after the run completes.
   * - "keep": Preserves the thread after the run completes, allowing you to retrieve run results later.
   *   You are responsible for cleaning up kept threads.
   */
  onRunCompleted?: "delete" | "keep";
  enabled?: boolean;
}

export interface RunsWaitPayload extends Omit<
  RunsStreamPayload,
  keyof StreamReconnectOptions
> {
  /**
   * Raise errors returned by the run. Default is `true`.
   */
  raiseError?: boolean;
}
