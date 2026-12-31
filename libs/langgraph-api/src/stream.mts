import {
  AIMessageChunk,
  BaseMessageChunk,
  isBaseMessage,
} from "@langchain/core/messages";
import { LangChainTracer } from "@langchain/core/tracers/tracer_langchain";
import type {
  BaseCheckpointSaver,
  LangGraphRunnableConfig,
  CheckpointMetadata,
  Interrupt,
  StateSnapshot,
} from "@langchain/langgraph";
import {
  convertToProtocolEvent,
  isCheckpointEnvelope,
  STREAM_EVENTS_V3_MODES,
} from "@langchain/langgraph/web";
import type { Pregel } from "@langchain/langgraph/pregel";
import { Client as LangSmithClient, getDefaultProjectName } from "langsmith";
import type { ServerRuntime } from "./graph/load.utils.mjs";
import { getLangGraphCommand, isKeyedByInterruptId } from "./command.mjs";
import { ChainLifecycle, SubgraphLifecycle } from "./lifecycle.mjs";
import { PROTOCOL_STREAM_RUN_KEY } from "./protocol/constants.mjs";
import type { SourceStreamEvent } from "./protocol/types.mjs";
import { checkLangGraphSemver } from "./semver/index.mjs";
import type { Checkpoint, Run, RunnableConfig } from "./storage/types.mjs";
import {
  omitUndefined,
  runnableConfigToCheckpoint,
  taskRunnableConfigToCheckpoint,
} from "./utils/runnableConfig.mjs";

type LangGraphStreamMode = Pregel<any, any>["streamMode"][number];

interface DebugTask {
  id: string;
  name: string;
  result?: unknown;
  error?: unknown;
  interrupts: Interrupt[];
  state?: RunnableConfig | StateSnapshot;
  path?: [string, ...(string | number)[]];
}

interface DebugChunk<Name extends string, Payload> {
  type: Name;
  timestamp: number;
  step: number;
  payload: Payload;
}

interface DebugCheckpoint {
  config: RunnableConfig;
  parentConfig: RunnableConfig | undefined;
  values: unknown;
  metadata: CheckpointMetadata;
  next: string[];
  tasks: DebugTask[];
}

type LangGraphDebugChunk =
  | DebugChunk<"checkpoint", DebugCheckpoint>
  | DebugChunk<"task", { id: string; name: string; input: unknown }>
  | DebugChunk<"task_result", DebugTask>;

const isRunnableConfig = (config: unknown): config is RunnableConfig => {
  if (typeof config !== "object" || config == null) return false;
  return (
    "configurable" in config &&
    typeof config.configurable === "object" &&
    config.configurable != null
  );
};

// The tags LangGraph.js's own `messages` stream mode skips, so the modes built
// from stream events hide what `messages-tuple` hides.
const NOSTREAM_TAGS = ["nostream", "langsmith:nostream"];
const hasNoStreamTag = (tags: string[] | undefined) =>
  tags?.some((tag) => NOSTREAM_TAGS.includes(tag)) ?? false;

type Prettify<T> = {
  [K in keyof T]: T[K];
} & {};

export type StreamCheckpoint = Prettify<
  Omit<DebugCheckpoint, "parentConfig"> & {
    parent_config: DebugCheckpoint["parentConfig"];
  }
>;

export type StreamTaskResult = Prettify<
  Omit<DebugTask, "state"> & {
    state?: StateSnapshot;
    checkpoint?: Checkpoint;
  }
>;

function preprocessDebugCheckpointTask(task: DebugTask): StreamTaskResult {
  if (
    !isRunnableConfig(task.state) ||
    !taskRunnableConfigToCheckpoint(task.state)
  ) {
    return task as unknown as StreamTaskResult;
  }

  const cloneTask: Record<string, unknown> = { ...task };
  cloneTask.checkpoint = taskRunnableConfigToCheckpoint(task.state);
  delete cloneTask.state;

  return cloneTask as StreamTaskResult;
}

const isConfigurablePresent = (
  config: unknown
): config is {
  [key: string]: unknown;
  callbacks?: unknown;
  configurable: { [key: string]: unknown };
} =>
  typeof config === "object" &&
  config != null &&
  "configurable" in config &&
  typeof config.configurable === "object" &&
  config.configurable != null;

const deleteInternalConfigurableFields = (config: unknown) => {
  if (isConfigurablePresent(config)) {
    const newConfig = {
      ...config,
      configurable: Object.fromEntries(
        Object.entries(config.configurable).filter(
          ([key]) => !key.startsWith("__")
        )
      ),
    };

    delete newConfig.callbacks;
    return newConfig;
  }

  return config;
};

function preprocessDebugCheckpoint(payload: DebugCheckpoint): StreamCheckpoint {
  const result: Record<string, unknown> = {
    ...payload,
    checkpoint: runnableConfigToCheckpoint(payload["config"]),
    parent_checkpoint: runnableConfigToCheckpoint(payload["parentConfig"]),
    tasks: payload["tasks"].map(preprocessDebugCheckpointTask),
  };

  // Handle LangGraph JS pascalCase vs snake_case
  // TODO: use stream to LangGraph.JS
  result.parent_config = payload["parentConfig"];
  delete result.parentConfig;

  result.config = deleteInternalConfigurableFields(result.config);
  result.parent_config = deleteInternalConfigurableFields(result.parent_config);

  return result as StreamCheckpoint;
}

let LANGGRAPH_VERSION: { name: string; version: string } | undefined;

/**
 * Recover the tool_call args of a message whose chunks came from a provider
 * that re-sends the cumulative args string per chunk instead of a delta
 * (#2570). Concatenation is kept during the stream; once the model run ends,
 * an args string that does not parse, whose chunks form a growing prefix
 * chain and whose last chunk parses on its own, is replaced by that last
 * chunk. Anything whose concatenation parses is left untouched, so a
 * compliant stream never changes; output that was already invalid may be
 * read as its only parsing interpretation instead of surfacing as
 * `Malformed args.`.
 */
function recoverCumulativeToolArgs(
  message: BaseMessageChunk,
  chunksByIndex: Record<number, string[]>
): AIMessageChunk | null {
  if (!(message instanceof AIMessageChunk) || !message.tool_call_chunks?.length)
    return null;
  let changed = false;
  const toolCallChunks = message.tool_call_chunks.map((chunk) => {
    const parts = chunksByIndex[chunk.index ?? 0];
    if (chunk.args == null || parts == null || parts.length < 2) return chunk;
    try {
      JSON.parse(chunk.args);
      return chunk;
    } catch {
      // fall through to the recovery check
    }
    for (let i = 1; i < parts.length; i += 1) {
      if (!parts[i].startsWith(parts[i - 1])) return chunk;
    }
    const last = parts[parts.length - 1];
    try {
      JSON.parse(last);
    } catch {
      return chunk;
    }
    changed = true;
    return { ...chunk, args: last };
  });
  if (!changed) return null;
  return new AIMessageChunk({
    id: message.id,
    content: message.content,
    additional_kwargs: message.additional_kwargs,
    response_metadata: message.response_metadata,
    usage_metadata: message.usage_metadata,
    name: message.name,
    tool_call_chunks: toolCallChunks,
  });
}

export async function* streamState(
  run: Run,
  options: {
    attempt: number;
    getGraph: (
      graphId: string,
      config: LangGraphRunnableConfig | undefined,
      options?: {
        checkpointer?: BaseCheckpointSaver | null;
        accessContext?: ServerRuntime["accessContext"];
        context?: unknown;
      }
    ) => Promise<Pregel<any, any, any, any, any>>;
    onCheckpoint?: (checkpoint: StreamCheckpoint) => void;
    onRootCheckpoint?: (checkpointId: string) => Promise<void>;
    onTaskResult?: (taskResult: StreamTaskResult) => void;
    signal?: AbortSignal;
  }
): AsyncGenerator<SourceStreamEvent> {
  const kwargs = run.kwargs;
  const graphId = kwargs.config?.configurable?.graph_id;

  if (!graphId || typeof graphId !== "string") {
    throw new Error("Invalid or missing graph_id");
  }

  const graph = await options.getGraph(graphId, kwargs.config, {
    checkpointer: kwargs.temporary ? null : undefined,
    accessContext: "threads.create_run",
    context: kwargs.context,
  });

  // Only v2 protocol entrypoints opt into `streamStateV2`.
  // Legacy run/stream endpoints stay on the existing `streamEvents`
  // path even if a graph defines stream transformers, so they do not
  // emit protocol-framed events on non-protocol transports.
  const isProtocolV2Run = kwargs[PROTOCOL_STREAM_RUN_KEY] === true;
  if (isProtocolV2Run) {
    yield* streamStateV2(run, { ...options, graph });
    return;
  }

  const userStreamMode = kwargs.stream_mode ?? [];

  const libStreamMode: Set<LangGraphStreamMode> = new Set(
    userStreamMode.filter(
      (mode) =>
        mode !== "events" && mode !== "messages-tuple" && mode !== "lifecycle"
    ) ?? []
  );

  if (userStreamMode.includes("messages-tuple")) {
    libStreamMode.add("messages");
  }

  if (userStreamMode.includes("messages")) {
    libStreamMode.add("values");
  }

  if (!libStreamMode.has("debug")) libStreamMode.add("debug");

  yield {
    event: "metadata",
    data: { run_id: run.run_id, attempt: options.attempt },
  };
  // Tells the thread's other clients which interrupts this run answers,
  // before the graph starts, so they stop offering them.
  const resume = run.kwargs.command?.resume;
  if (isKeyedByInterruptId(resume)) {
    yield {
      event: "interrupts",
      data: { run_id: run.run_id, answered: Object.keys(resume).sort() },
    };
  }

  if (!LANGGRAPH_VERSION) {
    const version = await checkLangGraphSemver();
    LANGGRAPH_VERSION = version.find((v) => v.name === "@langchain/langgraph");
  }

  const metadata = {
    ...kwargs.config?.metadata,
    run_attempt: options.attempt,
    langgraph_version: LANGGRAPH_VERSION?.version ?? "0.0.0",
    langgraph_plan: "developer",
    langgraph_host: "self-hosted",
    langgraph_api_url: process.env.LANGGRAPH_API_URL ?? undefined,
  };

  const tracer = run.kwargs?.config?.configurable?.langsmith_project
    ? new LangChainTracer({
        replicas: [
          [
            run.kwargs?.config?.configurable?.langsmith_project as string,
            {
              reference_example_id:
                run.kwargs?.config?.configurable?.langsmith_example_id,
            },
          ],
          [getDefaultProjectName(), undefined],
        ],
      })
    : undefined;

  const lifecycle = userStreamMode.includes("lifecycle");
  const lifecycleTasks =
    lifecycle && kwargs.subgraphs ? new SubgraphLifecycle() : undefined;
  const lifecycleListener =
    lifecycle && !kwargs.subgraphs ? new ChainLifecycle() : undefined;
  const callbacks = [
    ...(tracer ? [tracer] : []),
    ...(lifecycleListener ? [lifecycleListener] : []),
  ];

  // Events from callbacks can come out ahead of the checkpoint before them,
  // which a join from that checkpoint would then skip.
  const marksCheckpoints =
    options.onRootCheckpoint != null &&
    lifecycleListener == null &&
    !userStreamMode.includes("events") &&
    !userStreamMode.includes("messages");
  // A run that hasn't saved a checkpoint of its own, as a resume or a run with
  // `durability: "exit"`, reports the one it started from after events of its
  // own, so that one is never marked.
  const startedFrom =
    marksCheckpoints && typeof graph.checkpointer === "object"
      ? (
          await graph.checkpointer.getTuple({
            configurable: kwargs.config?.configurable,
          })
        )?.config.configurable?.checkpoint_id
      : undefined;

  const events = graph.streamEvents(
    kwargs.command != null
      ? getLangGraphCommand(kwargs.command)
      : (kwargs.input ?? null),
    // Omit undefined keys: Pregel spreads options over the graph's withConfig
    // defaults, so `recursionLimit: undefined` would wipe a bound limit back
    // to langchain-core's DEFAULT_RECURSION_LIMIT (25).
    omitUndefined({
      version: "v2" as const,

      interruptAfter: kwargs.interrupt_after,
      interruptBefore: kwargs.interrupt_before,

      tags: kwargs.config?.tags,
      context: kwargs.context,
      configurable: kwargs.config?.configurable,
      recursionLimit: kwargs.config?.recursion_limit,
      subgraphs: kwargs.subgraphs,
      metadata,

      runId: run.run_id,
      streamMode: [...libStreamMode],
      signal: options?.signal,
      ...(callbacks.length > 0 && { callbacks }),
    })
  );

  const messages: Record<string, BaseMessageChunk> = {};
  const messageIdByRun: Record<string, string | undefined> = {};
  const completedIds = new Set<string>();
  // raw tool_call args chunks per message id and tool_call index, kept for the
  // end-of-call recovery of cumulative-args providers (#2570)
  const argsChunks: Record<string, Record<number, string[]>> = {};

  for await (const event of events) {
    if (lifecycleListener) yield* lifecycleListener.events.splice(0);
    if (event.tags?.includes("langsmith:hidden")) continue;

    // A runnable streamed inside a node emits on_chain_stream with a plain chunk.
    const isGraphChunk =
      event.event === "on_chain_stream" &&
      ((kwargs.subgraphs && Array.isArray(event.data.chunk)) ||
        event.run_id === run.run_id);

    if (isGraphChunk) {
      // Pregel stream chunks are `[ns, mode, payload]`. Lightweight checkpoint
      // envelopes arrive as a separate `checkpoints` chunk before `values`.
      const rawTuple = (
        kwargs.subgraphs ? event.data.chunk : [null, ...event.data.chunk]
      ) as [string[] | null, LangGraphStreamMode, unknown];
      const [ns, mode, chunk] = rawTuple;

      let data: unknown = chunk;
      let rootCheckpointId: string | undefined;
      if (mode === "debug") {
        const debugChunk = chunk as LangGraphDebugChunk;
        if (lifecycleTasks && debugChunk.type === "task") {
          yield* lifecycleTasks.onTask(ns ?? [], debugChunk.payload);
        } else if (lifecycleTasks && debugChunk.type === "task_result") {
          yield* lifecycleTasks.onTaskResult(debugChunk.payload);
        }

        if (debugChunk.type === "checkpoint") {
          const debugCheckpoint = preprocessDebugCheckpoint(debugChunk.payload);
          options?.onCheckpoint?.(debugCheckpoint);
          data = { ...debugChunk, payload: debugCheckpoint };
          const checkpointId =
            debugChunk.payload.config.configurable?.checkpoint_id;
          if (
            marksCheckpoints &&
            !ns?.length &&
            typeof checkpointId === "string" &&
            checkpointId !== startedFrom
          ) {
            rootCheckpointId = checkpointId;
          }
        } else if (debugChunk.type === "task_result") {
          const debugResult = preprocessDebugCheckpointTask(debugChunk.payload);
          options?.onTaskResult?.(debugResult);
          data = { ...debugChunk, payload: debugResult };
        }
      } else if (mode === "checkpoints") {
        if (isCheckpointEnvelope(chunk)) {
          // Lightweight envelopes pair with `values` on the v3 path.
          // Legacy `checkpoints` stream mode consumers expect full debug
          // snapshots (`values` / `metadata` / `next`) from `mapDebugCheckpoint`.
          if (!userStreamMode.includes("checkpoints")) {
            const sseEvent =
              kwargs.subgraphs && ns?.length
                ? `checkpoints|${ns.join("|")}`
                : "checkpoints";
            yield { event: sseEvent, data: chunk };
          }
          continue;
        }
        const debugPayload = chunk as DebugCheckpoint;
        const debugCheckpoint = preprocessDebugCheckpoint(debugPayload);
        options?.onCheckpoint?.(debugCheckpoint);
        data = {
          values: debugPayload.values,
          metadata: debugPayload.metadata,
          next: debugPayload.next,
        };
      } else if (mode === "tasks") {
        const debugTask = preprocessDebugCheckpointTask(chunk as DebugTask);
        if ("result" in debugTask || "error" in debugTask) {
          options?.onTaskResult?.(debugTask);
        }
        data = debugTask;
      }

      if (mode === "messages") {
        if (userStreamMode.includes("messages-tuple")) {
          if (kwargs.subgraphs && ns?.length) {
            yield { event: `messages|${ns.join("|")}`, data };
          } else {
            yield { event: "messages", data };
          }
        }
      } else if (userStreamMode.includes(mode)) {
        const sseEvent =
          kwargs.subgraphs && ns?.length ? `${mode}|${ns.join("|")}` : mode;
        yield { event: sseEvent, data };
      }

      // After the checkpoint's own events, so a join from it skips them too.
      if (rootCheckpointId != null) {
        await options.onRootCheckpoint?.(rootCheckpointId);
      }
    } else if (
      userStreamMode.includes("events") &&
      !hasNoStreamTag(event.tags)
    ) {
      yield { event: "events", data: event };
    }

    // TODO: we still rely on old messages mode based of streamMode=values
    // In order to fully switch to library messages mode, we need to do ensure that
    // `StreamMessagesHandler` sends the final message, which requires the following:
    // - handleLLMEnd does not send the final message b/c handleLLMNewToken sets the this.emittedChatModelRunIds[runId] flag. Python does not do that
    // - handleLLMEnd receives the final message as BaseMessageChunk rather than BaseMessage, which from the outside will become indistinguishable.
    // - handleLLMEnd should not dedupe the message
    // - Don't think there's an utility that would convert a BaseMessageChunk to a BaseMessage?
    if (userStreamMode.includes("messages")) {
      if (isGraphChunk) {
        const newMessages: Array<BaseMessageChunk> = [];
        const tuple: unknown[] = event.data.chunk;
        // With subgraphs on, chunks are [ns, mode, chunk]; a subgraph's
        // values are not the root graph's messages.
        if (tuple.length === 3 && (tuple[0] as string[]).length > 0) continue;
        const chunk: any = tuple.at(-1);

        let chunkMessages: Array<BaseMessageChunk> = [];
        if (
          typeof chunk === "object" &&
          chunk != null &&
          "messages" in chunk &&
          !isBaseMessage(chunk)
        ) {
          chunkMessages = chunk?.messages;
        }

        if (!Array.isArray(chunkMessages)) {
          chunkMessages = [chunkMessages];
        }

        for (const message of chunkMessages) {
          if (!message.id || completedIds.has(message.id)) continue;
          completedIds.add(message.id);
          newMessages.push(message);
        }

        if (newMessages.length > 0) {
          yield { event: "messages/complete", data: newMessages };
        }
      } else if (
        event.event === "on_chat_model_stream" &&
        !hasNoStreamTag(event.tags)
      ) {
        const message: BaseMessageChunk = event.data.chunk;
        // Anthropic sets the id on the first chunk only; the rest get run-<runId>.
        const id = (messageIdByRun[event.run_id] ??= message.id);

        if (!id) continue;

        if (messages[id] == null) {
          messages[id] = message;
          yield {
            event: "messages/metadata",
            data: { [id]: { metadata: event.metadata } },
          };
        } else {
          messages[id] = messages[id].concat(message);
        }

        if (message instanceof AIMessageChunk) {
          for (const chunk of message.tool_call_chunks ?? []) {
            if (chunk.args == null) continue;
            const byIndex = (argsChunks[id] ??= {});
            (byIndex[chunk.index ?? 0] ??= []).push(chunk.args);
          }
        }

        yield { event: "messages/partial", data: [messages[id]] };
      } else if (
        event.event === "on_chat_model_end" &&
        !hasNoStreamTag(event.tags)
      ) {
        const output: BaseMessageChunk | undefined = event.data.output;
        const id = messageIdByRun[event.run_id] ?? output?.id;
        if (!id || messages[id] == null || argsChunks[id] == null) continue;
        const recovered = recoverCumulativeToolArgs(
          messages[id],
          argsChunks[id]
        );
        if (recovered != null) {
          messages[id] = recovered;
          yield { event: "messages/partial", data: [recovered] };
        }
      }
    }
  }
  if (lifecycleListener) yield* lifecycleListener.events.splice(0);

  if (kwargs.feedback_keys) {
    const client = new LangSmithClient();
    const data = Object.fromEntries(
      await Promise.all(
        kwargs.feedback_keys.map(async (feedback) => {
          const { url } = await client.createPresignedFeedbackToken(
            run.run_id,
            feedback
          );
          return [feedback, url];
        })
      )
    );

    yield { event: "feedback", data };
  }
}

export const matchesStreamMode = (event: string, streamMode: string[]) => {
  // The interrupts a run answers are for the thread's other clients.
  if (event === "interrupts") return false;
  // A run's error and end are its outcome, not modes, so no filter drops them.
  if (streamMode.length === 0 || event === "error" || event === "end")
    return true;
  const mode = event.split("|")[0];
  if (streamMode.includes(mode)) return true;
  // The messages modes stream `messages` (messages-tuple) and `messages/*`
  // (messages) events; as on the Agent Server, either mode keeps both.
  return (
    mode.startsWith("messages") &&
    (streamMode.includes("messages") || streamMode.includes("messages-tuple"))
  );
};

function isUnsupportedStreamEventsV3Error(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes(
      'Only versions "v1" and "v2" of the schema are currently supported'
    )
  );
}

async function* fallbackProtocolStreamFromGraphStream(
  graph: Pregel<any, any, any, any, any>,
  input: unknown,
  options: Parameters<Pregel<any, any, any, any, any>["stream"]>[1]
): AsyncGenerator<{
  method: string;
  params: { namespace: string[]; data: unknown };
}> {
  let seq = 0;
  const stream = await graph.stream(input, options);
  for await (const tuple of stream as AsyncIterable<
    [string[] | [], LangGraphStreamMode, unknown]
  >) {
    const [namespace, mode, payload] = tuple;
    const events = convertToProtocolEvent({
      namespace: namespace ?? [],
      mode,
      payload,
      seq,
    });
    seq += events.length;
    for (const event of events) {
      yield event;
    }
  }
}

/**
 * Executes a graph run using `graph.streamEvents(..., { version: "v3" })`
 * and maps the resulting `ProtocolEvent` objects into the `{ event, data }`
 * shape consumed by both the legacy SSE path and the protocol v2 session.
 *
 * This path activates graph-level `streamTransformers` (registered via
 * `.compile({ transformers })`) so that custom transformer output flows to
 * clients automatically.
 *
 * @param run - The queued run to execute.
 * @param options - Callbacks and graph-loading infrastructure.
 * @returns Async generator of `{ event, data }` pairs.
 */
export async function* streamStateV2(
  run: Run,
  options: {
    attempt: number;
    graph: Pregel<any, any, any, any, any>;
    getGraph: (
      graphId: string,
      config: LangGraphRunnableConfig | undefined,
      options?: {
        checkpointer?: BaseCheckpointSaver | null;
        accessContext?: ServerRuntime["accessContext"];
        context?: unknown;
      }
    ) => Promise<Pregel<any, any, any, any, any>>;
    onCheckpoint?: (checkpoint: StreamCheckpoint) => void;
    onTaskResult?: (taskResult: StreamTaskResult) => void;
    signal?: AbortSignal;
  }
): AsyncGenerator<SourceStreamEvent> {
  const kwargs = run.kwargs;
  const graph = options.graph;

  yield {
    event: "metadata",
    data: { run_id: run.run_id, attempt: options.attempt },
  };
  // Tells the thread's other clients which interrupts this run answers,
  // before the graph starts, so they stop offering them.
  const resume = run.kwargs.command?.resume;
  if (isKeyedByInterruptId(resume)) {
    yield {
      event: "interrupts",
      data: { run_id: run.run_id, answered: Object.keys(resume).sort() },
    };
  }

  if (!LANGGRAPH_VERSION) {
    const version = await checkLangGraphSemver();
    LANGGRAPH_VERSION = version.find((v) => v.name === "@langchain/langgraph");
  }

  const metadata = {
    ...kwargs.config?.metadata,
    run_attempt: options.attempt,
    langgraph_version: LANGGRAPH_VERSION?.version ?? "0.0.0",
    langgraph_plan: "developer",
    langgraph_host: "self-hosted",
    langgraph_api_url: process.env.LANGGRAPH_API_URL ?? undefined,
  };

  const tracer = run.kwargs?.config?.configurable?.langsmith_project
    ? new LangChainTracer({
        replicas: [
          [
            run.kwargs?.config?.configurable?.langsmith_project as string,
            {
              reference_example_id:
                run.kwargs?.config?.configurable?.langsmith_example_id,
            },
          ],
          [getDefaultProjectName(), undefined],
        ],
      })
    : undefined;

  const graphInput =
    kwargs.command != null
      ? getLangGraphCommand(kwargs.command)
      : (kwargs.input ?? null);
  // Omit undefined keys: Pregel spreads options over the graph's withConfig
  // defaults, so `recursionLimit: undefined` would wipe a bound limit back
  // to langchain-core's DEFAULT_RECURSION_LIMIT (25).
  const graphOptions = omitUndefined({
    version: "v3" as const,
    interruptAfter: kwargs.interrupt_after,
    interruptBefore: kwargs.interrupt_before,

    tags: kwargs.config?.tags,
    context: kwargs.context,
    configurable: kwargs.config?.configurable,
    recursionLimit: kwargs.config?.recursion_limit,
    metadata: { ls_integration: "langgraph", ...metadata },

    runId: run.run_id,
    signal: options?.signal,
    ...(tracer && { callbacks: [tracer] }),
  });

  let graphRun: AsyncIterable<{
    method: string;
    params: { namespace: string[]; data: unknown };
  }>;
  try {
    graphRun = await graph.streamEvents(graphInput, graphOptions);
  } catch (error) {
    if (!isUnsupportedStreamEventsV3Error(error)) {
      throw error;
    }
    graphRun = fallbackProtocolStreamFromGraphStream(graph, graphInput, {
      ...graphOptions,
      streamMode: STREAM_EVENTS_V3_MODES,
      subgraphs: true as const,
    });
  }

  for await (const event of graphRun) {
    const ns = event.params.namespace;
    const mode = event.method;
    const data = event.params.data;

    if (mode === "debug") {
      const debugChunk = data as LangGraphDebugChunk;
      if (debugChunk.type === "checkpoint") {
        const debugCheckpoint = preprocessDebugCheckpoint(debugChunk.payload);
        options?.onCheckpoint?.(debugCheckpoint);
        const sseEvent = ns.length > 0 ? `${mode}|${ns.join("|")}` : mode;
        yield {
          event: sseEvent,
          data: { ...debugChunk, payload: debugCheckpoint },
        };
        continue;
      } else if (debugChunk.type === "task_result") {
        const debugResult = preprocessDebugCheckpointTask(debugChunk.payload);
        options?.onTaskResult?.(debugResult);
        const sseEvent = ns.length > 0 ? `${mode}|${ns.join("|")}` : mode;
        yield {
          event: sseEvent,
          data: { ...debugChunk, payload: debugResult },
        };
        continue;
      }
    } else if (mode === "tasks") {
      const debugTask = preprocessDebugCheckpointTask(data as DebugTask);
      if ("result" in debugTask || "error" in debugTask) {
        options?.onTaskResult?.(debugTask);
      }
      const sseEvent = ns.length > 0 ? `${mode}|${ns.join("|")}` : mode;
      yield { event: sseEvent, data: debugTask };
      continue;
    }

    const sseEvent = ns.length > 0 ? `${mode}|${ns.join("|")}` : mode;

    /**
     * These modes have already been converted to their protocol shape by
     * core's `convertToProtocolEvent`, so the session can skip
     * re-normalization.  Other modes (values, debug, tasks) still
     * require API-specific processing (interrupt stripping, state
     * message normalization, checkpoint preprocessing). `checkpoints`
     * is emitted by core as a standalone protocol event whose `data` is
     * already the lightweight envelope; the session frames it on the
     * dedicated `checkpoints` channel.  `lifecycle` events are
     * synthesized by core's `LifecycleTransformer` and forwarded
     * verbatim by the session.
     */
    const normalized =
      mode === "tools" ||
      mode === "updates" ||
      mode === "custom" ||
      mode.startsWith("custom:") ||
      mode === "messages" ||
      mode === "checkpoints" ||
      mode === "lifecycle";

    yield { event: sseEvent, data, normalized };
  }

  if (kwargs.feedback_keys) {
    const client = new LangSmithClient();
    const feedbackData = Object.fromEntries(
      await Promise.all(
        kwargs.feedback_keys.map(async (feedback) => {
          const { url } = await client.createPresignedFeedbackToken(
            run.run_id,
            feedback
          );
          return [feedback, url];
        })
      )
    );

    yield { event: "feedback", data: feedbackData };
  }
}
