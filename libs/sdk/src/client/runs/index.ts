import {
  CancelAction,
  DefaultValues,
  Run,
  RunSelectField,
  RunStatus,
  ThreadState,
} from "../../schema.js";
import type {
  RunsCreatePayload,
  RunsStreamPayload,
  RunsWaitPayload,
  StreamEvent,
} from "../../types.js";
import type { StreamMode, TypedAsyncGenerator } from "../../types.stream.js";
import type {
  IdleReconnectMode,
  StreamReconnectOptions,
} from "../../utils/stream.js";

import {
  BaseClient,
  getRunMetadataFromResponse,
  encodePathSegment,
} from "../base.js";
import { inNamespaces } from "./namespaces.js";

export class RunsClient<
  TStateType = DefaultValues,
  TUpdateType = TStateType,
  TCustomEventType = unknown,
> extends BaseClient {
  stream<
    TStreamMode extends StreamMode | StreamMode[] = StreamMode,
    TSubgraphs extends boolean = false,
  >(
    threadId: null,
    assistantId: string,
    payload?: Omit<
      RunsStreamPayload<TStreamMode, TSubgraphs>,
      "multitaskStrategy" | "onCompletion"
    >
  ): TypedAsyncGenerator<
    TStreamMode,
    TSubgraphs,
    TStateType,
    TUpdateType,
    TCustomEventType
  >;

  stream<
    TStreamMode extends StreamMode | StreamMode[] = StreamMode,
    TSubgraphs extends boolean = false,
  >(
    threadId: string,
    assistantId: string,
    payload?: RunsStreamPayload<TStreamMode, TSubgraphs>
  ): TypedAsyncGenerator<
    TStreamMode,
    TSubgraphs,
    TStateType,
    TUpdateType,
    TCustomEventType
  >;

  /**
   * Create a run and stream the results.
   *
   * @param threadId The ID of the thread.
   * @param assistantId Assistant ID to use for this run.
   * @param payload Payload for creating a run.
   */
  async *stream<
    TStreamMode extends StreamMode | StreamMode[] = StreamMode,
    TSubgraphs extends boolean = false,
  >(
    threadId: string | null,
    assistantId: string,
    payload?: RunsStreamPayload<TStreamMode, TSubgraphs>
  ): TypedAsyncGenerator<
    TStreamMode,
    TSubgraphs,
    TStateType,
    TUpdateType,
    TCustomEventType
  > {
    const json: Record<string, unknown> = {
      input: payload?.input,
      command: payload?.command,
      config: payload?.config,
      context: payload?.context,
      metadata: payload?.metadata,
      stream_mode: payload?.streamMode,
      stream_subgraphs: payload?.streamSubgraphs,
      stream_resumable: payload?.streamResumable,
      feedback_keys: payload?.feedbackKeys,
      assistant_id: assistantId,
      interrupt_before: payload?.interruptBefore,
      interrupt_after: payload?.interruptAfter,
      checkpoint: payload?.checkpoint,
      checkpoint_id: payload?.checkpointId,
      webhook: payload?.webhook,
      strict_resume: payload?.strictResume,
      multitask_strategy: payload?.multitaskStrategy,
      on_completion: payload?.onCompletion,
      on_disconnect: payload?.onDisconnect,
      after_seconds: payload?.afterSeconds,
      if_not_exists: payload?.ifNotExists,
      checkpoint_during: payload?.checkpointDuring,
      durability: payload?.durability,
      langsmith_tracer: payload?._langsmithTracer
        ? {
            project_name: payload?._langsmithTracer?.projectName,
            example_id: payload?._langsmithTracer?.exampleId,
          }
        : undefined,
    };

    let runId: string | undefined;
    let runPath: string | undefined;
    const runCreated = (run: { run_id: string; thread_id?: string }) => {
      runId = run.run_id;
      payload?.onRunCreated?.(run);
    };

    yield* this.streamWithRetry({
      endpoint:
        threadId == null
          ? `/runs/stream`
          : `/threads/${encodePathSegment(threadId)}/runs/stream`,
      method: "POST",
      json,
      signal: payload?.signal,
      idleReconnect: payload?.streamIdleReconnect,
      maxRetries: payload?.maxReconnectAttempts,
      reconnectDelayMs: payload?.reconnectDelayMs,
      onReconnect: payload?.onReconnect,
      onConnected: payload?.onConnected,
      params: { namespace: payload?.streamNamespaces },
      keep: inNamespaces(payload?.streamNamespaces),
      // A run's join route is its `Content-Location` plus `/stream` on every
      // server, threadless runs included. The in-memory server keeps a run's
      // events for a rejoin only when it is resumable, so another run fails
      // on a drop rather than risk skipping what it missed.
      fallbackReconnectPath: () => {
        if (!payload?.streamResumable) return undefined;
        if (runPath != null) return `${runPath}/stream`;
        if (threadId == null || runId == null) return undefined;
        return `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}/stream`;
      },
      onInitialResponse: (response) => {
        const runMetadata = getRunMetadataFromResponse(response);
        if (runMetadata == null) return;
        runPath = response.headers.get("Content-Location") ?? undefined;
        runCreated(runMetadata);
      },
      // A CORS config that doesn't expose `Content-Location` hides the run id
      // until the run's first event.
      onEvent: ({ event, data }) => {
        if (runId != null || event !== "metadata") return;
        const id = (data as { run_id?: unknown } | null)?.run_id;
        if (typeof id === "string") {
          runCreated({ run_id: id, thread_id: threadId ?? undefined });
        }
      },
    }) as TypedAsyncGenerator<
      TStreamMode,
      TSubgraphs,
      TStateType,
      TUpdateType,
      TCustomEventType
    >;
  }

  /**
   * Create a run.
   *
   * @param threadId The ID of the thread.
   * @param assistantId Assistant ID to use for this run.
   * @param payload Payload for creating a run.
   * @returns The created run.
   */
  async create(
    threadId: string | null,
    assistantId: string,
    payload?: RunsCreatePayload
  ): Promise<Run> {
    const json: Record<string, unknown> = {
      input: payload?.input,
      command: payload?.command,
      config: payload?.config,
      context: payload?.context,
      metadata: payload?.metadata,
      stream_mode: payload?.streamMode,
      stream_subgraphs: payload?.streamSubgraphs,
      stream_resumable: payload?.streamResumable,
      feedback_keys: payload?.feedbackKeys,
      assistant_id: assistantId,
      interrupt_before: payload?.interruptBefore,
      interrupt_after: payload?.interruptAfter,
      webhook: payload?.webhook,
      checkpoint: payload?.checkpoint,
      checkpoint_id: payload?.checkpointId,
      strict_resume: payload?.strictResume,
      multitask_strategy: payload?.multitaskStrategy,
      after_seconds: payload?.afterSeconds,
      if_not_exists: payload?.ifNotExists,
      checkpoint_during: payload?.checkpointDuring,
      durability: payload?.durability,
      on_completion: payload?.onCompletion,
      langsmith_tracer: payload?._langsmithTracer
        ? {
            project_name: payload?._langsmithTracer?.projectName,
            example_id: payload?._langsmithTracer?.exampleId,
          }
        : undefined,
    };

    const endpoint =
      threadId === null
        ? "/runs"
        : `/threads/${encodePathSegment(threadId)}/runs`;
    const [run, response] = await this.request<Run>(endpoint, {
      method: "POST",
      json,
      signal: payload?.signal,
      withResponse: true,
    });

    const runMetadata = getRunMetadataFromResponse(response);
    if (runMetadata) payload?.onRunCreated?.(runMetadata);

    return run;
  }

  /**
   * Create a batch of stateless background runs.
   *
   * @param payloads An array of payloads for creating runs.
   * @returns An array of created runs.
   */
  async createBatch(
    payloads: (Omit<RunsCreatePayload, "signal"> & { assistantId: string })[],
    options?: { signal?: AbortSignal }
  ): Promise<Run[]> {
    const filteredPayloads = payloads
      .map((payload) => ({ ...payload, assistant_id: payload.assistantId }))
      .map((payload) => {
        return Object.fromEntries(
          Object.entries(payload).filter(([_, v]) => v !== undefined)
        );
      });

    return this.request<Run[]>("/runs/batch", {
      method: "POST",
      json: filteredPayloads,
      signal: options?.signal,
    });
  }

  async wait(
    threadId: null,
    assistantId: string,
    payload?: Omit<RunsWaitPayload, "multitaskStrategy" | "onCompletion">
  ): Promise<ThreadState["values"]>;

  async wait(
    threadId: string,
    assistantId: string,
    payload?: RunsWaitPayload
  ): Promise<ThreadState["values"]>;

  /**
   * Create a run and wait for it to complete.
   *
   * @param threadId The ID of the thread.
   * @param assistantId Assistant ID to use for this run.
   * @param payload Payload for creating a run.
   * @returns The last values chunk of the thread.
   */
  async wait(
    threadId: string | null,
    assistantId: string,
    payload?: RunsWaitPayload
  ): Promise<ThreadState["values"]> {
    const json: Record<string, unknown> = {
      input: payload?.input,
      command: payload?.command,
      config: payload?.config,
      context: payload?.context,
      metadata: payload?.metadata,
      assistant_id: assistantId,
      interrupt_before: payload?.interruptBefore,
      interrupt_after: payload?.interruptAfter,
      checkpoint: payload?.checkpoint,
      checkpoint_id: payload?.checkpointId,
      webhook: payload?.webhook,
      strict_resume: payload?.strictResume,
      multitask_strategy: payload?.multitaskStrategy,
      on_completion: payload?.onCompletion,
      on_disconnect: payload?.onDisconnect,
      after_seconds: payload?.afterSeconds,
      if_not_exists: payload?.ifNotExists,
      checkpoint_during: payload?.checkpointDuring,
      durability: payload?.durability,
      langsmith_tracer: payload?._langsmithTracer
        ? {
            project_name: payload?._langsmithTracer?.projectName,
            example_id: payload?._langsmithTracer?.exampleId,
          }
        : undefined,
    };
    const endpoint =
      threadId == null
        ? `/runs/wait`
        : `/threads/${encodePathSegment(threadId)}/runs/wait`;
    const [run, response] = await this.request<ThreadState["values"]>(
      endpoint,
      {
        method: "POST",
        json,
        timeoutMs: null,
        signal: payload?.signal,
        withResponse: true,
      }
    );

    const runMetadata = getRunMetadataFromResponse(response);
    if (runMetadata) payload?.onRunCreated?.(runMetadata);

    const raiseError =
      payload?.raiseError !== undefined ? payload.raiseError : true;
    if (
      raiseError &&
      "__error__" in run &&
      typeof run.__error__ === "object" &&
      run.__error__ &&
      "error" in run.__error__ &&
      "message" in run.__error__
    ) {
      throw new Error(`${run.__error__?.error}: ${run.__error__?.message}`);
    }
    return run;
  }

  /**
   * List all runs for a thread.
   *
   * @param threadId The ID of the thread.
   * @param options Filtering and pagination options.
   * @returns List of runs.
   */
  async list(
    threadId: string,
    options?: {
      limit?: number;
      offset?: number;
      status?: RunStatus;
      select?: RunSelectField[];
      signal?: AbortSignal;
    }
  ): Promise<Run[]> {
    return this.request<Run[]>(`/threads/${encodePathSegment(threadId)}/runs`, {
      params: {
        limit: options?.limit ?? 10,
        offset: options?.offset ?? 0,
        status: options?.status ?? undefined,
        select: options?.select ?? undefined,
      },
      signal: options?.signal,
    });
  }

  /**
   * Get a run by ID.
   *
   * @param threadId The ID of the thread.
   * @param runId The ID of the run.
   * @returns The run.
   */
  async get(
    threadId: string,
    runId: string,
    options?: { signal?: AbortSignal }
  ): Promise<Run> {
    return this.request<Run>(
      `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}`,
      {
        signal: options?.signal,
      }
    );
  }

  /**
   * Cancel a run.
   *
   * @param threadId The ID of the thread.
   * @param runId The ID of the run.
   * @param wait Whether to block when canceling
   * @param action Action to take when cancelling the run. Possible values are `interrupt` or `rollback`. Default is `interrupt`.
   * @param options.reason `taken` marks run input absorbed for steering. The server records a `cancel_reason` starting with `taken:`. Only valid with `action: "interrupt"`.
   * @returns
   */
  async cancel(
    threadId: string,
    runId: string,
    wait: boolean = false,
    action: CancelAction = "interrupt",
    options: { signal?: AbortSignal; reason?: "taken" } = {}
  ): Promise<void> {
    return this.request<void>(
      `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}/cancel`,
      {
        method: "POST",
        params: { wait: wait ? "1" : "0", action, reason: options?.reason },
        signal: options?.signal,
      }
    );
  }

  /**
   * Cancel one or more runs.
   *
   * @param options Options for cancelling runs.
   * @returns
   */
  async cancelMany(options: {
    threadId?: string;
    runIds?: string[];
    status?: "pending" | "running" | "all";
    action?: CancelAction;
    signal?: AbortSignal;
  }): Promise<void> {
    return this.request<void>(`/runs/cancel`, {
      method: "POST",
      json: {
        thread_id: options.threadId,
        run_ids: options.runIds,
        status: options.status,
      },
      params: { action: options.action },
      signal: options.signal,
    });
  }

  /**
   * Block until a run is done.
   *
   * @param threadId The ID of the thread.
   * @param runId The ID of the run.
   * @returns
   */
  async join(
    threadId: string,
    runId: string,
    options?: { cancelOnDisconnect?: boolean; signal?: AbortSignal }
  ): Promise<TStateType> {
    return this.request<TStateType>(
      `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}/join`,
      {
        timeoutMs: null,
        params: {
          cancel_on_disconnect: options?.cancelOnDisconnect ? "1" : "0",
        },
        signal: options?.signal,
      }
    );
  }

  /**
   * Stream output from a run in real-time, until the run is done.
   *
   * @param threadId The ID of the thread.
   * @param runId The ID of the run.
   * @param options Additional options for controlling the stream behavior.
   * @returns An async generator yielding stream parts.
   */
  async *joinStream(
    threadId: string | undefined | null,
    runId: string,
    options?:
      | ({
          signal?: AbortSignal;
          cancelOnDisconnect?: boolean;
          lastEventId?: string;
          /**
           * The checkpoint whose state the caller already shows, such as the
           * thread's head. Servers that support it send only the run's events
           * after this checkpoint, or the whole run when it is not one of the
           * run's; other servers ignore it. Send it with `lastEventId: "-1"`, so
           * those servers replay the whole run instead of only new events. A
           * `lastEventId` other than `"-1"` takes precedence.
           */
          checkpointId?: string;
          streamMode?: StreamMode | StreamMode[];
          /**
           * Stream only these namespaces of the run (`""` is the root graph), each
           * without the subagents it starts. Servers without the `stream_namespaces`
           * flag in `/info` send every event, and the client drops the others.
           */
          streamNamespaces?: string[];
          /**
           * Idle-reconnect policy.
           *
           * Guards against half-open sockets that hang with no
           * error or close; on idle the read re-joins with the last seen
           * `Last-Event-ID`.
           *
           * - `"auto"` (default): arms only once the
           * server's keep-alive heartbeats are observed and sizes the window
           * from their cadence;
           * - a `number`: a fixed idle window in ms;
           * - `0`: disables it.
           */
          streamIdleReconnect?: IdleReconnectMode;
        } & StreamReconnectOptions)
      | AbortSignal
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): AsyncGenerator<{ id?: string; event: StreamEvent; data: any }> {
    const opts =
      typeof options === "object" &&
      options != null &&
      // eslint-disable-next-line no-instanceof/no-instanceof
      options instanceof AbortSignal
        ? { signal: options }
        : options;

    const endpoint =
      threadId != null
        ? `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}/stream`
        : `/runs/${encodePathSegment(runId)}/stream`;
    yield* this.streamWithRetry({
      endpoint,
      fallbackReconnectPath: () => endpoint,
      method: "GET",
      signal: opts?.signal,
      idleReconnect: opts?.streamIdleReconnect,
      maxRetries: opts?.maxReconnectAttempts,
      reconnectDelayMs: opts?.reconnectDelayMs,
      onReconnect: opts?.onReconnect,
      onConnected: opts?.onConnected,
      headers: opts?.lastEventId
        ? { "Last-Event-ID": opts.lastEventId }
        : undefined,
      params: {
        cancel_on_disconnect: opts?.cancelOnDisconnect ? "1" : "0",
        stream_mode: opts?.streamMode,
        namespace: opts?.streamNamespaces,
        checkpoint_id: opts?.checkpointId,
      },
      keep: inNamespaces(opts?.streamNamespaces),
    });
  }

  /**
   * Delete a run.
   *
   * @param threadId The ID of the thread.
   * @param runId The ID of the run.
   * @returns
   */
  async delete(
    threadId: string,
    runId: string,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    return this.request<void>(
      `/threads/${encodePathSegment(threadId)}/runs/${encodePathSegment(runId)}`,
      {
        method: "DELETE",
        signal: options?.signal,
      }
    );
  }
}
