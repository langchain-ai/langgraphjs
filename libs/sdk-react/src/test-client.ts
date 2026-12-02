import type { Client } from "@langchain/langgraph-sdk";
import type { UseStreamTransportPayload } from "@langchain/langgraph-sdk/ui";

type Values = Record<string, unknown>;

/** A run of the fake server, which a test drives. */
export interface FakeRun {
  readonly runId: string;
  readonly threadId: string;
  readonly payload: Record<string, unknown>;
  send(event: string, data: unknown): void;
  /**
   * Saves `values` as the thread's state, sends them when the run streams
   * `values`, and ends the stream.
   */
  finish(values?: Values): void;
}

const notFound = () => Object.assign(new Error("HTTP 404"), { status: 404 });

/**
 * A `Client` over in-memory threads, recording each request in `calls` as
 * `"<method> <thread id>"`.
 */
export function fakeServer(threads: Record<string, Values> = {}) {
  const state = new Map(Object.entries(threads));
  const history = new Map<string, Values>();
  const threadHistory = new Map<string, unknown[]>();
  const next = new Map<string, string[]>();
  const tasks = new Map<string, unknown[]>();
  const running = new Map<string, string>();
  const created = new Set<string>();
  const runs: FakeRun[] = [];
  const calls: string[] = [];
  let ids = 0;
  let lookups = Promise.resolve();

  const threadState = (threadId: string) => ({
    values: state.get(threadId),
    next: next.get(threadId) ?? [],
    tasks: tasks.get(threadId) ?? [],
    checkpoint: {
      thread_id: threadId,
      checkpoint_ns: "",
      checkpoint_id: `${threadId}-cp`,
      checkpoint_map: null,
    },
    metadata: {},
    created_at: null,
    parent_checkpoint: null,
  });

  /** As the server, a run on an unknown thread creates it only on `ifNotExists: "create"`. */
  function runsOn(threadId: string, payload: Record<string, unknown>) {
    if (state.has(threadId)) return true;
    if (payload.ifNotExists !== "create") return false;
    state.set(threadId, {});
    return true;
  }

  function startRun(
    threadId: string,
    payload: Record<string, unknown>,
    runId = `run-${(ids += 1)}`
  ) {
    const queued: Array<{ event: string; data: unknown }> = [];
    let wake = () => {};
    let done = false;
    const signal = payload.signal as AbortSignal | undefined;
    signal?.addEventListener("abort", () => {
      done = true;
      wake();
    });
    const run: FakeRun = {
      runId,
      threadId,
      payload,
      send(event, data) {
        queued.push({ event, data });
        wake();
      },
      finish(values) {
        if (values != null) {
          state.set(threadId, values);
          const modes = payload.streamMode as string[] | undefined;
          if (modes == null || modes.includes("values")) {
            queued.push({ event: "values", data: values });
          }
        }
        done = true;
        wake();
      },
    };
    runs.push(run);
    const onRunCreated = payload.onRunCreated as
      | ((run: { run_id: string; thread_id: string }) => void)
      | undefined;
    return (async function* () {
      onRunCreated?.({ run_id: runId, thread_id: threadId });
      yield { event: "metadata", data: { run_id: runId } };
      while (true) {
        while (queued.length > 0) yield queued.shift()!;
        if (done) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    })();
  }

  const client = {
    threads: {
      async create({ threadId }: { threadId?: string } = {}) {
        const id = threadId ?? `thread-${(ids += 1)}`;
        calls.push(`create ${id}`);
        if (!state.has(id)) state.set(id, {});
        return { thread_id: id };
      },
      async getState(threadId: string) {
        calls.push(`getState ${threadId}`);
        if (!state.has(threadId)) throw notFound();
        return threadState(threadId);
      },
      async getHistory(
        threadId: string,
        options?: { checkpoint?: { checkpoint_ns?: string } }
      ) {
        const namespace = options?.checkpoint?.checkpoint_ns;
        calls.push(`getHistory ${threadId}${namespace ? ` ${namespace}` : ""}`);
        if (namespace == null) return threadHistory.get(threadId) ?? [];
        const values = history.get(namespace);
        return values == null ? [] : [{ ...threadState(threadId), values }];
      },
      // No thread stream, as on the JS dev server.
      joinStream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(notFound()),
        }),
      }),
    },
    runs: {
      stream: (
        threadId: string,
        _assistantId: string,
        payload: Record<string, unknown>
      ) =>
        runsOn(threadId, payload)
          ? startRun(threadId, payload)
          : {
              [Symbol.asyncIterator]: () => ({
                next: () => Promise.reject(notFound()),
              }),
            },
      joinStream: (
        threadId: string,
        runId: string,
        payload: Record<string, unknown>
      ) => {
        calls.push(`joinStream ${threadId} ${runId}`);
        return created.has(runId)
          ? startRun(threadId, payload, runId)
          : (async function* () {})();
      },
      async create(
        threadId: string,
        _assistantId: string,
        payload: Record<string, unknown> = {}
      ) {
        calls.push(`create run ${threadId}`);
        if (!runsOn(threadId, payload)) throw notFound();
        const runId = `run-${(ids += 1)}`;
        created.add(runId);
        return { run_id: runId, created_at: new Date().toISOString() };
      },
      list: async (threadId: string, options?: { status?: string }) => {
        if (options?.status === "running") await lookups;
        const runId = running.get(threadId);
        return options?.status === "running" && runId != null
          ? [{ run_id: runId }]
          : [];
      },
      get: async () => ({ status: "success" }),
      async cancel(_threadId: string, runId: string) {
        calls.push(`cancel ${runId}`);
      },
    },
    info: async () => ({ flags: { stream_lifecycle: true } }),
  };

  const transport = {
    async stream(payload: UseStreamTransportPayload) {
      const threadId = payload.config?.configurable?.thread_id as string;
      calls.push(`transport ${threadId}`);
      return startRun(threadId, { ...payload });
    },
  };

  return {
    client: client as unknown as Client,
    /** A custom transport that starts the same runs, and reads no thread. */
    transport,
    calls,
    /** A thread's saved values, by thread id. */
    state,
    /** The runs streamed, a run queued with `runs.create` once it's joined. */
    runs,
    /** Values a subgraph's history read returns, by namespace. */
    history,
    /** The entries a thread's own history read returns, by thread id. */
    threadHistory,
    /** A thread's pending nodes, by thread id. */
    next,
    /** A thread's pending tasks, such as ones an interrupt waits in, by thread id. */
    tasks,
    /** Holds the lookups for running runs until the function it returns is called. */
    holdLookups() {
      let release!: () => void;
      lookups = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    /** The id of a thread's running run, which a thread load finds, by thread id. */
    running,
  };
}
