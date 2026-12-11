import { v7 as uuidv7 } from "@langchain/core/utils/uuid";

import {
  Checkpoint,
  Config,
  DefaultValues,
  Metadata,
  SortOrder,
  Thread,
  ThreadSelectField,
  ThreadSortBy,
  ThreadState,
  ThreadStateSelectField,
  ThreadStatus,
  ThreadValuesFilter,
} from "../../schema.js";
import type { Command, OnConflictBehavior, StreamEvent } from "../../types.js";
import type { ThreadStreamMode } from "../../types.stream.js";
import { BaseClient, encodePathSegment } from "../base.js";
import { ThreadStream } from "../stream/index.js";
import type {
  ThreadStreamOptions,
  ThreadStreamTransportKind,
} from "../stream/types.js";
import { DEFAULT_MAX_RECONNECT_ATTEMPTS } from "../../utils/reconnect.js";
import { ProtocolSseTransportAdapter } from "../stream/transport/http.js";
import { ProtocolWebSocketTransportAdapter } from "../stream/transport/websocket.js";
import type { TransportAdapter } from "../stream/transport.js";

let warnedThreadsStream = false;

// `RemoteGraph` in `@langchain/langgraph` marks its calls with this key. Its
// users never call `threads.stream()` themselves, so the warning's advice
// doesn't fit them.
const SKIP_THREADS_STREAM_WARNING = Symbol.for(
  "langgraph.threads_stream.skip_deprecation_warning"
);

export class ThreadsClient<
  TStateType = DefaultValues,
  TUpdateType = TStateType,
> extends BaseClient {
  /**
   * Get a thread by ID.
   *
   * @param threadId ID of the thread.
   * @returns The thread.
   */
  async get<ValuesType = TStateType>(
    threadId: string,
    options?: { signal?: AbortSignal; include?: string[] }
  ): Promise<Thread<ValuesType>> {
    return this.request<Thread<ValuesType>>(
      `/threads/${encodePathSegment(threadId)}`,
      {
        params: {
          include: options?.include ?? undefined,
        },
        signal: options?.signal,
      }
    );
  }

  /**
   * Create a new thread.
   *
   * @param payload Payload for creating a thread.
   * @returns The created thread.
   */
  async create(payload?: {
    metadata?: Metadata;
    threadId?: string;
    ifExists?: OnConflictBehavior;
    graphId?: string;
    supersteps?: Array<{
      updates: Array<{ values: unknown; command?: Command; asNode: string }>;
    }>;
    ttl?: number | { ttl: number; strategy?: "delete" };
    signal?: AbortSignal;
  }): Promise<Thread<TStateType>> {
    const ttlPayload =
      typeof payload?.ttl === "number"
        ? { ttl: payload.ttl, strategy: "delete" as const }
        : payload?.ttl;

    return this.request<Thread<TStateType>>(`/threads`, {
      method: "POST",
      json: {
        metadata: {
          ...payload?.metadata,
          graph_id: payload?.graphId,
        },
        thread_id: payload?.threadId,
        if_exists: payload?.ifExists,
        supersteps: payload?.supersteps?.map((s) => ({
          updates: s.updates.map((u) => ({
            values: u.values,
            command: u.command,
            as_node: u.asNode,
          })),
        })),
        ttl: ttlPayload,
      },
      signal: payload?.signal,
    });
  }

  /**
   * Copy an existing thread
   * @param threadId ID of the thread to be copied
   * @returns Newly copied thread
   */
  async copy(
    threadId: string,
    options?: { signal?: AbortSignal }
  ): Promise<Thread<TStateType>> {
    return this.request<Thread<TStateType>>(
      `/threads/${encodePathSegment(threadId)}/copy`,
      {
        method: "POST",
        signal: options?.signal,
      }
    );
  }

  /**
   * Update a thread.
   *
   * @param threadId ID of the thread.
   * @param payload Payload for updating the thread.
   * @returns The updated thread.
   */
  async update(
    threadId: string,
    payload?: {
      metadata?: Metadata;
      ttl?: number | { ttl: number; strategy?: "delete" };
      returnMinimal?: false;
      signal?: AbortSignal;
    }
  ): Promise<Thread>;
  async update(
    threadId: string,
    payload: {
      metadata?: Metadata;
      ttl?: number | { ttl: number; strategy?: "delete" };
      returnMinimal: true;
      signal?: AbortSignal;
    }
  ): Promise<void>;
  async update(
    threadId: string,
    payload: {
      metadata?: Metadata;
      ttl?: number | { ttl: number; strategy?: "delete" };
      returnMinimal: boolean;
      signal?: AbortSignal;
    }
  ): Promise<Thread | void>;
  async update(
    threadId: string,
    payload?: {
      metadata?: Metadata;
      ttl?: number | { ttl: number; strategy?: "delete" };
      returnMinimal?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<Thread | void> {
    const ttlPayload =
      typeof payload?.ttl === "number"
        ? { ttl: payload.ttl, strategy: "delete" as const }
        : payload?.ttl;

    return this.request<Thread | void>(
      `/threads/${encodePathSegment(threadId)}`,
      {
        method: "PATCH",
        headers: payload?.returnMinimal
          ? { Prefer: "return=minimal" }
          : undefined,
        json: { metadata: payload?.metadata, ttl: ttlPayload },
        signal: payload?.signal,
      }
    );
  }

  /**
   * Delete a thread.
   *
   * @param threadId ID of the thread.
   */
  async delete(
    threadId: string,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    return this.request<void>(`/threads/${encodePathSegment(threadId)}`, {
      method: "DELETE",
      signal: options?.signal,
    });
  }

  /**
   * Prune threads by ID. The 'delete' strategy removes threads entirely.
   * The 'keep_latest' strategy prunes old checkpoints but keeps threads
   * and their latest state.
   *
   * @param threadIds List of thread IDs to prune.
   * @param options Additional options for pruning.
   * @param options.strategy The prune strategy. Defaults to 'delete'.
   * @param options.signal Signal to abort the request.
   * @returns An object containing `pruned_count`.
   */
  async prune(
    threadIds: string[],
    options?: {
      strategy?: "delete" | "keep_latest";
      signal?: AbortSignal;
    }
  ): Promise<{ pruned_count: number }> {
    return this.request<{ pruned_count: number }>("/threads/prune", {
      method: "POST",
      json: {
        thread_ids: threadIds,
        strategy: options?.strategy ?? "delete",
      },
      signal: options?.signal,
    });
  }

  /**
   * List threads
   *
   * @param query Query options
   * @returns List of threads
   */
  async search<ValuesType = TStateType>(query?: {
    metadata?: Metadata;
    ids?: string[];
    limit?: number;
    offset?: number;
    status?: ThreadStatus;
    sortBy?: ThreadSortBy;
    sortOrder?: SortOrder;
    select?: ThreadSelectField[];
    values?: ThreadValuesFilter;
    extract?: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<Thread<ValuesType>[]> {
    return this.request<Thread<ValuesType>[]>("/threads/search", {
      method: "POST",
      json: {
        metadata: query?.metadata ?? undefined,
        ids: query?.ids ?? undefined,
        limit: query?.limit ?? 10,
        offset: query?.offset ?? 0,
        status: query?.status,
        sort_by: query?.sortBy,
        sort_order: query?.sortOrder,
        select: query?.select ?? undefined,
        values: query?.values ?? undefined,
        extract: query?.extract ?? undefined,
      },
      signal: query?.signal,
    });
  }

  /**
   * Count threads matching filters.
   *
   * @param query.metadata Thread metadata to filter on.
   * @param query.values State values to filter on.
   * @param query.status Thread status to filter on.
   * @returns Number of threads matching the criteria.
   */
  async count<ValuesType = TStateType>(query?: {
    metadata?: Metadata;
    values?: ValuesType;
    status?: ThreadStatus;
    signal?: AbortSignal;
  }): Promise<number> {
    return this.request<number>(`/threads/count`, {
      method: "POST",
      json: {
        metadata: query?.metadata ?? undefined,
        values: query?.values ?? undefined,
        status: query?.status ?? undefined,
      },
      signal: query?.signal,
    });
  }

  /**
   * Get state for a thread.
   *
   * @param threadId ID of the thread.
   * @param checkpoint Checkpoint (or checkpoint ID) to read the state at.
   * @param options.select Fields to include in the response. Use
   * `values.<key>` to return a single state key, which lets the server skip
   * loading the rest of the state. Fields not selected are omitted from the
   * response. Defaults to all fields.
   * @returns Thread state.
   *
   * @example
   * ```ts
   * const { values } = await client.threads.getState(threadId, undefined, {
   *   select: ["values.messages"],
   * });
   * ```
   */
  async getState<ValuesType = TStateType>(
    threadId: string,
    checkpoint?: Checkpoint | string,
    options?: {
      subgraphs?: boolean;
      select?: ThreadStateSelectField[];
      signal?: AbortSignal;
    }
  ): Promise<ThreadState<ValuesType>> {
    if (checkpoint != null) {
      if (typeof checkpoint !== "string") {
        return this.request<ThreadState<ValuesType>>(
          `/threads/${encodePathSegment(threadId)}/state/checkpoint`,
          {
            method: "POST",
            json: {
              checkpoint,
              subgraphs: options?.subgraphs,
              select: options?.select,
            },
            signal: options?.signal,
          }
        );
      }

      // deprecated
      return this.request<ThreadState<ValuesType>>(
        `/threads/${encodePathSegment(threadId)}/state/${encodePathSegment(checkpoint)}`,
        {
          params: { subgraphs: options?.subgraphs, select: options?.select },
          signal: options?.signal,
        }
      );
    }

    return this.request<ThreadState<ValuesType>>(
      `/threads/${encodePathSegment(threadId)}/state`,
      {
        params: { subgraphs: options?.subgraphs, select: options?.select },
        signal: options?.signal,
        // Coalesce concurrent identical reads (e.g. two controllers
        // hydrating the same thread on reconnect). Skipped automatically
        // when a caller supplies its own `signal`.
        dedupe: true,
      }
    );
  }

  /**
   * Add state to a thread.
   *
   * @param threadId The ID of the thread.
   * @returns
   */
  async updateState<ValuesType = TUpdateType>(
    threadId: string,
    options: {
      values: ValuesType;
      checkpoint?: Checkpoint;
      checkpointId?: string;
      asNode?: string;
      signal?: AbortSignal;
    }
  ): Promise<Pick<Config, "configurable">> {
    return this.request<Pick<Config, "configurable">>(
      `/threads/${encodePathSegment(threadId)}/state`,
      {
        method: "POST",
        json: {
          values: options.values,
          checkpoint: options.checkpoint,
          checkpoint_id: options.checkpointId,
          as_node: options?.asNode,
        },
        signal: options?.signal,
      }
    );
  }

  /**
   * Patch the metadata of a thread.
   *
   * @param threadIdOrConfig Thread ID or config to patch the state of.
   * @param metadata Metadata to patch the state with.
   */
  async patchState(
    threadIdOrConfig: string | Config,
    metadata: Metadata,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    let threadId: string;

    if (typeof threadIdOrConfig !== "string") {
      if (typeof threadIdOrConfig.configurable?.thread_id !== "string") {
        throw new Error(
          "Thread ID is required when updating state with a config."
        );
      }
      threadId = threadIdOrConfig.configurable.thread_id;
    } else {
      threadId = threadIdOrConfig;
    }

    return this.request<void>(`/threads/${encodePathSegment(threadId)}/state`, {
      method: "PATCH",
      json: { metadata },
      signal: options?.signal,
    });
  }

  /**
   * Get all past states for a thread.
   *
   * @param threadId ID of the thread.
   * @param options Additional options.
   * @param options.select Fields to include in each state. Use
   * `values.<key>` to return a single state key. Fields not selected are
   * omitted from the response. Defaults to all fields.
   * @returns List of thread states.
   */
  async getHistory<ValuesType = TStateType>(
    threadId: string,
    options?: {
      limit?: number;
      before?: Config;
      checkpoint?: Partial<Omit<Checkpoint, "thread_id">>;
      metadata?: Metadata;
      select?: ThreadStateSelectField[];
      signal?: AbortSignal;
    }
  ): Promise<ThreadState<ValuesType>[]> {
    return this.request<ThreadState<ValuesType>[]>(
      `/threads/${encodePathSegment(threadId)}/history`,
      {
        method: "POST",
        json: {
          limit: options?.limit ?? 10,
          before: options?.before,
          metadata: options?.metadata,
          checkpoint: options?.checkpoint,
          select: options?.select,
        },
        signal: options?.signal,
        // `getHistory` is a read despite using POST — coalesce the
        // hydrate-time discovery seed when two controllers reconnect to
        // the same thread concurrently. Skipped when `signal` is set.
        dedupe: true,
      }
    );
  }

  async *joinStream(
    threadId: string,
    options?: {
      lastEventId?: string;
      streamMode?: ThreadStreamMode | ThreadStreamMode[];
      signal?: AbortSignal;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): AsyncGenerator<{ id?: string; event: StreamEvent; data: any }> {
    const streamModes = [options?.streamMode ?? []].flat();
    yield* this.streamWithRetry({
      endpoint: `/threads/${encodePathSegment(threadId)}/stream`,
      method: "GET",
      signal: options?.signal,
      headers: options?.lastEventId
        ? { "Last-Event-ID": options.lastEventId }
        : undefined,
      params: streamModes.length
        ? {
            stream_mode: streamModes,
            // Older servers read only `stream_modes`, as one comma-joined value.
            stream_modes: streamModes.join(","),
          }
        : undefined,
    });
  }

  /**
   * Open a protocol stream over the thread-centric v2 protocol.
   *
   * Returns a {@link ThreadStream} with lazy getters
   * (`.messages`, `.values`, `.toolCalls`, `.subgraphs`, `.subagents`,
   * `.output`) and `thread.run.start({ input, ... })` for starting runs.
   * Mirrors the in-process `graph.streamEvents(..., { version: "v3" })` API.
   *
   * The thread is bound to `options.assistantId` for its lifetime.
   * The wire transport defaults to SSE; pass `transport: "websocket"`
   * in options (or configure `streamProtocol: "v2-websocket"` on the
   * client) to use a WebSocket instead.
   *
   * @example New thread (UUID generated client-side)
   * ```ts
   * const thread = client.threads.stream({ assistantId: "my-agent" });
   * ```
   *
   * @example Attach to an existing thread
   * ```ts
   * const thread = client.threads.stream(threadId, { assistantId: "my-agent" });
   * ```
   *
   * @example WebSocket transport
   * ```ts
   * const thread = client.threads.stream({
   *   assistantId: "my-agent",
   *   transport: "websocket",
   * });
   * ```
   *
   * @deprecated Removed in the next major. Use `client.runs.stream()` to
   * start a run and stream it, `client.runs.joinStream()` to join a run's
   * stream, and `client.threads.joinStream()` to follow a thread. See
   * https://docs.langchain.com/oss/javascript/migrate/event-streaming
   */
  stream<TExtensions extends Record<string, unknown> = Record<string, unknown>>(
    options: ThreadStreamOptions
  ): ThreadStream<TExtensions>;
  /**
   * @deprecated Removed in the next major. Use `client.runs.stream()` to
   * start a run and stream it, `client.runs.joinStream()` to join a run's
   * stream, and `client.threads.joinStream()` to follow a thread. See
   * https://docs.langchain.com/oss/javascript/migrate/event-streaming
   */
  stream<TExtensions extends Record<string, unknown> = Record<string, unknown>>(
    threadId: string,
    options: ThreadStreamOptions
  ): ThreadStream<TExtensions>;
  stream<TExtensions extends Record<string, unknown> = Record<string, unknown>>(
    threadIdOrOptions: string | ThreadStreamOptions,
    maybeOptions?: ThreadStreamOptions
  ): ThreadStream<TExtensions> {
    const { threadId, options } =
      typeof threadIdOrOptions === "string"
        ? {
            threadId: threadIdOrOptions,
            options: maybeOptions as ThreadStreamOptions,
          }
        : // A nullish first arg is the generate-thread-id form, not the
          // options-only overload. Without this branch, a runtime
          // `stream(null, opts)` binds `null` to `options` and the
          // `options.fetch` read below throws. Use the second arg as options.
          // (Cast: the declared type excludes null, but callers can reach
          // here at runtime, e.g. an in-flight reconnect after the id clears.)
          (threadIdOrOptions as ThreadStreamOptions | null | undefined) == null
          ? {
              threadId: uuidv7(),
              options: maybeOptions as ThreadStreamOptions,
            }
          : { threadId: uuidv7(), options: threadIdOrOptions };

    if (
      !warnedThreadsStream &&
      !(options != null && SKIP_THREADS_STREAM_WARNING in options)
    ) {
      warnedThreadsStream = true;
      console.warn(
        "@langchain/langgraph-sdk: client.threads.stream() is deprecated and will be removed in the next major. Use client.runs.stream() to start a run and stream it, client.runs.joinStream() to join a run's stream, or client.threads.joinStream() to follow a thread. See https://docs.langchain.com/oss/javascript/migrate/event-streaming"
      );
    }

    // `transport` accepts either a preset string (`"sse"` / `"websocket"`)
    // or a custom {@link AgentServerAdapter}. A custom adapter replaces
    // the built-in factories entirely — this is the seam that lets users
    // point `useStream` at any agent server (including the thin wrappers
    // produced by `HttpAgentServerAdapter`).
    // When callers supply `fetch`, use it verbatim (tests, auth shims). Otherwise
    // route protocol HTTP and media URL fetches through AsyncCaller like REST.
    const userFetch = options.fetch;
    const protocolFetch =
      userFetch ?? this.asyncCaller.fetch.bind(this.asyncCaller);

    let transport: TransportAdapter;
    if (options.transport != null && typeof options.transport !== "string") {
      transport = options.transport;
      // Bind (or re-bind) the caller-supplied adapter to this thread so a
      // single instance can follow lazy creation (the first `submit()` on a
      // `threadId: null` controller mints the id here) and thread switches.
      // No-op for adapters that bake `threadId` at construction.
      transport.setThreadId?.(threadId);
    } else {
      const transportKind: ThreadStreamTransportKind =
        options.transport ??
        (this.streamProtocol === "v2-websocket" ? "websocket" : "sse");
      const maxReconnectAttempts =
        options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;

      /**
       * Common options for both transports.
       */
      const commonOpts = {
        apiUrl: this.apiUrl,
        threadId,
        defaultHeaders: this.defaultHeaders,
        onRequest: this.onRequest,
        maxReconnectAttempts,
        reconnectDelayMs: options.reconnectDelayMs,
        onReconnect: options.onReconnect,
        onConnected: options.onConnected,
      };

      transport =
        transportKind === "websocket"
          ? new ProtocolWebSocketTransportAdapter({
              ...commonOpts,
              webSocketFactory: options.webSocketFactory,
            })
          : new ProtocolSseTransportAdapter({
              ...commonOpts,
              idleReconnect: options.streamIdleReconnect,
              fetch: userFetch,
              asyncCaller: userFetch ? undefined : this.asyncCaller,
            });
    }

    return new ThreadStream<TExtensions>(transport, {
      ...options,
      fetch: protocolFetch,
    });
  }
}
