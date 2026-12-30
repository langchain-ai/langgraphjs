/* __LC_ALLOW_ENTRYPOINT_SIDE_EFFECTS__ */

"use client";

import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  filterStream,
  findLast,
  onFinishRequiresThreadState,
  unique,
} from "../ui/utils.js";
import {
  applyStopRead,
  type HistoryReadOptions,
  planStopRead,
  runEndRead,
} from "../ui/thread-reads.js";
import { StreamError } from "../ui/errors.js";
import { getBranchContext } from "../ui/branching.js";
import {
  ABORT_PREVIOUS,
  EventStreamEvent,
  StreamManager,
} from "../ui/manager.js";
import type {
  AnyStreamOptions,
  GetUpdateType,
  GetCustomEventType,
  GetInterruptType,
  GetConfigurableType,
  GetToolCallsType,
  RunCallbackMeta,
  MessageMetadata,
  UseStreamThread,
} from "../ui/types.js";
import type { UseStream, SubmitOptions } from "./types.js";

import { Client, getClientConfigHash } from "../client.js";
import { DEFAULT_MESSAGES_KEY, STOP_RUN_ID_WAIT_MS } from "../ui/constants.js";
import { type Message } from "../types.messages.js";
import { getToolCallsWithResults } from "../utils/tools.js";
import type { Interrupt, ThreadState } from "../schema.js";
import type {
  StreamMode,
  ToolProgress,
  ToolsStreamEvent,
} from "../types.stream.js";
import { MessageTupleManager } from "../ui/messages.js";
import {
  userFacingInterruptsFromThreadTasks,
  userFacingInterruptsFromValuesArray,
} from "../ui/interrupts.js";
import { useControllableThreadId } from "./thread.js";
import type { StreamEvent } from "../types.js";
import type { BagTemplate } from "../types.template.js";
import { flushPendingHeadlessToolInterrupts } from "../headless-tools.js";

function getFetchHistoryKey(
  client: Client,
  threadId: string | undefined | null,
  limit: boolean | number
) {
  return [getClientConfigHash(client), threadId, limit].join(":");
}

const noopSubscribe = () => () => {};

function fetchHistory<StateType extends Record<string, unknown>>(
  client: Client,
  threadId: string,
  options?: { limit?: boolean | number }
) {
  if (options?.limit === false) {
    return client.threads.getState<StateType>(threadId).then((state) => {
      if (state.checkpoint == null) return [];
      return [state];
    });
  }

  const limit = typeof options?.limit === "number" ? options.limit : 10;
  return client.threads.getHistory<StateType>(threadId, { limit });
}

function useThreadHistory<StateType extends Record<string, unknown>>(
  client: Client,
  threadId: string | undefined | null,
  limit: boolean | number,
  options: {
    passthrough: boolean;
    submittingRef: RefObject<string | null>;
    onError?: (error: unknown, run?: RunCallbackMeta) => void;
  }
): UseStreamThread<StateType> & {
  isFetched: boolean;
  read: (
    threadId: string,
    readOptions: HistoryReadOptions<StateType>
  ) => Promise<ThreadState<StateType>[]>;
} {
  const key = getFetchHistoryKey(client, threadId, limit);
  const [state, setState] = useState<{
    key: string | undefined;
    data: ThreadState<StateType>[] | undefined;
    error: unknown | undefined;
    isLoading: boolean;
  }>(() => ({
    key: undefined,
    data: undefined,
    error: undefined,
    isLoading: threadId != null,
  }));

  const clientRef = useRef(client);
  clientRef.current = client;

  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;

  // A read that resolves after a newer one was issued is dropped: the newer
  // one can show the state after a run, and the older one a call that run
  // answered.
  const latestReadRef = useRef(0);

  const fetcher = useCallback(
    (
      threadId: string | undefined | null,
      limit: boolean | number,
      readOptions: HistoryReadOptions<StateType> = {}
    ): Promise<ThreadState<StateType>[]> => {
      // If only passthrough is enabled, don't fetch history
      if (options.passthrough) return Promise.resolve([]);

      const client = clientRef.current;
      const key = getFetchHistoryKey(client, threadId, limit);

      if (threadId != null) {
        const readId = ++latestReadRef.current;
        setState((state) => {
          if (state.key === key) return { ...state, isLoading: true };
          return { key, data: undefined, error: undefined, isLoading: true };
        });
        return fetchHistory<StateType>(client, threadId, { limit }).then(
          (fetched) => {
            const data = readOptions.map?.(fetched) ?? fetched;
            setState((state) => {
              if (state.key !== key || readId !== latestReadRef.current) {
                return state;
              }
              return { key, data, error: undefined, isLoading: false };
            });
            return data;
          },
          (error) => {
            setState((state) => {
              if (state.key !== key) return state;
              return {
                key,
                data: state.data,
                error: readOptions.quiet ? state.error : error,
                isLoading: false,
              };
            });
            if (!readOptions.quiet) onErrorRef.current?.(error);
            return Promise.reject(error);
          }
        );
      }

      setState({ key, data: undefined, error: undefined, isLoading: false });
      return Promise.resolve([]);
    },
    [options.passthrough]
  );

  useEffect(() => {
    // Skip if a stream is already in progress, no need to fetch history
    if (
      options.submittingRef.current != null &&
      options.submittingRef.current === threadId
    ) {
      return;
    }

    void fetcher(threadId, limit);
    // The `threadId` and `limit` arguments are already present in `key`
    // Thus we don't need to include them in the dependency array
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher, key]);

  return {
    isFetched: state.key === key && !state.isLoading,
    data: state.data,
    error: state.error,
    isLoading: state.isLoading,
    mutate: (mutateId?: string) => fetcher(mutateId ?? threadId, limit),
    read: (readId, readOptions) => fetcher(readId, limit, readOptions),
  };
}

export function useStreamLGP<
  StateType extends Record<string, unknown> = Record<string, unknown>,
  Bag extends BagTemplate = BagTemplate,
>(options: AnyStreamOptions<StateType, Bag>): UseStream<StateType, Bag> {
  type UpdateType = GetUpdateType<Bag, StateType>;
  type CustomType = GetCustomEventType<Bag>;
  type InterruptType = GetInterruptType<Bag>;
  type ConfigurableType = GetConfigurableType<Bag>;
  type ToolCallType = GetToolCallsType<StateType>;

  const reconnectOnMountRef = useRef(options.reconnectOnMount);
  const runMetadataStorage = useMemo(() => {
    if (typeof window === "undefined") return null;
    const storage = reconnectOnMountRef.current;
    if (storage === true) return window.sessionStorage;
    if (typeof storage === "function") return storage();
    return null;
  }, []);
  // Aborted by `stop()` alone, so a run can tell a stop from a thread switch.
  const stopRunRef = useRef<AbortController | undefined>(undefined);

  const client = useMemo(
    () =>
      options.client ??
      new Client({
        apiUrl: options.apiUrl,
        apiKey: options.apiKey,
        callerOptions: options.callerOptions,
        defaultHeaders: options.defaultHeaders,
      }),
    [
      options.client,
      options.apiKey,
      options.apiUrl,
      options.callerOptions,
      options.defaultHeaders,
    ]
  );

  const [messageManager] = useState(() => new MessageTupleManager());
  const [stream] = useState(
    () =>
      new StreamManager<StateType, Bag>(messageManager, {
        throttle: options.throttle ?? false,
        subagentToolNames: options.subagentToolNames,
        filterSubagentMessages: options.filterSubagentMessages,
      })
  );

  useSyncExternalStore(
    stream.subscribe,
    stream.getSnapshot,
    stream.getSnapshot
  );

  const [threadId, onThreadId] = useControllableThreadId(options);
  const trackStreamModeRef = useRef<Exclude<StreamMode, "messages">[]>([]);

  const trackStreamMode = useCallback(
    (...mode: Exclude<StreamMode, "messages">[]) => {
      const ref = trackStreamModeRef.current;
      for (const m of mode) {
        if (!ref.includes(m)) ref.push(m);
      }
    },
    []
  );

  const hasUpdateListener = options.onUpdateEvent != null;
  const hasCustomListener = options.onCustomEvent != null;
  const hasLangChainListener = options.onLangChainEvent != null;
  const hasDebugListener = options.onDebugEvent != null;
  const hasCheckpointListener = options.onCheckpointEvent != null;
  const hasTaskListener = options.onTaskEvent != null;
  const hasToolListener = options.onToolEvent != null;

  const callbackStreamMode = useMemo(() => {
    const modes: Exclude<StreamMode, "messages">[] = [];
    if (hasUpdateListener) modes.push("updates");
    if (hasCustomListener) modes.push("custom");
    if (hasLangChainListener) modes.push("events");
    if (hasDebugListener) modes.push("debug");
    if (hasCheckpointListener) modes.push("checkpoints");
    if (hasTaskListener) modes.push("tasks");
    if (hasToolListener) modes.push("tools");
    return modes;
  }, [
    hasUpdateListener,
    hasCustomListener,
    hasLangChainListener,
    hasDebugListener,
    hasCheckpointListener,
    hasTaskListener,
    hasToolListener,
  ]);

  const threadIdRef = useRef<string | null>(threadId);
  const threadIdStreamingRef = useRef<string | null>(null);
  // State, since a ref change renders nothing.
  const [rejoinQueued, setRejoinQueued] = useState(false);

  // Cancel the stream if thread ID has changed
  useEffect(() => {
    if (threadIdRef.current !== threadId) {
      threadIdRef.current = threadId;
      stream.clear();
    }
  }, [threadId, stream]);

  const switchThread = useCallback(
    (newThreadId: string | null) => {
      if (newThreadId !== threadIdRef.current) {
        threadIdRef.current = newThreadId;
        stream.clear();
        onThreadId(newThreadId as string);
      }
    },
    [stream, onThreadId]
  );

  const historyLimit =
    typeof options.fetchStateHistory === "object" &&
    options.fetchStateHistory != null
      ? (options.fetchStateHistory.limit ?? false)
      : (options.fetchStateHistory ?? false);

  const builtInHistory = useThreadHistory<StateType>(
    client,
    threadId,
    historyLimit,
    {
      passthrough: options.thread != null,
      submittingRef: threadIdStreamingRef,
      onError: options.onError,
    }
  );
  const history = options.thread ?? builtInHistory;

  const getMessages = (value: StateType): Message[] => {
    const messagesKey = options.messagesKey ?? DEFAULT_MESSAGES_KEY;
    return Array.isArray(value[messagesKey])
      ? (value[messagesKey] as Message[])
      : [];
  };

  const setMessages = (current: StateType, messages: Message[]): StateType => {
    const messagesKey = options.messagesKey ?? DEFAULT_MESSAGES_KEY;
    return { ...current, [messagesKey]: messages };
  };

  const [branch, setBranch] = useState<string>("");
  const branchContext = getBranchContext(branch, history.data ?? undefined);

  const [toolProgressMap, setToolProgressMap] = useState<
    Map<string, ToolProgress>
  >(new Map());

  const handleToolEvent = useCallback((data: ToolsStreamEvent["data"]) => {
    setToolProgressMap((prev) => {
      const next = new Map(prev);
      const key = data.toolCallId ?? data.name;
      const existing = next.get(key);

      switch (data.event) {
        case "on_tool_start": {
          next.set(key, {
            toolCallId: data.toolCallId,
            name: data.name,
            state: "starting",
            input: data.input,
          });
          break;
        }
        case "on_tool_event": {
          if (existing) {
            next.set(key, { ...existing, state: "running", data: data.data });
          }
          break;
        }
        case "on_tool_end": {
          if (existing) {
            next.set(key, {
              ...existing,
              state: "completed",
              result: data.output,
            });
          }
          break;
        }
        case "on_tool_error": {
          if (existing) {
            next.set(key, { ...existing, state: "error", error: data.error });
          }
          break;
        }
        default: {
          // Some servers forward langgraph's own `tool-*` payloads, and a
          // throw in this updater would crash the app's render.
          return prev;
        }
      }

      return next;
    });
  }, []);

  const historyValues =
    branchContext.threadHead?.values ??
    options.initialValues ??
    ({} as StateType);

  // A run's callbacks close over the render it started in; this is the head
  // shown when it ends.
  const latestThreadHeadRef = useRef(branchContext.threadHead);
  latestThreadHeadRef.current = branchContext.threadHead;

  // Reconstruct subagents from history when:
  // 1. History is loaded (not loading, has data)
  // 2. No active stream is running
  // 3. Subagent filtering is enabled (otherwise subagents aren't tracked)
  // This ensures subagent visualization persists after page refresh or stream completion
  const historyMessages = getMessages(historyValues);
  const shouldReconstructSubagents =
    options.filterSubagentMessages &&
    !stream.isLoading &&
    !history.isLoading &&
    historyMessages.length > 0;

  useEffect(() => {
    if (shouldReconstructSubagents) {
      stream.reconstructSubagents(historyMessages);
      // Fetch internal messages for each subagent from their subgraph checkpoints.
      // These messages are not in the main thread state but are persisted in the
      // checkpointer under a subgraph-specific checkpoint_ns (e.g. tools:call_abc123).
      if (historyLimit !== false && threadId) {
        const controller = new AbortController();
        void stream.fetchSubagentHistory(client.threads, threadId, {
          messagesKey: options.messagesKey ?? DEFAULT_MESSAGES_KEY,
          historyLimit:
            typeof historyLimit === "number" ? historyLimit : undefined,
          signal: controller.signal,
        });
        return () => controller.abort();
      }
    }

    // We intentionally only run this when shouldReconstructSubagents changes
    // to avoid unnecessary reconstructions during streaming
    return undefined;
  }, [shouldReconstructSubagents, historyMessages.length]);

  const historyError = (() => {
    const error: unknown = branchContext.threadHead?.tasks?.at(-1)?.error;
    if (error == null) return undefined;
    try {
      const parsed: unknown =
        typeof error === "string" ? JSON.parse(error) : error;
      if (StreamError.isStructuredError(parsed)) return new StreamError(parsed);
      return parsed;
    } catch {
      // do nothing
    }
    return error;
  })();

  const messageMetadata = (() => {
    const alreadyShown = new Set<string>();
    return getMessages(historyValues).map(
      (message, idx): Omit<MessageMetadata<StateType>, "streamMetadata"> => {
        const messageId = message.id ?? idx;

        // Find the first checkpoint where the message was seen
        const firstSeenState = findLast(
          history.data ?? [],
          (state) =>
            state.values != null &&
            getMessages(state.values)
              .map((m, idx) => m.id ?? idx)
              .includes(messageId)
        );

        const checkpointId = firstSeenState?.checkpoint?.checkpoint_id;
        let branch =
          checkpointId != null
            ? branchContext.branchByCheckpoint[checkpointId]
            : undefined;
        if (!branch?.branch?.length) branch = undefined;

        // serialize branches
        const optionsShown = branch?.branchOptions?.flat(2).join(",");
        if (optionsShown) {
          if (alreadyShown.has(optionsShown)) branch = undefined;
          alreadyShown.add(optionsShown);
        }

        return {
          messageId: messageId.toString(),
          firstSeenState,

          branch: branch?.branch,
          branchOptions: branch?.branchOptions,
        };
      }
    );
  })();

  const stop = async () => {
    stopRunRef.current?.abort();
    const shownHead = latestThreadHeadRef.current;
    const read = planStopRead({
      history: historyLimit === true || typeof historyLimit === "number",
      userThread: options.thread != null,
    });

    await stream.stop(historyValues, {
      onStop: (args) => {
        if (runMetadataStorage && threadId) {
          const runId = runMetadataStorage.getItem(`lg:stream:${threadId}`);
          if (runId) void client.runs.cancel(threadId, runId);
          runMetadataStorage.removeItem(`lg:stream:${threadId}`);
        }

        options.onStop?.(args);
      },
      // A cancelled run skips `onSuccess`, so the buffer still holds what it
      // streamed, including a message chunk the server never saved.
      read:
        threadId == null
          ? undefined
          : async () => {
              if (read == null) return null;
              const newHistory =
                options.thread != null
                  ? await history.mutate(threadId)
                  : await builtInHistory.read(threadId, {
                      ...read,
                      map: (states) => applyStopRead(states, shownHead),
                    });
              return newHistory?.at(0)?.values ?? null;
            },
    });
  };

  // Called when a run succeeds. Returns null when the head was read, which
  // clears the run's streamed values so the head shows.
  const finishRun = async (
    id: string,
    refetch: boolean,
    callbackMeta: RunCallbackMeta | undefined
  ) => {
    const read = runEndRead(latestThreadHeadRef.current, { refetch });
    if (read !== "none") {
      let newHistory: ThreadState<StateType>[] | null | undefined;
      try {
        newHistory =
          read !== "await" && options.thread == null
            ? await builtInHistory.read(id, { quiet: true })
            : await history.mutate(id);
      } catch {
        // The run still succeeded; the screen keeps what it shows.
      }
      const lastHead = newHistory?.at(0);
      if (lastHead) {
        options.onFinish?.(lastHead, callbackMeta);
        return null;
      }
    }
    if (
      options.onFinish != null &&
      !onFinishRequiresThreadState(options.onFinish)
    ) {
      options.onFinish(
        undefined as unknown as ThreadState<StateType>,
        callbackMeta
      );
    }
    return undefined;
  };

  // --- TRANSPORT ---
  const submitToThread = async (
    targetThreadId: string | null,
    values: UpdateType | null | undefined,
    submitOptions?: SubmitOptions<StateType, ConfigurableType>
  ) => {
    setToolProgressMap(new Map());

    // Unbranch things
    const checkpointId = submitOptions?.checkpoint?.checkpoint_id;
    setBranch(
      checkpointId != null
        ? (branchContext.branchByCheckpoint[checkpointId]?.branch ?? "")
        : ""
    );

    // When `fetchStateHistory` is requested, thus we assume that branching
    // is enabled. We then need to include the implicit branch.
    const includeImplicitBranch =
      historyLimit === true || typeof historyLimit === "number";

    const shouldRefetch =
      includeImplicitBranch || onFinishRequiresThreadState(options.onFinish);

    let callbackMeta: RunCallbackMeta | undefined;
    let rejoinKey: `lg:stream:${string}` | undefined;
    let usableThreadId = targetThreadId;
    let responded = false;

    const shouldAbortPrevious =
      (submitOptions?.multitaskStrategy === "interrupt" ||
        submitOptions?.multitaskStrategy === "rollback") &&
      stream.isLoading;

    await stream.start(
      async (signal: AbortSignal) => {
        // A stop or thread switch came before it began, so its input must
        // not show.
        if (signal.aborted) return (async function* () {})();
        const stopRun = new AbortController();
        stopRunRef.current = stopRun;
        stream.setStreamValues((values) => {
          const prev = { ...historyValues, ...values };
          if (submitOptions?.optimisticValues != null) {
            return {
              ...prev,
              ...(typeof submitOptions.optimisticValues === "function"
                ? submitOptions.optimisticValues(prev)
                : submitOptions.optimisticValues),
            };
          }

          return { ...prev };
        });

        if (!usableThreadId) {
          const thread = await client.threads.create({
            threadId: submitOptions?.threadId,
            metadata: submitOptions?.metadata,
            signal,
          });

          usableThreadId = thread.thread_id;

          // Pre-emptively update the thread ID before
          // stream cancellation is kicked off and thread
          // is being refetched
          threadIdRef.current = usableThreadId;
          threadIdStreamingRef.current = usableThreadId;

          onThreadId(usableThreadId);
        }

        if (!usableThreadId) {
          throw new Error("Failed to obtain valid thread ID.");
        }

        threadIdStreamingRef.current = usableThreadId;

        const streamMode = unique([
          ...(submitOptions?.streamMode ?? []),
          ...trackStreamModeRef.current,
          ...callbackStreamMode,
        ]);

        // On the latest branch the cached head may be behind the server's
        // (the thread moved on since history was read); pinning it would
        // fork the thread.
        const viewingLatest =
          branchContext.threadHead?.checkpoint?.checkpoint_id ===
          history.data?.[0]?.checkpoint?.checkpoint_id;
        let checkpoint =
          submitOptions?.checkpoint ??
          (includeImplicitBranch && !viewingLatest
            ? branchContext.threadHead?.checkpoint
            : undefined) ??
          undefined;

        // Avoid specifying a checkpoint if user explicitly set it to null
        if (submitOptions?.checkpoint === null) checkpoint = undefined;

        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error
        if (checkpoint != null) delete checkpoint.thread_id;
        const streamResumable =
          submitOptions?.streamResumable ?? !!runMetadataStorage;
        const onDisconnect =
          submitOptions?.onDisconnect ??
          (streamResumable ? "continue" : "cancel");

        // Only the response names a run that outlives its request. After a
        // stop between sending the request and its response, the request stays
        // open for onRunCreated to cancel the run; after a non-cancelling
        // disconnect with onDisconnect: "continue", it stays open until the
        // server acknowledges the run so the run-start request isn't dropped.
        const request = new AbortController();
        const closeRequest = () => {
          const keepForCancel = !!runMetadataStorage && stopRun.signal.aborted;
          const keepForContinue =
            onDisconnect === "continue" && signal.reason !== ABORT_PREVIOUS;
          if (
            callbackMeta ||
            responded ||
            (!keepForCancel && !keepForContinue)
          ) {
            request.abort();
            return;
          }
          const timer = setTimeout(() => request.abort(), STOP_RUN_ID_WAIT_MS);
          request.signal.addEventListener("abort", () => clearTimeout(timer));
        };
        if (signal.aborted) {
          if (stopRun.signal.aborted) request.abort();
          else closeRequest();
        } else {
          signal.addEventListener("abort", closeRequest, { once: true });
        }

        return client.runs.stream(usableThreadId, options.assistantId, {
          input: values as Record<string, unknown>,
          config: submitOptions?.config,
          context: submitOptions?.context,
          command: submitOptions?.command,

          interruptBefore: submitOptions?.interruptBefore,
          interruptAfter: submitOptions?.interruptAfter,
          metadata: submitOptions?.metadata,
          multitaskStrategy: submitOptions?.multitaskStrategy,
          strictResume: submitOptions?.strictResume,
          onCompletion: submitOptions?.onCompletion,
          onDisconnect,

          signal: request.signal,

          checkpoint,
          streamMode,
          streamSubgraphs: submitOptions?.streamSubgraphs,
          streamResumable,
          durability: submitOptions?.durability,
          onRunCreated(params) {
            if (stopRun.signal.aborted) {
              void client.runs
                .cancel(usableThreadId!, params.run_id)
                .catch(() => undefined);
              request.abort();
              return;
            }
            if (signal.aborted) {
              if (runMetadataStorage) {
                runMetadataStorage.setItem(
                  `lg:stream:${usableThreadId}`,
                  params.run_id
                );
              }
              request.abort();
              return;
            }
            callbackMeta = {
              run_id: params.run_id,
              thread_id: params.thread_id ?? usableThreadId!,
            };

            if (runMetadataStorage) {
              rejoinKey = `lg:stream:${usableThreadId}`;
              runMetadataStorage.setItem(rejoinKey, callbackMeta.run_id);
            }

            options.onCreated?.(callbackMeta);
          },
        }) as AsyncGenerator<
          EventStreamEvent<StateType, UpdateType, CustomType>
        >;
      },
      {
        getMessages,
        setMessages,

        initialValues: historyValues,
        callbacks: {
          ...options,
          onToolEvent: (data, opts) => {
            handleToolEvent(data);
            options.onToolEvent?.(data, opts);
          },
        },

        async onSuccess() {
          if (rejoinKey) runMetadataStorage?.removeItem(rejoinKey);
          return finishRun(usableThreadId!, shouldRefetch, callbackMeta);
        },
        onError(error) {
          options.onError?.(error, callbackMeta);
          submitOptions?.onError?.(error, callbackMeta);
        },
        onFinish() {
          threadIdStreamingRef.current = null;
        },
        isReplaying: true,
        // The run exists once it streams, even when no response named it.
        onEvent() {
          responded = true;
        },
      },
      { abortPrevious: shouldAbortPrevious }
    );
  };

  const submit = (
    values: UpdateType | null | undefined,
    submitOptions?: SubmitOptions<StateType, ConfigurableType>
  ) => submitToThread(threadId, values, submitOptions);

  const joinStream = async (
    runId: string,
    lastEventId?: string,
    joinOptions?: {
      streamMode?: StreamMode | StreamMode[];
      filter?: (event: {
        id?: string;
        event: StreamEvent;
        data: unknown;
      }) => boolean;
      checkpointId?: string;
    }
  ) => {
    setToolProgressMap(new Map());

    // eslint-disable-next-line no-param-reassign
    lastEventId ??= "-1";
    if (!threadId) return;

    const callbackMeta: RunCallbackMeta = {
      thread_id: threadId,
      run_id: runId,
    };

    const includeImplicitBranchJoin =
      historyLimit === true || typeof historyLimit === "number";
    const shouldRefetchJoin =
      includeImplicitBranchJoin ||
      onFinishRequiresThreadState(options.onFinish);

    await stream.start(
      async (signal: AbortSignal) => {
        threadIdStreamingRef.current = threadId;
        setRejoinQueued(false);
        const stream = client.runs.joinStream(threadId, runId, {
          signal,
          lastEventId,
          streamMode: joinOptions?.streamMode,
          checkpointId: joinOptions?.checkpointId,
        }) as AsyncGenerator<
          EventStreamEvent<StateType, UpdateType, CustomType>
        >;

        return joinOptions?.filter != null
          ? filterStream(stream, joinOptions.filter)
          : stream;
      },
      {
        getMessages,
        setMessages,

        initialValues: historyValues,
        callbacks: {
          ...options,
          onToolEvent: (data, opts) => {
            handleToolEvent(data);
            options.onToolEvent?.(data, opts);
          },
        },
        async onSuccess() {
          runMetadataStorage?.removeItem(`lg:stream:${threadId}`);
          return finishRun(threadId, shouldRefetchJoin, callbackMeta);
        },
        onError(error) {
          options.onError?.(error, callbackMeta);
        },
        onFinish() {
          threadIdStreamingRef.current = null;
        },
        isReplaying: lastEventId === "-1",
      }
    );
  };

  // null on the server so hydration matches
  const storedRunId = useSyncExternalStore(
    noopSubscribe,
    () => runMetadataStorage?.getItem(`lg:stream:${threadId}`) ?? null,
    () => null
  );

  const reconnectKey = useMemo(() => {
    if (!storedRunId || stream.isLoading) return undefined;
    const checkpoint = branchContext.threadHead?.checkpoint;
    const loaded =
      options.thread == null
        ? builtInHistory.isFetched
        : !history.isLoading &&
          (checkpoint?.thread_id == null || checkpoint.thread_id === threadId);
    return {
      runId: storedRunId,
      threadId,
      loaded,
      checkpointId: checkpoint?.checkpoint_id ?? undefined,
    };
  }, [
    storedRunId,
    stream.isLoading,
    history.isLoading,
    options.thread,
    builtInHistory.isFetched,
    branchContext.threadHead,
    threadId,
  ]);

  const shouldReconnect = !!runMetadataStorage;
  const reconnectRef = useRef({ threadId, shouldReconnect });

  const joinStreamRef = useRef<typeof joinStream>(joinStream);
  joinStreamRef.current = joinStream;

  useEffect(() => {
    // reset shouldReconnect when switching threads
    if (reconnectRef.current.threadId !== threadId) {
      reconnectRef.current = { threadId, shouldReconnect };
    }
  }, [threadId, shouldReconnect]);

  useEffect(() => {
    if (reconnectKey?.loaded && reconnectRef.current.shouldReconnect) {
      reconnectRef.current.shouldReconnect = false;
      setRejoinQueued(true);
      void joinStreamRef
        .current?.(reconnectKey.runId, undefined, {
          checkpointId: reconnectKey.checkpointId,
        })
        .finally(() => setRejoinQueued(false));
    }
  }, [reconnectKey]);

  // Loading until the rejoin starts, unless the thread's state won't load.
  const rejoinPending =
    (reconnectKey != null &&
      reconnectRef.current.shouldReconnect &&
      (reconnectKey.loaded || history.isLoading)) ||
    rejoinQueued;

  const error = stream.error ?? historyError ?? history.error;
  const values = stream.values ?? historyValues;

  const handledToolsRef = useRef<Set<string>>(new Set());
  const handledThreadIdRef = useRef(threadId);

  // Thread state values never carry `__interrupt__`; a pending call is in the
  // head's tasks. A run still streaming or about to be rejoined, such as after
  // a reload, may be answering it, and on the render that switches threads the
  // head can still be the previous thread's.
  const threadHead = branchContext.threadHead;
  const pendingToolValues =
    stream.values == null &&
    !stream.isLoading &&
    !rejoinPending &&
    threadHead?.checkpoint?.thread_id === threadId
      ? {
          __interrupt__: threadHead.tasks?.flatMap(
            (task) => task.interrupts ?? []
          ),
        }
      : values;
  const pendingToolThreadId = threadIdRef.current;

  useEffect(() => {
    // A new `threadId` prop clears the stream in an earlier effect that moves
    // the ref, so this render may have read the previous thread's values.
    if (threadIdRef.current !== pendingToolThreadId) return;
    // These values belong to the render's `threadId`; on a switch the ref
    // moves first. After submit() creates a thread, though, a controlled
    // `threadId` stays null until the parent passes it back, and only the
    // ref has the thread.
    const callThreadId = threadId ?? threadIdRef.current;
    if (handledThreadIdRef.current !== callThreadId) {
      handledThreadIdRef.current = callThreadId;
      handledToolsRef.current.clear();
    }
    flushPendingHeadlessToolInterrupts(
      pendingToolValues as Record<string, unknown>,
      options.tools,
      handledToolsRef.current,
      {
        onTool: options.onTool,
        defer: (run) => {
          void Promise.resolve().then(run);
        },
        resumeSubmit: (command) => {
          // Resuming would stream this call's thread into the view of the one
          // shown now. The call stays pending and runs again when its thread
          // is shown.
          if (threadIdRef.current !== callThreadId) return;
          return submitToThread(callThreadId, null, {
            multitaskStrategy: "interrupt",
            command,
          });
        },
      }
    );
  }, [
    options.onTool,
    options.tools,
    submitToThread,
    pendingToolValues,
    pendingToolThreadId,
    threadId,
  ]);

  const streamHandle: UseStream<StateType, Bag> = {
    get values() {
      trackStreamMode("values");
      return values;
    },

    client,
    assistantId: options.assistantId,

    error,
    isLoading: stream.isLoading || rejoinPending,

    stop,
    submit,
    switchThread,

    joinStream,

    branch,
    setBranch,

    get history() {
      if (historyLimit === false) {
        throw new Error(
          "`fetchStateHistory` must be set to `true` to use `history`"
        );
      }

      return branchContext.flatHistory;
    },

    isThreadLoading: history.isLoading && history.data == null,

    get experimental_branchTree() {
      if (historyLimit === false) {
        throw new Error(
          "`fetchStateHistory` must be set to `true` to use `experimental_branchTree`"
        );
      }

      return branchContext.branchTree;
    },

    get interrupts(): Interrupt<InterruptType>[] {
      if (
        values != null &&
        "__interrupt__" in values &&
        Array.isArray(values.__interrupt__)
      ) {
        return userFacingInterruptsFromValuesArray<InterruptType>(
          values.__interrupt__ as Interrupt<InterruptType>[]
        );
      }

      // If we're deferring to old interrupt detection logic, don't show the interrupt if the stream is loading
      if (stream.isLoading || rejoinPending) return [];

      // Collect interrupts from ALL tasks (not just the last one)
      const allTasks = branchContext.threadHead?.tasks ?? [];
      const allInterrupts = allTasks.flatMap((t) => t.interrupts ?? []);

      const taskInterrupts = userFacingInterruptsFromThreadTasks<InterruptType>(
        allInterrupts as Interrupt<InterruptType>[]
      );
      if (taskInterrupts != null) return taskInterrupts;

      // check if there's a next task present (breakpoint-style interrupt)
      const next = branchContext.threadHead?.next ?? [];
      if (!next.length || error != null) return [];
      return [{ when: "breakpoint" }];
    },

    get interrupt() {
      const all = this.interrupts;
      if (all.length === 0) return undefined;
      if (all.length === 1) return all[0];

      // Multiple interrupts: return the array for backward compat
      return all as Interrupt<InterruptType>;
    },

    get messages(): Message<ToolCallType>[] {
      trackStreamMode("messages-tuple", "values");
      return getMessages(values);
    },

    get toolCalls() {
      trackStreamMode("messages-tuple", "values");
      const msgs = getMessages(values) as Message<ToolCallType>[];
      return getToolCallsWithResults<ToolCallType>(msgs);
    },

    get toolProgress(): ToolProgress[] {
      trackStreamMode("tools");
      return Array.from(toolProgressMap.values());
    },

    getToolCalls(message: Message<ToolCallType>) {
      trackStreamMode("messages-tuple", "values");
      const msgs = getMessages(values) as Message<ToolCallType>[];
      const allToolCalls = getToolCallsWithResults<ToolCallType>(msgs);
      return allToolCalls.filter((tc) => tc.aiMessage.id === message.id);
    },

    getMessagesMetadata(
      message: Message<ToolCallType>,
      index?: number
    ): MessageMetadata<StateType> | undefined {
      trackStreamMode("values");

      const streamMetadata = messageManager.get(message.id)?.metadata;
      const historyMetadata = messageMetadata?.find(
        (m) => m.messageId === (message.id ?? index)
      );

      if (streamMetadata != null || historyMetadata != null) {
        return {
          ...historyMetadata,
          streamMetadata,
        } as MessageMetadata<StateType>;
      }

      return undefined;
    },

    get subagents() {
      trackStreamMode("updates", "messages-tuple");
      return stream.getSubagents();
    },

    get activeSubagents() {
      trackStreamMode("updates", "messages-tuple");
      return stream.getActiveSubagents();
    },

    getSubagent(toolCallId: string) {
      trackStreamMode("updates", "messages-tuple");
      return stream.getSubagent(toolCallId);
    },

    getSubagentsByType(type: string) {
      trackStreamMode("updates", "messages-tuple");
      return stream.getSubagentsByType(type);
    },

    getSubagentsByMessage(messageId: string) {
      trackStreamMode("updates", "messages-tuple");
      return stream.getSubagentsByMessage(messageId);
    },
  };

  // Avoid eager getter evaluation during object spread/rest destructuring.
  // These accessors are opt-in and should only run when explicitly read.
  const nonEnumerableAccessors = [
    "history",
    "experimental_branchTree",
    "toolProgress",
    "subagents",
    "activeSubagents",
  ] as const;
  for (const key of nonEnumerableAccessors) {
    const descriptor = Object.getOwnPropertyDescriptor(streamHandle, key);
    if (descriptor?.get) {
      Object.defineProperty(streamHandle, key, {
        ...descriptor,
        enumerable: false,
      });
    }
  }

  return streamHandle;
}
