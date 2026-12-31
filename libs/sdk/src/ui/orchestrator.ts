import type { BaseMessage } from "@langchain/core/messages";
import { v7 as uuidv7 } from "@langchain/core/utils/uuid";

import { Client, getClientConfigHash } from "../client.js";
import type {
  ThreadState,
  ThreadTask,
  Interrupt,
  Config,
  Run,
  RunSelectField,
  RunStatus,
  ServerInfo,
  ThreadStateSelectField,
} from "../schema.js";
import type { StreamMode } from "../types.stream.js";
import type { Command, RunsStreamPayload, StreamEvent } from "../types.js";
import type { Message, ToolMessage } from "../types.messages.js";
import type { BagTemplate } from "../types.template.js";
import type {
  IdleReconnectMode,
  StreamReconnectOptions,
} from "../utils/stream.js";
import { StreamManager, type EventStreamEvent } from "./manager.js";
import {
  MessageTupleManager,
  toMessageClass,
  ensureMessageInstances,
  ensureHistoryMessageInstances,
} from "./messages.js";
import { PendingRunsTracker, type QueueEntry } from "./queue.js";
import { getBranchContext, getMessagesMetadataMap } from "./branching.js";
import { StreamError } from "./errors.js";
import { ChannelListeners, type ChannelEvent } from "./channels.js";
import { ScopeRegistry, holdStream } from "./scoped.js";
import { resolveSubagentNamespaces } from "./namespace-from-history.js";
import {
  extractInterrupts,
  resumeCommand,
  userFacingInterruptsFromThreadTasks,
  userFacingInterruptsFromValuesArray,
  valuesInterrupts,
} from "./interrupts.js";
import type { StreamEngine } from "./engine.js";
import {
  unique,
  filterStream,
  onFinishRequiresThreadState,
  queueTask,
} from "./utils.js";
import { STOP_RUN_ID_WAIT_MS } from "./constants.js";
import {
  pickKeys,
  pickKeysOfStates,
  stateKeysOf,
  type StateKeys,
} from "./state-keys.js";
import type { ThreadCache } from "./thread-cache.js";
import {
  applyStopRead,
  hasPendingNodes,
  hasTaskInterrupts,
  type HistoryReadOptions,
  planStopRead,
  runEndRead,
  type RunEndRead,
} from "./thread-reads.js";
import { getToolCallsWithResults } from "../utils/tools.js";
import {
  prepareSubmitInput,
  restoreKeys,
  runStartValues,
  snapshotKeys,
  type OptimisticKeySnapshot,
  type PreparedOptimisticInput,
} from "./optimistic-input.js";
import {
  MessageMetadataTracker,
  findForkPoints,
  type MessageMetadataMap,
} from "./message-metadata-tracker.js";
import type { StreamStore } from "./store.js";
import {
  flushPendingHeadlessToolInterrupts,
  isHeadlessToolInterrupt,
} from "../headless-tools.js";
import { followThread } from "./thread-watcher.js";
import type {
  UseStreamThread,
  AnyStreamOptions,
  SubmitOptions,
  RunCallbackMeta,
  MessageMetadata,
  GetUpdateType,
  GetCustomEventType,
  GetInterruptType,
  GetConfigurableType,
  SubagentStreamInterface,
} from "./types.js";

interface RunMetadataStorage {
  getItem(key: `lg:stream:${string}`): string | null;
  setItem(key: `lg:stream:${string}`, value: string): void;
  removeItem(key: `lg:stream:${string}`): void;
}

interface LiveRun {
  promise: Promise<void>;
  /**
   * Set when the stream starts. Once `stop()`, a thread switch or an
   * interrupt aborts it, the run is no longer live and can be joined again.
   */
  signal?: AbortSignal;
}

type RunOutcome = "success" | "aborted" | { error: unknown };

export interface RunWatch {
  /** The status in the run's `end` event, from servers that send one. */
  status?: string;
  /** A root `values` or `updates` event carried `__interrupt__`. */
  paused?: boolean;
}

export function watchRunEvent(watch: RunWatch, event: string, data: unknown) {
  if (event === "end") {
    watch.status = (data as { status?: string } | null)?.status;
  } else if (
    (event === "values" || event === "updates") &&
    typeof data === "object" &&
    data != null &&
    "__interrupt__" in data
  ) {
    watch.paused = true;
  }
}

/**
 * The state's interrupts don't say where they were raised, so a subgraph
 * task's checkpoint namespace stands in.
 */
function taskInterrupts(task: ThreadTask): Interrupt[] {
  const namespace = task.checkpoint?.checkpoint_ns;
  if (!namespace) return task.interrupts ?? [];
  return (task.interrupts ?? []).map((interrupt) =>
    interrupt.namespace != null
      ? interrupt
      : { ...interrupt, namespace: namespace.split("|") }
  );
}

/**
 * Turns off the v3 streaming marker a thread keeps once a v3 client used it,
 * so the run streams the shape this engine reads. The Agent Server refuses a
 * run with both `configurable` and `context`, and a `context` key would reach
 * the graph's context schema, so a run with `context` goes without it.
 */
function withV1Streaming(
  config: Config | undefined,
  context: Record<string, unknown> | undefined
): Config | undefined {
  if (context != null && Object.keys(context).length > 0) return config;
  return {
    ...config,
    configurable: { ...config?.configurable, __event_streaming_v2: false },
  };
}

/**
 * Whether a run streams v3 frames, as runs `@langchain/react` 1.x starts do,
 * also when joined. Only its own `metadata`, `error` and `end` events have
 * the shape this engine reads, so its state and its subagents' are read from
 * the thread instead. The JS dev server marks such a run in its kwargs, the
 * Agent Server in its config.
 */
function streamsV3(run: Run | undefined): boolean {
  const kwargs = run?.kwargs;
  return (
    kwargs?.__protocol_stream_run === true ||
    (kwargs?.config as Config | undefined)?.configurable
      ?.__event_streaming_v2 === true
  );
}

const V3_READABLE_EVENTS = new Set(["metadata", "error", "end"]);

/** Fields of a running run a thread load reads to join it and pick its modes. */
const RUNNING_RUN_SELECT: RunSelectField[] = ["run_id", "kwargs"];

/** Run events that only servers with `stream_lifecycle` send on run routes. */
const RUN_EVENT_MODES: readonly StreamMode[] = ["lifecycle", "tools"];

const withoutRunEventModes = (modes: StreamMode[]) =>
  modes.filter((mode) => !RUN_EVENT_MODES.includes(mode));

/**
 * How long clients share a server's `/info` read: past it a server's new
 * flags show, and a long-lived process drops the reads of configs it no
 * longer uses.
 */
const SERVER_INFO_MAX_AGE_MS = 5 * 60_000;

const serverInfoReads = new Map<
  string,
  { read: Promise<ServerInfo | undefined>; at: number }
>();

/**
 * What the server supports, from `/info`. Clients built with the same config,
 * URL, API key and headers included, share a read for 5 minutes. A read that
 * fails or takes over 5 s counts as no support, and the next run that needs
 * it reads again, apart from a 404: that server has no `/info`.
 */
function serverInfo(client: Client): Promise<ServerInfo | undefined> {
  const now = Date.now();
  // Reads are kept in the order they were made, so expired ones come first.
  for (const [config, { at }] of serverInfoReads) {
    if (now - at < SERVER_INFO_MAX_AGE_MS) break;
    serverInfoReads.delete(config);
  }
  const key = getClientConfigHash(client);
  const shared = key == null ? undefined : serverInfoReads.get(key);
  if (shared != null && now - shared.at < SERVER_INFO_MAX_AGE_MS) {
    return shared.read;
  }
  // Not AbortSignal.timeout, which React Native lacks.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 5_000);
  const read = Promise.resolve()
    .then(() => client.info({ signal: timeout.signal }))
    .catch((error: unknown) => {
      const status = (error as { status?: unknown } | null)?.status;
      if (key != null && status !== 404) serverInfoReads.delete(key);
      return undefined;
    })
    .finally(() => clearTimeout(timer));
  if (key != null) serverInfoReads.set(key, { read, at: now });
  return read;
}

const warnedClients = new WeakSet<Client>();

/** Says once per client why reading a subagent's messages streams every event of a run. */
function warnInterim(client: Client, info: ServerInfo | undefined): void {
  if (info?.flags?.stream_lifecycle === true || warnedClients.has(client)) {
    return;
  }
  warnedClients.add(client);
  console.warn(
    info == null
      ? "@langchain/langgraph-sdk: couldn't read the server's /info, so reading a subagent's messages streams every event of each run until a read succeeds. A proxy in front of the server may need to route /info."
      : "@langchain/langgraph-sdk: this server sends no subagent lifecycle events, so reading a subagent's messages streams every event of each run. A newer Agent Server sends only the subagents being read."
  );
}

const isUnprocessable = (error: unknown) =>
  (error as { status?: unknown } | null)?.status === 422;

/** Strict resume refused the run's answer, before the run ran any step. */
const isRefusal = (name: unknown) => name === "UnknownInterruptError";

/**
 * Strict resume refused the run's answer: an interrupt it named was no longer
 * waiting, as when another tab answered it first. The run changed nothing,
 * and the head that offered the interrupt is out of date. The other
 * refusals, an empty map or one value for several interrupts, are the
 * caller's mistake.
 */
const isStaleAnswer = (event: string, data: unknown) =>
  event === "error" &&
  isRefusal((data as { error?: unknown } | null)?.error) &&
  (data as { reason?: unknown } | null)?.reason === "not_pending";

/**
 * Settles when `read` does, or after 10 s if it hangs, and never rejects, so
 * a read that never lands can't hide an interrupt still pending for good.
 */
function readOrTimeout(read: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 10_000);
  });
  const done = () => clearTimeout(timer);
  return Promise.race([read, timedOut]).then(done, done);
}

function inputMessageIds(input: unknown, messagesKey: string): Set<string> {
  const messages = (input as Record<string, unknown>)[messagesKey];
  const ids = (Array.isArray(messages) ? messages : [messages]).map(
    (message) => (message as { id?: unknown } | null)?.id
  );
  return new Set(ids.filter((id): id is string => typeof id === "string"));
}

/**
 * Streams `first`, or `retry` when `first` is refused with a 422 before any
 * event: an older pod during a rollout rejects `lifecycle` and `tools`.
 */
async function* retryUnprocessable<T>(
  first: AsyncIterable<T>,
  retry: () => AsyncIterable<T>
): AsyncGenerator<T> {
  const events = first[Symbol.asyncIterator]();
  let head: IteratorResult<T>;
  try {
    head = await events.next();
  } catch (error) {
    if (!isUnprocessable(error)) throw error;
    yield* retry();
    return;
  }
  if (head.done) return;
  yield head.value;
  yield* { [Symbol.asyncIterator]: () => events };
}

/**
 * Fetch the history of a thread.
 * @param client - The client to use.
 * @param threadId - The ID of the thread to fetch the history of.
 * @param options - The options to use.
 * @returns The history of the thread.
 */
function fetchHistory<StateType extends Record<string, unknown>>(
  client: Client,
  threadId: string,
  options?: { limit?: boolean | number; select?: ThreadStateSelectField[] }
) {
  const select = options?.select;
  if (options?.limit === false) {
    const state =
      select == null
        ? client.threads.getState<StateType>(threadId)
        : client.threads.getState<StateType>(threadId, undefined, { select });
    return state.then((state) => {
      if (state.checkpoint == null) return [];
      return [state];
    });
  }

  const limit = typeof options?.limit === "number" ? options.limit : 10;
  return client.threads.getHistory<StateType>(
    threadId,
    select == null ? { limit } : { limit, select }
  );
}

/**
 * Resolve the run metadata storage.
 * @param reconnectOnMount - The reconnect on mount option.
 * @returns The run metadata storage.
 */
function resolveRunMetadataStorage(
  reconnectOnMount: boolean | (() => RunMetadataStorage) | undefined
): RunMetadataStorage | null {
  if (typeof globalThis.window === "undefined") return null;
  if (reconnectOnMount === true) return globalThis.window.sessionStorage;
  if (typeof reconnectOnMount === "function") return reconnectOnMount();
  return null;
}

/**
 * Resolve the callback stream modes.
 * @param options - The options to use.
 * @returns The callback stream modes.
 */
function resolveCallbackStreamModes<
  S extends Record<string, unknown>,
  B extends BagTemplate,
>(options: AnyStreamOptions<S, B>): StreamMode[] {
  const modes: StreamMode[] = [];
  if (options.onUpdateEvent) modes.push("updates");
  if (options.onCustomEvent) modes.push("custom");
  if (options.onCheckpointEvent) modes.push("checkpoints");
  if (options.onTaskEvent) modes.push("tasks");
  if ("onDebugEvent" in options && options.onDebugEvent) modes.push("debug");
  if ("onLangChainEvent" in options && options.onLangChainEvent)
    modes.push("events");
  return modes;
}

/**
 * Callbacks for resolving dynamic/reactive option values.
 * Framework adapters provide implementations that unwrap reactive primitives.
 */
export interface OrchestratorAccessors {
  getClient(): Client;
  getAssistantId(): string;
  getMessagesKey(): string;
}

/** Why a run's stream ended, as {@link StreamOrchestratorOptions.onRunEnd} gets it. */
export type RunEndReason = "success" | "error" | "interrupt" | "stopped";

/**
 * Options of {@link StreamOrchestrator}: the stream options, plus the run
 * behavior that framework bindings can turn on.
 */
export type StreamOrchestratorOptions<
  StateType extends Record<string, unknown> = Record<string, unknown>,
  Bag extends BagTemplate = BagTemplate,
> = AnyStreamOptions<StateType, Bag> &
  StreamReconnectOptions & {
    /**
     * Runs outlive their tab, unless this is `false`. They are created with
     * `streamResumable` and `onDisconnect: "continue"`, each thread load joins
     * the thread's running run from the checkpoint the load showed, whichever
     * tab started it, and {@link StreamOrchestrator.stop} cancels the run on
     * the server.
     */
    durableRuns?: boolean;

    /**
     * Called when the stream of each run this orchestrator streams ends, and
     * without a `runId` for a submit stopped before its run's id came.
     */
    onRunEnd?: (run: { runId?: string; reason: RunEndReason }) => void;

    /** Idle-reconnect policy for run streams, as `client.runs.stream` takes it. */
    streamIdleReconnect?: IdleReconnectMode;

    /**
     * Where a submit made during a run waits: `"server"` (the default)
     * creates the run in the server's queue, `"local"` keeps it here and
     * sends it once the engine is idle.
     */
    queue?: "server" | "local";

    /**
     * Stream each subagent only to the scopes acquired for it
     * ({@link StreamOrchestrator.scopes}), not with its run, and keep its
     * messages out of the main conversation, as `filterSubagentMessages`
     * does. Runs then stream subgraphs unless a submit says otherwise, and on
     * a server that filters by namespace (`/info` flags `stream_namespaces`
     * and `stream_lifecycle`) a run's stream carries the main conversation
     * and the subagents' lifecycle events. Read a subagent's messages from
     * its scope: on such a server `subagents` has its status and result only.
     */
    scopedSubagents?: boolean;

    /**
     * Show a submit's input at once, unless this is `false`: its messages,
     * with ids minted for the ones without, and its other keys. The run's
     * `values` then replace them. A submit with its own `optimisticValues`
     * shows only those.
     */
    optimistic?: boolean;

    /**
     * Follow the thread's `lifecycle` stream between
     * {@link StreamOrchestrator.activate} and dispose, unless this is
     * `false`: a run started elsewhere (another tab, a cron) is joined, a run
     * that ended elsewhere reads the state again, and interrupts answered
     * elsewhere are hidden. It pauses while a run streams here, while the
     * queue holds runs and while the page is hidden, and stays off on a
     * server without a thread stream.
     */
    watchThread?: boolean;

    /**
     * The root `values` keys to load and show. The thread load asks for only
     * these and the messages key, with the thread-state fields the
     * orchestrator reads itself, and every root `values` shown (the head,
     * each history entry, a run's streamed values and a submit's optimistic
     * values) keeps only these, the messages key and `__interrupt__`, whether
     * or not the server honoured the `select`. `[]` keeps only the messages
     * key. Unset loads and shows the full state. Read once, at construction.
     * Subagent and subgraph scopes are not narrowed.
     */
    stateKeys?: readonly (keyof StateType & string)[];

    /**
     * Where thread reads are kept. Opening a thread it holds shows the states
     * last read at once, as a head no read has confirmed: its interrupts and
     * task errors stay hidden and its tool calls don't run until the thread's
     * load has read it again and looked for a running run. A read that fails
     * takes them off the screen and out of the cache, and a run that starts
     * on a thread takes it out until a read after the run.
     */
    threadCache?: ThreadCache;
  };

/** Options of {@link StreamOrchestrator.respond} and {@link StreamOrchestrator.respondAll}. */
export interface RespondOptions<
  ConfigurableType extends Record<string, unknown> = Record<string, unknown>,
> extends Pick<
  SubmitOptions<Record<string, unknown>, ConfigurableType>,
  "config" | "metadata" | "strictResume"
> {
  /** A state update applied with the answer. */
  update?: Command["update"];
  /** The node to go to next. */
  goto?: Command["goto"];
}

/**
 * What a thread load's two run lookups found: the run one of them joined,
 * which the other doesn't join again, and whether the lookup after the read
 * answered, which leaves the one sent with the read out of date. `held` is
 * the join the one sent with the read holds for `activate()`, which the
 * later one drops when it finds no run going.
 */
type RunLookups = {
  joined?: string;
  settled?: boolean;
  held?: () => void;
  earlyRuns?: Run[];
};

/**
 * Framework-agnostic orchestrator for LangGraph Platform streams.
 *
 * Encapsulates all business logic shared across React, Vue, Svelte, and Angular:
 * thread management, history fetching, stream lifecycle, queue management,
 * branching, subagent management, and auto-reconnect.
 *
 * Framework adapters subscribe to state changes via {@link subscribe} and
 * map the orchestrator's getters to framework-specific reactive primitives.
 */
export class StreamOrchestrator<
  StateType extends Record<string, unknown> = Record<string, unknown>,
  Bag extends BagTemplate = BagTemplate,
> implements StreamEngine<StateType, Bag> {
  readonly stream: StreamManager<StateType, Bag>;

  readonly messageManager: MessageTupleManager;

  readonly pendingRuns: PendingRunsTracker<
    StateType,
    SubmitOptions<StateType, GetConfigurableType<Bag>>
  >;

  readonly #options: StreamOrchestratorOptions<StateType, Bag>;

  readonly #accessors: OrchestratorAccessors;

  /** `stateKeys` with the messages key when the orchestrator was created. */
  readonly #stateKeys: StateKeys | undefined;

  readonly historyLimit: boolean | number;

  readonly #runMetadataStorage: RunMetadataStorage | null;

  readonly #durable: boolean;

  readonly #callbackStreamModes: StreamMode[];

  readonly #trackedStreamModes: StreamMode[] = [];

  #threadId: string | undefined;

  #threadIdStreaming: string | null = null;

  #history: UseStreamThread<StateType>;

  #branch: string = "";

  #submitting = false;

  #liveRuns = new Map<string, LiveRun>();

  /** The run being streamed, unless the app joined it: the run `stop()` cancels. */
  #streamingRunId: string | undefined;

  /** Pending while the create request of the run being submitted awaits its response. */
  #ownRun: Promise<string | undefined> | undefined;

  /** Aborted by `stop()` to cancel the own run being streamed once its id arrives. */
  #stopOwnRun: AbortController | undefined;

  /** Settles once the last submit queued on the server is created, or not. */
  #queueing: Promise<void> = Promise.resolve();

  /** Bumped when the queue is emptied, which drops the submits still waiting to join it. */
  #queueDrops = 0;

  /** Submits queued on the server whose run isn't created yet. */
  #queueCreates = 0;

  /** Settles once the last run streamed here has called `onRunEnd`. */
  #runEnd: Promise<void> = Promise.resolve();

  /**
   * The read after a joined run that showed its input. Only it tells whether
   * the run kept that input, and a run that begins before it lands drops it.
   */
  #inputRead: Promise<unknown> | undefined;

  #hydration: Promise<void> = Promise.resolve();

  /**
   * The thread load in flight: the head shown when it began, and the stream
   * epoch and whether a stream ran then.
   */
  #load:
    | { shownBefore: string | undefined; epoch: number; idle: boolean }
    | undefined;

  #startingJoins = 0;

  #pendingDispose: object | undefined;

  /**
   * Threads the server doesn't have yet: one a read found missing, or one a
   * submit made the id of. The next run on one creates it.
   */
  #missingThreads = new Set<string>();

  /** Subagent namespace lookups in flight on the current thread, by tool call id. */
  #namespaceLookups = new Map<string, Promise<string[] | undefined>>();

  /** Lookups waiting for a run to start their subagent. dispose() ends them. */
  #namespaceWaits = new Set<() => void>();

  /** Interrupts answered by a run that hasn't ended yet. */
  #answered = new Set<string>();

  #interruptNamespaces = new Map<string, string[]>();

  #listeners = new Set<() => void>();

  #version = 0;

  #streamUnsub: (() => void) | null = null;

  #queueUnsub: (() => void) | null = null;

  #disposed = false;

  #handledHeadlessToolInterruptIds = new Set<string>();

  /**
   * Headless tool calls the page runs, until the run that resumes them, with
   * `command`, starts.
   */
  #headlessRuns = new Set<{
    threadId: string | undefined;
    command?: unknown;
  }>();

  /** Forgets the headless tool calls a run with `command` resumes. */
  #forgetHeadlessRun(command: unknown): boolean {
    let forgotten = false;
    for (const batch of this.#headlessRuns) {
      if (command != null && batch.command === command) {
        this.#headlessRuns.delete(batch);
        forgotten = true;
      }
    }
    return forgotten;
  }

  readonly #channels = new ChannelListeners();

  /** Subgraph scopes, such as subagent panels, that stream while held. */
  readonly scopes: ScopeRegistry;

  #active = false;

  /**
   * What a load found before the first {@link activate}, done when it comes:
   * bindings create engines during a render, and one from a render that
   * never commits must not join runs or run tools. The running run's join,
   * and the head whose tool calls to run. A stream the engine starts first
   * supersedes them.
   */
  #heldJoin: (() => void) | undefined;

  #heldTools: ThreadState<StateType> | undefined;

  #watch: { threadId: string; controller: AbortController } | undefined;

  /** States shown from `threadCache` that no read has replaced yet. */
  #cachedShown: ThreadState<StateType>[] | undefined;

  #runStarts = 0;

  /** Where the current thread's watcher resumes. */
  #watchCursor: { lastEventId?: string } = {};

  /** The server answered the watcher with a 404: it has no thread stream. */
  #watchOff = false;

  /** A thread whose watcher the server refused with another 4xx. */
  #watchRefused: string | undefined;

  /**
   * A thread a read found or this orchestrator created. A 404 on another
   * thread's stream may only mean that thread doesn't exist yet.
   */
  #threadExists: string | undefined;

  /** The runs seen on the current thread, so a replayed event is handled once. */
  #threadRuns = new Map<string, "running" | "ended">();

  /** Interrupt ids answered by runs started elsewhere, by run. */
  #answeredBy = new Map<string, string[]>();

  /**
   * Queued runs a thread load listed, which another client may have queued,
   * as the list returned them.
   */
  #listedRuns = new Map<string, Run>();

  /** The input queued runs were sent with, its messages with ids. */
  #queuedInputs = new WeakMap<object, unknown>();

  #newTurnAfter: string | undefined;

  /** A run that begins a new turn waits for its thread's load. */
  #turnAwaitsLoad = false;

  #onVisibilityChange = () => {
    const closed = this.#watch == null;
    this.#syncWatcher();
    // A thread stream opened without an event id starts live, so only a read
    // shows what ran while the page was hidden, as after a gap.
    if (
      closed &&
      this.#watch != null &&
      this.#watchCursor.lastEventId == null
    ) {
      this.#onThreadEvent(this.#watch.threadId, "gap", null);
    }
  };

  readonly #metadata = new MessageMetadataTracker();

  /** How many trackers want the fork points of all shown messages. */
  #forkWantsAll = 0;

  /** How many trackers want each message's fork point. */
  readonly #forkWanted = new Map<string, number>();

  #forkPlacingQueued = false;

  /** Messages a read-back placed or gave up on, so none is read for twice. */
  #forkDecided = new Set<string>();

  /** Checkpoints a read-back read the steps of, where the next one stops. */
  readonly #forkSeen = new Set<string>();

  #forkRead: AbortController | undefined;

  /**
   * The read after a run that shows what the run streamed until it lands,
   * `true` from when the run's end plans it until it starts. Fork points wait
   * for it: a message the run streamed can have an id the server never saved,
   * which only the messages of whole checkpoints would rule out.
   */
  #backgroundRead: Promise<unknown> | true | undefined;

  /**
   * Create a new StreamOrchestrator.
   *
   * @param options - Configuration options for the stream, including callbacks,
   *   throttle settings, reconnect behaviour, and subagent filters.
   * @param accessors - Framework-specific accessors that resolve reactive
   *   primitives (client, assistant ID, messages key) at call time.
   */
  constructor(
    options: StreamOrchestratorOptions<StateType, Bag>,
    accessors: OrchestratorAccessors
  ) {
    this.#accessors = accessors;
    this.#stateKeys = stateKeysOf(
      options.stateKeys,
      accessors.getMessagesKey()
    );
    // Scoped subagents keep their messages out of the main conversation.
    this.#options = {
      ...options,
      ...(options.scopedSubagents ? { filterSubagentMessages: true } : {}),
      ...(options.initialValues != null
        ? {
            initialValues: pickKeys(
              options.initialValues,
              this.#stateKeys?.kept
            ),
          }
        : {}),
    };

    this.#runMetadataStorage = resolveRunMetadataStorage(
      options.reconnectOnMount
    );
    this.#durable = options.durableRuns !== false;
    this.#callbackStreamModes = resolveCallbackStreamModes(options);

    this.historyLimit =
      typeof options.fetchStateHistory === "object" &&
      options.fetchStateHistory != null
        ? (options.fetchStateHistory.limit ?? false)
        : (options.fetchStateHistory ?? false);

    this.messageManager = new MessageTupleManager();
    this.stream = new StreamManager<StateType, Bag>(this.messageManager, {
      throttle: options.throttle ?? false,
      subagentToolNames: options.subagentToolNames,
      filterSubagentMessages: this.#options.filterSubagentMessages,
      toMessage: options.toMessage ?? toMessageClass,
      keepKeys: this.#stateKeys?.kept,
    });

    this.scopes = new ScopeRegistry({
      client: () => this.#accessors.getClient(),
      threadId: () => this.#threadId,
      messagesKey: () => this.#accessors.getMessagesKey(),
      reconnectOptions: () => this.#reconnectOptions(),
      canFilter: () => this.#canFilter(),
      rootMessageIds: () =>
        new Set(this.messages.flatMap((message) => message.id ?? [])),
      finished: (namespace) =>
        [...this.stream.getSubagents().values()].some(
          (subagent) =>
            subagent.namespace.join("|") === namespace &&
            (subagent.status === "complete" || subagent.status === "error")
        ),
      onEvent: (event, data) => this.#channels.emit(event, data),
      acquired: () => {
        if (!this.#options.scopedSubagents) return;
        const client = this.#accessors.getClient();
        void serverInfo(client).then((info) => warnInterim(client, info));
      },
    });

    this.pendingRuns = new PendingRunsTracker<
      StateType,
      SubmitOptions<StateType, GetConfigurableType<Bag>>
    >();

    this.#threadId = undefined;
    this.#history = {
      data: undefined,
      error: undefined,
      isLoading: false,
      mutate: this.#mutate,
    };

    this.#streamUnsub = this.stream.subscribe(() => {
      this.#flushPendingHeadlessToolInterrupts(
        this.stream.values as Record<string, unknown> | null
      );
      this.#notify();
    });

    this.#queueUnsub = this.pendingRuns.subscribe(() => {
      this.#notify();
    });
  }

  /**
   * Register a listener that is called whenever the orchestrator's internal
   * state changes (stream updates, queue changes, history mutations, etc.).
   *
   * @param listener - Callback invoked on every state change.
   * @returns An unsubscribe function that removes the listener.
   */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Return the current version number, incremented on every state change.
   * Useful as a React `useSyncExternalStore` snapshot.
   *
   * @returns The current monotonically increasing version counter.
   */
  getSnapshot(): number {
    return this.#version;
  }

  /**
   * Increment the version counter and invoke all registered listeners.
   * No-op if the orchestrator has been disposed.
   */
  #notify(): void {
    if (this.#disposed) return;
    this.#syncWatcher();
    this.#placeForkPoints();
    this.#version += 1;
    for (const listener of this.#listeners) {
      listener();
    }
  }

  /**
   * The current thread ID, or `undefined` if no thread is active.
   */
  get threadId(): string | undefined {
    return this.#threadId;
  }

  /**
   * Update thread ID from an external source (e.g. reactive prop change).
   * Clears the current stream and triggers a history fetch.
   * @param newId - The new thread ID to set.
   * @returns The new thread ID.
   */
  setThreadId(newId: string | undefined): void {
    if (newId === this.#threadId) return;
    this.#threadId = newId;
    this.#clearThreadState();
    this.#fetchHistoryForThread(newId);
    this.#notify();
  }

  /**
   * Update the thread ID from within a submit flow. Sets both the
   * streaming and canonical thread IDs, fires the `onThreadId` callback,
   * and notifies listeners. The thread exists once the submit's run does.
   *
   * @param newId - The id the submit made for its new thread.
   */
  #setThreadIdFromSubmit(newId: string): void {
    this.#threadIdStreaming = newId;
    this.#threadId = newId;
    this.#handledHeadlessToolInterruptIds.clear();
    this.#options.onThreadId?.(newId);
    this.#notify();
  }

  #dropHeld(): void {
    this.#heldJoin = undefined;
    this.#heldTools = undefined;
  }

  #clearThreadState(): void {
    this.#dropHeld();
    this.#branch = "";
    this.#namespaceLookups.clear();
    this.scopes.clear();
    this.#handledHeadlessToolInterruptIds.clear();
    this.#answered.clear();
    this.#interruptNamespaces.clear();
    this.#threadRuns.clear();
    this.#answeredBy.clear();
    this.#newTurnAfter = undefined;
    this.#watchCursor = {};
    this.#metadata.reset();
    this.#forkRead?.abort();
    this.#forkRead = undefined;
    this.#backgroundRead = undefined;
    this.#forkDecided.clear();
    this.#forkSeen.clear();
    this.stream.clear();
  }

  #fetchHistoryForThread(threadId: string | undefined): void {
    if (
      this.#threadIdStreaming != null &&
      this.#threadIdStreaming === threadId
    ) {
      return;
    }

    if (threadId != null) {
      this.#history = {
        data: undefined,
        error: undefined,
        isLoading: true,
        mutate: this.#mutate,
      };
      this.#notify();
      const cached = this.#options.threadCache?.get<StateType>(
        this.#cacheKey(threadId)
      );
      const lookups: RunLookups = {};
      const running = this.#startEarlyLookup(threadId, lookups);
      const read = this.#mutate(
        threadId,
        {
          onRead: (states) => {
            if (lookups.earlyRuns != null) {
              this.#applyEarlyJoin(
                threadId,
                states,
                lookups,
                lookups.earlyRuns,
                false
              );
            }
          },
        },
        cached
      );
      if (running != null) {
        void Promise.all([read, running]).then(([states, runs]) => {
          this.#applyEarlyJoin(threadId, states, lookups, runs, true);
        });
      }
      this.#startLoad(
        read.then((states) => this.#joinActiveRun(threadId, states, lookups))
      );
      if (cached != null) {
        this.#cachedShown = cached;
        this.#history = { ...this.#history, data: cached };
        this.#notify();
      }
    } else {
      this.#history = {
        data: undefined,
        error: undefined,
        isLoading: false,
        mutate: this.#mutate,
      };
      this.#startLoad(Promise.resolve());
      this.#notify();
    }
  }

  /** Makes `load` the thread's load: {@link hydrationPromise} until it settles. */
  #startLoad(load: Promise<void>): void {
    const current = {
      // The head on screen, unless an earlier load still has it in doubt.
      shownBefore: this.#unconfirmedHead()
        ? this.#load?.shownBefore
        : this.#headId(),
      epoch: this.stream.epoch,
      idle: !this.stream.isLoading,
    };
    this.#load = current;
    this.#hydration = load.finally(() => {
      if (this.#load !== current) return;
      this.#load = undefined;
      // No stream ran during the load, so no run has answered its calls since.
      if (current.idle && this.stream.epoch === current.epoch) {
        const head = this.#history.data?.at(0);
        if (this.#active) this.#flushHeadToolCalls(head);
        else this.#heldTools = head;
      }
      this.#notify();
    });
  }

  /**
   * The head shown came from a thread load that hasn't ruled out a run still
   * going on it, so its `next` and interrupts may be that run's. The head
   * shown when the load began stays trusted, and a stream begun since then
   * reads its own head. A head from the cache stays in doubt until a read
   * replaces it, also once such a stream has ended.
   */
  #unconfirmedHead(): boolean {
    if (this.#showsCached()) return true;
    const load = this.#load;
    return (
      load != null &&
      load.epoch === this.stream.epoch &&
      this.#headId() !== load.shownBefore
    );
  }

  #showsCached(): boolean {
    return (
      this.#cachedShown != null && this.#history.data === this.#cachedShown
    );
  }

  #headId(): string | undefined {
    return (
      this.branchContext.threadHead?.checkpoint?.checkpoint_id ?? undefined
    );
  }

  /**
   * Looks for the thread's running run while its state is read, and joins it
   * once both answer, a round trip before {@link #joinActiveRun} would. Only
   * that later lookup can tell no run is going: the thread watcher opens as
   * the read lands and misses runs that started before it, so a lookup sent
   * with the read can miss one started during it. Both can answer before
   * {@link activate}, since bindings start the load during a render: the
   * join is then held for it, as the later lookup holds its own.
   */
  #startEarlyLookup(
    threadId: string,
    lookups: RunLookups
  ): Promise<Run[] | undefined> | undefined {
    if (!this.#durable || this.#missingThreads.has(threadId)) return undefined;
    return this.#listRuns(threadId, {
      status: "running",
      limit: 1,
      select: RUNNING_RUN_SELECT,
    }).then((runs) => {
      lookups.earlyRuns = runs ?? [];
      return runs;
    });
  }

  #applyEarlyJoin(
    threadId: string,
    states: ThreadState<StateType>[] | undefined,
    lookups: RunLookups,
    runs: Run[] | undefined,
    notifyOnHold: boolean
  ): void {
    const run = runs?.at(0);
    if (
      run == null ||
      lookups.settled ||
      run.run_id === lookups.joined ||
      states == null ||
      threadId !== this.#threadId ||
      this.#missingThreads.has(threadId)
    ) {
      return;
    }
    lookups.joined = run.run_id;
    const join = () => {
      lookups.held = undefined;
      void this.#joinFound(run, states.at(0));
    };
    if (this.#active) {
      join();
    } else {
      lookups.held = join;
      this.#heldJoin = join;
      if (notifyOnHold) this.#notify();
    }
  }

  /** Joins a run a thread load found, from the head it read. */
  #joinFound(
    run: Run,
    head: ThreadState<StateType> | undefined
  ): Promise<void> {
    return this.#join(
      run.run_id,
      "-1",
      { checkpointId: head?.checkpoint?.checkpoint_id ?? undefined },
      true,
      run
    );
  }

  /**
   * The thread's runs, or `undefined` when the list fails or takes over 10 s:
   * a lookup that hangs would hold the load, and with it the head's
   * interrupts, for good. Not AbortSignal.timeout, which React Native lacks.
   */
  async #listRuns(
    threadId: string,
    query: { status: RunStatus; limit: number; select?: RunSelectField[] }
  ): Promise<Run[] | undefined> {
    const lookup = new AbortController();
    const timer = setTimeout(() => lookup.abort(), 10_000);
    try {
      return await this.#accessors
        .getClient()
        .runs.list(threadId, { ...query, signal: lookup.signal });
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async #joinActiveRun(
    threadId: string,
    states: ThreadState<StateType>[] | undefined,
    lookups: RunLookups = {}
  ): Promise<void> {
    if (
      !this.#durable ||
      states == null ||
      threadId !== this.#threadId ||
      this.#missingThreads.has(threadId)
    ) {
      return;
    }
    const [runs, pending] = await Promise.all([
      this.#listRuns(threadId, {
        status: "running",
        limit: 1,
        select: RUNNING_RUN_SELECT,
      }),
      this.#options.queue === "local"
        ? undefined
        : this.#listRuns(threadId, {
            status: "pending",
            limit: 100,
            select: ["run_id", "kwargs", "created_at"],
          }),
    ]);
    lookups.settled = true;
    if (threadId !== this.#threadId) return;
    if (pending != null) this.#queueListedRuns(pending);
    if (runs == null) return;
    const head = states.at(0);
    const run = runs.at(0);
    if (run != null && run.run_id !== lookups.joined) {
      lookups.joined = run.run_id;
      // The queue drains when this join ends.
      const join = () => void this.#joinFound(run, head);
      if (this.#active) join();
      else this.#heldJoin = join;
      return;
    }
    // The run the lookup sent with the read found has ended since.
    if (
      run == null &&
      lookups.held != null &&
      this.#heldJoin === lookups.held
    ) {
      this.#heldJoin = undefined;
      this.#notify();
    }
    if (run == null && hasPendingNodes(head) && !hasTaskInterrupts(head)) {
      // The read caught a run mid-step that has ended since, so it misses
      // the run's last steps.
      await this.#mutate(threadId, { quiet: true });
    }
    if (this.#active) this.#drainQueue();
  }

  /** Adds the server's queued runs this queue doesn't hold yet, oldest first. */
  #queueListedRuns(runs: Run[]): void {
    const queued = new Set(this.pendingRuns.entries.map((entry) => entry.id));
    const listed = runs
      .filter((run) => !queued.has(run.run_id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const run of listed) {
      const command = run.kwargs?.command as Command | undefined;
      const resume = command?.resume;
      if (resume != null && typeof resume === "object") {
        for (const id of Object.keys(resume)) this.#answered.add(id);
      }
      this.#listedRuns.set(run.run_id, run);
      this.pendingRuns.add({
        id: run.run_id,
        values: run.kwargs?.input as Partial<StateType> | null | undefined,
        options: command == null ? undefined : { command },
        createdAt: new Date(run.created_at),
      });
    }
  }

  /**
   * Reads the thread again. When idle, drops the values left from earlier
   * streams, so the read shows.
   */
  async #reload(
    threadId: string,
    readOptions: HistoryReadOptions<StateType> = {},
    rejoin = false
  ): Promise<void> {
    const states = await this.#mutate(threadId, readOptions);
    if (states == null || threadId !== this.#threadId) return;
    if (!this.isLoading) {
      // A failed message the reload still shows was saved after all, so its
      // fork point is read again.
      const unsaved = this.#metadata.unpersistedOptimisticIds();
      this.#metadata.forget(unsaved);
      for (const id of unsaved) this.#forkDecided.delete(id);
      this.stream.setStreamValues(null);
    }
    if (rejoin) await this.#joinActiveRun(threadId, states);
  }

  /**
   * The current thread history fetch state, including data, loading status,
   * error, and a {@link UseStreamThread.mutate | mutate} function to
   * manually re-fetch.
   */
  get historyData(): UseStreamThread<StateType> {
    return this.#history;
  }

  #mutate = async (
    mutateId?: string,
    readOptions: HistoryReadOptions<StateType> = {},
    cached?: ThreadState<StateType>[]
  ): Promise<ThreadState<StateType>[] | undefined> => {
    const tid = mutateId ?? this.#threadId;
    if (!tid) return undefined;
    const idle = !this.stream.isLoading;
    const epoch = this.stream.epoch;
    const cache = this.#options.threadCache;
    const cacheKey = this.#cacheKey(tid);
    // A read begun before the cache was cleared, as at a sign-out, stays out.
    const generation = cache?.generation;
    const runStarts = this.#runStarts;
    try {
      // Narrowed here too, for a server that ignores `select`.
      const fetched = pickKeysOfStates(
        await fetchHistory<StateType>(this.#accessors.getClient(), tid, {
          limit: this.historyLimit,
          select: this.#stateKeys?.select,
        }),
        this.#stateKeys?.kept
      );
      // A torn-down stream may still read with the client of a user who
      // left, and a read begun during a run, or before one began, misses some
      // of that run.
      if (
        !this.#disposed &&
        (idle || readOptions.afterRun) &&
        runStarts === this.#runStarts
      ) {
        cache?.set(cacheKey, fetched, generation);
      }
      const data = readOptions.map?.(fetched) ?? fetched;
      // The thread switched during the read; its own fetch fills the history.
      // A read after a run is stale once another run has begun, which may
      // already have read a newer head.
      if (
        tid !== this.#threadId ||
        (readOptions.afterRun && runStarts !== this.#runStarts)
      ) {
        return data;
      }
      this.#threadFound(tid);
      this.#history = {
        data,
        error: undefined,
        isLoading: false,
        mutate: this.#mutate,
      };
      // A read issued while a run streamed, or before one began, can show a
      // call that run answered, so `#finishRun` runs the calls in the head
      // read after a run. A load runs its head's calls when it ends, in
      // `#startLoad`, once it has ruled out such a run.
      if (idle && epoch === this.stream.epoch && !this.#unconfirmedHead()) {
        this.#flushHeadToolCalls(data?.at(0));
      }
      // Subagents are rebuilt from the messages once they're loaded. A
      // binding asks when the load or the message count changes, and for a
      // thread shown from the cache, or read after a run that already
      // ended, neither may change as the read lands.
      if (cached != null || readOptions.afterRun) {
        this.reconstructSubagentsIfNeeded();
      }
      readOptions.onRead?.(data);
      this.#notify();
      return data;
    } catch (err) {
      cache?.delete(cacheKey);
      if (tid !== this.#threadId || readOptions.quiet) return undefined;
      // An id the app minted before its thread exists, or a deleted thread's.
      if ((err as { status?: unknown } | null)?.status === 404) {
        this.#missingThreads.add(tid);
        this.#history = {
          data: [],
          error: undefined,
          isLoading: false,
          mutate: this.#mutate,
        };
        this.#notify();
        return [];
      }
      this.#history = {
        ...this.#history,
        // No read confirmed what the cache shows, also when access was lost.
        ...(this.#showsCached() ? { data: undefined } : {}),
        error: err,
        isLoading: false,
      };
      this.#notify();
      this.#options.onError?.(err, undefined);
      return undefined;
    }
  };

  /** Engines that read other `stateKeys` or history keep their reads apart. */
  #cacheKey(threadId: string): string {
    return [
      threadId,
      String(this.historyLimit),
      ...(this.#stateKeys?.select ?? []),
    ].join(" ");
  }

  /** What the cache holds of a thread is out of date once a run begins on it. */
  #runStarted(threadId: string | null | undefined): void {
    this.#runStarts += 1;
    if (threadId != null) {
      this.#options.threadCache?.delete(this.#cacheKey(threadId));
    }
  }

  /**
   * Sets {@link newTurnAfter} for the run starting now: a run with `input`
   * begins a new turn after the last message shown. A joined run may have
   * saved that input already, which only the ids of its messages tell.
   */
  #startTurn(input: unknown, joined: boolean): void {
    const after = this.#lastMessageBefore(input, joined);
    if (after === this.#newTurnAfter) return;
    this.#newTurnAfter = after;
    // The run's start already notified, with the last run's value.
    this.#notify();
  }

  #lastMessageBefore(input: unknown, joined: boolean): string | undefined {
    if (input == null) return undefined;
    const shown = this.#getMessages(this.values);
    if (joined) {
      const ids = inputMessageIds(input, this.#accessors.getMessagesKey());
      if (ids.size === 0 || shown.some(({ id }) => id != null && ids.has(id))) {
        return undefined;
      }
    }
    return shown.at(-1)?.id ?? undefined;
  }

  /**
   * The messages of a joined run's input when nothing shown holds them yet:
   * the head shown is not one the run wrote, and no message shown has the id
   * of one of them. A run that streams no `values` shows its input only from
   * the read after it otherwise.
   */
  #unshownInput(
    runId: string,
    input: unknown
  ): PreparedOptimisticInput | undefined {
    const prepared = prepareSubmitInput(
      input,
      this.#accessors.getMessagesKey()
    );
    if (prepared == null || prepared.optimisticMessages.length === 0) {
      return undefined;
    }
    const head = this.#history.data?.at(0)?.metadata as
      | { run_id?: unknown }
      | null
      | undefined;
    if (head?.run_id === runId) return undefined;
    const ids = inputMessageIds(input, this.#accessors.getMessagesKey());
    const shown = this.#getMessages(this.values);
    if (shown.some(({ id }) => id != null && ids.has(id))) return undefined;
    return prepared;
  }

  /**
   * Shows a joined run's input after the messages shown, until the run's
   * `values` or the read after it replace it.
   */
  #showJoinedInput(input: PreparedOptimisticInput): void {
    this.stream.setStreamValues(() =>
      runStartValues(
        { ...this.historyValues, ...this.stream.values },
        { ...input, extraValues: {} },
        undefined,
        {
          get: (values) => this.#getMessages(values),
          set: (values, messages) => this.#setMessages(values, messages),
        }
      )
    );
  }

  /**
   * Calls an `onFinish` that takes no state. What it throws comes back, to
   * throw once the read after the run is done: the run still ends as an
   * error, and the read still shows the head.
   */
  #finishWithoutState(
    callbackMeta: RunCallbackMeta | undefined
  ): { error: unknown } | undefined {
    const { onFinish } = this.#options;
    if (onFinish == null || onFinishRequiresThreadState(onFinish)) {
      return undefined;
    }
    try {
      onFinish(undefined as unknown as ThreadState<StateType>, callbackMeta);
      return undefined;
    } catch (error) {
      return { error };
    }
  }

  /** The read after a run that succeeded. */
  #planEndRead(refetch: boolean, streamedValues: boolean): RunEndRead {
    return runEndRead(this.branchContext.threadHead, {
      refetch,
      streamedValues,
      queued: this.pendingRuns.size > 0 || this.#queueCreates > 0,
    });
  }

  /**
   * Makes the read after a run that waits for it, and calls an `onFinish`
   * that takes the state with the head. Returns null when the head was read,
   * which clears the run's streamed values so the head shows.
   */
  async #finishRun(
    threadId: string | undefined,
    read: RunEndRead,
    callbackMeta: RunCallbackMeta | undefined
  ): Promise<null | undefined> {
    if ((read !== "await" && read !== "await-quiet") || !threadId) {
      return undefined;
    }
    const lastHead = (
      await this.#mutate(threadId, {
        quiet: read === "await-quiet",
        afterRun: true,
      })
    )?.at(0);
    if (lastHead == null) return undefined;
    // The read can land after a thread switch, and a resume goes to the
    // current thread.
    if (threadId === this.#threadId) this.#flushHeadToolCalls(lastHead);
    const { onFinish } = this.#options;
    if (onFinishRequiresThreadState(onFinish)) {
      onFinish?.(lastHead, callbackMeta);
    }
    return null;
  }

  /**
   * Reads the head after a run whose read goes in the background, and shows
   * it in place of what the run streamed, unless a stop has changed that
   * since. A run begun or a thread switched to meanwhile keeps what shows.
   */
  #readInBackground(threadId: string): Promise<unknown> {
    const shown = this.stream.values;
    const read = this.#mutate(threadId, {
      quiet: true,
      afterRun: true,
      onRead: (states) => {
        if (states.length > 0 && this.stream.values === shown) {
          this.stream.setStreamValues(null);
        }
      },
    });
    if (threadId !== this.#threadId) return read;
    this.#backgroundRead = read;
    const landed = () => {
      if (this.#backgroundRead !== read) return;
      this.#backgroundRead = undefined;
      this.#placeForkPoints();
    };
    void readOrTimeout(read).then(landed);
    return read;
  }

  /**
   * Trigger initial history fetch for the current thread ID.
   * Should be called once after construction when the initial threadId is known.
   */
  initThreadId(threadId: string | undefined): void {
    this.#threadId = threadId;
    this.#handledHeadlessToolInterruptIds.clear();
    this.#fetchHistoryForThread(threadId);
  }

  /**
   * The currently active branch identifier. An empty string represents
   * the main (default) branch.
   */
  get branch(): string {
    return this.#branch;
  }

  /**
   * Set the active branch and notify listeners if the value changed.
   *
   * @param value - The branch identifier to switch to.
   */
  setBranch(value: string): void {
    if (value === this.#branch) return;
    this.#branch = value;
    this.#notify();
  }

  /**
   * Derived branch context computed from the current branch and thread
   * history. Contains the thread head, branch tree, and checkpoint-to-branch
   * mapping for the active branch.
   */
  get branchContext() {
    return getBranchContext(this.#branch, this.#history.data ?? undefined);
  }

  #getMessages(value: StateType): Message[] {
    const messagesKey = this.#accessors.getMessagesKey();
    return Array.isArray(value[messagesKey]) ? value[messagesKey] : [];
  }

  #setMessages(current: StateType, messages: Message[]): StateType {
    const messagesKey = this.#accessors.getMessagesKey();
    return { ...current, [messagesKey]: messages };
  }

  /**
   * The state values from the thread head of the current branch history,
   * falling back to {@link AnyStreamOptions.initialValues | initialValues}
   * or an empty object.
   */
  get historyValues(): StateType {
    return (
      this.branchContext.threadHead?.values ??
      this.#options.initialValues ??
      ({} as StateType)
    );
  }

  /**
   * The error from the last task in the thread head, if any. A structured
   * error, saved as a JSON string or as an object, becomes a
   * {@link StreamError}.
   */
  get historyError(): unknown {
    // A cached head's error may be one a later run cleared.
    if (this.#showsCached()) return undefined;
    const error: unknown = this.branchContext.threadHead?.tasks?.at(-1)?.error;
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
  }

  /**
   * The latest state values received from the active stream, or `null` if
   * no stream is running or no values have been received yet.
   */
  get streamValues(): StateType | null {
    return this.stream.values;
  }

  /**
   * The error from the active stream, if one occurred during streaming.
   */
  get streamError(): unknown {
    return this.stream.error;
  }

  /**
   * The merged state values, preferring live stream values over history.
   * This is the primary way to read the current thread state.
   */
  get values(): StateType {
    return this.stream.values ?? this.historyValues;
  }

  /**
   * The first available error from the stream, history, or thread fetch.
   * Returns `undefined` when no error is present.
   */
  get error(): unknown {
    return this.stream.error ?? this.historyError ?? this.#history.error;
  }

  /**
   * Whether the stream is currently active and receiving events, or a load
   * found a running run that the first {@link activate} joins, or a run
   * resuming a headless tool call is being queued.
   */
  get isLoading(): boolean {
    return (
      this.stream.isLoading ||
      this.#startingJoins > 0 ||
      this.#heldJoin != null ||
      [...this.#headlessRuns].some(
        ({ threadId, command }) =>
          command != null && threadId === this.#threadId
      )
    );
  }

  /**
   * Whether a run may still be going on the head shown: a thread load hasn't
   * ruled one out yet, or the head came from the `threadCache`. Its
   * interrupts stay hidden meanwhile.
   */
  get headUnconfirmed(): boolean {
    return this.#unconfirmedHead();
  }

  /**
   * Whether the page runs headless tools whose results resume the thread's
   * run, from when it takes their calls, or a load holds them for
   * {@link activate}, until that run starts. It and {@link isLoading} are
   * never both false in between.
   */
  get runsHeadlessTools(): boolean {
    const held = (this.#options.tools?.length && this.#heldTools?.tasks) || [];
    return (
      [...this.#headlessRuns].some(
        ({ threadId }) => threadId === this.#threadId
      ) ||
      held.some((task) =>
        task.interrupts?.some(({ value }) => isHeadlessToolInterrupt(value))
      )
    );
  }

  /**
   * The id of the last message shown when the streaming run started a new
   * turn, if that turn's input didn't show then. The run can't answer a tool
   * call up to there.
   */
  get newTurnAfter(): string | undefined {
    if (!this.stream.isLoading) return undefined;
    return this.#turnAwaitsLoad
      ? (this.#getMessages(this.values).at(-1)?.id ?? undefined)
      : this.#newTurnAfter;
  }

  /**
   * The messages array extracted from the current {@link values} using the
   * configured messages key.
   */
  get messages(): Message[] {
    return this.#getMessages(this.values);
  }

  /**
   * The current messages converted to LangChain {@link BaseMessage} instances.
   * Automatically tracks the `"messages-tuple"` stream mode.
   */
  get messageInstances(): BaseMessage[] {
    this.trackStreamMode("messages-tuple");
    return ensureMessageInstances(this.messages) as BaseMessage[];
  }

  /**
   * All tool calls with their corresponding results extracted from
   * the current messages. Automatically tracks the `"messages-tuple"`
   * stream mode.
   */
  get toolCalls() {
    this.trackStreamMode("messages-tuple");
    return getToolCallsWithResults(this.#getMessages(this.values));
  }

  /**
   * Get tool calls with results for a specific AI message.
   * Automatically tracks the `"messages-tuple"` stream mode.
   *
   * @param message - The AI message to extract tool calls from.
   * @returns Tool calls whose AI message ID matches the given message.
   */
  getToolCalls(message: Message) {
    this.trackStreamMode("messages-tuple");
    const allToolCalls = getToolCallsWithResults(
      this.#getMessages(this.values)
    );
    return allToolCalls.filter((tc) => tc.aiMessage.id === message.id);
  }

  /**
   * All active interrupts for the current thread state.
   * Returns an empty array when the stream is loading, while a thread load
   * looks for a run still going, or when no interrupts are present. Falls
   * back to a `{ when: "breakpoint" }` sentinel when
   * there are pending next nodes but no explicit interrupt data.
   */
  get interrupts(): Interrupt<GetInterruptType<Bag>>[] {
    const fromValues = valuesInterrupts<GetInterruptType<Bag>>(this.values);
    if (fromValues != null) {
      return this.#visible(userFacingInterruptsFromValuesArray(fromValues));
    }

    if (this.isLoading || this.#unconfirmedHead()) return [];

    const allTasks = this.branchContext.threadHead?.tasks ?? [];
    const allInterrupts = allTasks.flatMap(taskInterrupts);

    const userFacing = userFacingInterruptsFromThreadTasks<
      GetInterruptType<Bag>
    >(allInterrupts as Interrupt<GetInterruptType<Bag>>[]);
    if (userFacing != null) return this.#visible(userFacing);

    const next = this.branchContext.threadHead?.next ?? [];
    if (!next.length || this.error != null) return [];
    return [{ when: "breakpoint" }];
  }

  /**
   * The single most relevant interrupt for the current thread state,
   * or `undefined` if no interrupt is active. Convenience accessor that
   * delegates to {@link extractInterrupts}.
   */
  get interrupt(): Interrupt<GetInterruptType<Bag>> | undefined {
    const interrupt = extractInterrupts<GetInterruptType<Bag>>(this.values, {
      isLoading: this.isLoading || this.#unconfirmedHead(),
      threadState: this.branchContext.threadHead,
      error: this.error,
    });
    return interrupt?.id != null && this.#answered.has(interrupt.id)
      ? undefined
      : interrupt;
  }

  #visible<T>(interrupts: Interrupt<T>[]): Interrupt<T>[] {
    return interrupts.flatMap((interrupt) => {
      if (interrupt.id == null) return [interrupt];
      if (this.#answered.has(interrupt.id)) return [];
      const namespace =
        this.#interruptNamespaces.get(interrupt.id) ??
        this.#subagentNamespaceOf(interrupt.id);
      return [
        namespace == null || interrupt.namespace != null
          ? interrupt
          : { ...interrupt, namespace },
      ];
    });
  }

  /**
   * A subagent that runs inside a tool call isn't a subgraph task, so the
   * thread's state lists its interrupts under that tool's task, with no
   * checkpoint namespace.
   */
  #subagentNamespaceOf(interruptId: string): string[] | undefined {
    const task = this.branchContext.threadHead?.tasks?.find((candidate) =>
      candidate.interrupts?.some(({ id }) => id === interruptId)
    );
    if (task == null) return undefined;
    const taskNamespace = `${task.name}:${task.id}`;
    for (const subagent of this.stream.getSubagents().values()) {
      if (subagent.namespace[0] === taskNamespace) return [taskNamespace];
    }
    return undefined;
  }

  /**
   * Flattened history messages as LangChain {@link BaseMessage} instances,
   * ordered chronologically across all branch checkpoints.
   *
   * @throws If `fetchStateHistory` was not enabled in the options.
   */
  get flatHistory() {
    if (this.historyLimit === false) {
      throw new Error(
        "`fetchStateHistory` must be set to `true` to use `history`"
      );
    }
    return ensureHistoryMessageInstances(
      this.branchContext.flatHistory,
      this.#accessors.getMessagesKey()
    );
  }

  /**
   * Whether the initial thread history is still being loaded and no data
   * is available yet. Returns `false` once the first fetch completes.
   */
  get isThreadLoading(): boolean {
    return this.#history.isLoading && this.#history.data == null;
  }

  /**
   * The full branch tree structure for the current thread history.
   *
   * @experimental This API may change in future releases.
   * @throws If `fetchStateHistory` was not enabled in the options.
   */
  get experimental_branchTree() {
    if (this.historyLimit === false) {
      throw new Error(
        "`fetchStateHistory` must be set to `true` to use `experimental_branchTree`"
      );
    }
    return this.branchContext.branchTree;
  }

  /**
   * A map of metadata entries for all messages, derived from history
   * and branch context. Used internally by {@link getMessagesMetadata}.
   */
  get messageMetadata() {
    return getMessagesMetadataMap({
      initialValues: this.#options.initialValues,
      history: this.#history.data,
      getMessages: (value: StateType) => this.#getMessages(value),
      branchContext: this.branchContext,
    });
  }

  /**
   * Look up metadata for a specific message, merging stream-time metadata
   * with history-derived metadata.
   *
   * @param message - The message to look up metadata for.
   * @param index - Optional positional index used as a fallback identifier.
   * @returns The merged metadata, or `undefined` if none is available.
   */
  getMessagesMetadata(
    message: Message,
    index?: number
  ): MessageMetadata<StateType> | undefined {
    const streamMetadata = this.messageManager.get(message.id)?.metadata;
    const historyMetadata = this.messageMetadata?.find(
      (m) => m.messageId === (message.id ?? index)
    );

    if (streamMetadata != null || historyMetadata != null) {
      return {
        ...historyMetadata,
        streamMetadata,
      } as MessageMetadata<StateType>;
    }

    return undefined;
  }

  /**
   * Each shown message's `parentCheckpointId`, the checkpoint to fork from to
   * edit it, while {@link trackMessageMetadata} holds, and each optimistic
   * message's `optimisticStatus`.
   */
  get messageMetadataStore(): StreamStore<MessageMetadataMap> {
    return this.#metadata.store;
  }

  /**
   * Places fork points in {@link messageMetadataStore} until the returned
   * release is called, as a `useMessageMetadata` hook does while mounted:
   * `messageId`'s, or else every shown message's. Whenever the engine is idle
   * with such messages not placed yet, it reads the thread's history from the
   * newest checkpoint down to one it read before, or, while every tracker
   * names a message, only as far as those messages need.
   */
  trackMessageMetadata(messageId?: string): () => void {
    this.#countForkWant(messageId, 1);
    // A hook per message tracks one id each in the same tick: one walk for
    // all of them, not one for the first and another for the rest.
    if (!this.#forkPlacingQueued) {
      this.#forkPlacingQueued = true;
      queueMicrotask(() => {
        this.#forkPlacingQueued = false;
        this.#placeForkPoints();
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#countForkWant(messageId, -1);
    };
  }

  #countForkWant(messageId: string | undefined, by: 1 | -1): void {
    if (messageId == null) {
      this.#forkWantsAll += by;
      return;
    }
    const count = (this.#forkWanted.get(messageId) ?? 0) + by;
    if (count === 0) this.#forkWanted.delete(messageId);
    else this.#forkWanted.set(messageId, count);
  }

  #placeForkPoints(): void {
    const threadId = this.#threadId;
    if (
      (this.#forkWantsAll === 0 && this.#forkWanted.size === 0) ||
      this.#disposed ||
      this.#forkRead != null ||
      this.#backgroundRead != null ||
      threadId == null ||
      this.isLoading ||
      this.#history.isLoading
    ) {
      return;
    }
    const shown = this.messages.flatMap(({ id }) => (id == null ? [] : [id]));
    const wantsAll = this.#forkWantsAll > 0;
    const targets = new Set(
      shown.filter(
        (id) =>
          !this.#forkDecided.has(id) && (wantsAll || this.#forkWanted.has(id))
      )
    );
    if (targets.size === 0) return;

    const client = this.#accessors.getClient();
    const read = new AbortController();
    this.#forkRead = read;
    void findForkPoints(
      ({ before, checkpoint, ...options }) =>
        client.threads.getHistory(threadId, {
          ...options,
          signal: read.signal,
          before:
            before == null
              ? undefined
              : { configurable: { checkpoint_id: before } },
          checkpoint:
            checkpoint == null ? undefined : { checkpoint_id: checkpoint },
        }),
      this.#accessors.getMessagesKey(),
      targets,
      {
        seen: this.#forkSeen,
        // The shown messages are a run's values, or else those of the shown
        // branch's head, which after `setBranch` isn't the newest checkpoint.
        head:
          this.stream.values == null
            ? (this.branchContext.threadHead?.checkpoint?.checkpoint_id ??
              undefined)
            : undefined,
        order: wantsAll ? undefined : shown,
      }
    ).then(
      ({ forkPoints, visited }) => {
        // A thread switch dropped the read.
        if (this.#forkRead !== read) return;
        this.#forkRead = undefined;
        for (const id of targets) this.#forkDecided.add(id);
        for (const id of visited) this.#forkSeen.add(id);
        this.#metadata.recordForkPoints(forkPoints);
        // Messages may have come while it read.
        this.#placeForkPoints();
      },
      () => {
        // A failed read waits for the next change instead of retrying at once.
        if (this.#forkRead === read) this.#forkRead = undefined;
      }
    );
  }

  /**
   * The list of pending run entries currently waiting in the queue.
   */
  get queueEntries() {
    return this.pendingRuns.entries;
  }

  /**
   * The number of pending runs in the queue.
   */
  get queueSize() {
    return this.pendingRuns.size;
  }

  /**
   * Cancel and remove a specific pending run from the queue.
   * If the run exists and a thread is active, the run is also cancelled
   * on the server.
   *
   * @param id - The run ID to cancel.
   * @returns `true` if the run was found and removed, `false` otherwise.
   */
  async cancelQueueItem(id: string): Promise<boolean> {
    const entry = this.pendingRuns.entries.find((e) => e.id === id);
    if (entry == null || !this.pendingRuns.remove(id)) return false;
    await this.#dropQueued(this.#threadId, [entry]);
    return true;
  }

  /**
   * Remove all pending runs from the queue and cancel them on the server.
   */
  async clearQueue(): Promise<void> {
    this.#queueDrops += 1;
    await this.#dropQueued(this.#threadId, this.pendingRuns.removeAll());
  }

  #dropQueued(
    threadId: string | undefined,
    entries: QueueEntry<
      StateType,
      SubmitOptions<StateType, GetConfigurableType<Bag>>
    >[]
  ): Promise<unknown> {
    let forgotten = false;
    for (const entry of entries) {
      forgotten = this.#forgetHeadlessRun(entry.options?.command) || forgotten;
      this.#unhide(entry.options?.command);
    }
    if (forgotten) this.#notify();
    if (threadId == null || this.#options.queue === "local") {
      return Promise.resolve();
    }
    const client = this.#accessors.getClient();
    return Promise.all(
      entries.map((entry) => client.runs.cancel(threadId, entry.id))
    );
  }

  #unhide(command: Command | undefined): void {
    const resume = command?.resume;
    if (
      this.#answered.size === 0 ||
      resume == null ||
      typeof resume !== "object"
    ) {
      return;
    }
    let changed = false;
    for (const id of Object.keys(resume)) {
      changed = this.#answered.delete(id) || changed;
    }
    if (changed) this.#notify();
  }

  #watchEvent(watch: RunWatch, event: string, data: unknown): void {
    watchRunEvent(watch, event, data);
    if (!event.startsWith("updates|")) return;
    const interrupts = (data as { __interrupt__?: unknown } | null)
      ?.__interrupt__;
    if (!Array.isArray(interrupts)) return;
    const namespace = event.split("|").slice(1);
    for (const { id } of interrupts as Interrupt[]) {
      // Each graph above the one that raised it repeats the interrupt, so
      // the deepest namespace wins.
      const known = this.#interruptNamespaces.get(id ?? "")?.length ?? 0;
      if (id != null && known < namespace.length) {
        this.#interruptNamespaces.set(id, namespace);
      }
    }
  }

  /**
   * A map of all known subagent stream interfaces, keyed by tool call ID.
   */
  get subagents(): Map<string, SubagentStreamInterface> {
    return this.stream.getSubagents();
  }

  /**
   * The subset of subagents that are currently active (streaming).
   */
  get activeSubagents(): SubagentStreamInterface[] {
    return this.stream.getActiveSubagents();
  }

  /**
   * Retrieve a specific subagent stream interface by its tool call ID.
   *
   * @param toolCallId - The tool call ID that spawned the subagent.
   * @returns The subagent interface, or `undefined` if not found.
   */
  getSubagent(toolCallId: string) {
    return this.stream.getSubagent(toolCallId);
  }

  /**
   * Retrieve all subagent stream interfaces that match a given agent type.
   *
   * @param type - The agent type name to filter by.
   * @returns An array of matching subagent interfaces.
   */
  getSubagentsByType(type: string) {
    return this.stream.getSubagentsByType(type);
  }

  /**
   * Retrieve all subagent stream interfaces associated with a specific
   * AI message.
   *
   * @param messageId - The ID of the parent AI message.
   * @returns An array of subagent interfaces spawned by that message.
   */
  getSubagentsByMessage(messageId: string) {
    return this.stream.getSubagentsByMessage(messageId);
  }

  /**
   * Reconstruct subagents from history messages if applicable.
   * Call this when history finishes loading and the stream isn't active.
   * Returns an AbortController for cancelling the subagent history fetch,
   * or null if no reconstruction was needed.
   */
  reconstructSubagentsIfNeeded(): AbortController | null {
    const hvMessages = this.#getMessages(this.historyValues);
    const should =
      this.#options.filterSubagentMessages &&
      !this.isLoading &&
      !this.#history.isLoading &&
      hvMessages.length > 0;

    if (!should) return null;

    this.stream.reconstructSubagents(hvMessages);

    const tid = this.#threadId;
    // Scopes read a subagent's history when its panel opens.
    if (this.historyLimit !== false && tid && !this.#options.scopedSubagents) {
      const controller = new AbortController();
      void this.stream.fetchSubagentHistory(
        this.#accessors.getClient().threads,
        tid,
        {
          messagesKey: this.#accessors.getMessagesKey(),
          historyLimit:
            typeof this.historyLimit === "number"
              ? this.historyLimit
              : undefined,
          signal: controller.signal,
        }
      );
      return controller;
    }

    return null;
  }

  /**
   * Find a subagent's namespace, so its scope can be acquired: the one bound
   * while it streams, else the one its `task` tool message records
   * (`artifact.checkpoint_ns`), else a match in the thread's lean history. A
   * subagent with no tool message yet is running or paused, so the newest two
   * history entries hold its call and its task. A finished one's task can be
   * hundreds of entries back, so up to 540 are read. One that the run
   * streaming now hasn't started yet is looked up again once the run starts
   * it, or ends. The subagent keeps the namespace found. Callers that ask at
   * the same time share one lookup.
   *
   * @param toolCallId - The tool call ID that started the subagent.
   * @returns Its namespace, or `undefined` if none was found.
   */
  resolveSubagentNamespace(toolCallId: string): Promise<string[] | undefined> {
    const inFlight = this.#namespaceLookups.get(toolCallId);
    if (inFlight != null) return inFlight;
    const lookup = this.#lookUpSubagentNamespace(toolCallId).finally(() => {
      if (this.#namespaceLookups.get(toolCallId) === lookup) {
        this.#namespaceLookups.delete(toolCallId);
      }
    });
    this.#namespaceLookups.set(toolCallId, lookup);
    return lookup;
  }

  async #lookUpSubagentNamespace(
    toolCallId: string
  ): Promise<string[] | undefined> {
    const bound = this.getSubagent(toolCallId)?.namespace;
    if (bound != null && bound.length > 0) return bound;
    const threadId = this.#threadId;
    if (threadId == null) return undefined;
    const unstarted = this.#awaitsNamespace(toolCallId);
    const toolMessage = this.messages.find(
      (message): message is ToolMessage =>
        message.type === "tool" && message.tool_call_id === toolCallId
    );
    const stamped: unknown = toolMessage?.artifact?.checkpoint_ns;
    const namespace =
      typeof stamped === "string"
        ? stamped
        : (
            await resolveSubagentNamespaces(
              this.#accessors.getClient(),
              threadId,
              [toolCallId],
              {
                messagesKey: this.#accessors.getMessagesKey(),
                limit: toolMessage == null ? 2 : undefined,
                deep: toolMessage != null,
              }
            ).catch(() => undefined)
          )?.get(toolCallId);
    if (namespace == null && unstarted) {
      // The history holds nothing for it yet: its run's lifecycle event binds
      // its namespace when the run starts it.
      await new Promise<void>((resolve) => {
        const check = () => {
          if (
            threadId === this.#threadId &&
            this.#awaitsNamespace(toolCallId)
          ) {
            return;
          }
          off();
          this.#namespaceWaits.delete(check);
          resolve();
        };
        const off = this.subscribe(check);
        this.#namespaceWaits.add(check);
        check();
      });
      return threadId === this.#threadId && !this.#disposed
        ? this.#lookUpSubagentNamespace(toolCallId)
        : undefined;
    }
    if (namespace == null || threadId !== this.#threadId) return undefined;
    const segments = namespace.split("|");
    this.stream.bindSubagentNamespace(toolCallId, segments);
    return segments;
  }

  /** Whether a run streams here while this subagent has no namespace yet. */
  #awaitsNamespace(toolCallId: string): boolean {
    const subagent = this.getSubagent(toolCallId);
    return (
      !this.#disposed &&
      this.isLoading &&
      subagent?.namespace.length === 0 &&
      (subagent.status === "pending" || subagent.status === "running")
    );
  }

  /**
   * Register additional stream modes that should be included in future
   * stream requests. Modes are deduplicated automatically.
   *
   * @param modes - One or more stream modes to track.
   */
  trackStreamMode(...modes: StreamMode[]): void {
    for (const mode of modes) {
      if (!this.#trackedStreamModes.includes(mode)) {
        this.#trackedStreamModes.push(mode);
      }
    }
  }

  /**
   * Call `listener` with every event of this orchestrator's streams, in
   * `@langchain/react` 1.x's channel shape.
   *
   * @returns A function that removes the listener.
   */
  onChannelEvent(listener: (event: ChannelEvent) => void): () => void {
    return this.#channels.add(listener);
  }

  /**
   * Stop the currently active stream at once and cancel its run on the
   * server, unless `cancel` is `false`. A run whose id is still on its way is
   * cancelled once it arrives. A run joined through {@link joinStream} keeps
   * going. With `durableRuns: false`, if reconnect metadata storage is
   * configured, cancel the run stored there instead, and clean up its entry.
   */
  async stop(options?: { cancel?: boolean }): Promise<void> {
    const threadId = this.#threadId;
    if (this.#durable && options?.cancel !== false && threadId) {
      if (this.#stopOwnRun != null || this.#streamingRunId != null) {
        this.stream.closeOpenSubagents("The run ended: stopped");
      }
      this.#stopOwnRun?.abort();
      if (this.#streamingRunId) {
        void this.#accessors
          .getClient()
          .runs.cancel(threadId, this.#streamingRunId)
          .catch(() => undefined);
      }
    }
    this.scopes.setRun(undefined);
    const shownHead = this.branchContext.threadHead;
    const unpersisted = this.#metadata.unpersistedOptimisticIds();
    const inputs = this.messages.filter(
      (message) => message.id != null && unpersisted.has(message.id)
    );
    const read = planStopRead({
      history:
        this.historyLimit === true || typeof this.historyLimit === "number",
    });

    await this.stream.stop(this.historyValues, {
      onStop: (args) => {
        if (this.#runMetadataStorage && this.#threadId) {
          const runId = this.#runMetadataStorage.getItem(
            `lg:stream:${this.#threadId}`
          );
          if (runId && !this.#durable) {
            void this.#accessors.getClient().runs.cancel(this.#threadId, runId);
          }
          this.#runMetadataStorage.removeItem(`lg:stream:${this.#threadId}`);
        }
        this.#options.onStop?.(args);
      },
      // A cancelled run skips `onSuccess`, so the buffer still holds what it
      // streamed, including a message chunk the server never saved. Inputs it
      // hasn't saved stay, after the head's messages, so a run stopped before
      // the server saved its input doesn't lose it.
      read:
        threadId == null || this.#disposed
          ? undefined
          : async () => {
              const newHistory = await this.#mutate(threadId, {
                ...read,
                map: (states) => applyStopRead(states, shownHead),
              });
              if (newHistory == null) return undefined;
              const head = newHistory.at(0)?.values ?? null;
              const base = head ?? this.historyValues;
              const saved = this.#getMessages(base);
              const ids = new Set(saved.map((message) => message.id));
              const unsaved = inputs.filter((message) => !ids.has(message.id));
              if (unsaved.length === 0) return head;
              return this.#setMessages(base, [...saved, ...unsaved]);
            },
    });
  }

  /**
   * Join an existing run's event stream by run ID. Used for reconnecting
   * to in-progress runs or consuming queued runs. A run this orchestrator
   * is already streaming or has queued is not joined again: the call
   * returns that stream's promise and ignores its own options.
   *
   * @param runId - The ID of the run to join.
   * @param lastEventId - The last event ID received, for resuming mid-stream.
   *   Defaults to `"-1"` (start from the beginning).
   * @param joinOptions - Additional options for stream mode and event filtering.
   */
  joinStream(
    runId: string,
    lastEventId?: string,
    joinOptions?: {
      streamMode?: StreamMode | StreamMode[];
      filter?: (event: {
        id?: string;
        event: StreamEvent;
        data: unknown;
      }) => boolean;
      /** See `checkpointId` on `client.runs.joinStream`. */
      checkpointId?: string;
    }
  ): Promise<void> {
    return this.#join(runId, lastEventId, joinOptions, false);
  }

  /**
   * `own` marks a join `stop()` may cancel: the engine's queued and stored runs
   * and the run it finds after a load. Apps call `joinStream()` to watch a run,
   * so `stop()` leaves those runs going. `runInfo` is the run as a list
   * returned it, so its options need no read. `queuedHere` marks a run a
   * submit of this engine queued, which gets `onCreated` as it starts.
   */
  async #join(
    runId: string,
    lastEventId: string | undefined,
    joinOptions: Parameters<
      StreamOrchestrator<StateType, Bag>["joinStream"]
    >[2],
    own: boolean,
    runInfo?: Run,
    queuedHere = false,
    input: unknown = runInfo?.kwargs?.input
  ): Promise<void> {
    type UpdateType = GetUpdateType<Bag, StateType>;
    type CustomType = GetCustomEventType<Bag>;

    // The run being submitted may be this one, known only once its create
    // request answers.
    if (this.#ownRun) await this.#ownRun;
    // Lookups and loads can answer after a dispose.
    if (this.#disposed) return;
    const live = this.#liveRuns.get(runId);
    if (live && !live.signal?.aborted) return live.promise;

    // eslint-disable-next-line no-param-reassign
    lastEventId ??= "-1";
    const tid = this.#threadId;
    if (!tid) return;
    this.#threadIdStreaming = tid;
    this.#threadRuns.set(runId, "running");

    const callbackMeta: RunCallbackMeta = {
      thread_id: tid,
      run_id: runId,
    };

    const v3 = streamsV3(runInfo);
    const includeImplicitBranch =
      this.historyLimit === true || typeof this.historyLimit === "number";
    const shouldRefetchJoin =
      v3 ||
      includeImplicitBranch ||
      onFinishRequiresThreadState(this.#options.onFinish);

    const client = this.#accessors.getClient();
    const watch: RunWatch = {};
    let outcome: RunOutcome = "aborted";
    let sentValues = false;
    let endRead: RunEndRead = "none";
    let staleAnswer = false;
    let staleRead: Promise<void> | undefined;
    let showedInput = false;
    let shownBefore: StateType | null = null;

    let releaseStream: (() => void) | undefined;
    let countedStarting = true;
    this.#startingJoins += 1;
    const clearStarting = () => {
      if (!countedStarting) return;
      countedStarting = false;
      this.#startingJoins -= 1;
    };
    const run: LiveRun = { promise: Promise.resolve() };
    this.#dropHeld();
    run.promise = this.stream.start(
      async (signal: AbortSignal) => {
        const inputRead = this.#inputRead;
        this.#inputRead = undefined;
        if (inputRead != null) await readOrTimeout(inputRead);
        clearStarting();
        this.#runStarted(tid);
        shownBefore = this.stream.values;
        // A run 1.x started keeps what is shown until it ends, and a stop or
        // a thread switch during the read above leaves nothing to show.
        const unshownInput =
          v3 || signal.aborted ? undefined : this.#unshownInput(runId, input);
        this.#startTurn(input, unshownInput == null);
        // In the same tick as the check: a stop or a thread switch during the
        // wait below then clears the input with the rest of what shows.
        if (unshownInput != null) {
          this.#showJoinedInput(unshownInput);
          showedInput = true;
        }
        run.signal = signal;
        releaseStream = holdStream();
        if (own) this.#streamingRunId = runId;
        if (queuedHere) {
          // The run before it may still be reading how it ended. A stop
          // waits too, so the run's own end comes after.
          await this.#runEnd.catch(() => undefined);
          if (!this.#disposed) this.#options.onCreated?.(callbackMeta);
        }
        const mode = v3
          ? { filtered: false, subgraphs: false }
          : this.#options.scopedSubagents
            ? await this.#joinMode(tid, runId, runInfo, signal)
            : undefined;
        this.scopes.setRun(runId, mode);
        // A filtered join from a checkpoint carries neither the message whose
        // `task` calls started the subagents nor their own events, only their
        // lifecycle, so the subagents come from the head.
        if (
          mode?.filtered &&
          joinOptions?.checkpointId != null &&
          !signal.aborted
        ) {
          this.stream.reconstructSubagents(
            this.#getMessages(this.historyValues)
          );
        }
        const joined = client.runs.joinStream(tid, runId, {
          signal,
          lastEventId,
          streamMode: joinOptions?.streamMode,
          checkpointId: joinOptions?.checkpointId,
          streamNamespaces: mode?.filtered ? [""] : undefined,
          ...this.#reconnectOptions(),
        }) as AsyncGenerator<
          EventStreamEvent<StateType, UpdateType, CustomType>
        >;
        const rawStream = v3
          ? filterStream(joined, ({ event }) => V3_READABLE_EVENTS.has(event))
          : joined;

        return joinOptions?.filter != null
          ? filterStream(rawStream, joinOptions.filter)
          : rawStream;
      },
      {
        getMessages: (value: StateType) => this.#getMessages(value),
        setMessages: (current: StateType, messages: Message[]) =>
          this.#setMessages(current, messages),
        initialValues: this.historyValues,
        callbacks: this.#options,
        onSuccess: async () => {
          outcome = "success";
          this.#runMetadataStorage?.removeItem(`lg:stream:${tid}`);
          // Before the plan, so a run it queues counts as queued.
          const failed = this.#finishWithoutState(callbackMeta);
          endRead = this.#planEndRead(shouldRefetchJoin, sentValues);
          if (endRead === "background") this.#backgroundRead = true;
          const shown = await this.#finishRun(tid, endRead, callbackMeta);
          if (failed != null) throw failed.error;
          return shown;
        },
        onError: (error) => {
          outcome = { error };
          this.#options.onError?.(error, callbackMeta);
        },
        onFinish: () => {
          this.#threadIdStreaming = null;
          releaseStream?.();
          const rolledBack =
            typeof outcome === "object" &&
            (outcome.error as { name?: unknown } | null)?.name ===
              "UserRollback";
          // A rolled back run saved nothing, and a run joined before the read
          // lands drops the read and shows after what shows. The history can
          // be older than what showed before it, as after a run whose values
          // needed no read.
          if (rolledBack) this.stream.setStreamValues(shownBefore);
          // Before onRunEnd, whose changes to what shows the head it reads
          // must not replace. A run that failed has no values and no read
          // after it to replace the input it showed.
          if (
            endRead === "background" ||
            rolledBack ||
            (showedInput && typeof outcome === "object" && !staleAnswer)
          ) {
            const read = this.#readInBackground(tid);
            if (showedInput) this.#inputRead = read;
          }
          this.scopes.endRun(runId);
          if (this.#streamingRunId === runId) this.#streamingRunId = undefined;
          if (staleAnswer) staleRead = this.#reload(tid, { quiet: true });
          this.#endRun(runId, staleRead);
          this.#runEnd = this.#reportRunEnd(tid, runId, watch, outcome);
          this.#drainQueue();
        },
        isReplaying: lastEventId === "-1",
        onEvent: (event, data) => {
          if (event === "values") sentValues = true;
          if (isStaleAnswer(event, data)) staleAnswer = true;
          this.#watchEvent(watch, event, data);
          this.#channels.emit(event, data, watch.paused);
        },
        showsError: () => !staleAnswer,
      },
      { stillWanted: () => !this.#disposed && this.#threadId === tid }
    );

    this.#liveRuns.set(runId, run);
    try {
      await run.promise;
    } finally {
      clearStarting();
      if (this.#liveRuns.get(runId) === run) this.#liveRuns.delete(runId);
    }
    // The queue shows a queued answer's interrupts again once this resolves.
    if (staleRead != null) await readOrTimeout(staleRead);
  }

  /**
   * Submit input values directly to the LangGraph Platform, creating a new
   * thread if necessary. Starts a streaming run and processes events until
   * completion. Unlike {@link submit}, this does not handle queueing — if
   * a stream is already active, a concurrent run will be started.
   *
   * @param values - The state values to send as run input.
   * @param submitOptions - Optional configuration for the run (config,
   *   checkpoint, multitask strategy, optimistic values, etc.).
   */
  submitDirect(
    values: StateType,
    submitOptions?: SubmitOptions<StateType, GetConfigurableType<Bag>>
  ) {
    type UpdateType = GetUpdateType<Bag, StateType>;
    type CustomType = GetCustomEventType<Bag>;

    const currentBranchContext = this.branchContext;

    const checkpointId = submitOptions?.checkpoint?.checkpoint_id;
    this.#branch =
      checkpointId != null
        ? (currentBranchContext.branchByCheckpoint[checkpointId]?.branch ?? "")
        : "";

    const includeImplicitBranch =
      this.historyLimit === true || typeof this.historyLimit === "number";

    const shouldRefetch =
      includeImplicitBranch ||
      onFinishRequiresThreadState(this.#options.onFinish);

    // On the latest branch the cached head may be behind the server's
    // (the thread moved on since history was read); pinning it would
    // fork the thread.
    const viewingLatest =
      currentBranchContext.threadHead?.checkpoint?.checkpoint_id ===
      this.#history.data?.[0]?.checkpoint?.checkpoint_id;
    let checkpoint =
      submitOptions?.checkpoint ??
      (includeImplicitBranch && !viewingLatest
        ? currentBranchContext.threadHead?.checkpoint
        : undefined) ??
      undefined;

    if (submitOptions?.checkpoint === null) checkpoint = undefined;
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    if (checkpoint != null) delete checkpoint.thread_id;

    let callbackMeta: RunCallbackMeta | undefined;
    let rejoinKey: `lg:stream:${string}` | undefined;
    let usableThreadId: string | undefined;
    let runId: string | undefined;
    let responded = false;
    let createsThread = false;
    const runExists = () => {
      if (!createsThread || usableThreadId == null) return;
      createsThread = false;
      this.#threadFound(usableThreadId);
    };

    const client = this.#accessors.getClient();
    const assistantId = this.#accessors.getAssistantId();

    let settleOwnRun: (runId?: string) => void = () => {};
    const ownRun = new Promise<string | undefined>((resolve) => {
      settleOwnRun = (id) => {
        resolve(id);
        if (this.#ownRun === ownRun) this.#ownRun = undefined;
      };
    });
    this.#ownRun = ownRun;
    const watch: RunWatch = {};
    let outcome: RunOutcome = "aborted";
    const input = this.#prepareInput(values);
    const optimistic =
      this.#options.optimistic !== false &&
      submitOptions?.optimisticValues == null
        ? input
        : undefined;
    const unsent = new Set(optimistic?.echoedIds);
    if (unsent.size > 0) this.#metadata.markPending(unsent);
    let shownKeys: OptimisticKeySnapshot[] = [];
    let asksValues = true;
    let sentValues = false;
    let endRead: RunEndRead = "none";
    let staleAnswer = false;
    const stopRun = new AbortController();

    let releaseStream: (() => void) | undefined;
    this.#dropHeld();
    const started = this.stream.start(
      async (signal) => {
        releaseStream = holdStream();
        this.#stopOwnRun = stopRun;
        usableThreadId = this.#threadId;
        this.#runStarted(usableThreadId);
        const command = submitOptions?.command;
        if (command != null) this.#forgetHeadlessRun(command);
        const turnInput = submitOptions?.command == null ? values : null;
        // Only the thread's load tells whether it exists yet.
        if (usableThreadId && this.#history.isLoading) {
          this.#turnAwaitsLoad = turnInput != null;
          await this.#hydration;
          this.#turnAwaitsLoad = false;
        }
        // A stop or thread switch came meanwhile, so its input must not show.
        if (signal.aborted) return (async function* () {})();

        this.#startTurn(turnInput, false);
        // Before any thread create, so a new chat's input shows at once.
        this.stream.setStreamValues(() => {
          const current = { ...this.historyValues, ...this.stream.values };
          shownKeys = snapshotKeys(current, optimistic);
          return runStartValues(
            current,
            optimistic,
            submitOptions?.optimisticValues,
            {
              get: (values) => this.#getMessages(values),
              set: (values, messages) => this.#setMessages(values, messages),
            }
          );
        });

        // The run creates a thread the server doesn't have yet, so it is the
        // submit's first request, as in 1.x.
        if (usableThreadId) {
          this.#threadIdStreaming = usableThreadId;
        } else {
          usableThreadId = submitOptions?.threadId ?? uuidv7();
          this.#missingThreads.add(usableThreadId);
          this.#setThreadIdFromSubmit(usableThreadId);
        }
        createsThread = this.#missingThreads.has(usableThreadId);

        const modes = this.#getRunStreamModes(submitOptions);
        const streamMode = Array.isArray(modes) ? modes : await modes;
        asksValues = streamMode.includes("values");
        const streamSubgraphs = this.#streamSubgraphs(submitOptions);
        // The run's stream carries the main conversation only when the run
        // tells which subagent is which (lifecycle) and publishes them.
        const filtered =
          this.#options.scopedSubagents === true &&
          streamSubgraphs === true &&
          streamMode.includes("lifecycle") &&
          (await this.#canFilter());
        // The 422 fallback goes without the filter.
        let rootFiltered = filtered;
        const streamResumable =
          submitOptions?.streamResumable ??
          (this.#durable || !!this.#runMetadataStorage);

        // Only the response names a run that outlives its request, so after a
        // stop between sending the request and its response, the request
        // stays open for onRunCreated to cancel the run. A stream stopped
        // before this point has sent nothing, and anything else closes the
        // request with the stream.
        const request = new AbortController();
        const closeRequest = () => {
          if (!stopRun.signal.aborted || runId != null || responded) {
            request.abort();
            return;
          }
          const timer = setTimeout(() => request.abort(), STOP_RUN_ID_WAIT_MS);
          request.signal.addEventListener("abort", () => clearTimeout(timer));
        };
        if (signal.aborted) request.abort();
        else signal.addEventListener("abort", closeRequest, { once: true });

        const runOptions: RunsStreamPayload<StreamMode[], boolean> = {
          input: (input?.dispatchInput ?? values) as Record<string, unknown>,
          config: withV1Streaming(
            submitOptions?.config,
            submitOptions?.context
          ),
          context: submitOptions?.context,
          command: submitOptions?.command,

          interruptBefore: submitOptions?.interruptBefore,
          interruptAfter: submitOptions?.interruptAfter,
          metadata: submitOptions?.metadata,
          multitaskStrategy: submitOptions?.multitaskStrategy,
          strictResume: submitOptions?.strictResume,
          onCompletion: submitOptions?.onCompletion,
          onDisconnect:
            submitOptions?.onDisconnect ??
            (streamResumable ? "continue" : "cancel"),

          signal: request.signal,

          checkpoint,
          streamSubgraphs,
          streamResumable,
          durability: submitOptions?.durability,
          ifNotExists: createsThread ? "create" : undefined,
          ...this.#reconnectOptions(),
          onRunCreated: (params) => {
            runExists();
            if (stopRun.signal.aborted) {
              void client.runs
                .cancel(usableThreadId!, params.run_id)
                .catch(() => undefined);
              request.abort();
              return;
            }
            callbackMeta = {
              run_id: params.run_id,
              thread_id: params.thread_id ?? usableThreadId!,
            };
            runId = params.run_id;
            this.#liveRuns.set(runId, { promise: started, signal });
            this.#threadRuns.set(runId, "running");
            this.#streamingRunId = runId;
            settleOwnRun(runId);
            this.scopes.setRun(runId, {
              subgraphs: streamSubgraphs === true,
              filtered: rootFiltered,
              values: asksValues,
            });

            if (this.#runMetadataStorage) {
              rejoinKey = `lg:stream:${usableThreadId}`;
              this.#runMetadataStorage.setItem(rejoinKey, callbackMeta.run_id);
            }

            this.#options.onCreated?.(callbackMeta);
          },
        };
        const runStream = (modes: StreamMode[], namespaces?: string[]) =>
          client.runs.stream(usableThreadId!, assistantId, {
            ...runOptions,
            streamMode: modes,
            streamNamespaces: namespaces,
          }) as AsyncGenerator<
            EventStreamEvent<StateType, UpdateType, CustomType>
          >;
        const fallback = withoutRunEventModes(streamMode);
        return fallback.length < streamMode.length
          ? retryUnprocessable(
              runStream(streamMode, filtered ? [""] : undefined),
              () => {
                rootFiltered = false;
                return runStream(fallback);
              }
            )
          : runStream(streamMode);
      },
      {
        getMessages: (value: StateType) => this.#getMessages(value),
        setMessages: (current: StateType, messages: Message[]) =>
          this.#setMessages(current, messages),
        initialValues: this.historyValues,
        callbacks: this.#options,

        onSuccess: async () => {
          outcome = "success";
          if (rejoinKey) this.#runMetadataStorage?.removeItem(rejoinKey);
          // Before the plan, so a run it queues counts as queued.
          const failed = this.#finishWithoutState(callbackMeta);
          endRead = this.#planEndRead(shouldRefetch, sentValues);
          if (endRead === "background" && usableThreadId != null) {
            this.#backgroundRead = true;
          }
          const shown = await this.#finishRun(
            usableThreadId,
            endRead,
            callbackMeta
          );
          if (failed != null) throw failed.error;
          return shown;
        },
        onError: (error) => {
          outcome = { error };
          this.#options.onError?.(error, callbackMeta);
          submitOptions?.onError?.(error, callbackMeta);
        },
        onFinish: () => {
          this.#threadIdStreaming = null;
          releaseStream?.();
          settleOwnRun();
          if (staleAnswer && usableThreadId != null) {
            void readOrTimeout(
              this.#reload(usableThreadId, { quiet: true })
            ).then(() => this.#unhide(submitOptions?.command));
          } else {
            this.#unhide(submitOptions?.command);
          }
          // A run that ends before its values hold a message almost always
          // ended before saving its input.
          this.#metadata.resolvePending(
            unsent,
            outcome === "success" ? "sent" : "failed"
          );
          // Keys the input showed stay only if the run's values held them. A
          // stop leaves them to its read of the thread.
          if (outcome !== "aborted" && !sentValues && shownKeys.length > 0) {
            this.stream.setStreamValues(
              (values) => values && restoreKeys(values, shownKeys)
            );
          }
          // After the keys go back, so the head it reads replaces them, and
          // before onRunEnd, whose changes to what shows it must not replace.
          if (endRead === "background" && usableThreadId != null) {
            void this.#readInBackground(usableThreadId);
          }
          if (this.#stopOwnRun === stopRun) this.#stopOwnRun = undefined;
          // The server may have created the thread though no answer came, as
          // after a dropped connection or a stop that outwaited the response.
          if (
            createsThread &&
            usableThreadId != null &&
            this.#missingThreads.has(usableThreadId) &&
            !this.#disposed
          ) {
            void this.#mutate(usableThreadId, { quiet: true, afterRun: true });
          }
          if (runId == null) {
            if (outcome === "aborted" && !this.#disposed) {
              this.#options.onRunEnd?.({ reason: "stopped" });
            }
            return;
          }
          this.scopes.endRun(runId);
          if (this.#streamingRunId === runId) this.#streamingRunId = undefined;
          this.#endRun(runId);
          this.#runEnd = this.#reportRunEnd(
            usableThreadId,
            runId,
            watch,
            outcome
          );
        },
        isReplaying: true,
        onEvent: (event, data) => {
          // The run exists once it streams, even when no response header
          // named it.
          responded = true;
          runExists();
          settleOwnRun();
          if (isStaleAnswer(event, data)) staleAnswer = true;
          this.#watchEvent(watch, event, data);
          this.#channels.emit(event, data, watch.paused);
          if (event === "values") sentValues = true;
          if (event === "values" && unsent.size > 0) {
            const saved = this.#getMessages((data ?? {}) as StateType).flatMap(
              ({ id }) => (id != null && unsent.delete(id) ? [id] : [])
            );
            this.#metadata.resolvePending(saved, "sent");
          } else if (
            !asksValues &&
            unsent.size > 0 &&
            (event.startsWith("updates") || event.startsWith("messages"))
          ) {
            // No `values` echo the input, but a step's output comes after it.
            this.#metadata.resolvePending(unsent, "sent");
            unsent.clear();
          }
        },
        showsError: () => !staleAnswer,
      },
      {
        abortPrevious:
          (submitOptions?.multitaskStrategy === "interrupt" ||
            submitOptions?.multitaskStrategy === "rollback") &&
          this.stream.isLoading,
      }
    );

    return started.finally(() => {
      if (runId && this.#liveRuns.get(runId)?.promise === started) {
        this.#liveRuns.delete(runId);
      }
    });
  }

  /**
   * The input with an id on every message, also when it isn't shown at once,
   * since the fork points are found by the ids the run's steps wrote.
   */
  #prepareInput(values: StateType | null | undefined) {
    return prepareSubmitInput(values, this.#accessors.getMessagesKey());
  }

  /** A run can create its thread after a switch, so only the current one is marked. */
  #threadFound(threadId: string): void {
    this.#missingThreads.delete(threadId);
    if (threadId === this.#threadId) this.#threadExists = threadId;
  }

  /**
   * A submit's own `streamMode` goes as it is. `lifecycle`, asked for when
   * subagents are tracked, and `tools`, asked for by `onToolEvent`, go only
   * to servers that send them on run routes, as do tracked ones. Runs that
   * ask for neither get their modes without waiting for `/info`.
   *
   * `values` sends the whole state on every step. When the messages are the
   * only key shown and `messages-tuple` streams them, it carries nothing
   * else, so it goes, and the head is read when the run ends.
   */
  #getRunStreamModes(
    submitOptions?: SubmitOptions<StateType, GetConfigurableType<Bag>>
  ): StreamMode[] | Promise<StreamMode[]> {
    const tracked = unique([
      ...this.#trackedStreamModes,
      ...(this.#options.filterSubagentMessages
        ? (["lifecycle"] as StreamMode[])
        : []),
      ...(this.#options.onToolEvent != null ? (["tools"] as StreamMode[]) : []),
    ]);
    const modes = (sent: StreamMode[]) => {
      const asked = [
        ...(submitOptions?.streamMode ?? []),
        ...sent,
        ...this.#callbackStreamModes,
      ];
      const values: StreamMode[] =
        this.#stateKeys?.messagesOnly && asked.includes("messages-tuple")
          ? []
          : ["values"];
      return unique([...values, "updates" as StreamMode, ...asked]);
    };
    const plain = withoutRunEventModes(tracked);
    if (plain.length === tracked.length) return modes(tracked);
    return serverInfo(this.#accessors.getClient()).then((info) =>
      modes(info?.flags?.stream_lifecycle === true ? tracked : plain)
    );
  }

  #drainQueue(): void {
    if (
      !this.#disposed &&
      !this.stream.isLoading &&
      this.#startingJoins === 0 &&
      this.#heldJoin == null &&
      !this.#submitting &&
      this.pendingRuns.size > 0 &&
      // A join queued behind the stream that just ended streams first, and
      // drains the queue when it ends.
      ![...this.#liveRuns.values()].some((live) => live.signal == null)
    ) {
      const next = this.pendingRuns.shift();
      if (next) {
        this.#forgetHeadlessRun(next.options?.command);
        this.#submitting = true;
        const listed = this.#listedRuns.get(next.id);
        const sent =
          this.#options.queue === "local"
            ? this.submitDirect(next.values as StateType, next.options)
            : this.#join(
                next.id,
                undefined,
                undefined,
                true,
                listed,
                listed == null,
                this.#queuedInputs.get(next)
              ).finally(() => this.#unhide(next.options?.command));
        void sent.finally(() => {
          this.#submitting = false;
          this.#drainQueue();
        });
      }
    }
  }

  /**
   * Trigger queue draining. Framework adapters should call this
   * when isLoading or queue size changes.
   */
  drainQueue(): void {
    this.#drainQueue();
  }

  /**
   * Submit input values with automatic queue management. If a stream is
   * already active, the run is enqueued (unless the multitask strategy
   * is `"interrupt"` or `"rollback"`, in which case the current run is
   * replaced). An explicit `"reject"` is forwarded to the server, which
   * rejects the run while another is in flight. The error is reported via
   * `onError`. Queued runs are drained sequentially via {@link drainQueue}.
   *
   * @param values - The state values to send as run input.
   * @param submitOptions - Optional configuration for the run.
   * @returns The result of {@link submitDirect} if the run was started
   *   immediately, or `void` if the run was enqueued.
   */
  async submit(
    values: StateType,
    submitOptions?: SubmitOptions<StateType, GetConfigurableType<Bag>>
  ): Promise<ReturnType<typeof this.submitDirect> | void> {
    if (this.stream.isLoading || this.#submitting) {
      const shouldAbort =
        submitOptions?.multitaskStrategy === "interrupt" ||
        submitOptions?.multitaskStrategy === "rollback";

      if (shouldAbort) {
        this.#submitting = true;
        try {
          await this.submitDirect(values, submitOptions);
        } finally {
          this.#submitting = false;
        }
        return;
      }

      if (
        this.#options.queue === "local" &&
        submitOptions?.multitaskStrategy !== "reject"
      ) {
        this.pendingRuns.add({
          id: uuidv7(),
          values: values as Partial<StateType> | null | undefined,
          options: submitOptions,
          createdAt: new Date(),
        });
        return;
      }

      const usableThreadId = this.#threadId;
      if (usableThreadId) {
        const client = this.#accessors.getClient();
        const assistantId = this.#accessors.getAssistantId();
        const turn = this.#queueing;
        let done!: () => void;
        this.#queueing = new Promise<void>((resolve) => {
          done = resolve;
        });
        const drops = this.#queueDrops;
        this.#queueCreates += 1;
        try {
          // The server runs queued runs in the order their creates reach it.
          await turn;
          // Sent before the run being submitted reaches the server, it would
          // run first.
          if (this.#ownRun) await this.#ownRun;
          const streamMode = await this.#getRunStreamModes(submitOptions);
          if (drops !== this.#queueDrops) {
            if (
              submitOptions?.command != null &&
              this.#forgetHeadlessRun(submitOptions.command)
            ) {
              this.#notify();
            }
            this.#unhide(submitOptions?.command);
            return;
          }
          const input = (this.#prepareInput(values)?.dispatchInput ??
            values) as Record<string, unknown>;
          const create = (modes: StreamMode[]) =>
            client.runs.create(usableThreadId!, assistantId, {
              input,
              config: withV1Streaming(
                submitOptions?.config,
                submitOptions?.context
              ),
              context: submitOptions?.context,
              command: submitOptions?.command,
              interruptBefore: submitOptions?.interruptBefore,
              interruptAfter: submitOptions?.interruptAfter,
              metadata: submitOptions?.metadata,
              multitaskStrategy: submitOptions?.multitaskStrategy ?? "enqueue",
              strictResume: submitOptions?.strictResume,
              streamMode: modes,
              streamResumable: true,
              streamSubgraphs: this.#streamSubgraphs(submitOptions),
              durability: submitOptions?.durability,
              // Only when the run it waited for failed before creating the
              // thread.
              ifNotExists: this.#missingThreads.has(usableThreadId)
                ? "create"
                : undefined,
            });
          const fallback = withoutRunEventModes(streamMode);
          const run = await create(streamMode).catch((error: unknown) => {
            if (
              !isUnprocessable(error) ||
              fallback.length === streamMode.length
            ) {
              throw error;
            }
            return create(fallback);
          });

          const entry = {
            id: run.run_id,
            values: values as Partial<StateType> | null | undefined,
            options: submitOptions,
            createdAt: new Date(run.created_at),
          };
          if (drops !== this.#queueDrops) {
            void this.#dropQueued(usableThreadId, [entry]);
            return;
          }
          this.#queuedInputs.set(entry, input);
          this.pendingRuns.add(entry);
          // The run before it may have ended while it waited.
          this.#drainQueue();
        } catch (error) {
          if (
            submitOptions?.command != null &&
            this.#forgetHeadlessRun(submitOptions.command)
          ) {
            this.#notify();
          }
          this.#unhide(submitOptions?.command);
          this.#options.onError?.(error, undefined);
          submitOptions?.onError?.(error, undefined);
        } finally {
          this.#queueCreates -= 1;
          done();
        }
        return;
      }
    }

    this.#submitting = true;
    const result = this.submitDirect(values, submitOptions);
    void Promise.resolve(result).finally(() => {
      this.#submitting = false;
      this.#drainQueue();
    });
    return result;
  }

  /**
   * Answer one interrupt: `options.interruptId`, or the first one shown
   * that isn't answered yet, once a thread load has looked for a run still
   * going. See {@link respondAll}.
   */
  async respond(
    value: unknown,
    options: RespondOptions<GetConfigurableType<Bag>> & {
      interruptId?: string;
    } = {}
  ): Promise<void> {
    const threadId = this.#threadId;
    if (threadId == null) {
      throw new Error("No active thread to respond to.");
    }
    while (options.interruptId == null && this.#unconfirmedHead()) {
      await this.#hydration;
      if (this.#disposed || this.#threadId !== threadId) {
        throw new Error(
          "The thread closed or changed while respond() waited for its interrupt."
        );
      }
    }
    const interruptId =
      options.interruptId ??
      this.interrupts.find((interrupt) => interrupt.id != null)?.id;
    if (interruptId == null) {
      throw new Error("No pending interrupt to respond to.");
    }
    return this.respondAll({ [interruptId]: value }, options);
  }

  /**
   * Answer interrupts by id, in one run. It starts at once when nothing
   * streams, or waits in the queue behind the run in flight, never
   * interrupting it. The answered interrupts are hidden until that run
   * ends. Resolves once the run is created or queued, and rejects when it
   * can't be sent. Unless `strictResume` is `false`, an answer to an
   * interrupt that is no longer waiting, as when another tab answered it
   * first, fails its run instead of running the step again. That failure
   * goes to `onError` but not to `error`, and the thread is read again
   * before the answered interrupts can show again.
   */
  async respondAll(
    responses: Record<string, unknown>,
    options: RespondOptions<GetConfigurableType<Bag>> = {}
  ): Promise<void> {
    if (this.#threadId == null) {
      throw new Error("No active thread to respond to.");
    }
    const ids = Object.keys(responses);
    if (ids.length === 0) {
      throw new Error("respondAll() requires at least one response.");
    }
    for (const id of ids) this.#answered.add(id);
    this.#notify();

    let failed: { error: unknown } | undefined;
    const queued = this.stream.isLoading || this.#submitting;
    const sent = this.submit(null as unknown as StateType, {
      command: resumeCommand(
        responses,
        options,
        this.#accessors.getMessagesKey()
      ),
      config: options.config,
      metadata: options.metadata,
      strictResume: options.strictResume ?? true,
      multitaskStrategy: "enqueue",
      onError: (error) => {
        failed ??= { error };
      },
    });
    const created = queued ? sent : this.#ownRun;
    if ((await created) == null && failed != null) throw failed.error;
  }

  /**
   * Switch to a different thread (or clear the current thread).
   * Clears the active stream, cancels all queued runs on the previous
   * thread, fetches history for the new thread, and notifies the
   * {@link AnyStreamOptions.onThreadId | onThreadId} callback.
   *
   * @param newThreadId - The thread ID to switch to, or `null` to clear.
   */
  switchThread(newThreadId: string | null): void {
    const current = this.#threadId ?? null;
    if (newThreadId !== current) {
      const prevThreadId = this.#threadId;
      this.#threadId = newThreadId ?? undefined;
      this.#clearThreadState();
      // A listed run may be another client's, so only cancelQueueItem() or
      // clearQueue() cancels it.
      const queued = this.pendingRuns
        .removeAll()
        .filter((entry) => !this.#listedRuns.has(entry.id));
      this.#queueDrops += 1;
      this.#listedRuns.clear();
      void this.#dropQueued(prevThreadId, queued);

      this.#fetchHistoryForThread(this.#threadId);

      if (newThreadId != null) {
        this.#options.onThreadId?.(newThreadId);
      }

      this.#notify();
    }
  }

  /**
   * Attempt to reconnect to a previously running stream.
   * Returns true if a reconnection was initiated.
   */
  tryReconnect(): boolean {
    if (this.#runMetadataStorage && this.#threadId) {
      const runId = this.#runMetadataStorage.getItem(
        `lg:stream:${this.#threadId}`
      );
      if (runId) {
        void this.#join(runId, undefined, undefined, true);
        return true;
      }
    }
    return false;
  }

  /**
   * Whether reconnect-on-mount behaviour is enabled (i.e. run metadata
   * storage is available).
   */
  get shouldReconnect(): boolean {
    return !!this.#runMetadataStorage;
  }

  /**
   * Tear down the orchestrator: stop the active stream, remove all
   * internal subscriptions, and mark the instance as disposed.
   * After calling this method, the orchestrator should not be reused.
   */
  dispose(): void {
    this.#pendingDispose = undefined;
    this.#disposed = true;
    for (const check of this.#namespaceWaits) check();
    this.scopes.dispose();
    globalThis.document?.removeEventListener(
      "visibilitychange",
      this.#onVisibilityChange
    );
    this.#syncWatcher();
    this.#streamUnsub?.();
    this.#queueUnsub?.();
    this.#streamUnsub = null;
    this.#queueUnsub = null;
    void this.stop({ cancel: false }).catch(() => undefined);
  }

  /**
   * StrictMode-safe lifecycle for framework bindings: call it from the bind
   * site's effect and return the result as the effect's cleanup. The
   * returned release disposes on the next macrotask, unless another
   * `activate()` comes first, as on StrictMode's remount. The thread watcher
   * (`watchThread`) runs only between the first `activate()` and dispose.
   *
   * An engine that loads threads needs it: a load before the first
   * `activate()` reads the thread and holds what it finds until then, the
   * running run's join, the head's headless tool calls and the server's
   * queued runs. A running run held this way counts as {@link isLoading}, so
   * the queue waits for it too. A stream the engine starts first, such as a
   * submit from an effect that runs before the bind site's, drops what the
   * load held.
   */
  activate(): () => void {
    this.#pendingDispose = undefined;
    if (!this.#active) {
      this.#active = true;
      globalThis.document?.addEventListener(
        "visibilitychange",
        this.#onVisibilityChange
      );
      if (
        this.#options.filterSubagentMessages ||
        this.#options.scopedSubagents ||
        this.#options.onToolEvent != null
      ) {
        // Read ahead of the first run, which needs it to pick stream modes.
        void serverInfo(this.#accessors.getClient());
      }
      this.#syncWatcher();
      const join = this.#heldJoin;
      const tools = this.#heldTools;
      this.#dropHeld();
      // The run answers the head's calls, and the queue drains when it ends.
      if (join != null) {
        join();
      } else {
        if (tools != null) this.#flushHeadToolCalls(tools);
        this.#drainQueue();
      }
    }
    return () => {
      if (this.#disposed) return;
      const pending = {};
      this.#pendingDispose = pending;
      queueTask(() => {
        if (this.#pendingDispose === pending) this.dispose();
      });
    };
  }

  /**
   * Load a thread. Another thread is switched to, as with
   * {@link switchThread}. The current one is read again, and when no run
   * streams, the read replaces values left from earlier streams. Unless
   * `durableRuns` is `false`, the thread's running run is joined after the
   * read.
   *
   * @returns {@link hydrationPromise}.
   */
  hydrate(threadId: string | null = this.#threadId ?? null): Promise<void> {
    if ((threadId ?? undefined) !== this.#threadId) {
      this.switchThread(threadId);
    } else if (threadId != null) {
      this.#startLoad(this.#reload(threadId, {}, true));
    }
    return this.#hydration;
  }

  /**
   * Opens the thread watcher when it should run and closes it when it
   * shouldn't, on every state change.
   */
  #syncWatcher(): void {
    const threadId = this.#threadId;
    const wanted =
      this.#active &&
      !this.#disposed &&
      this.#options.watchThread !== false &&
      !this.#watchOff &&
      threadId != null &&
      threadId === this.#threadExists &&
      threadId !== this.#watchRefused &&
      !this.isLoading &&
      this.pendingRuns.size === 0 &&
      globalThis.document?.visibilityState !== "hidden";
    if (this.#watch != null && (!wanted || this.#watch.threadId !== threadId)) {
      this.#watch.controller.abort();
      this.#watch = undefined;
    }
    if (!wanted || this.#watch != null) return;

    const watch = { threadId, controller: new AbortController() };
    this.#watch = watch;
    const releaseStream = holdStream();
    void followThread(
      this.#accessors.getClient(),
      threadId,
      this.#watchCursor,
      (event, data) => this.#onThreadEvent(threadId, event, data),
      watch.controller.signal
    ).then((end) => {
      releaseStream();
      if (end === "unsupported") this.#watchOff = true;
      if (end === "refused") this.#watchRefused = threadId;
      // A failed watcher keeps its place, so it opens again only after the
      // next pause, not on the next state change.
      if (end !== "failed" && this.#watch === watch) this.#watch = undefined;
    });
  }

  #onThreadEvent(threadId: string, event: string, data: unknown): void {
    if (threadId !== this.#threadId) return;
    if (event === "gap") {
      // A load still looking for its run keeps the head in doubt until both
      // end, also when the gap's read fails and looks for none.
      this.#startLoad(
        Promise.all([
          this.#hydration,
          this.#reload(threadId, { quiet: true }, true),
        ]).then(() => undefined)
      );
      return;
    }
    const {
      run_id: runId,
      status,
      answered,
    } = (data ?? {}) as {
      run_id?: unknown;
      status?: unknown;
      answered?: unknown;
    };
    if (typeof runId !== "string") return;
    const seen = this.#threadRuns.get(runId);

    if (event === "interrupts") {
      // A replay can bring the answers of a run that ended since.
      if (seen === "ended" || !Array.isArray(answered)) return;
      const ids = answered.filter((id): id is string => typeof id === "string");
      this.#answeredBy.set(runId, ids);
      for (const id of ids) this.#answered.add(id);
      this.#notify();
      return;
    }
    if (event !== "metadata") return;

    if (status === "run_done") {
      const streamed = seen === "ended" || this.#liveRuns.has(runId);
      if (!streamed) {
        this.#endRun(runId, this.#reload(threadId, { quiet: true }));
      }
      return;
    }
    if (seen != null) return;
    this.#threadRuns.set(runId, "running");
    void this.#accessors
      .getClient()
      .runs.get(threadId, runId)
      // Unknown, the run shows when its end reads the state.
      .catch(() => undefined)
      .then((run) => {
        if (
          run == null ||
          threadId !== this.#threadId ||
          this.#threadRuns.get(runId) !== "running"
        ) {
          return;
        }
        if (run.status !== "pending" && run.status !== "running") {
          this.#endRun(runId, this.#reload(threadId, { quiet: true }));
          return;
        }
        const head = this.#history.data?.at(0)?.checkpoint?.checkpoint_id;
        void this.#join(
          runId,
          "-1",
          { checkpointId: head ?? undefined },
          true,
          run
        );
      });
  }

  /**
   * Marks a run ended and shows again what it answered elsewhere, once `read`
   * settles: until then the head shown is from before the run, with the
   * answered interrupts still pending. After 10 s they show again anyway, so
   * a read that hangs doesn't hide an interrupt still pending for good. One
   * that another run has answered since stays hidden until that run ends.
   * A run streamed here ends with its stream, not with the thread stream.
   */
  #endRun(runId: string, read?: Promise<void>): void {
    this.#threadRuns.set(runId, "ended");
    const ids = this.#answeredBy.get(runId);
    if (ids == null) return;
    this.#answeredBy.delete(runId);
    const unhide = () => {
      const held = new Set([...this.#answeredBy.values()].flat());
      for (const id of ids) if (!held.has(id)) this.#answered.delete(id);
      this.#notify();
    };
    if (read == null) {
      unhide();
      return;
    }
    void readOrTimeout(read).then(unhide);
  }

  /**
   * Settles once the latest thread load is done: its state read and, unless
   * `durableRuns` is `false`, the running run's lookup. It never rejects: a
   * failed read sets {@link error}.
   */
  get hydrationPromise(): Promise<void> {
    return this.#hydration;
  }

  /** Scoped subagents need their runs to publish subagent events. */
  #streamSubgraphs(
    submitOptions?: SubmitOptions<StateType, GetConfigurableType<Bag>>
  ): boolean | undefined {
    return (
      submitOptions?.streamSubgraphs ??
      (this.#options.scopedSubagents ? true : undefined)
    );
  }

  async #canFilter(): Promise<boolean> {
    const info = await serverInfo(this.#accessors.getClient());
    return info?.flags?.stream_namespaces === true;
  }

  /**
   * How a joined run streams, from its own options: subgraphs (so panels have
   * events to join), lifecycle events (so the main conversation knows its
   * subagents) and `values` (without which panels read their state). Only
   * with subgraphs and lifecycle, on a server with both flags, does its
   * stream carry the main conversation alone.
   */
  async #joinMode(
    threadId: string,
    runId: string,
    runInfo: Run | undefined,
    signal: AbortSignal
  ): Promise<{ filtered: boolean; subgraphs?: boolean; values: boolean }> {
    const info = await serverInfo(this.#accessors.getClient());
    const canFilter =
      info?.flags?.stream_namespaces === true &&
      info.flags.stream_lifecycle === true;
    // A server that can't filter isn't asked for the run just for its modes.
    const kwargs = (
      runInfo ??
      (canFilter
        ? await this.#accessors
            .getClient()
            .runs.get(threadId, runId, { signal })
            .catch(() => undefined)
        : undefined)
    )?.kwargs;
    // Unknown modes count as no `values`, which costs panels one more read.
    if (kwargs == null) return { filtered: false, values: false };
    const modes = kwargs.stream_mode;
    const asked = (mode: string) =>
      Array.isArray(modes) ? modes.includes(mode) : modes === mode;
    // The server's default is `values`.
    const values = modes == null || asked("values");
    if (!canFilter) return { filtered: false, values };
    const subgraphs = kwargs.subgraphs === true;
    return { filtered: subgraphs && asked("lifecycle"), subgraphs, values };
  }

  #reconnectOptions() {
    const {
      maxReconnectAttempts,
      reconnectDelayMs,
      onReconnect,
      onConnected,
      streamIdleReconnect,
    } = this.#options;
    return {
      maxReconnectAttempts,
      reconnectDelayMs,
      onReconnect,
      onConnected,
      streamIdleReconnect,
    };
  }

  async #reportRunEnd(
    threadId: string | undefined,
    runId: string,
    watch: RunWatch,
    outcome: RunOutcome
  ): Promise<void> {
    const { onRunEnd } = this.#options;
    const epoch = this.stream.epoch;
    if (threadId == null) return;
    if (onRunEnd == null && !this.stream.hasOpenSubagents()) return;
    let reason: RunEndReason;
    // Whether the server said how the run ended, not only that this client
    // stopped its stream or lost the connection while the run went on.
    let ended = true;
    // No refused answer ran a step, stale or not, so the subagents still open
    // aren't its.
    let refused = false;
    if (outcome === "aborted") {
      reason = "stopped";
      ended = false;
    } else if (outcome !== "success") {
      const { name } = outcome.error as { name?: unknown };
      refused = isRefusal(name);
      reason =
        name === "UserInterrupt" || name === "UserRollback"
          ? "stopped"
          : "error";
      // eslint-disable-next-line no-instanceof/no-instanceof
      ended = outcome.error instanceof StreamError;
    } else {
      // Servers that send no `end` event leave the run's status to a read.
      // A rolled back run is deleted.
      const status =
        watch.status ??
        (await this.#accessors
          .getClient()
          .runs.get(threadId, runId)
          .then(
            (run) => run.status,
            (error) =>
              (error as { status?: unknown })?.status === 404
                ? "rollback"
                : "success"
          ));
      if (status === "success") {
        reason = watch.paused ? "interrupt" : "success";
      } else if (status === "interrupted" || status === "rollback") {
        reason = "stopped";
      } else {
        reason = "error";
      }
    }
    // Subagents the run left open take its word, unless another stream began.
    if (
      ended &&
      !refused &&
      (reason === "error" || reason === "stopped") &&
      this.stream.epoch === epoch
    ) {
      this.stream.closeOpenSubagents(`The run ended: ${reason}`);
    }
    if (!this.#disposed) onRunEnd?.({ runId, reason });
  }

  #flushHeadToolCalls(head: ThreadState<StateType> | undefined): void {
    // Thread state values never carry `__interrupt__`; a pending call is in
    // the head's tasks.
    this.#flushPendingHeadlessToolInterrupts({
      __interrupt__: head?.tasks?.flatMap((task) => task.interrupts ?? []),
    });
  }

  #flushPendingHeadlessToolInterrupts(
    values: Record<string, unknown> | null | undefined
  ): void {
    // A read or run that settles after dispose() runs no tools.
    if (this.#disposed) return;
    const threadId = this.#threadId;
    const batch: { threadId: string | undefined; command?: unknown } = {
      threadId,
    };
    flushPendingHeadlessToolInterrupts(
      values,
      this.#options.tools,
      this.#handledHeadlessToolInterruptIds,
      {
        onTool: this.#options.onTool,
        defer: (run) => {
          this.#headlessRuns.add(batch);
          this.#notify();
          void Promise.resolve().then(() => {
            if (this.#disposed) {
              this.#headlessRuns.delete(batch);
              return;
            }
            run();
          });
        },
        resumeSubmit: (command) => {
          // submit() resumes the current thread. The call stays pending on its
          // own thread and runs again when that thread is read.
          if (this.#disposed || threadId !== this.#threadId) {
            this.#headlessRuns.delete(batch);
            return;
          }
          batch.command = command;
          // The run that raised the interrupt may still run server tools from
          // the same response. Queue the resume behind it so those settle
          // once, as respondAll() does, and the batch stays counted until
          // that run starts.
          void this.submit(null as unknown as StateType, {
            multitaskStrategy: "enqueue",
            command,
          });
        },
      }
    );
  }
}
