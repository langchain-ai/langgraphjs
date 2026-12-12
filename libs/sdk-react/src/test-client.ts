import type { Client } from "@langchain/langgraph-sdk";
import type { UseStreamTransportPayload } from "@langchain/langgraph-sdk/ui";

type Values = Record<string, unknown>;

type StreamPart = { id?: string; event: string; data: unknown };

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

const GRAPH_OUTPUT = new Set([
  "values",
  "updates",
  "messages",
  "custom",
  "tools",
  "lifecycle",
]);

/** The Agent Server's `stream_namespaces` rule, for events named `<mode>|<namespace>`. */
function keepsNamespaces(namespaces: readonly string[] | undefined) {
  return ({ event }: { event: string }) => {
    const bar = event.indexOf("|");
    const mode = bar === -1 ? event : event.slice(0, bar);
    if (!namespaces?.length || !GRAPH_OUTPUT.has(mode)) return true;
    const namespace = bar === -1 ? "" : event.slice(bar + 1);
    return namespaces.some((conversation) => {
      let rest: string | undefined;
      if (conversation === "") rest = namespace;
      else if (namespace === conversation) rest = "";
      else if (namespace.startsWith(`${conversation}|`)) {
        rest = namespace.slice(conversation.length + 1);
      }
      if (rest === undefined) return false;
      return mode === "lifecycle" ? rest !== "" : !/(^|\|)tools:/.test(rest);
    });
  };
}

/**
 * A `Client` over in-memory threads, recording each request in `calls` as
 * `"<method> <thread id>"`. With `streamNamespaces`, it is a server that
 * filters streams by namespace: events have ids, and a join of a running run
 * replays it from `lastEventId`.
 */
export function fakeServer(
  threads: Record<string, Values> = {},
  { streamNamespaces = false } = {}
) {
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

  /** Each running run's stream, to follow from an event id, on a filtering server. */
  const live = new Map<
    string,
    (options: Record<string, unknown>) => AsyncGenerator<StreamPart>
  >();

  function startRun(
    threadId: string,
    payload: Record<string, unknown>,
    runId = `run-${(ids += 1)}`
  ) {
    const log: StreamPart[] = [];
    const wakes = new Set<() => void>();
    let done = false;
    const wakeAll = () => {
      for (const wake of wakes) wake();
      wakes.clear();
    };
    const push = (event: string, data: unknown) => {
      log.push({
        ...(streamNamespaces && { id: String(log.length + 1) }),
        event,
        data,
      });
      wakeAll();
    };
    const run: FakeRun = {
      runId,
      threadId,
      payload,
      send: push,
      finish(values) {
        if (values != null) {
          state.set(threadId, values);
          const modes = payload.streamMode as string[] | undefined;
          if (modes == null || modes.includes("values")) push("values", values);
        }
        done = true;
        live.delete(runId);
        wakeAll();
      },
    };
    runs.push(run);
    push("metadata", { run_id: runId });

    async function* follow(options: Record<string, unknown>) {
      const signal = options.signal as AbortSignal | undefined;
      const keep = keepsNamespaces(
        options.streamNamespaces as string[] | undefined
      );
      const after = options.lastEventId as string | undefined;
      let next = after == null || after === "-1" ? 0 : Number(after);
      while (!signal?.aborted) {
        while (next < log.length) {
          const part = log[next];
          next += 1;
          if (keep(part)) yield part;
        }
        if (done) return;
        await new Promise<void>((resolve) => {
          const wake = () => {
            signal?.removeEventListener("abort", wake);
            resolve();
          };
          wakes.add(wake);
          signal?.addEventListener("abort", wake, { once: true });
        });
      }
    }
    if (streamNamespaces) live.set(runId, follow);

    const onRunCreated = payload.onRunCreated as
      | ((run: { run_id: string; thread_id: string }) => void)
      | undefined;
    return (async function* () {
      onRunCreated?.({ run_id: runId, thread_id: threadId });
      yield* follow({
        signal: payload.signal,
        streamNamespaces: payload.streamNamespaces,
      });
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
        if (created.has(runId)) return startRun(threadId, payload, runId);
        return live.get(runId)?.(payload) ?? (async function* () {})();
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
    info: async () => ({
      flags: { stream_lifecycle: true, stream_namespaces: streamNamespaces },
    }),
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
