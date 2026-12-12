/* __LC_ALLOW_ENTRYPOINT_SIDE_EFFECTS__ */

"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { BaseMessage } from "@langchain/core/messages";
import {
  ensureMessageInstances,
  type AssembledToolCall,
  type ChannelEvent,
  type InferAssembledToolCalls,
  type InferStateType,
  type StreamEngine,
} from "@langchain/langgraph-sdk/ui";
import { bindingOf } from "./use-stream.js";
import {
  EMPTY_VIEW,
  engineOf,
  releaseLater,
  resolveNamespace,
  scopeKeyOf,
  subscribeScope,
  type ScopeHandle,
  type ScopeView,
  type SelectorTarget,
  type StreamLike,
} from "./use-scoped.js";
import type {
  Channel,
  Event,
  MessageMetadata,
  SubmissionQueueEntry,
  SubmissionQueueSnapshot,
} from "./types.js";

/** The state a stream's `values` holds, from its type. */
type StateOf<Stream extends StreamLike> =
  NonNullable<Stream["~stateType"]> extends infer State extends object
    ? State
    : Record<string, unknown>;

const EMPTY_EVENTS: Event[] = [];
const NOT_SUBSCRIBED = () => () => {};

/** The target's view while mounted, or `undefined` for the main conversation. */
function useScope(
  stream: StreamLike,
  target: SelectorTarget
): ScopeView | undefined {
  const engine = engineOf(stream);
  const key = scopeKeyOf(stream, target);
  const [held, setHeld] = useState<{ key: string; handle: ScopeHandle }>();
  // Keyed by `key`, not `target`: a new snapshot of the same subagent keeps its scope.
  useEffect(() => {
    if (key == null) return undefined;
    const handle = subscribeScope(stream, target);
    setHeld({ key, handle });
    return () => {
      releaseLater(handle.release);
      setHeld(undefined);
    };
  }, [engine, key]);
  // Until the effect swaps handles, the previous target's view would show.
  const handle = held != null && held.key === key ? held.handle : undefined;
  const view = useSyncExternalStore(
    handle?.subscribe ?? NOT_SUBSCRIBED,
    () => handle?.getSnapshot() ?? EMPTY_VIEW,
    () => EMPTY_VIEW
  );
  return key == null ? undefined : view;
}

/**
 * The messages of the main conversation, or of a subagent or subgraph, as
 * `BaseMessage` instances. A subagent's or subgraph's stream while the hook
 * is mounted, and its connection closes when the last hook on it unmounts.
 */
export function useMessages(
  stream: StreamLike,
  target?: SelectorTarget
): BaseMessage[] {
  return useScope(stream, target)?.messages ?? stream.messages;
}

/**
 * The tool calls of the main conversation, or of a subagent or subgraph,
 * with their results. Pass an agent or a tool list as `T` to type them.
 */
export function useToolCalls(
  stream: StreamLike,
  target?: SelectorTarget
): AssembledToolCall[];
export function useToolCalls<T>(
  stream: StreamLike,
  target?: SelectorTarget
): InferAssembledToolCalls<T>[];
export function useToolCalls(
  stream: StreamLike,
  target?: SelectorTarget
): AssembledToolCall[] {
  return useScope(stream, target)?.toolCalls ?? stream.toolCalls;
}

/**
 * The latest state of the main conversation, typed from the stream, or of a
 * subagent or subgraph, whose shape you annotate:
 * `useValues<SubagentState>(stream, subagent)`. Its messages are
 * `BaseMessage` instances.
 */
export function useValues<Stream extends StreamLike>(
  stream: Stream
): StateOf<Stream>;
export function useValues<T>(stream: StreamLike): InferStateType<T>;
export function useValues<T = unknown>(
  stream: StreamLike,
  target: SelectorTarget,
  options?: { messagesKey?: string }
): T | undefined;
export function useValues(
  stream: StreamLike,
  target?: SelectorTarget,
  options?: { messagesKey?: string }
): unknown {
  const values = useScope(stream, target)?.values;
  const messagesKey = options?.messagesKey ?? "messages";
  const scoped = useMemo(() => {
    const messages = values?.[messagesKey];
    return Array.isArray(messages)
      ? { ...values, [messagesKey]: ensureMessageInstances(messages) }
      : values;
  }, [values, messagesKey]);
  return scopeKeyOf(stream, target) == null ? stream.values : scoped;
}

const isSubagent = (segment: string) => segment.startsWith("tools:");

/** The innermost subagent a namespace is in, or `[]` for the main conversation. */
function subagentOf(namespace: readonly string[]): readonly string[] {
  let end = namespace.length;
  while (end > 0 && !isSubagent(namespace[end - 1])) end -= 1;
  return namespace.slice(0, end);
}

/**
 * Whether an event comes from the target's graph, or with `subgraphs` from a
 * subgraph below it, or is a `lifecycle` event of the target or of a subagent
 * or subgraph these start, so the target sees it start and end.
 */
function isTargetEvent(
  event: ChannelEvent,
  target: readonly string[],
  subgraphs: boolean
): boolean {
  const { namespace } = event.params;
  if (!target.every((segment, i) => namespace[i] === segment)) return false;
  const below = namespace.slice(target.length);
  // A `lifecycle` event is about its namespace's last segment.
  const graph = event.method === "lifecycle" ? below.slice(0, -1) : below;
  return subgraphs ? !graph.some(isSubagent) : graph.length === 0;
}

/**
 * Calls `onEvent` with each event of `channels` at the target's namespace, or
 * with `subgraphs` below it too, and with the `lifecycle` events of what starts
 * there.
 */
function useChannelListener(
  stream: StreamLike,
  channels: readonly Channel[],
  target: SelectorTarget,
  enabled: boolean,
  subgraphs: boolean,
  onEvent: (event: Event) => void
): void {
  const engine = engineOf(stream);
  const latest = useRef(onEvent);
  latest.current = onEvent;
  const channelKey = [...channels].sort().join(",");
  const key = scopeKeyOf(stream, target);
  useEffect(() => {
    if (!enabled) return undefined;
    const wanted = new Set<string>(channelKey.split(","));
    if (wanted.has("tools")) engine.trackStreamMode("tools");
    let stop: (() => void) | undefined;
    let done = false;
    void resolveNamespace(stream, target).then((namespace) => {
      if (done || namespace == null) return;
      // A filtered run sends a subagent's events, its subgraphs' included,
      // only to the subagent's scope. Its own stream carries the rest.
      const subagent = subagentOf(namespace);
      const scope =
        subagent.length > 0 ? engine.scopes.acquire(subagent) : undefined;
      const off = engine.onChannelEvent((event) => {
        if (
          wanted.has(event.method) &&
          isTargetEvent(event, namespace, subgraphs)
        ) {
          latest.current(event as Event);
        }
      });
      stop = () => {
        off();
        if (scope != null) releaseLater(scope.release);
      };
    });
    return () => {
      done = true;
      stop?.();
    };
  }, [engine, channelKey, key, enabled, subgraphs]);
}

export interface UseChannelOptions {
  /**
   * The most events kept, the oldest dropped first.
   *
   * @default 4096
   */
  bufferSize?: number;
  /**
   * Also the events of the subgraphs below the target, nested ones included.
   * The subagents they start are targets of their own: only their
   * `lifecycle` events come.
   *
   * @default false
   */
  subgraphs?: boolean;
  /**
   * @deprecated Has no effect. The buffer collects events from when the hook
   * mounts, where 1.x also replayed the run's earlier events.
   */
  replay?: boolean;
}

/**
 * The events of `channels` at a target's namespace since the hook mounted,
 * and the `lifecycle` events of the subagents and subgraphs it starts. With
 * `subgraphs`, also the events of its subgraphs.
 * Cleared when the stream moves to another thread.
 * For messages, tool calls and values, prefer {@link useMessages},
 * {@link useToolCalls} and {@link useValues}. A `tools` channel adds that
 * stream mode to the runs that start after it mounts, so a run already
 * streaming sends it no tool events.
 */
export function useChannel(
  stream: StreamLike,
  channels: readonly Channel[],
  target?: SelectorTarget,
  options?: UseChannelOptions
): Event[] {
  const bufferSize = options?.bufferSize ?? 4096;
  const [buffer, setBuffer] = useState({
    threadId: stream.threadId,
    events: EMPTY_EVENTS,
  });
  const subgraphs = options?.subgraphs ?? false;
  useChannelListener(stream, channels, target, true, subgraphs, (event) => {
    const threadId = engineOf(stream).threadId ?? null;
    setBuffer((previous) => {
      const events = previous.threadId === threadId ? previous.events : [];
      return {
        threadId,
        events: [
          ...events.slice(Math.max(0, events.length - bufferSize + 1)),
          event,
        ],
      };
    });
  });
  return buffer.threadId === stream.threadId ? buffer.events : EMPTY_EVENTS;
}

export interface UseChannelEffectOptions {
  /** Called with each event, from when the hook mounts. */
  onEvent: (event: Event) => void;
  /** Called when `onEvent` throws. Without it, the error is logged. */
  onError?: (error: unknown) => void;
  /** A subagent, a subgraph or a namespace. Defaults to the main conversation. */
  target?: SelectorTarget;
  /**
   * Whether events are delivered.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * Also the events of the subgraphs below the target, nested ones included.
   * The subagents they start are targets of their own: only their
   * `lifecycle` events come.
   *
   * @default false
   */
  subgraphs?: boolean;
  /**
   * @deprecated Has no effect. Events arrive from when the hook mounts,
   * where 1.x also replayed the run's earlier events.
   */
  replay?: boolean;
  /** @deprecated Has no effect. */
  bufferSize?: number;
}

/**
 * Calls `onEvent` with each event of `channels`, for side effects such as
 * analytics. The callbacks may change between renders without
 * resubscribing. A `tools` channel adds that stream mode to the runs that
 * start after it mounts, so a run already streaming sends it no tool events.
 */
export function useChannelEffect(
  stream: StreamLike,
  channels: readonly Channel[],
  options: UseChannelEffectOptions
): void {
  useChannelListener(
    stream,
    channels,
    options.target,
    options.enabled ?? true,
    options.subgraphs ?? false,
    (event) => {
      try {
        options.onEvent(event);
      } catch (error) {
        if (options.onError == null) throw error;
        options.onError(error);
      }
    }
  );
}

/**
 * Asks `engine` for `messageId`'s fork point from the first call of the
 * function it returns until the hook unmounts, and for the new id's when it
 * changes. A call made while rendering takes effect once the hook is mounted.
 */
function useForkPointRead(
  engine: StreamEngine,
  messageId: string | undefined
): () => void {
  const read = useRef<{
    asked: boolean;
    track?: () => () => void;
    release?: () => void;
  }>({ asked: false });
  useEffect(() => {
    if (messageId == null) return;
    const state = read.current;
    state.track = () => engine.trackMessageMetadata(messageId);
    if (state.asked) state.release = state.track();
    return () => {
      state.release?.();
      state.release = undefined;
      state.track = undefined;
    };
  }, [engine, messageId]);
  return useMemo(
    () => () => {
      const state = read.current;
      if (state.asked) return;
      state.asked = true;
      queueMicrotask(() => {
        if (state.track == null || state.release != null) return;
        state.release = state.track();
      });
    },
    []
  );
}

/**
 * A message's metadata: `parentCheckpointId`, the checkpoint to fork from to
 * edit it, and `optimisticStatus`. Fork points are read from the thread's
 * history once a mounted hook's `parentCheckpointId` is read, and arrive when
 * a run ends. Read it while rendering, as below, so the read starts as the
 * component mounts:
 *
 * ```tsx
 * const { parentCheckpointId } = useMessageMetadata(stream, message.id) ?? {};
 * if (parentCheckpointId) await stream.submit(input, { forkFrom: parentCheckpointId });
 * ```
 *
 * A hook whose caller reads only `optimisticStatus` makes no request.
 * `undefined` only without a message id.
 */
export function useMessageMetadata(
  stream: StreamLike,
  messageId: string | undefined
): MessageMetadata | undefined {
  const engine = engineOf(stream);
  const askForkPoints = useForkPointRead(engine, messageId);
  const { subscribe, getSnapshot } = engine.messageMetadataStore;
  const metadata = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const entry = messageId == null ? undefined : metadata.get(messageId);
  return useMemo(
    () =>
      messageId == null
        ? undefined
        : {
            ...entry,
            get parentCheckpointId() {
              askForkPoints();
              return entry?.parentCheckpointId;
            },
          },
    [messageId, entry, askForkPoints]
  );
}

export interface UseSubmissionQueueReturn<
  StateType extends object = Record<string, unknown>,
> {
  readonly entries: SubmissionQueueSnapshot<StateType>;
  readonly size: number;
  /** Remove an entry, and cancel its run when it waits on the server. */
  cancel(id: string): Promise<boolean>;
  /** Remove every entry. */
  clear(): Promise<void>;
}

/** The submits waiting for the run in flight, oldest first. */
export function useSubmissionQueue<Stream extends StreamLike>(
  stream: Stream
): UseSubmissionQueueReturn<StateOf<Stream>>;
export function useSubmissionQueue(
  stream: StreamLike
): UseSubmissionQueueReturn {
  const engine = engineOf(stream);
  const binding = bindingOf(engine);
  // The engine changes its queue in place, so the ids tell when it changed.
  const queuedIds = () => engine.queueEntries.map(({ id }) => id).join(" ");
  const ids = useSyncExternalStore(binding.subscribe, queuedIds, queuedIds);
  return useMemo(() => {
    const entries = engine.queueEntries.map((entry) => ({
      id: entry.id,
      runId: binding.queue === "server" ? entry.id : undefined,
      values: entry.values,
      options: entry.options as SubmissionQueueEntry["options"],
      createdAt: entry.createdAt,
    }));
    return {
      entries,
      size: entries.length,
      cancel: (id: string) => engine.cancelQueueItem(id),
      clear: () => engine.clearQueue(),
    };
  }, [engine, binding, ids]);
}
