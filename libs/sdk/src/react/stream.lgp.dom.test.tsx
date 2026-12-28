// @vitest-environment jsdom
import { Activity, StrictMode, act, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useStream } from "./stream.js";
import type { Client } from "../client.js";
import { StreamManager } from "../ui/manager.js";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Message = { id: string; content: string; type: string };
type State = { messages: Message[]; count?: number };
type StreamEvents = Array<{ event: string; data: unknown }>;
type View = {
  current: ReturnType<typeof useStream<State>>;
  rerender: (options: Record<string, unknown>) => Promise<void>;
};

const message = (id: string, type = "human"): Message => ({
  id,
  content: id,
  type,
});

const threadState = (values: State, extra: Record<string, unknown> = {}) => ({
  values,
  checkpoint: {
    thread_id: "t1",
    checkpoint_id: "cp1",
    checkpoint_ns: "",
    checkpoint_map: null,
  },
  next: [],
  tasks: [],
  metadata: undefined,
  created_at: null,
  parent_checkpoint: null,
  ...extra,
});

const interrupted = () =>
  threadState(
    { messages: [message("h0")] },
    {
      next: ["review"],
      tasks: [
        {
          id: "task-1",
          name: "review",
          error: null,
          interrupts: [{ id: "int-1", value: "approve?" }],
        },
      ],
    }
  );

const weatherCall = {
  id: "int-1",
  value: {
    type: "tool",
    toolCall: { id: "call-1", name: "get_weather", args: { city: "SF" } },
  },
};

const pendingTool = () =>
  threadState(
    { messages: [message("h0")] },
    {
      next: ["tools"],
      tasks: [
        { id: "task-1", name: "tools", error: null, interrupts: [weatherCall] },
      ],
    }
  );

const weatherTool = (execute = vi.fn().mockResolvedValue("sunny")) => ({
  tool: { name: "get_weather" },
  execute,
});

function createClient() {
  return {
    threads: {
      getState: vi.fn(),
      getHistory: vi.fn(),
      create: vi.fn().mockResolvedValue({ thread_id: "t1" }),
    },
    runs: {
      stream: vi.fn(),
      joinStream: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
    },
  };
}
type TestClient = ReturnType<typeof createClient>;

function serve(client: TestClient, state: Record<string, unknown>) {
  client.threads.getState.mockResolvedValue(state);
  client.threads.getHistory.mockResolvedValue([state]);
}

const userThread = () => ({
  data: [threadState({ messages: [message("h0")] })],
  error: undefined,
  isLoading: false,
  mutate: vi.fn().mockResolvedValue(undefined),
});

const countStops = ({
  mutate,
}: {
  mutate: (update: (prev: State) => Partial<State>) => void;
}) => mutate((prev) => ({ ...prev, count: (prev.count ?? 0) + 1 }));

function deferRead(client: TestClient, fetchStateHistory: boolean) {
  let resolve!: (value: unknown) => void;
  const read = new Promise((r) => {
    resolve = r;
  });
  (fetchStateHistory
    ? client.threads.getHistory
    : client.threads.getState
  ).mockReturnValueOnce(read);
  return (state: ReturnType<typeof threadState>) =>
    resolve(fetchStateHistory ? [state] : state);
}

function streamOf(events: StreamEvents, signal: AbortSignal, hang: boolean) {
  return (async function* () {
    yield* events;
    if (!hang) return;
    await new Promise<never>((_resolve, reject) => {
      const abort = () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort);
    });
  })();
}

function mockRun(
  client: TestClient,
  events: StreamEvents,
  { hang = false } = {}
) {
  client.runs.stream.mockImplementationOnce(
    (
      threadId: string,
      _assistantId: string,
      payload: {
        signal: AbortSignal;
        onRunCreated?: (params: { run_id: string; thread_id: string }) => void;
      }
    ) => {
      payload.onRunCreated?.({ run_id: "run-1", thread_id: threadId });
      return streamOf(events, payload.signal, hang);
    }
  );
}

function mockJoin(
  client: TestClient,
  events: StreamEvents,
  { hang = false } = {}
) {
  client.runs.joinStream.mockImplementationOnce(
    (_threadId: string, _runId: string, payload: { signal: AbortSignal }) =>
      streamOf(events, payload.signal, hang)
  );
}

const sentRuns = (client: TestClient) =>
  client.runs.stream.mock.calls.map(([threadId, , payload]) => [
    threadId,
    payload.command?.resume ?? null,
  ]);

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function renderStream(
  client: TestClient,
  options: Record<string, unknown> = {},
  wrap = (probe: ReactElement) => probe
) {
  const view = {} as View;
  function Probe({ props }: { props: Record<string, unknown> }) {
    view.current = useStream<State>({
      assistantId: "agent",
      client: client as unknown as Client,
      ...props,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  view.rerender = async (next) => {
    await act(async () => root.render(wrap(<Probe props={next} />)));
  };
  await view.rerender(options);
  await settle();
  unmounts.push(() => act(() => root.unmount()));
  return view;
}

async function submit(view: View, submitOptions?: Record<string, unknown>) {
  await act(async () => {
    await view.current.submit({ messages: [] }, submitOptions);
  });
}

async function startRun(view: View, submitOptions?: Record<string, unknown>) {
  let running!: Promise<unknown>;
  await act(async () => {
    running = view.current.submit({ messages: [] }, submitOptions);
  });
  await settle();
  return { running };
}

async function stop(view: View, ...runs: Array<{ running: Promise<unknown> }>) {
  await act(async () => {
    await view.current.stop();
    await Promise.all(runs.map((run) => run.running));
  });
}

async function startStop(view: View) {
  let stopping!: Promise<void>;
  await act(async () => {
    stopping = view.current.stop();
  });
  return { stopping };
}

async function endRunWithToolRunning(
  client: TestClient,
  options: Record<string, unknown>
) {
  let finish!: (result: string) => void;
  const tool = weatherTool(
    vi
      .fn()
      .mockReturnValueOnce(
        new Promise<string>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValue("sunny")
  );
  const view = await renderStream(client, { ...options, tools: [tool] });
  mockRun(client, [
    {
      event: "values",
      data: { messages: [message("h0")], __interrupt__: [weatherCall] },
    },
  ]);
  await submit(view);
  await settle();
  const finishTool = () => act(async () => finish("stale"));
  return { tool, view, finishTool };
}

describe("useStream (old engine) joinStream", () => {
  it("shows the head read after the run when history is enabled", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
    });
    const final = { id: "a0", content: "Hello world", type: "ai" };
    serve(client, threadState({ messages: [message("h0"), final] }));

    mockJoin(client, [
      {
        event: "values",
        data: {
          messages: [message("h0"), { id: "a0", content: "Hello", type: "ai" }],
        },
      },
    ]);
    await act(async () => {
      await view.current.joinStream("run-1");
    });

    expect(view.current.messages).toEqual([message("h0"), final]);
  });
});

describe("useStream (old engine) submit onError", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const boom = expect.objectContaining({ message: "boom" });

  it("calls the submit's onError and the hook's onError when a run fails", async () => {
    const client = createClient();
    mockRun(client, [{ event: "error", data: { message: "boom" } }]);
    const hookOnError = vi.fn();
    const submitOnError = vi.fn();
    const view = await renderStream(client, { onError: hookOnError });

    await submit(view, { onError: submitOnError });

    const run = { run_id: "run-1", thread_id: "t1" };
    expect(submitOnError).toHaveBeenCalledExactlyOnceWith(boom, run);
    expect(hookOnError).toHaveBeenCalledExactlyOnceWith(boom, run);
  });

  it("calls the submit's onError and the hook's onError when a custom transport run fails", async () => {
    const transport = {
      stream: vi.fn(async () =>
        (async function* () {
          yield { event: "error", data: { message: "boom" } };
        })()
      ),
    };
    const hookOnError = vi.fn();
    const submitOnError = vi.fn();
    const view = await renderStream(createClient(), {
      transport,
      onError: hookOnError,
    });

    await submit(view, { onError: submitOnError });

    expect(submitOnError).toHaveBeenCalledExactlyOnceWith(boom, undefined);
    expect(hookOnError).toHaveBeenCalledExactlyOnceWith(boom, undefined);
  });
});

describe("useStream (old engine) thread load", () => {
  it("shows a task error the thread saved as an object as an Error", async () => {
    const client = createClient();
    serve(
      client,
      threadState(
        { messages: [] },
        {
          tasks: [
            {
              id: "task-1",
              name: "agent",
              error: { message: "boom", name: "Error" },
              interrupts: [],
            },
          ],
        }
      )
    );

    const view = await renderStream(client, { threadId: "t1" });

    expect(view.current.error).toBeInstanceOf(Error);
    expect((view.current.error as Error).message).toBe("boom");
  });
});

describe("useStream (old engine) rejoin on mount", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const parent = threadState({ messages: [message("h0")] });
  const head = threadState(
    { messages: [message("h0"), message("a0", "ai")] },
    {
      checkpoint: { ...parent.checkpoint, checkpoint_id: "cp2" },
      parent_checkpoint: parent.checkpoint,
    }
  );

  const joinedWith = (client: TestClient) => {
    const [threadId, runId, { lastEventId, checkpointId }] =
      client.runs.joinStream.mock.calls[0];
    return { threadId, runId, lastEventId, checkpointId };
  };

  it.each([
    {
      name: "from the checkpoint of the state",
      fetchStateHistory: false,
      read: head,
      checkpointId: "cp2",
    },
    {
      name: "from the newest checkpoint of the history",
      fetchStateHistory: true,
      read: [head, parent],
      checkpointId: "cp2",
    },
    {
      name: "without a checkpoint on a new thread",
      fetchStateHistory: false,
      read: threadState({ messages: [] }, { checkpoint: null }),
      checkpointId: undefined,
    },
  ])(
    "rejoins a stored run once the thread loads, $name",
    async ({ fetchStateHistory, read, checkpointId }) => {
      const client = createClient();
      serve(client, head);
      let serveRead!: (value: unknown) => void;
      (fetchStateHistory
        ? client.threads.getHistory
        : client.threads.getState
      ).mockReturnValueOnce(
        new Promise((resolve) => {
          serveRead = resolve;
        })
      );
      mockJoin(client, []);
      window.sessionStorage.setItem("lg:stream:t1", "run-1");

      await renderStream(client, {
        threadId: "t1",
        fetchStateHistory,
        reconnectOnMount: true,
      });
      expect(client.runs.joinStream).not.toHaveBeenCalled();

      await act(async () => serveRead(read));
      await settle();

      expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
      expect(joinedWith(client)).toEqual({
        threadId: "t1",
        runId: "run-1",
        lastEventId: "-1",
        checkpointId,
      });
    }
  );

  it("shows a message the loaded state holds once when the rejoin sends it again", async () => {
    const client = createClient();
    serve(client, head);
    mockJoin(
      client,
      [
        { event: "messages", data: [message("a0", "ai"), {}] },
        { event: "messages", data: [message("a1", "ai"), {}] },
      ],
      { hang: true }
    );
    window.sessionStorage.setItem("lg:stream:t1", "run-1");

    const view = await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
    });
    await settle();

    expect(view.current.isLoading).toBe(true);
    expect(view.current.messages.map((m) => m.id)).toEqual(["h0", "a0", "a1"]);
  });

  it("rejoins a stored run without a checkpoint when the thread fails to load", async () => {
    const client = createClient();
    mockJoin(client, []);
    window.sessionStorage.setItem("lg:stream:t1", "run-1");
    const thread = { ...userThread(), data: undefined, isLoading: true };
    const view = await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
      thread,
    });
    expect(client.runs.joinStream).not.toHaveBeenCalled();

    await view.rerender({
      threadId: "t1",
      reconnectOnMount: true,
      thread: { ...thread, isLoading: false, error: new Error("offline") },
    });
    await settle();

    expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
    expect(joinedWith(client)).toEqual({
      threadId: "t1",
      runId: "run-1",
      lastEventId: "-1",
      checkpointId: undefined,
    });
  });

  it("stays loading while a stored run waits for the thread state", async () => {
    const client = createClient();
    serve(client, head);
    const serveRead = deferRead(client, false);
    mockJoin(client, []);
    window.sessionStorage.setItem("lg:stream:t1", "run-1");

    const view = await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
    });
    expect(view.current.isLoading).toBe(true);
    expect(client.runs.joinStream).not.toHaveBeenCalled();

    await act(async () => serveRead(head));
    await settle();

    expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
    expect(joinedWith(client).checkpointId).toBe("cp2");
    expect(view.current.isLoading).toBe(false);
  });

  it("stays idle on a new thread before and after its first run fails", async () => {
    const client = createClient();
    mockRun(client, [{ event: "error", data: { message: "boom" } }]);
    const view = await renderStream(client, { reconnectOnMount: true });
    expect(view.current.isLoading).toBe(false);

    await submit(view);
    await settle();

    expect(view.current.isLoading).toBe(false);
    expect(view.current.error).toBeDefined();
  });

  it.each([
    {
      from: "a thread with a checkpoint",
      threadId: "t0",
      checkpoint: { ...parent.checkpoint, thread_id: "t0" },
    },
    { from: "a thread without a checkpoint", threadId: "t0", checkpoint: null },
    { from: "no thread", threadId: null, checkpoint: null },
  ])(
    "waits for the new thread's state before rejoining after a switch from $from",
    async ({ threadId, checkpoint }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("h0")] }, { checkpoint }));
      const view = await renderStream(client, {
        threadId,
        reconnectOnMount: true,
      });
      serve(client, head);
      const serveRead = deferRead(client, false);
      mockJoin(client, []);
      window.sessionStorage.setItem("lg:stream:t1", "run-1");

      await view.rerender({ threadId: "t1", reconnectOnMount: true });
      await settle();
      expect(client.runs.joinStream).not.toHaveBeenCalled();

      await act(async () => serveRead(head));
      await settle();

      expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
      expect(joinedWith(client)).toMatchObject({
        threadId: "t1",
        checkpointId: "cp2",
      });
    }
  );

  it("does not retry a failed rejoin when the thread state reloads", async () => {
    const client = createClient();
    mockJoin(client, [{ event: "error", data: { message: "gone" } }]);
    window.sessionStorage.setItem("lg:stream:t1", "run-1");
    const thread = userThread();
    const view = await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
      thread: { ...thread, isLoading: true },
    });
    expect(client.runs.joinStream).not.toHaveBeenCalled();

    for (const isLoading of [false, true, false]) {
      await view.rerender({
        threadId: "t1",
        reconnectOnMount: true,
        thread: { ...thread, isLoading },
      });
      await settle();
    }

    expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
    expect(view.current.error).toBeDefined();
  });

  it("hides the head's interrupts while a stored run waits for the thread state", async () => {
    const client = createClient();
    window.sessionStorage.setItem("lg:stream:t1", "run-1");

    const view = await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
      thread: { ...userThread(), data: [interrupted()], isLoading: true },
    });

    expect(view.current.isLoading).toBe(true);
    expect(view.current.interrupts).toEqual([]);
  });

  it("disables a loading-gated input after hydrating a server render that had no stored run", async () => {
    const client = createClient();
    serve(client, head);
    mockJoin(client, [], { hang: true });
    window.sessionStorage.setItem("lg:stream:t1", "run-1");
    function Send() {
      const stream = useStream<State>({
        assistantId: "agent",
        client: client as unknown as Client,
        threadId: "t1",
        reconnectOnMount: true,
      });
      return <button disabled={stream.isLoading}>send</button>;
    }
    vi.stubGlobal("window", undefined);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Send />);
    vi.unstubAllGlobals();

    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(container, <Send />);
    });
    await settle();
    unmounts.push(() => act(() => root.unmount()));

    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
  });
});

describe("useStream (old engine) implicit checkpoint", () => {
  const checkpoint = (checkpoint_id: string) => ({
    thread_id: "t1",
    checkpoint_id,
    checkpoint_ns: "",
    checkpoint_map: null,
  });
  const state = (id: string, parent?: string) =>
    threadState(
      { messages: [] },
      {
        checkpoint: checkpoint(id),
        parent_checkpoint: parent ? checkpoint(parent) : null,
      }
    );

  async function sentCheckpoint(history: unknown[], branch = "") {
    const client = createClient();
    client.threads.getHistory.mockResolvedValue(history);
    const view = await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
    });
    await act(async () => view.current.setBranch(branch));

    mockRun(client, []);
    await submit(view);

    return client.runs.stream.mock.calls[0][2].checkpoint;
  }

  it("does not pin the cached head when the latest branch is shown", async () => {
    const history = [state("cp-b", "cp-a"), state("cp-a")];
    expect(await sentCheckpoint(history)).toBeUndefined();
  });

  it("does not pin the head when a second submit is queued behind the first", async () => {
    const client = createClient();
    client.threads.getHistory.mockResolvedValue([state("cp-1")]);
    const view = await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
    });
    client.threads.getHistory.mockResolvedValue([
      state("cp-2", "cp-1"),
      state("cp-1"),
    ]);

    mockRun(client, []);
    mockRun(client, []);
    await act(async () => {
      await Promise.all([
        view.current.submit({ messages: [] }),
        view.current.submit({ messages: [] }),
      ]);
    });

    expect(client.runs.stream.mock.calls[1][2].checkpoint).toBeUndefined();
  });

  it.each([
    {
      view: "an older branch picked with setBranch",
      history: [state("cp-b", "cp-r"), state("cp-a", "cp-r"), state("cp-r")],
      branch: "cp-a",
      shownHead: "cp-a",
    },
    {
      view: "the default branch, not the newest",
      history: [
        state("cp-a2", "cp-a"),
        state("cp-b", "cp-r"),
        state("cp-a", "cp-r"),
        state("cp-r"),
      ],
      branch: "",
      shownHead: "cp-b",
    },
  ])(
    "still forks from the shown head on $view",
    async ({ history, branch, shownHead }) => {
      const sent = await sentCheckpoint(history, branch);
      expect(sent?.checkpoint_id).toBe(shownHead);
    }
  );
});

describe("useStream (old engine) thread state after a run", () => {
  const answeringRuns = [
    {
      via: "submit",
      run: async (client: TestClient, view: View, events: StreamEvents) => {
        mockRun(client, events);
        await submit(view, { command: { resume: "yes" } });
      },
    },
    {
      via: "joinStream",
      run: async (client: TestClient, view: View, events: StreamEvents) => {
        mockJoin(client, events);
        await act(async () => {
          await view.current.joinStream("run-1");
        });
      },
    },
  ];

  it.each(answeringRuns)(
    "a run that answers an interrupt removes it ($via)",
    async ({ run }) => {
      const client = createClient();
      serve(client, interrupted());
      const view = await renderStream(client, { threadId: "t1" });
      expect(view.current.interrupts.map((i) => i.id)).toEqual(["int-1"]);
      const answered = [message("h0"), message("a0", "ai")];
      serve(client, threadState({ messages: answered }));

      await run(client, view, [
        { event: "values", data: { messages: answered } },
      ]);

      expect(view.current.interrupts).toEqual([]);
      expect(view.current.messages).toEqual(answered);
    }
  );

  it("a run on a thread with nothing pending reads no state", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1" });

    mockRun(client, [
      {
        event: "values",
        data: { messages: [message("h0"), message("a0", "ai")] },
      },
    ]);
    await submit(view);

    expect(client.threads.getState).toHaveBeenCalledTimes(1);
  });

  it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
    "a failed read after a run still finishes the run (fetchStateHistory: $fetchStateHistory)",
    async ({ fetchStateHistory }) => {
      const onFinish = vi.fn(() => {});
      const onError = vi.fn();
      const client = createClient();
      serve(client, interrupted());
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory,
        onFinish,
        onError,
      });
      client.threads.getState.mockRejectedValue(new Error("offline"));
      client.threads.getHistory.mockRejectedValue(new Error("offline"));
      const answered = [message("h0"), message("a0", "ai")];

      mockRun(client, [{ event: "values", data: { messages: answered } }]);
      await submit(view, { command: { resume: "yes" } });

      expect(onFinish).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ run_id: "run-1" })
      );
      expect(view.current.messages).toEqual(answered);
    }
  );

  it.each(answeringRuns)(
    "a failed read after a run reports no error without history ($via)",
    async ({ run }) => {
      const onError = vi.fn();
      const client = createClient();
      serve(client, interrupted());
      const view = await renderStream(client, { threadId: "t1", onError });
      client.threads.getState.mockRejectedValue(new Error("offline"));

      await run(client, view, [
        {
          event: "values",
          data: { messages: [message("h0"), message("a0", "ai")] },
        },
      ]);

      expect(view.current.error).toBeUndefined();
      expect(onError).not.toHaveBeenCalled();
    }
  );

  it.each(answeringRuns)(
    "a run with a user thread whose mutate returns no promise still finishes ($via)",
    async ({ run }) => {
      const onFinish = vi.fn(() => {});
      const onError = vi.fn();
      const client = createClient();
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory: true,
        thread: { ...userThread(), mutate: vi.fn() },
        onFinish,
        onError,
      });

      await run(client, view, [
        {
          event: "values",
          data: { messages: [message("h0"), message("a0", "ai")] },
        },
      ]);

      expect(onFinish).toHaveBeenCalledTimes(1);
      expect(view.current.error).toBeUndefined();
      expect(onError).not.toHaveBeenCalled();
    }
  );
});

describe("useStream (old engine) headless tools", () => {
  it("runs a pending tool from the thread state once and resumes the run", async () => {
    const client = createClient();
    serve(client, pendingTool());
    mockRun(client, []);
    const tool = weatherTool();

    await renderStream(client, { threadId: "t1", tools: [tool] });
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(tool.execute).toHaveBeenCalledWith({ city: "SF" });
    expect(client.runs.stream).toHaveBeenCalledTimes(1);
    expect(client.runs.stream).toHaveBeenCalledWith(
      "t1",
      "agent",
      expect.objectContaining({
        command: expect.objectContaining({
          resume: { "int-1": { "call-1": "sunny" } },
        }),
      })
    );
  });

  it("runs a pending tool left in the values of a finished run once", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const tool = weatherTool();
    const view = await renderStream(client, {
      threadId: "t1",
      throttle: true,
      tools: [tool],
    });
    mockRun(client, [
      {
        event: "values",
        data: { messages: [message("h0")], __interrupt__: [weatherCall] },
      },
    ]);
    mockRun(client, []);

    await submit(view);
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(client.runs.stream).toHaveBeenCalledTimes(2);
  });

  it("runs a pending tool once when the read after its run still shows it", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const tool = weatherTool();
    const view = await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
      tools: [tool],
    });
    mockRun(client, [
      {
        event: "values",
        data: { messages: [message("h0")], __interrupt__: [weatherCall] },
      },
    ]);
    mockRun(client, []);
    serve(client, pendingTool());

    await submit(view);
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it("ends loading and runs a pending tool after a run when each store update renders synchronously", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const tool = weatherTool();
    const isLoadingReads = vi.spyOn(
      StreamManager.prototype,
      "isLoading",
      "get"
    );
    const view = await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
      tools: [tool],
    });
    const manager = isLoadingReads.mock.contexts[0] as StreamManager<State>;
    isLoadingReads.mockRestore();
    manager.subscribe(() => flushSync(() => {}));
    mockRun(client, []);
    mockRun(client, []);
    serve(client, pendingTool());

    await submit(view);
    await settle();

    expect(view.current.isLoading).toBe(false);
    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it("runs a pending tool once under StrictMode", async () => {
    const client = createClient();
    mockRun(client, []);
    const tool = weatherTool();

    await renderStream(
      client,
      {
        threadId: "t1",
        thread: { ...userThread(), data: [pendingTool()] },
        tools: [tool],
      },
      (probe) => <StrictMode>{probe}</StrictMode>
    );
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(client.runs.stream).toHaveBeenCalledTimes(1);
  });

  it("runs a pending tool once after a custom transport hook is hidden and shown", async () => {
    const tool = weatherTool(vi.fn(() => new Promise(() => {})));
    const transport = {
      stream: vi.fn(async () =>
        (async function* () {
          yield {
            event: "values",
            data: { messages: [], __interrupt__: [weatherCall] },
          };
        })()
      ),
    };
    const options = { transport, tools: [tool] };
    let mode: "visible" | "hidden" = "visible";
    const view = await renderStream(createClient(), options, (probe) => (
      <Activity mode={mode}>{probe}</Activity>
    ));
    await submit(view);
    await settle();

    mode = "hidden";
    await view.rerender(options);
    mode = "visible";
    await view.rerender(options);
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it("does not run the previous thread's pending tool after a thread switch", async () => {
    const client = createClient();
    serve(client, pendingTool());
    const tool = weatherTool(vi.fn(() => new Promise(() => {})));
    const view = await renderStream(client, { threadId: "t1", tools: [tool] });
    client.threads.getState.mockReturnValue(new Promise(() => {}));

    await view.rerender({ threadId: "t2", tools: [tool] });
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    { switchTo: "t2", via: "threadId" },
    { switchTo: null, via: "threadId" },
    { switchTo: "t2", via: "switchThread" },
    { switchTo: null, via: "switchThread" },
  ])(
    "does not run or resume a finished run's pending tool after a switch to $switchTo through $via",
    async ({ switchTo, via }) => {
      const client = createClient();
      client.threads.create.mockResolvedValue({ thread_id: "t3" });
      serve(client, threadState({ messages: [message("h0")] }));
      const { tool, view, finishTool } = await endRunWithToolRunning(client, {
        threadId: "t1",
      });

      if (via === "switchThread") {
        await act(async () => view.current.switchThread(switchTo));
      }
      await view.rerender({ threadId: switchTo, tools: [tool] });
      await finishTool();
      await settle();

      expect(sentRuns(client)).toEqual([["t1", null]]);
      expect(tool.execute).toHaveBeenCalledTimes(1);
    }
  );

  it("runs the new thread's own pending tool once after a switch away from a finished run's pending call", async () => {
    const t2Call = {
      id: "int-2",
      value: {
        type: "tool",
        toolCall: { id: "call-2", name: "get_weather", args: { city: "NY" } },
      },
    };
    const t2Head = {
      ...pendingTool(),
      checkpoint: { ...pendingTool().checkpoint, thread_id: "t2" },
      tasks: [
        { id: "task-2", name: "tools", error: null, interrupts: [t2Call] },
      ],
    };
    const client = createClient();
    client.threads.getState.mockImplementation(async (threadId: string) =>
      threadId === "t2" ? t2Head : threadState({ messages: [message("h0")] })
    );
    const { tool, view, finishTool } = await endRunWithToolRunning(client, {
      threadId: "t1",
    });
    mockRun(client, []);

    await view.rerender({ threadId: "t2", tools: [tool] });
    await finishTool();
    await settle();

    expect(sentRuns(client)).toEqual([
      ["t1", null],
      ["t2", { "int-2": { "call-2": "sunny" } }],
    ]);
    expect(tool.execute.mock.calls).toEqual([
      [{ city: "SF" }],
      [{ city: "NY" }],
    ]);
  });

  it("does not run a pending tool again when its thread is left while the resume streams", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const tool = weatherTool();
    const view = await renderStream(client, { threadId: "t1", tools: [tool] });
    mockRun(client, [
      {
        event: "values",
        data: { messages: [message("h0")], __interrupt__: [weatherCall] },
      },
    ]);
    mockRun(client, [], { hang: true });
    await submit(view);
    await settle();

    await view.rerender({ threadId: "t2", tools: [tool] });
    await settle();

    expect(sentRuns(client)).toEqual([
      ["t1", null],
      ["t1", { "int-1": { "call-1": "sunny" } }],
    ]);
    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it("does not run a pending tool again when the threadId prop catches up with the thread submit created", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const { tool, view, finishTool } = await endRunWithToolRunning(client, {
      threadId: null,
    });
    mockRun(client, []);

    await view.rerender({ threadId: "t1", tools: [tool] });
    await finishTool();
    await settle();

    expect(sentRuns(client)).toEqual([
      ["t1", null],
      ["t1", { "int-1": { "call-1": "stale" } }],
    ]);
    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it("does not run the shown thread's pending tool again while the threadId prop catches up with switchThread", async () => {
    const client = createClient();
    client.threads.getState.mockImplementation(async (threadId: string) =>
      threadId === "t1" ? pendingTool() : threadState({ messages: [] })
    );
    const tool = weatherTool(vi.fn(() => new Promise(() => {})));
    const view = await renderStream(client, { threadId: "t1", tools: [tool] });

    await act(async () => view.current.switchThread("t2"));
    await view.rerender({ threadId: "t2", tools: [tool] });
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    { shownWhenToolEnds: "t1", resumedThreads: ["t1"] },
    { shownWhenToolEnds: "t2", resumedThreads: [] },
  ])(
    "resumes a pending tool's thread only if it is still shown when the tool ends ($shownWhenToolEnds)",
    async ({ shownWhenToolEnds, resumedThreads }) => {
      const client = createClient();
      serve(client, pendingTool());
      mockRun(client, []);
      let finishTool!: (result: string) => void;
      const tool = weatherTool(
        vi.fn(
          () =>
            new Promise<string>((resolve) => {
              finishTool = resolve;
            })
        )
      );
      const view = await renderStream(client, {
        threadId: "t1",
        tools: [tool],
      });
      serve(client, threadState({ messages: [] }));

      await view.rerender({ threadId: shownWhenToolEnds, tools: [tool] });
      await act(async () => finishTool("sunny"));
      await settle();

      expect(
        client.runs.stream.mock.calls.map(([threadId]) => threadId)
      ).toEqual(resumedThreads);
    }
  );

  it("runs a pending tool again when its thread is reopened after a switch dropped its result", async () => {
    const client = createClient();
    client.threads.getState.mockImplementation(async (threadId: string) =>
      threadId === "t1" ? pendingTool() : threadState({ messages: [] })
    );
    mockRun(client, []);
    let finishFirstRun!: (result: string) => void;
    const tool = weatherTool(
      vi
        .fn()
        .mockReturnValueOnce(
          new Promise<string>((resolve) => {
            finishFirstRun = resolve;
          })
        )
        .mockResolvedValue("sunny")
    );
    const view = await renderStream(client, { threadId: "t1", tools: [tool] });
    await view.rerender({ threadId: "t2", tools: [tool] });
    await act(async () => finishFirstRun("stale"));
    await settle();

    await view.rerender({ threadId: "t1", tools: [tool] });
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(2);
    expect(client.runs.stream.mock.calls.map(([threadId]) => threadId)).toEqual(
      ["t1"]
    );
  });

  it("resumes a pending tool on the thread submit created while the threadId prop stays null", async () => {
    const client = createClient();
    client.threads.create
      .mockResolvedValueOnce({ thread_id: "t1" })
      .mockResolvedValueOnce({ thread_id: "t2" });
    const tool = weatherTool();
    const view = await renderStream(client, { threadId: null, tools: [tool] });
    mockRun(client, [
      {
        event: "values",
        data: { messages: [message("h0")], __interrupt__: [weatherCall] },
      },
    ]);
    mockRun(client, []);

    await submit(view);
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(client.runs.stream.mock.calls.map(([threadId]) => threadId)).toEqual(
      ["t1", "t1"]
    );
  });

  it("does not run a pending tool from a read that resolves after a rejoined run ends", async () => {
    const client = createClient();
    const answered = threadState({
      messages: [message("h0"), message("a0", "ai")],
    });
    let serveStale!: (states: unknown) => void;
    client.threads.getHistory
      .mockReturnValueOnce(
        new Promise((resolve) => {
          serveStale = resolve;
        })
      )
      .mockResolvedValue([answered]);
    mockJoin(client, [{ event: "values", data: answered.values }]);
    window.sessionStorage.setItem("lg:stream:t1", "run-1");
    const tool = weatherTool();

    await renderStream(client, {
      threadId: "t1",
      fetchStateHistory: true,
      reconnectOnMount: true,
      tools: [tool],
    });
    await act(async () => serveStale([pendingTool()]));
    await settle();

    expect(tool.execute).not.toHaveBeenCalled();
  });

  it("waits for a rejoined run to end before running a pending tool", async () => {
    const client = createClient();
    serve(client, pendingTool());
    let endRun!: () => void;
    client.runs.joinStream.mockImplementationOnce(() =>
      (async function* () {
        await new Promise<void>((resolve) => {
          endRun = resolve;
        });
        yield { event: "values", data: { messages: [message("h0")] } };
      })()
    );
    mockRun(client, []);
    window.sessionStorage.setItem("lg:stream:t1", "run-1");
    const tool = weatherTool();

    await renderStream(client, {
      threadId: "t1",
      reconnectOnMount: true,
      tools: [tool],
    });
    expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
    expect(tool.execute).not.toHaveBeenCalled();

    await act(async () => endRun());
    await settle();

    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(client.runs.stream).toHaveBeenCalledTimes(1);
  });
});

describe("useStream (old engine) thread state after stop", () => {
  const cancelledRun = () =>
    threadState(
      { messages: [message("h0")] },
      {
        next: ["agent"],
        tasks: [
          {
            id: "task-2",
            name: "agent",
            error: "CancelledError()",
            interrupts: [],
          },
        ],
      }
    );

  it.each([
    {
      label: "an existing thread",
      options: { threadId: "t1" },
      opened: [message("h0"), message("a0", "ai")],
    },
    { label: "a new chat", options: {}, opened: [] },
  ])(
    "stop keeps the turns of this session on $label",
    async ({ options, opened }) => {
      const saved = [
        ...opened,
        message("h1"),
        message("a1", "ai"),
        message("h2"),
      ];
      const client = createClient();
      serve(client, threadState({ messages: opened }));
      const view = await renderStream(client, options);
      serve(client, threadState({ messages: saved }));

      mockRun(client, [
        { event: "values", data: { messages: saved.slice(0, -1) } },
      ]);
      await submit(view);
      mockRun(
        client,
        [
          {
            event: "values",
            data: { messages: [...saved, message("a2", "ai")] },
          },
        ],
        { hang: true }
      );
      await stop(view, await startRun(view));

      expect(view.current.messages).toEqual(saved);
    }
  );

  it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
    "stop shows no error or breakpoint from the cancel (fetchStateHistory: $fetchStateHistory)",
    async ({ fetchStateHistory }) => {
      const client = createClient();
      serve(client, interrupted());
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory,
      });
      serve(client, cancelledRun());

      mockRun(client, [], { hang: true });
      await stop(view, await startRun(view, { command: { resume: "yes" } }));

      expect(view.current.interrupts).toEqual([]);
      expect(view.current.error).toBeUndefined();
      expect(view.current.messages).toEqual([message("h0")]);
    }
  );

  it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
    "stop applies onStop edits to the state read after it (fetchStateHistory: $fetchStateHistory)",
    async ({ fetchStateHistory }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("h0")] }));
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory,
        onStop: countStops,
      });
      const saved = [message("h0"), message("h1")];
      serve(client, threadState({ messages: saved }));

      mockRun(client, [{ event: "values", data: { messages: saved } }], {
        hang: true,
      });
      await stop(view, await startRun(view));

      expect(view.current.values).toEqual({ messages: saved, count: 1 });
    }
  );

  it("a failed read after stop keeps the screen and shows no error", async () => {
    const onError = vi.fn();
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1", onError });
    client.threads.getState.mockRejectedValue(new Error("offline"));

    const streamed = [message("h0"), message("h1")];
    mockRun(client, [{ event: "values", data: { messages: streamed } }], {
      hang: true,
    });
    await stop(view, await startRun(view));

    expect(view.current.messages).toEqual(streamed);
    expect(view.current.error).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });

  const onStopCases = [
    {
      label: "no onStop",
      onStop: undefined,
      values: { messages: [message("h0")] },
    },
    {
      label: "an onStop edit",
      onStop: countStops,
      values: { messages: [message("h0")], count: 1 },
    },
  ];

  it.each(onStopCases)(
    "stop falls back to a user thread's data when its mutate returns nothing ($label)",
    async ({ onStop, values }) => {
      const client = createClient();
      const thread = userThread();
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory: true,
        thread,
        onStop,
      });

      mockRun(
        client,
        [
          {
            event: "values",
            data: { messages: [message("h0"), message("partial", "ai")] },
          },
        ],
        { hang: true }
      );
      await stop(view, await startRun(view));

      expect(thread.mutate).toHaveBeenCalledWith("t1");
      expect(view.current.values).toEqual(values);
    }
  );

  it("after stop, a user thread whose mutate returns nothing shows its data as it changes", async () => {
    const client = createClient();
    const thread = userThread();
    const options = { threadId: "t1", fetchStateHistory: true, thread };
    const view = await renderStream(client, options);

    mockRun(
      client,
      [
        {
          event: "values",
          data: { messages: [message("h0"), message("partial", "ai")] },
        },
      ],
      { hang: true }
    );
    await stop(view, await startRun(view));
    const refreshed = [message("h0"), message("h1")];
    await view.rerender({
      ...options,
      thread: { ...thread, data: [threadState({ messages: refreshed })] },
    });

    expect(view.current.messages).toEqual(refreshed);
  });

  it.each(onStopCases)(
    "stop with a user thread and no history reads nothing and shows that thread's data ($label)",
    async ({ onStop, values }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("server")] }));
      const thread = userThread();
      const view = await renderStream(client, {
        threadId: "t1",
        thread,
        onStop,
      });

      mockRun(
        client,
        [
          {
            event: "values",
            data: { messages: [message("h0"), message("partial", "ai")] },
          },
        ],
        { hang: true }
      );
      await stop(view, await startRun(view));

      expect(client.threads.getState).not.toHaveBeenCalled();
      expect(thread.mutate).not.toHaveBeenCalled();
      expect(view.current.values).toEqual(values);
    }
  );

  it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
    "a thread switch during the read after stop drops the read (fetchStateHistory: $fetchStateHistory)",
    async ({ fetchStateHistory }) => {
      const client = createClient();
      const view = await renderStream(client, { fetchStateHistory });
      const finishRead = deferRead(client, fetchStateHistory);

      mockRun(
        client,
        [{ event: "values", data: { messages: [message("h0")] } }],
        { hang: true }
      );
      const run = await startRun(view);
      const { stopping } = await startStop(view);
      await act(async () => {
        view.current.switchThread(null);
      });
      await act(async () => {
        finishRead(threadState({ messages: [message("h0"), message("h1")] }));
        await stopping;
        await run.running;
      });

      expect(view.current.messages).toEqual([]);
    }
  );

  it("stop() right after a submit shows none of its input and sends nothing", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1" });

    await act(async () => {
      const running = view.current.submit(
        { messages: [message("h1")] },
        { optimisticValues: { count: 1 } }
      );
      await view.current.stop();
      await running;
    });

    expect(view.current.values).toEqual({ messages: [message("h0")] });
    expect(client.runs.stream).not.toHaveBeenCalled();
  });

  it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
    "stop does not overwrite a run queued before it (fetchStateHistory: $fetchStateHistory)",
    async ({ fetchStateHistory }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("h0")] }));
      const view = await renderStream(client, {
        threadId: "t1",
        fetchStateHistory,
      });
      const finishRead = deferRead(client, fetchStateHistory);

      mockRun(
        client,
        [
          {
            event: "values",
            data: { messages: [message("h0"), message("h1")] },
          },
        ],
        { hang: true }
      );
      const first = await startRun(view);
      const queued = [message("h0"), message("h2")];
      mockRun(client, [{ event: "values", data: { messages: queued } }], {
        hang: true,
      });
      const second = await startRun(view);
      const { stopping } = await startStop(view);
      await settle();
      expect(view.current.messages).toEqual(queued);
      await act(async () => {
        finishRead(threadState({ messages: [message("h0"), message("h1")] }));
        await stopping;
      });

      expect(view.current.messages).toEqual(queued);
      await stop(view, first, second);
    }
  );

  it("stop does not overwrite a run that starts and ends during the read", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1" });
    const finishRead = deferRead(client, false);

    mockRun(
      client,
      [{ event: "values", data: { messages: [message("h0")] } }],
      { hang: true }
    );
    const first = await startRun(view);
    const { stopping } = await startStop(view);
    await act(async () => {
      await first.running;
    });
    const next = [message("h0"), message("h-next")];
    mockRun(client, [{ event: "values", data: { messages: next } }]);
    await submit(view);
    await act(async () => {
      finishRead(threadState({ messages: [message("h0")] }));
      await stopping;
    });

    expect(view.current.messages).toEqual(next);
  });
});

describe("useStream (old engine) tool progress", () => {
  it("ignores a tool event kind it doesn't know", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1" });
    mockRun(client, [
      {
        event: "tools",
        data: {
          event: "tool-started",
          tool_call_id: "call-raw",
          tool_name: "lookup",
          input: { q: "raw" },
        },
      },
      {
        event: "tools",
        data: {
          event: "on_tool_start",
          toolCallId: "call-1",
          name: "lookup",
          input: { q: "known" },
        },
      },
    ]);
    await submit(view);

    expect(view.current.toolProgress).toEqual([
      {
        toolCallId: "call-1",
        name: "lookup",
        state: "starting",
        input: { q: "known" },
      },
    ]);
  });
});

describe("useStream (old engine) stop before the run id arrives", () => {
  const storage = () => ({
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });

  it.each([
    {
      how: "stop()",
      reconnectOnMount: storage,
      abort: (view: View) => view.current.stop(),
      cancelled: ["run-1"],
    },
    {
      how: "stop() without reconnectOnMount",
      reconnectOnMount: undefined,
      abort: (view: View) => view.current.stop(),
      cancelled: [],
    },
    {
      how: "a submit that interrupts the run",
      reconnectOnMount: storage,
      abort: (view: View, client: TestClient) => {
        mockRun(client, []);
        return view.current.submit(
          { messages: [] },
          { multitaskStrategy: "interrupt" }
        );
      },
      cancelled: [],
    },
  ])(
    "$how before the run id arrives cancels $cancelled",
    async ({ reconnectOnMount, abort, cancelled }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("h0")] }));
      const view = await renderStream(client, {
        threadId: "t1",
        reconnectOnMount,
      });
      let respond!: () => void;
      const response = new Promise<void>((resolve) => {
        respond = resolve;
      });
      client.runs.stream.mockImplementationOnce(
        (
          threadId: string,
          _assistantId: string,
          payload: {
            signal: AbortSignal;
            onRunCreated?: (params: {
              run_id: string;
              thread_id: string;
            }) => void;
          }
        ) =>
          (async function* () {
            await new Promise<void>((resolve, reject) => {
              void response.then(resolve);
              payload.signal.addEventListener("abort", () =>
                reject(Object.assign(new Error(), { name: "AbortError" }))
              );
            });
            payload.onRunCreated?.({ run_id: "run-1", thread_id: threadId });
            yield { event: "metadata", data: {} };
          })()
      );

      const { running } = await startRun(view);
      await act(async () => {
        await abort(view, client);
        await running;
      });
      await act(async () => respond());
      await settle();

      expect(client.runs.cancel.mock.calls).toEqual(
        cancelled.map((runId) => ["t1", runId])
      );
    }
  );

  it.each([
    {
      how: "after the run id, before any event",
      runId: "run-1",
      events: [],
      cancelled: ["run-1"],
    },
    {
      how: "after an event, with no run id",
      runId: undefined,
      events: [{ event: "metadata", data: {} }],
      cancelled: [],
    },
  ])(
    "stop() $how closes the request at once",
    async ({ runId, events, cancelled }) => {
      const client = createClient();
      serve(client, threadState({ messages: [message("h0")] }));
      const stored = new Map<string, string>();
      const view = await renderStream(client, {
        threadId: "t1",
        reconnectOnMount: () => ({
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => void stored.set(key, value),
          removeItem: (key: string) => void stored.delete(key),
        }),
      });
      let request!: AbortSignal;
      client.runs.stream.mockImplementationOnce(
        (
          threadId: string,
          _assistantId: string,
          payload: {
            signal: AbortSignal;
            onRunCreated?: (params: {
              run_id: string;
              thread_id: string;
            }) => void;
          }
        ) => {
          request = payload.signal;
          if (runId) payload.onRunCreated?.({ run_id: runId, thread_id: threadId });
          return streamOf(events, payload.signal, true);
        }
      );

      const { running } = await startRun(view);
      await act(async () => {
        await view.current.stop();
      });
      expect(request.aborted).toBe(true);

      await act(async () => {
        await running;
      });
      expect(client.runs.cancel.mock.calls).toEqual(
        cancelled.map((id) => ["t1", id])
      );
    }
  );

  it("switchThread() before the run id arrives keeps an onDisconnect: continue request open until acknowledged", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const stored = new Map<string, string>();
    const onCreated = vi.fn();
    const view = await renderStream(client, {
      threadId: "t1",
      onCreated,
      reconnectOnMount: () => ({
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key),
      }),
    });
    let respond!: () => void;
    const response = new Promise<void>((resolve) => {
      respond = resolve;
    });
    let request!: AbortSignal;
    client.runs.stream.mockImplementationOnce(
      (
        threadId: string,
        _assistantId: string,
        payload: {
          signal: AbortSignal;
          onRunCreated?: (params: { run_id: string; thread_id: string }) => void;
        }
      ) => {
        request = payload.signal;
        return (async function* () {
          await new Promise<void>((resolve, reject) => {
            void response.then(resolve);
            payload.signal.addEventListener("abort", () =>
              reject(Object.assign(new Error(), { name: "AbortError" }))
            );
          });
          payload.onRunCreated?.({ run_id: "run-1", thread_id: threadId });
          yield { event: "metadata", data: {} };
        })();
      }
    );

    const { running } = await startRun(view);
    await act(async () => {
      view.current.switchThread("t2");
      await running;
    });
    expect(request.aborted).toBe(false);

    await act(async () => respond());
    await settle();

    expect(request.aborted).toBe(true);
    expect(stored.get("lg:stream:t1")).toBe("run-1");
    expect(client.runs.cancel).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("switchThread() before the run id arrives aborts immediately when onDisconnect is cancel", async () => {
    const client = createClient();
    serve(client, threadState({ messages: [message("h0")] }));
    const view = await renderStream(client, { threadId: "t1" });
    let request!: AbortSignal;
    client.runs.stream.mockImplementationOnce(
      (
        _threadId: string,
        _assistantId: string,
        payload: { signal: AbortSignal }
      ) => {
        request = payload.signal;
        return streamOf([], payload.signal, true);
      }
    );

    const { running } = await startRun(view);
    await act(async () => {
      view.current.switchThread("t2");
      await running;
    });
    expect(request.aborted).toBe(true);
  });
});
