/* __LC_ALLOW_ENTRYPOINT_SIDE_EFFECTS__ */

"use client";

import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import {
  ToolMessage,
  type AIMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  Client,
  type AnyHeadlessToolImplementation,
  type Interrupt,
  type Message,
} from "@langchain/langgraph-sdk";
import {
  CustomStreamOrchestrator,
  StreamOrchestrator,
  SubgraphDiscovery,
  ensureMessageInstances,
  seedToolCallsFromMessages,
  type AcceptBaseMessages,
  type AssembledToolCall,
  type InferAssembledToolCalls,
  type InferStateType,
  type StreamEngine,
  type SubagentStreamInterface,
  type SubgraphByNodeMap,
  type SubgraphMap,
  type ThreadCache,
  type UseStreamTransport,
} from "@langchain/langgraph-sdk/ui";
import { ThreadCacheContext } from "./thread-cache.js";
import type {
  StreamRespondAllOptions,
  StreamRespondOptions,
  StreamStopOptions,
  StreamSubmitOptions,
  SubagentDiscoverySnapshot,
  UseStreamOptions,
} from "./types.js";

/**
 * Key of the stream engine on a `useStream` result, which the selector hooks
 * read. Use the hooks and the stream's functions instead.
 */
export const STREAM_CONTROLLER: unique symbol = Symbol.for(
  "@langchain/react/controller"
);

/** @deprecated Read `interrupts` and answer with `respond`. */
export interface StreamThread {
  readonly interrupts: ReadonlyArray<{
    interruptId: string;
    namespace: string[];
    payload: unknown;
  }>;
  /** Calls `listener` with each error of the stream's runs and reads. */
  onError(listener: (error: Error) => void): () => void;
}

export interface UseStreamReturn<
  T = Record<string, unknown>,
  InterruptType = unknown,
  ConfigurableType extends object = Record<string, unknown>,
  StateType extends object = InferStateType<T>,
> {
  /**
   * The thread's state: the running run's latest values, or the state last
   * read. The messages key holds {@link messages}.
   */
  readonly values: StateType;
  /** @internal Type-only: the state shape, for helper types. */
  readonly "~stateType"?: StateType;
  /** The main conversation's messages, streamed token by token. */
  readonly messages: BaseMessage[];
  /** The tool calls of {@link messages}, with their results. */
  readonly toolCalls: InferAssembledToolCalls<T>[];
  /** Interrupts waiting for an answer, nested ones with their `namespace`. */
  readonly interrupts: Interrupt<InterruptType>[];
  /** The first of {@link interrupts}. */
  readonly interrupt: Interrupt<InterruptType> | undefined;
  /** Whether a run is streaming. */
  readonly isLoading: boolean;
  /** Whether the thread's state is being read for the first time. */
  readonly isThreadLoading: boolean;
  /** Settles once the latest thread load is done. It never rejects. */
  readonly hydrationPromise: Promise<void>;
  /** The last run's or thread read's error, until the next run starts or read succeeds. */
  readonly error: unknown;
  /** The thread shown, or `null` until a submit creates one. */
  readonly threadId: string | null;
  /** Subagents the runs started, by the id of their `task` tool call. */
  readonly subagents: ReadonlyMap<string, SubagentDiscoverySnapshot>;
  /** Subgraphs the runs entered, by namespace. */
  readonly subgraphs: SubgraphMap;
  /** {@link subgraphs} by the graph node that started them. */
  readonly subgraphsByNode: SubgraphByNodeMap;

  /** Start a run on the thread, creating the thread first if there is none. */
  submit(
    input: AcceptBaseMessages<Partial<StateType>> | null | undefined,
    options?: StreamSubmitOptions<StateType, ConfigurableType>
  ): Promise<void>;
  /** Stop the run being streamed, and cancel it on the server unless `cancel` is `false`. */
  stop(options?: StreamStopOptions): Promise<void>;
  /** Stop streaming the run here and leave it running: `stop({ cancel: false })`. */
  disconnect(): Promise<void>;
  /**
   * Answer an interrupt: `options.interruptId`, or the one {@link interrupt}
   * shows. During a run the answer waits in the queue behind it.
   */
  respond(
    response: unknown,
    options?: StreamRespondOptions<ConfigurableType>
  ): Promise<void>;
  /** Answer several interrupts, by id, in one run. */
  respondAll(
    responsesById: Record<string, unknown>,
    options?: StreamRespondAllOptions<ConfigurableType>
  ): Promise<void>;
  /**
   * Load a thread, or read the current one again, and join its running run.
   * Resolves once the load is done.
   */
  hydrate(threadId?: string | null): Promise<void>;

  /**
   * The client every request goes through. With a custom transport, a
   * client with the default URL, which the stream doesn't use.
   */
  readonly client: Client;
  /** The assistant runs start with, or `""` with a custom transport. */
  readonly assistantId: string;

  /** @deprecated Read {@link interrupts} and answer with {@link respond}. */
  getThread(): StreamThread | undefined;

  /** @internal Read by the selector hooks. */
  readonly [STREAM_CONTROLLER]: StreamEngine;
}

export type UseStreamResult<
  T = Record<string, unknown>,
  InterruptType = unknown,
  ConfigurableType extends object = Record<string, unknown>,
> = UseStreamReturn<T, InterruptType, ConfigurableType>;

/**
 * Any stream, for helpers that pass one to the selector hooks. The members
 * typed from the state are widened, so every `useStream` result fits without
 * a cast.
 */
export type AnyStream = Omit<
  UseStreamReturn<any, any, any>,
  "toolCalls" | "values" | "~stateType"
> & {
  readonly toolCalls: AssembledToolCall[];
  readonly values: unknown;
  readonly "~stateType"?: unknown;
};

/** The tool calls of some messages, and what they were built from. */
export interface ToolCalls {
  readonly sources: BaseMessage[];
  readonly running: boolean;
  readonly newTurnAfter: string | undefined;
  readonly toolCalls: AssembledToolCall[];
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * An output parsed from JSON is a new object on every build. One that can't
 * be stringified, such as a BigInt, counts as changed.
 */
function sameOutput(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function sameCall(
  a: AssembledToolCall,
  b: AssembledToolCall | undefined
): boolean {
  return (
    b != null &&
    a.callId === b.callId &&
    a.status === b.status &&
    a.error === b.error &&
    a.input === b.input &&
    sameOutput(a.output, b.output)
  );
}

/** Whether a run may still answer a tool call of the main conversation. */
export function mayAnswer(engine: StreamEngine): boolean {
  return engine.isLoading || engine.headUnconfirmed || engine.runsHeadlessTools;
}

interface ToolCallsMeta {
  live: boolean;
  readonly namespace: readonly string[];
  readonly indexByCallId: Map<string, number>;
  readonly callSourceIndex: number[];
  readonly unresolvedIndices: readonly number[];
  readonly toolMessageByCallId: Map<string, ToolMessage>;
  readonly orphanToolCallIds: Set<string>;
}

const toolCallsMeta = new WeakMap<ToolCalls, ToolCallsMeta>();

function computeLastTurn(
  messages: readonly BaseMessage[],
  newTurnAfter: string | undefined
): number {
  let lastTurn = messages.length - 1;
  while (lastTurn >= 0 && ToolMessage.isInstance(messages[lastTurn])) {
    lastTurn -= 1;
  }
  if (newTurnAfter != null) {
    const before = messages.findIndex((message) => message.id === newTurnAfter);
    if (before >= 0) lastTurn = Math.max(lastTurn, before + 1);
  }
  return lastTurn;
}

function parseToolMessageWithSeed(message: ToolMessage): unknown | null {
  const seeded = seedToolCallsFromMessages(
    [],
    [
      {
        tool_calls: [{ id: message.tool_call_id, name: "_", args: {} }],
      } as unknown as BaseMessage,
      message,
    ]
  );
  return seeded[0]?.status === "finished" ? seeded[0].output : null;
}

function buildToolCallsMeta(
  namespace: readonly string[],
  sources: readonly BaseMessage[],
  toolCalls: readonly AssembledToolCall[]
): ToolCallsMeta {
  const indexByCallId = new Map<string, number>();
  const unresolvedIndices: number[] = [];
  for (let i = 0; i < toolCalls.length; i += 1) {
    const call = toolCalls[i];
    indexByCallId.set(call.callId, i);
    if (call.status === "running" || call.status === "incomplete") {
      unresolvedIndices.push(i);
    }
  }

  const callSourceIndex = new Array<number>(toolCalls.length).fill(-1);
  const toolMessageByCallId = new Map<string, ToolMessage>();
  const orphanToolCallIds = new Set<string>();

  for (let index = 0; index < sources.length; index += 1) {
    const message = sources[index];
    if (ToolMessage.isInstance(message)) {
      const callId = message.tool_call_id;
      if (typeof callId === "string" && callId.length > 0) {
        if (!indexByCallId.has(callId)) {
          orphanToolCallIds.add(callId);
        } else if (message.status === "error") {
          toolMessageByCallId.delete(callId);
        } else if (
          typeof message.content === "string" &&
          message.content.length > 0 &&
          !toolMessageByCallId.has(callId)
        ) {
          toolMessageByCallId.set(callId, message);
        }
      }
    }
    const raw = (message as unknown as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(raw)) continue;
    for (let j = 0; j < raw.length; j += 1) {
      const toolCall = raw[j];
      if (toolCall == null || typeof toolCall !== "object") continue;
      const record = toolCall as { id?: unknown; name?: unknown };
      if (typeof record.id !== "string" || record.id.length === 0) continue;
      if (typeof record.name !== "string" || record.name.length === 0) {
        continue;
      }
      if (namespace.length > 0 && record.name === "task") continue;
      const idx = indexByCallId.get(record.id);
      if (idx !== undefined) {
        callSourceIndex[idx] = index;
      }
    }
  }

  return {
    live: true,
    namespace: namespace.slice(),
    indexByCallId,
    callSourceIndex,
    unresolvedIndices,
    toolMessageByCallId,
    orphanToolCallIds,
  };
}

function tryIncrementalToolCalls(
  sources: BaseMessage[],
  namespace: readonly string[],
  running: boolean,
  newTurnAfter: string | undefined,
  previous: ToolCalls,
  prevMeta: ToolCallsMeta
): ToolCalls | undefined {
  if (!prevMeta.live) return undefined;
  if (!sameItems(prevMeta.namespace, namespace)) return undefined;
  const prevLen = previous.sources.length;
  if (sources.length < prevLen) return undefined;
  for (let i = 0; i < prevLen; i += 1) {
    if (sources[i] !== previous.sources[i]) return undefined;
  }

  let tailHasCallsOrTools = false;
  const tailToolMessages: ToolMessage[] = [];
  const tailCallEntries: Array<{
    index: number;
    id: string;
    name: string;
    args: unknown;
  }> = [];

  for (let index = prevLen; index < sources.length; index += 1) {
    const message = sources[index];
    if (ToolMessage.isInstance(message)) {
      const callId = message.tool_call_id;
      if (typeof callId === "string" && callId.length > 0) {
        tailToolMessages.push(message);
        tailHasCallsOrTools = true;
      }
    }
    const raw = (message as unknown as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(raw)) continue;
    for (let j = 0; j < raw.length; j += 1) {
      const toolCall = raw[j];
      if (toolCall == null || typeof toolCall !== "object") continue;
      const record = toolCall as {
        id?: unknown;
        name?: unknown;
        args?: unknown;
      };
      if (typeof record.id !== "string" || record.id.length === 0) continue;
      if (typeof record.name !== "string" || record.name.length === 0) {
        continue;
      }
      if (namespace.length > 0 && record.name === "task") continue;
      if (
        prevMeta.indexByCallId.has(record.id) ||
        prevMeta.orphanToolCallIds.has(record.id)
      ) {
        return undefined;
      }
      tailHasCallsOrTools = true;
      tailCallEntries.push({
        index,
        id: record.id,
        name: record.name,
        args: record.args ?? {},
      });
    }
  }

  prevMeta.live = false;
  const {
    indexByCallId,
    callSourceIndex,
    toolMessageByCallId,
    orphanToolCallIds,
  } = prevMeta;
  const lastTurn = computeLastTurn(sources, newTurnAfter);
  const prevCalls = previous.toolCalls;
  const prevCallCount = prevCalls.length;
  let nextCalls: AssembledToolCall[] | undefined;

  for (let i = 0; i < prevMeta.unresolvedIndices.length; i += 1) {
    const idx = prevMeta.unresolvedIndices[i];
    const call = prevCalls[idx];
    const status =
      running && callSourceIndex[idx] >= lastTurn ? "running" : "incomplete";
    if (call.status !== status) {
      nextCalls ??= prevCalls.slice();
      nextCalls[idx] = { ...call, status };
    }
  }

  for (let i = 0; i < tailCallEntries.length; i += 1) {
    const entry = tailCallEntries[i];
    nextCalls ??= prevCalls.slice();
    const next: AssembledToolCall = {
      id: entry.id,
      callId: entry.id,
      name: entry.name,
      namespace: [...namespace, `tools:${entry.id}`],
      input: entry.args,
      args: entry.args,
      output: null,
      status: running && entry.index >= lastTurn ? "running" : "incomplete",
      error: undefined,
    };
    const existingIdx = indexByCallId.get(entry.id);
    if (existingIdx === undefined) {
      indexByCallId.set(entry.id, nextCalls.length);
      callSourceIndex.push(entry.index);
      nextCalls.push(next);
    } else {
      callSourceIndex[existingIdx] = entry.index;
      nextCalls[existingIdx] = next;
    }
  }

  for (let i = 0; i < tailToolMessages.length; i += 1) {
    const message = tailToolMessages[i];
    const callId = message.tool_call_id;
    const idx = indexByCallId.get(callId);
    if (idx === undefined) {
      orphanToolCallIds.add(callId);
      continue;
    }

    const current = (nextCalls ?? prevCalls)[idx];
    if (message.status === "error") {
      if (current.status === "error") continue;
      nextCalls ??= prevCalls.slice();
      nextCalls[idx] = {
        ...current,
        output: null,
        status: "error",
        error: message.text,
      };
      toolMessageByCallId.delete(callId);
      continue;
    }
    if (current.status === "finished" && current.output != null) continue;

    const output = parseToolMessageWithSeed(message);
    if (output == null) continue;

    nextCalls ??= prevCalls.slice();
    nextCalls[idx] = {
      ...current,
      output,
      status: "finished",
      error: undefined,
    };
    if (typeof message.content === "string") {
      toolMessageByCallId.set(callId, message);
    }
  }

  const finalToolCalls = nextCalls ?? prevCalls;
  let unresolvedIndices: readonly number[];
  if (!tailHasCallsOrTools) {
    unresolvedIndices = prevMeta.unresolvedIndices;
  } else {
    const nextUnresolved: number[] = [];
    for (let i = 0; i < prevMeta.unresolvedIndices.length; i += 1) {
      const idx = prevMeta.unresolvedIndices[i];
      const status = finalToolCalls[idx].status;
      if (status === "running" || status === "incomplete") {
        nextUnresolved.push(idx);
      }
    }
    for (let idx = prevCallCount; idx < finalToolCalls.length; idx += 1) {
      const status = finalToolCalls[idx].status;
      if (status === "running" || status === "incomplete") {
        nextUnresolved.push(idx);
      }
    }
    unresolvedIndices = nextUnresolved;
  }

  const result: ToolCalls = {
    sources,
    running,
    newTurnAfter,
    toolCalls: finalToolCalls,
  };
  toolCallsMeta.set(result, {
    live: true,
    namespace: prevMeta.namespace,
    indexByCallId,
    callSourceIndex,
    unresolvedIndices,
    toolMessageByCallId,
    orphanToolCallIds,
  });
  return result;
}

/**
 * Tool calls are rebuilt only when a human message, or a message with tool
 * calls or results, changes, or whether a run may answer them does, and a
 * call keeps its identity while it doesn't change. Human messages are kept
 * because one closes the turn of the calls before it, and the message a new
 * turn starts after because `seedToolCallsFromMessages` finds it by id.
 */
export function toolCallsOf(
  messages: BaseMessage[],
  namespace: readonly string[],
  running: boolean,
  newTurnAfter: string | undefined,
  previous?: ToolCalls
): ToolCalls {
  const sources = messages.filter(
    (message) =>
      message.getType() === "tool" ||
      message.getType() === "human" ||
      (newTurnAfter != null && message.id === newTurnAfter) ||
      ((message as AIMessage).tool_calls?.length ?? 0) > 0
  );
  if (
    previous != null &&
    sameItems(previous.sources, sources) &&
    previous.running === running &&
    previous.newTurnAfter === newTurnAfter
  ) {
    return previous;
  }

  const prevMeta = previous != null ? toolCallsMeta.get(previous) : undefined;
  if (previous != null && prevMeta != null) {
    const incremental = tryIncrementalToolCalls(
      sources,
      namespace,
      running,
      newTurnAfter,
      previous,
      prevMeta
    );
    if (incremental != null) return incremental;
  }

  let seedSources: BaseMessage[] | undefined;
  if (prevMeta != null && prevMeta.toolMessageByCallId.size > 0) {
    for (let i = 0; i < sources.length; i += 1) {
      const msg = sources[i];
      if (
        ToolMessage.isInstance(msg) &&
        msg.status !== "error" &&
        typeof msg.content === "string" &&
        (newTurnAfter == null || msg.id !== newTurnAfter)
      ) {
        const prevMsg = prevMeta.toolMessageByCallId.get(msg.tool_call_id);
        if (
          prevMsg !== undefined &&
          prevMsg !== msg &&
          prevMsg.content === msg.content &&
          (newTurnAfter == null || prevMsg.id !== newTurnAfter)
        ) {
          seedSources ??= sources.slice();
          seedSources[i] = prevMsg;
        }
      }
    }
  }

  const seededSources = seedSources ?? sources;
  const seeded = seedToolCallsFromMessages(namespace, seededSources, {
    isLoading: running,
    newTurnAfter,
  });
  const prevCalls = previous?.toolCalls;
  let allSame = prevCalls != null && prevCalls.length === seeded.length;
  const toolCalls = seeded.map((call, i) => {
    if (sameCall(call, prevCalls?.[i])) {
      return prevCalls![i];
    }
    allSame = false;
    return call;
  });
  const finalToolCalls = allSame ? prevCalls! : toolCalls;
  const result: ToolCalls = {
    sources,
    running,
    newTurnAfter,
    toolCalls: finalToolCalls,
  };
  toolCallsMeta.set(
    result,
    buildToolCallsMeta(namespace, seededSources, finalToolCalls)
  );
  return result;
}

/** @internal What a `useStream` call keeps between renders. */
export interface StreamBinding {
  /** The options the client and engine were built from. */
  deps: readonly unknown[];
  /** The latest render's options, which the engine's callbacks read. */
  readonly latest: { current: UseStreamOptions };
  readonly client: Client;
  readonly assistantId: string;
  readonly engine: StreamEngine & { dispose(): void };
  /** Kept current by the hook, since the engine reads it on each interrupt. */
  readonly tools: AnyHeadlessToolImplementation[];
  readonly queue: "local" | "server";
  /** Whether a render that used it committed. */
  committed: boolean;
  /** Read the thread, once: at the first client snapshot or effect. */
  start(): void;
  /** Show a thread, calling `onThreadId` when it's another. */
  hydrate(threadId?: string | null): Promise<void>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): UseStreamReturn;
  /** What a server render, and the hydration of its HTML, show: the thread loading. */
  getServerSnapshot(): UseStreamReturn;
}

const bindings = new WeakMap<StreamEngine, StreamBinding>();

/** @internal The hook state of a stream's engine. */
export function bindingOf(engine: StreamEngine): StreamBinding {
  return bindings.get(engine)!;
}

/**
 * @internal Bindings of first renders that suspended, by thread, for their
 * retry: React drops a suspended first render's refs, and a new engine would
 * read the thread again.
 */
export const suspendedBindings = new Map<string, StreamBinding>();

const NO_INTERRUPTS: Interrupt[] = [];

let warnedClientAndFetch = false;

function messagesKeyOf(options: UseStreamOptions): string {
  return options.messagesKey ?? "messages";
}

function customTransportOf(
  options: UseStreamOptions
): UseStreamTransport | undefined {
  return options.transport != null && typeof options.transport !== "string"
    ? options.transport
    : undefined;
}

/** The submit option a custom transport can't send, if `options` have one. */
function agentServerOnly(options: StreamSubmitOptions): string | undefined {
  if (options.forkFrom != null) return "forkFrom";
  if (options.interruptBefore != null) return "interruptBefore";
  if (options.interruptAfter != null) return "interruptAfter";
  if (options.multitaskStrategy === "rollback") {
    return 'multitaskStrategy: "rollback"';
  }
  return undefined;
}

function depsOf(options: UseStreamOptions): unknown[] {
  return [
    options.client,
    // Whether, not which: the engine calls the latest render's transport.
    customTransportOf(options) != null,
    options.apiUrl,
    options.apiKey,
    options.fetch != null,
    options.assistantId,
    // By entry, so an inline object keeps the client while its values do.
    ...entriesOf(options.callerOptions),
    ...entriesOf(options.defaultHeaders),
  ];
}

/** Its entries after their count, so two objects' entries can't run together. */
function entriesOf(value: object | undefined): unknown[] {
  return value == null
    ? [value]
    : [Object.keys(value).length, ...Object.entries(value).flat()];
}

function createBinding(
  options: UseStreamOptions & { threadCache?: ThreadCache },
  deps: readonly unknown[]
): StreamBinding {
  const latest = { current: options };
  const transport = customTransportOf(options);
  if (transport != null && options.queue === "server") {
    throw new Error(
      '@langchain/react: `queue: "server"` needs an Agent Server. With a custom transport, a submit made during a run waits in the page.'
    );
  }
  const assistantId = options.assistantId ?? "";
  if (
    options.client != null &&
    options.fetch != null &&
    !warnedClientAndFetch
  ) {
    warnedClientAndFetch = true;
    console.warn(
      "@langchain/react: `fetch` is ignored when `client` is passed. Set it on the client instead."
    );
  }
  const client =
    options.client ??
    new Client({
      apiUrl: options.apiUrl,
      apiKey: options.apiKey,
      defaultHeaders: options.defaultHeaders,
      callerOptions:
        options.fetch == null
          ? options.callerOptions
          : {
              ...options.callerOptions,
              // Calls the latest one, so an inline `fetch` doesn't rebuild
              // the client on every render.
              fetch: (...args: Parameters<typeof fetch>) =>
                (latest.current.fetch ?? fetch)(...args),
            },
    });
  const tools = [...(options.tools ?? [])];
  const errorListeners = new Set<(error: Error) => void>();
  const reportError = (error: unknown) => {
    const asError =
      // eslint-disable-next-line no-instanceof/no-instanceof
      error instanceof Error ? error : new Error(String(error));
    for (const listener of errorListeners) listener(asError);
  };
  const engine: StreamEngine & { dispose(): void } =
    transport != null
      ? new CustomStreamOrchestrator({
          transport: {
            stream: (payload) =>
              (customTransportOf(latest.current) ?? transport).stream(payload),
          },
          initialValues: options.initialValues,
          messagesKey: options.messagesKey,
          stateKeys: options.stateKeys,
          optimistic: options.optimistic,
          onThreadId: (threadId) => latest.current.onThreadId?.(threadId),
          onCreated: (run) => latest.current.onCreated?.({ runId: run.run_id }),
          onRunEnd: (run) => latest.current.onCompleted?.(run),
          onError: reportError,
          tools,
          onTool: (event) => latest.current.onTool?.(event),
          subagentToolNames: ["task"],
          filterSubagentMessages: true,
          throttle: true,
        })
      : new StreamOrchestrator(
          {
            assistantId,
            initialValues: options.initialValues,
            messagesKey: options.messagesKey,
            stateKeys: options.stateKeys,
            optimistic: options.optimistic,
            queue: options.queue,
            watchThread: options.watchThread,
            threadCache: options.threadCache,
            maxReconnectAttempts: options.maxReconnectAttempts,
            reconnectDelayMs: options.reconnectDelayMs,
            streamIdleReconnect: options.streamIdleReconnect,
            onReconnect: (info) => latest.current.onReconnect?.(info),
            onConnected: (info) => latest.current.onConnected?.(info),
            onThreadId: (threadId) => latest.current.onThreadId?.(threadId),
            onCreated: (run) =>
              latest.current.onCreated?.({ runId: run.run_id }),
            onRunEnd: (run) => latest.current.onCompleted?.(run),
            onError: reportError,
            tools,
            onTool: (event) => latest.current.onTool?.(event),
            scopedSubagents: true,
            subagentToolNames: ["task"],
            throttle: true,
          },
          {
            getClient: () => client,
            getAssistantId: () => assistantId,
            getMessagesKey: () => messagesKeyOf(latest.current),
          }
        );
  engine.trackStreamMode("messages-tuple", "custom");

  const hydrate = (threadId?: string | null) => engine.hydrate(threadId);

  const discovery = new SubgraphDiscovery();
  let discoveryThread = engine.threadId;
  engine.onChannelEvent((event) => discovery.push(event));
  engine.subscribe(() => {
    if (engine.threadId === discoveryThread) return;
    discoveryThread = engine.threadId;
    discovery.reset();
  });

  const actions = {
    async submit(
      input: unknown,
      submitOptions: StreamSubmitOptions = {}
    ): Promise<void> {
      const { forkFrom, threadId, ...rest } = submitOptions;
      // Thrown here because the engine would send it, and the server's
      // refusal would reach only `onError`, where 1.x apps don't look.
      if (rest.multitaskStrategy === "reject" && engine.isLoading) {
        throw new Error(
          "submit() rejected: a run is already in flight and multitaskStrategy is 'reject'."
        );
      }
      if (transport != null) {
        const option = agentServerOnly(submitOptions);
        if (option != null) {
          throw new Error(
            `@langchain/react: \`${option}\` needs an Agent Server, and this stream has a custom transport.`
          );
        }
        // As the server's "interrupt" does: stop the run, drop the queue.
        if (rest.multitaskStrategy === "interrupt") await engine.stop();
      }
      if (
        threadId !== undefined &&
        (threadId ?? undefined) !== engine.threadId
      ) {
        await hydrate(threadId);
      }
      await engine.submit(input as Record<string, unknown>, {
        ...rest,
        checkpoint:
          forkFrom == null
            ? undefined
            : {
                checkpoint_id: forkFrom,
                checkpoint_ns: "",
                checkpoint_map: undefined,
              },
      });
    },
    stop: (stopOptions?: StreamStopOptions) => engine.stop(stopOptions),
    disconnect: () => engine.stop({ cancel: false }),
    respond: (response: unknown, respondOptions?: StreamRespondOptions) =>
      engine.respond(response, respondOptions),
    respondAll: (
      responses: Record<string, unknown>,
      respondOptions?: StreamRespondAllOptions
    ) => engine.respondAll(responses, respondOptions),
    hydrate,
    getThread: (): StreamThread | undefined =>
      engine.threadId == null
        ? undefined
        : {
            interrupts: engine.interrupts.flatMap(({ id, value, namespace }) =>
              id == null
                ? []
                : [
                    {
                      interruptId: id,
                      namespace: namespace ?? [],
                      payload: value,
                    },
                  ]
            ),
            onError(listener) {
              errorListeners.add(listener);
              return () => {
                errorListeners.delete(listener);
              };
            },
          },
  };

  const instances = new WeakMap<object, BaseMessage>();
  const toInstance = (message: Message | BaseMessage): BaseMessage => {
    if (typeof (message as BaseMessage).getType === "function") {
      return message as BaseMessage;
    }
    let instance = instances.get(message);
    if (instance == null) {
      [instance] = ensureMessageInstances([message]) as BaseMessage[];
      instances.set(message, instance);
    }
    return instance;
  };

  let started = false;
  let parts: unknown[] = [];
  let snapshot: UseStreamReturn | undefined;
  let serverSnapshot: UseStreamReturn | undefined;
  let shownValues: unknown;
  let toolCalls: ToolCalls | undefined;
  let subagents: ReadonlyMap<string, SubagentDiscoverySnapshot> = new Map();

  const build = (): UseStreamReturn => {
    const next = [
      engine.getSnapshot(),
      discovery.snapshot,
      discovery.byNodeSnapshot,
    ];
    if (snapshot != null && next.every((part, i) => part === parts[i])) {
      return snapshot;
    }
    parts = next;
    const previous = snapshot;
    const values = engine.values;
    const messagesKey = messagesKeyOf(latest.current);
    // From the values, not the engine's `messages`, which a custom
    // transport's engine builds anew on each read.
    const shownMessages = values[messagesKey];
    const instances = (Array.isArray(shownMessages) ? shownMessages : []).map(
      toInstance
    );
    // Kept while unchanged, so a flip of `isLoading` alone leaves `values`
    // and `messages` as they were.
    const messages =
      previous != null && sameItems(previous.messages, instances)
        ? previous.messages
        : instances;
    toolCalls = toolCallsOf(
      messages,
      [],
      mayAnswer(engine),
      engine.newTurnAfter,
      toolCalls
    );
    subagents = subagentsOf(engine, toolCalls.toolCalls, subagents);
    // Only ones `respond()` can answer: the engine's
    // `{ when: "breakpoint" }` placeholder has no id.
    const shown = engine.interrupts.filter((interrupt) => interrupt.id != null);
    const interrupts =
      shown.length === 0
        ? NO_INTERRUPTS
        : shown.map((interrupt) =>
            interrupt.namespace == null
              ? { ...interrupt, namespace: [] }
              : interrupt
          );
    snapshot = {
      values: !Array.isArray(shownMessages)
        ? values
        : values === shownValues && previous?.values[messagesKey] === messages
          ? previous.values
          : { ...values, [messagesKey]: messages },
      messages,
      toolCalls: toolCalls.toolCalls,
      interrupts,
      interrupt: interrupts[0],
      isLoading: engine.isLoading,
      isThreadLoading: engine.isThreadLoading,
      hydrationPromise: engine.hydrationPromise,
      error: engine.error,
      threadId: engine.threadId ?? null,
      subagents,
      subgraphs: discovery.snapshot,
      subgraphsByNode: discovery.byNodeSnapshot,
      ...actions,
      client,
      assistantId,
      [STREAM_CONTROLLER]: engine as StreamEngine,
    } as UseStreamReturn;
    shownValues = values;
    return snapshot;
  };

  const binding: StreamBinding = {
    deps,
    latest,
    client,
    assistantId,
    engine,
    tools,
    queue: transport != null ? "local" : (options.queue ?? "server"),
    committed: false,
    hydrate,
    subscribe(listener) {
      const unsubscribe = [
        engine.subscribe(listener),
        discovery.store.subscribe(listener),
        discovery.byNodeStore.subscribe(listener),
      ];
      return () => unsubscribe.forEach((off) => off());
    },
    start() {
      if (started) return;
      started = true;
      engine.initThreadId(options.threadId ?? undefined);
    },
    getSnapshot() {
      // During the first client render, so a Suspense boundary has a load to
      // wait for. A server render takes the server snapshot and reads
      // nothing: the user's auth is in the browser.
      binding.start();
      return build();
    },
    getServerSnapshot() {
      const threadId = options.threadId ?? null;
      serverSnapshot ??= {
        ...build(),
        threadId,
        // A custom transport has no thread to read.
        isThreadLoading: transport == null && threadId != null,
      };
      return serverSnapshot;
    },
  };
  bindings.set(engine, binding);
  return binding;
}

/**
 * The engine keeps a subagent open until a run streams its `task` call's
 * result or is known to have ended, so one a thread load rebuilt, or whose
 * run paused, stays open with no run going, also once a later read of the
 * thread has its result. An open subagent takes its `task` call's status, or
 * follows the thread's run while the main conversation doesn't show that call.
 */
function subagentStatus(
  engine: StreamEngine,
  toolCalls: readonly AssembledToolCall[],
  subagent: SubagentStreamInterface
): SubagentDiscoverySnapshot["status"] {
  if (subagent.status === "complete" || subagent.status === "error") {
    return subagent.status;
  }
  const task = toolCalls.find((call) => call.callId === subagent.id);
  if (task == null) return mayAnswer(engine) ? "running" : "incomplete";
  return task.status === "finished" ? "complete" : task.status;
}

function subagentsOf(
  engine: StreamEngine,
  toolCalls: readonly AssembledToolCall[],
  previous: ReadonlyMap<string, SubagentDiscoverySnapshot>
): ReadonlyMap<string, SubagentDiscoverySnapshot> {
  const current = engine.subagents;
  let changed = current.size !== previous.size;
  const next = new Map<string, SubagentDiscoverySnapshot>();
  for (const [id, subagent] of current) {
    const before = previous.get(id);
    const snapshot = toSubagentSnapshot(
      subagent,
      subagentStatus(engine, toolCalls, subagent),
      before
    );
    changed ||= snapshot !== before;
    next.set(id, snapshot);
  }
  return changed ? next : previous;
}

function toSubagentSnapshot(
  subagent: SubagentStreamInterface,
  status: SubagentDiscoverySnapshot["status"],
  previous: SubagentDiscoverySnapshot | undefined
): SubagentDiscoverySnapshot {
  const { subagent_type: name, description } = subagent.toolCall.args;
  const next: SubagentDiscoverySnapshot = {
    id: subagent.id,
    name: name ?? "",
    // Until its namespace is known, the selector hooks look it up by this.
    namespace:
      subagent.namespace.length > 0
        ? subagent.namespace
        : [`tools:${subagent.id}`],
    parentId: subagent.parentId,
    depth: subagent.depth,
    status,
    taskInput: description,
    output: subagent.result ?? undefined,
    error: subagent.error == null ? undefined : String(subagent.error),
    startedAt: subagent.startedAt ?? previous?.startedAt ?? new Date(),
    completedAt: subagent.completedAt,
  };
  const same =
    previous != null &&
    (Object.keys(next) as (keyof SubagentDiscoverySnapshot)[]).every((key) =>
      key === "namespace"
        ? previous.namespace.join("|") === next.namespace.join("|")
        : previous[key] === next[key]
    );
  return same ? previous : next;
}

/**
 * @internal `useStream`'s state and its binding. With a `suspenseKey`, a
 * first render takes the binding a suspended render of that key kept.
 */
export function useStreamBinding(
  options: UseStreamOptions,
  suspenseKey?: string
): { binding: StreamBinding; stream: UseStreamReturn } {
  const ref = useRef<StreamBinding>(null);
  const threadCache = useContext(ThreadCacheContext);
  const deps = depsOf(options);
  if (
    ref.current == null ||
    deps.some((dep, i) => dep !== ref.current!.deps[i])
  ) {
    const kept =
      ref.current == null && suspenseKey != null
        ? suspendedBindings.get(suspenseKey)
        : undefined;
    if (kept != null && kept.deps[0] === options.client) {
      suspendedBindings.delete(suspenseKey!);
      kept.deps = deps;
      ref.current = kept;
    } else {
      ref.current = createBinding({ ...options, threadCache }, deps);
    }
  }
  const binding = ref.current;
  binding.latest.current = options;
  const { engine, tools } = binding;

  useEffect(() => {
    binding.committed = true;
    return engine.activate();
  }, [binding, engine]);

  useEffect(() => {
    // After hydration this effect comes before the first client snapshot.
    binding.start();
    const threadId = options.threadId ?? null;
    if (threadId !== (engine.threadId ?? null)) void binding.hydrate(threadId);
  }, [binding, engine, options.threadId]);

  useEffect(() => {
    tools.splice(0, tools.length, ...(options.tools ?? []));
  }, [tools, options.tools]);

  const stream = useSyncExternalStore(
    binding.subscribe,
    binding.getSnapshot,
    binding.getServerSnapshot
  );

  // A loaded thread's subagents come from its messages' `task` calls. The
  // engine skips this while a run streams them.
  useEffect(() => {
    engine.reconstructSubagentsIfNeeded();
  }, [
    engine,
    stream.isLoading,
    stream.isThreadLoading,
    stream.messages.length,
  ]);

  return { binding, stream };
}

/**
 * React binding for the stream engine of `@langchain/langgraph-sdk/ui`.
 *
 * Gives the thread's `values`, `messages` and `toolCalls`, its interrupts,
 * and the subagents and subgraphs its runs start. Read a subagent's or a
 * subgraph's own messages with the selector hooks:
 *
 * ```tsx
 * function Chat() {
 *   const stream = useStream({ assistantId: "deep-agent", apiUrl });
 *   return [...stream.subagents.values()].map((subagent) => (
 *     <SubagentCard key={subagent.id} stream={stream} subagent={subagent} />
 *   ));
 * }
 *
 * function SubagentCard({ stream, subagent }) {
 *   const messages = useMessages(stream, subagent);
 *   return <Feed messages={messages} />;
 * }
 * ```
 *
 * The first type parameter takes a state type or a compiled graph or agent
 * (`useStream<typeof agent>()`), whose state it infers.
 */
export function useStream<
  T = Record<string, unknown>,
  InterruptType = unknown,
  ConfigurableType extends object = Record<string, unknown>,
>(
  options: UseStreamOptions<InferStateType<T>>
): UseStreamReturn<T, InterruptType, ConfigurableType> {
  return useStreamBinding(options as UseStreamOptions)
    .stream as unknown as UseStreamReturn<T, InterruptType, ConfigurableType>;
}
