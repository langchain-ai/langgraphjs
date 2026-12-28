import { Suspense, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, renderHook } from "vitest-browser-react";
import { STREAM_CONTROLLER, useStream } from "./use-stream.js";
import {
  useChannel,
  useChannelEffect,
  useMessageMetadata,
  useMessages,
  useSubmissionQueue,
  useToolCalls,
  useValues,
} from "./selectors.js";
import { engineOf, subscribeScope } from "./use-scoped.js";
import { useSuspenseStream } from "./suspense-stream.js";
import { fakeServer } from "./test-client.js";
import type { Event } from "./types.js";

afterEach(() => cleanup());

const human = (id: string, content: string) => ({ id, type: "human", content });
const ai = (id: string, content: string) => ({ id, type: "ai", content });
const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A thread whose `task` call ran a researcher subagent at `tools:abc`, which
 * its tool message records when `stamped`, and the thread's history has.
 * Unless `answered`, the subagent hasn't returned: the call has no tool
 * message, and the history has the subagent's task in flight.
 */
function subagentThread({ stamped = true, answered = true } = {}) {
  const taskCall = {
    ...ai("a1", ""),
    tool_calls: [
      {
        id: "call-1",
        name: "task",
        args: { subagent_type: "researcher", description: "look" },
      },
    ],
  };
  const toolMessage = {
    id: "tm1",
    type: "tool",
    name: "task",
    tool_call_id: "call-1",
    content: "done",
    ...(stamped && { artifact: { checkpoint_ns: "tools:abc" } }),
  };
  const server = fakeServer({
    t1: {
      messages: [
        human("h1", "research tires"),
        taskCall,
        ...(answered ? [toolMessage] : []),
      ],
    },
  });
  server.threadHistory.set("t1", [
    {
      tasks: [
        {
          id: "abc",
          name: "tools",
          path: ["__pregel_push", 0],
          ...(answered && { result: { messages: [toolMessage] } }),
        },
      ],
    },
    {
      tasks: [
        {
          id: "model-1",
          name: "model",
          path: ["__pregel_pull", "model"],
          result: { messages: [taskCall] },
        },
      ],
    },
  ]);
  server.history.set("tools:abc", {
    messages: [human("s1", "look"), ai("s2", "found it")],
  });
  return server;
}

it("reads a reloaded subagent's messages once, from the namespace its tool message records", async () => {
  const server = subagentThread();
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    const subagent = stream.subagents.get("call-1");
    return { subagent, messages: useMessages(stream, subagent) };
  });

  await expect
    .poll(() => result.current.messages.map((message) => message.content))
    .toEqual(["look", "found it"]);
  expect(result.current.subagent).toMatchObject({
    name: "researcher",
    taskInput: "look",
    status: "complete",
    namespace: ["tools:abc"],
  });
  await tick();
  expect(
    server.calls.filter((call) => call === "getHistory t1 tools:abc")
  ).toHaveLength(1);
});

it("looks up a reloaded subagent's namespace for a hook given only the namespace useStream shows", async () => {
  const server = subagentThread({ stamped: false });
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    const namespace = stream.subagents.get("call-1")?.namespace;
    return {
      namespace,
      messages: useMessages(stream, namespace && { namespace }),
    };
  });

  await expect
    .poll(() => result.current.messages.map((message) => message.content))
    .toEqual(["look", "found it"]);
  expect(result.current.namespace).toEqual(["tools:abc"]);
  await tick();
  expect(server.calls.filter((call) => call.startsWith("getHistory"))).toEqual(
    ["getHistory t1", "getHistory t1 tools:abc"]
  );
});

it("keeps showing a subagent to a hook that holds its placeholder namespace after the lookup finds it", async () => {
  const server = subagentThread({ stamped: false });
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    const held = useRef<readonly string[]>(undefined);
    held.current ??= stream.subagents.get("call-1")?.namespace;
    return {
      stream,
      held: held.current,
      messages: useMessages(stream, held.current && { namespace: held.current }),
    };
  });

  await expect
    .poll(() => result.current.stream.subagents.get("call-1")?.namespace)
    .toEqual(["tools:abc"]);
  await expect
    .poll(() => result.current.messages.map((message) => message.content))
    .toEqual(["look", "found it"]);
  expect(result.current.held).toEqual(["tools:call-1"]);
});

const unanswered = (server: ReturnType<typeof fakeServer>) =>
  server.history.set("tools:abc", {
    messages: [
      human("s1", "look"),
      {
        ...ai("s2", ""),
        tool_calls: [{ id: "call-2", name: "search", args: {} }],
      },
    ],
  });

async function subagentPanel(server: ReturnType<typeof fakeServer>) {
  const stream = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => stream.result.current.subagents.size).toBe(1);
  const panel = await renderHook(() =>
    useToolCalls(
      stream.result.current,
      stream.result.current.subagents.get("call-1")
    )
  );
  return { stream, panel };
}

it("shows a subagent's tool call with no result as running only while the task call that started it runs", async () => {
  const server = subagentThread({ answered: false });
  unanswered(server);
  const { stream, panel } = await subagentPanel(server);
  await expect.poll(() => panel.result.current[0]?.status).toBe("incomplete");

  void stream.result.current.submit(null, { command: { resume: "go on" } });
  await expect.poll(() => panel.result.current[0]?.status).toBe("running");
  server.runs[0].finish();
  await expect.poll(() => panel.result.current[0]?.status).toBe("incomplete");
});

it("keeps a subagent's tool call with no result incomplete while a new turn runs, given the subagent or its namespace", async () => {
  const server = subagentThread();
  unanswered(server);
  const { stream, panel } = await subagentPanel(server);
  await expect.poll(() => panel.result.current[0]?.status).toBe("incomplete");
  await expect
    .poll(() => stream.result.current.subagents.get("call-1")?.namespace)
    .toEqual(["tools:abc"]);
  const byNamespace = await renderHook(() =>
    useToolCalls(stream.result.current, ["tools:abc"])
  );
  server.history.set("tools:abc|tools:def", {
    messages: [
      human("n1", "dig"),
      {
        ...ai("n2", ""),
        tool_calls: [{ id: "call-3", name: "search", args: {} }],
      },
    ],
  });
  const nested = await renderHook(() =>
    useToolCalls(stream.result.current, ["tools:abc", "tools:def"])
  );
  await expect
    .poll(() => byNamespace.result.current[0]?.status)
    .toBe("incomplete");
  await expect.poll(() => nested.result.current[0]?.status).toBe("incomplete");

  void stream.result.current.submit({ messages: [human("h2", "again")] });
  await expect.poll(() => stream.result.current.isLoading).toBe(true);
  await tick();
  expect(panel.result.current[0]?.status).toBe("incomplete");
  expect(byNamespace.result.current[0]?.status).toBe("incomplete");
  expect(nested.result.current[0]?.status, "a nested subagent").toBe(
    "incomplete"
  );
});

it("keeps a nested subagent's call incomplete during a new turn when its view opened before the subagent's namespace was known", async () => {
  const server = subagentThread({ stamped: false });
  server.history.set("tools:abc|tools:def", {
    messages: [
      human("n1", "dig"),
      {
        ...ai("n2", ""),
        tool_calls: [{ id: "call-3", name: "search", args: {} }],
      },
    ],
  });
  const stream = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => stream.result.current.subagents.size).toBe(1);
  const nested = await renderHook(() =>
    useToolCalls(stream.result.current, ["tools:abc", "tools:def"])
  );
  await expect.poll(() => nested.result.current[0]?.status).toBe("incomplete");
  await renderHook(() =>
    useToolCalls(
      stream.result.current,
      stream.result.current.subagents.get("call-1")
    )
  );
  await expect
    .poll(() => stream.result.current.subagents.get("call-1")?.namespace)
    .toEqual(["tools:abc"]);

  void stream.result.current.submit({ messages: [human("h2", "again")] });
  await expect.poll(() => stream.result.current.isLoading).toBe(true);
  await tick();

  expect(nested.result.current[0]?.status).toBe("incomplete");
});

it("doesn't look up a subagent's namespace again when it goes from running to incomplete", async () => {
  const server = subagentThread({ answered: false, stamped: false });
  server.threadHistory.delete("t1");
  const release = server.holdLookups();
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    const subagent = stream.subagents.get("call-1");
    useMessages(stream, subagent);
    return subagent?.status;
  });
  const lookups = () => server.calls.filter((call) => call === "getHistory t1");
  await expect.poll(() => result.current).toBe("running");
  await expect.poll(lookups).toHaveLength(1);
  release();

  await expect.poll(() => result.current).toBe("incomplete");
  await tick();
  expect(lookups()).toHaveLength(1);
});

it("keeps a subagent's view as it was when its task call starts running and none of its calls changes", async () => {
  const server = subagentThread({ answered: false });
  const stream = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => stream.result.current.subagents.size).toBe(1);
  const handle = subscribeScope(
    stream.result.current,
    stream.result.current.subagents.get("call-1")
  );
  const off = handle.subscribe(() => {});
  await expect
    .poll(() => stream.result.current.toolCalls[0]?.status)
    .toBe("incomplete");
  await expect.poll(() => handle.getSnapshot().messages).toHaveLength(2);
  const view = handle.getSnapshot();

  void stream.result.current.submit(null, { command: { resume: "go on" } });
  await expect.poll(() => stream.result.current.isLoading).toBe(true);
  await tick();

  expect(handle.getSnapshot()).toBe(view);
  off();
  handle.release();
});

it("releases every scope a subagent panel held once it unmounts", async () => {
  const server = subagentThread();
  const stream = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => stream.result.current.subagents.size).toBe(1);
  const { scopes } = stream.result.current[STREAM_CONTROLLER];
  const acquire = scopes.acquire.bind(scopes);
  let held = 0;
  vi.spyOn(scopes, "acquire").mockImplementation((namespace) => {
    held += 1;
    const scope = acquire(namespace);
    return {
      ...scope,
      release: () => {
        held -= 1;
        scope.release();
      },
    };
  });

  const panel = await renderHook(() =>
    useMessages(
      stream.result.current,
      stream.result.current.subagents.get("call-1")
    )
  );
  await expect.poll(() => panel.result.current.length).toBe(2);
  expect(held).toBeGreaterThan(0);
  await panel.unmount();
  await tick();
  expect(held).toBe(0);
});

it("acquires nothing for a scope released before its namespace resolves", async () => {
  const server = subagentThread();
  const { result } = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => result.current.subagents.size).toBe(1);
  const handle = subscribeScope(
    result.current,
    result.current.subagents.get("call-1")
  );
  handle.release();
  await tick();
  expect(server.calls).not.toContain("getHistory t1 tools:abc");
  expect(handle.getSnapshot().messages).toEqual([]);
});

it("keeps the last bufferSize channel events and clears them on a thread switch", async () => {
  const server = fakeServer({ a: { messages: [] }, b: { messages: [] } });
  const { result, rerender } = await renderHook(
    (props?: { threadId: string }) => {
      const stream = useStream({
        assistantId: "agent",
        client: server.client,
        threadId: props?.threadId,
      });
      return {
        stream,
        events: useChannel(stream, ["custom"], undefined, { bufferSize: 2 }),
      };
    },
    { initialProps: { threadId: "a" } }
  );
  await expect.poll(() => result.current.stream.isThreadLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);
  for (const n of [1, 2, 3]) server.runs[0].send("custom", { n });
  server.runs[0].send("updates", { agent: {} });

  await expect
    .poll(() =>
      result.current.events.map(
        (event) => (event.params.data as { payload: { n: number } }).payload.n
      )
    )
    .toEqual([2, 3]);
  await rerender({ threadId: "b" });
  await expect.poll(() => result.current.events).toEqual([]);

  await expect.poll(() => result.current.stream.isLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h2", "hi")] });
  await expect.poll(() => server.runs.length).toBe(2);
  server.runs[1].send("custom", { n: 4 });
  await expect
    .poll(() =>
      result.current.events.map(
        (event) => (event.params.data as { payload: { n: number } }).payload.n
      )
    )
    .toEqual([4]);
});

it("gives a channel hook its target's own events, and the lifecycle events of the subagents it starts", async () => {
  const server = fakeServer({ t1: { messages: [] } });
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return {
      stream,
      main: useChannel(stream, ["lifecycle", "tools"]),
      subagent: useChannel(stream, ["tools"], ["tools:a"]),
    };
  });
  await expect.poll(() => result.current.stream.isThreadLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);
  const [run] = server.runs;
  const started = (name: string) => ({
    event: "on_tool_start",
    toolCallId: `call-${name}`,
    name,
    input: {},
  });
  run.send("tools", started("task"));
  run.send("lifecycle|tools:a", {
    event: "started",
    namespace: ["tools:a"],
    tool_call_id: "call-task",
  });
  run.send("tools|tools:a", started("search_web"));
  run.send("tools|tools:a|tools:b", started("query_database"));
  run.send("tools", { event: "on_tool_end", toolCallId: "call-task" });

  const seen = (events: Event[]) =>
    events.map(({ method, params }) => [
      method,
      params.namespace.join("|"),
      (params.data as { event: string }).event,
    ]);
  await expect
    .poll(() => seen(result.current.main).at(-1))
    .toEqual(["tools", "", "tool-finished"]);
  expect(seen(result.current.main)).toEqual([
    ["tools", "", "tool-started"],
    ["lifecycle", "tools:a", "started"],
    ["tools", "", "tool-finished"],
  ]);
  expect(seen(result.current.subagent)).toEqual([
    ["tools", "tools:a", "tool-started"],
  ]);
});

const payloads = (events: Event[]) =>
  events.map(
    (event) => (event.params.data as { payload: { n: number } }).payload.n
  );

async function streamingRun(server: ReturnType<typeof fakeServer>) {
  const stream = await renderHook(() =>
    useStream({ assistantId: "agent", client: server.client, threadId: "t1" })
  );
  await expect.poll(() => stream.result.current.isThreadLoading).toBe(false);
  void stream.result.current.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);
  return { stream, run: server.runs[0] };
}

it("gives a channel hook on a subgraph each event once while its panel streams, on a server that filters by namespace", async () => {
  const server = fakeServer(
    { t1: { messages: [] } },
    { streamNamespaces: true }
  );
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return {
      stream,
      panel: useMessages(stream, ["research:u2"]),
      events: useChannel(stream, ["custom"], ["research:u2"]),
    };
  });
  await expect.poll(() => result.current.stream.isThreadLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);
  const [run] = server.runs;

  run.send("messages|research:u2", [ai("r1", "reading"), {}]);
  run.send("custom|research:u2", { n: 1 });
  run.send("messages|research:u2", [ai("r2", "done"), {}]);

  await expect.poll(() => result.current.panel.length).toBe(2);
  await tick();
  expect(payloads(result.current.events)).toEqual([1]);
});

it("reads a main-graph subgraph's channel events from the run's own stream, with no join or history read of its own", async () => {
  const server = fakeServer(
    { t1: { messages: [] } },
    { streamNamespaces: true }
  );
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return { stream, events: useChannel(stream, ["custom"], ["research:u2"]) };
  });
  await expect.poll(() => result.current.stream.isThreadLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);

  server.runs[0].send("custom|research:u2", { n: 1 });

  await expect.poll(() => payloads(result.current.events)).toEqual([1]);
  await tick();
  expect(payloads(result.current.events)).toEqual([1]);
  expect(
    server.calls.filter((call) => /joinStream|research:u2/.test(call))
  ).toEqual([]);
});

it("reads a subagent's subgraph's channel events from the subagent's join, which its panel holds, opening no other", async () => {
  const server = fakeServer(
    { t1: { messages: [] } },
    { streamNamespaces: true }
  );
  const { stream, run } = await streamingRun(server);
  run.send("lifecycle|tools:a", { event: "started" });
  const panel = await renderHook(() =>
    useMessages(stream.result.current, ["tools:a"])
  );
  run.send("messages|tools:a", [ai("s1", "looking"), {}]);
  await expect.poll(() => panel.result.current.length).toBe(1);
  const reads = () =>
    server.calls.filter((call) => /joinStream|research:u4/.test(call));
  expect(reads()).toEqual(["joinStream t1 run-1"]);

  const { result } = await renderHook(() =>
    useChannel(stream.result.current, ["custom"], ["tools:a", "research:u4"])
  );
  await tick();
  run.send("custom|tools:a|research:u4", { n: 1 });

  await expect.poll(() => payloads(result.current)).toEqual([1]);
  expect(reads()).toEqual(["joinStream t1 run-1"]);
});

it("gives a channel hook with subgraphs the events of its target's subgraphs, and only the lifecycle of the subagents they start", async () => {
  const server = fakeServer({ t1: { messages: [] } });
  const { stream, run } = await streamingRun(server);
  const { result } = await renderHook(() =>
    useChannel(stream.result.current, ["custom", "lifecycle"], undefined, {
      subgraphs: true,
    })
  );

  run.send("custom", { n: 1 });
  run.send("lifecycle|research:u2", { event: "started" });
  run.send("custom|research:u2", { n: 2 });
  run.send("lifecycle|research:u2|search:u3", { event: "started" });
  run.send("custom|research:u2|search:u3", { n: 3 });
  run.send("lifecycle|research:u2|tools:b", { event: "started" });
  run.send("custom|research:u2|tools:b", { n: 4 });
  run.send("lifecycle|research:u2|tools:b|model:m", { event: "started" });
  run.send("custom", { n: 5 });

  const seen = (events: Event[]) =>
    events.map(({ method, params }) => [
      params.namespace.join("|"),
      method === "custom"
        ? (params.data as { payload: { n: number } }).payload.n
        : (params.data as { event: string }).event,
    ]);
  await expect.poll(() => seen(result.current).at(-1)).toEqual(["", 5]);
  expect(seen(result.current)).toEqual([
    ["", 1],
    ["research:u2", "started"],
    ["research:u2", 2],
    ["research:u2|search:u3", "started"],
    ["research:u2|search:u3", 3],
    ["research:u2|tools:b", "started"],
    ["", 5],
  ]);
});

it("gives a channel hook with subgraphs on a subagent what its subgraphs streamed before the hook mounted, on a server that filters by namespace", async () => {
  const server = fakeServer(
    { t1: { messages: [] } },
    { streamNamespaces: true }
  );
  const { stream, run } = await streamingRun(server);
  run.send("lifecycle|tools:a", { event: "started" });
  run.send("lifecycle|tools:a|research:u4", { event: "started" });
  run.send("custom|tools:a|research:u4", { n: 1 });
  await tick();

  const { result } = await renderHook(() =>
    useChannel(stream.result.current, ["custom"], ["tools:a"], {
      subgraphs: true,
    })
  );
  run.send("custom|tools:a", { n: 2 });
  run.send("custom|tools:a|research:u4", { n: 3 });

  await expect.poll(() => payloads(result.current)).toEqual([1, 2, 3]);
});

it("stops calling onEvent once disabled", async () => {
  const server = fakeServer({ t1: { messages: [] } });
  const onEvent = vi.fn();
  const { result, rerender } = await renderHook(
    (props?: { enabled: boolean }) => {
      const stream = useStream({
        assistantId: "agent",
        client: server.client,
        threadId: "t1",
      });
      useChannelEffect(stream, ["custom"], {
        enabled: props?.enabled,
        onEvent,
      });
      return stream;
    },
    { initialProps: { enabled: true } }
  );
  await expect.poll(() => result.current.isThreadLoading).toBe(false);
  void result.current.submit({ messages: [human("h1", "hi")] });
  await expect.poll(() => server.runs.length).toBe(1);
  server.runs[0].send("custom", { n: 1 });
  await expect.poll(() => onEvent.mock.calls.length).toBe(1);

  await rerender({ enabled: false });
  server.runs[0].send("custom", { n: 2 });
  await tick();
  expect(onEvent).toHaveBeenCalledTimes(1);
});

it("reads fork points only once a mounted useMessageMetadata hook's parentCheckpointId is read", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  const readsHistory = () => server.calls.includes("getHistory t1");
  function Message({ stream }: { stream: ReturnType<typeof useStream> }) {
    const metadata = useMessageMetadata(stream, "h1");
    return <span>{metadata?.parentCheckpointId ?? "no fork point"}</span>;
  }
  function Chat() {
    const [tracked, setTracked] = useState(false);
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return (
      <>
        <button onClick={() => setTracked(true)}>track</button>
        {tracked && <Message stream={stream} />}
        <span>{stream.messages.length}</span>
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.element(screen.getByText("1")).toBeVisible();
  await tick();
  expect(readsHistory()).toBe(false);

  await screen.getByRole("button").click();
  await expect.poll(readsHistory).toBe(true);
});

it("reads no history for useMessageMetadata hooks that read only the status, and gives a sent message's status", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  const readsHistory = () => server.calls.includes("getHistory t1");
  function Status({
    stream,
    id,
  }: {
    stream: ReturnType<typeof useStream>;
    id: string;
  }) {
    const metadata = useMessageMetadata(stream, id);
    return <span>{`${id} ${metadata?.optimisticStatus ?? "loaded"}`}</span>;
  }
  function Chat() {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return (
      <>
        <button
          onClick={() =>
            void stream.submit({ messages: [human("h2", "again")] })
          }
        >
          send
        </button>
        {stream.messages.map(({ id }) =>
          id == null ? null : <Status key={id} stream={stream} id={id} />
        )}
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.element(screen.getByText("h1 loaded")).toBeVisible();

  await screen.getByRole("button").click();
  await expect.element(screen.getByText("h2 pending")).toBeVisible();
  await expect.poll(() => server.runs.length).toBe(1);
  server.runs[0].send("error", { error: "Boom", message: "boom" });
  await expect.element(screen.getByText("h2 failed")).toBeVisible();
  await tick();

  expect(readsHistory()).toBe(false);
});

it("reads the fork point of the message whose parentCheckpointId is read, and another's once the id changes", async () => {
  const server = fakeServer({
    t1: { messages: [human("h1", "hi"), ai("a1", "hey"), human("h2", "again")] },
  });
  const wrote = (checkpoint: string, parent: string | null, id: string) => ({
    checkpoint: { checkpoint_id: checkpoint },
    parent_checkpoint: parent == null ? null : { checkpoint_id: parent },
    tasks: [{ id: `task-${id}`, result: { messages: [{ id, type: "human" }] } }],
  });
  server.threadHistory.set("t1", [
    {
      checkpoint: { checkpoint_id: "t1-cp" },
      parent_checkpoint: { checkpoint_id: "cp-2" },
      tasks: [],
    },
    wrote("cp-2", "cp-1", "h2"),
    wrote("cp-1", "cp-0", "a1"),
    wrote("cp-0", null, "h1"),
  ]);
  let engine: ReturnType<typeof engineOf> | undefined;
  function Chat() {
    const [id, setId] = useState("h2");
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    engine = engineOf(stream);
    return (
      <>
        <button onClick={() => setId("h1")}>first</button>
        <ForkPoint stream={stream} id={id} />
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.element(screen.getByText("h2 cp-2")).toBeVisible();
  await tick();
  expect(engine?.messageMetadataStore.getSnapshot().has("h1")).toBe(false);

  await screen.getByRole("button").click();
  await expect.element(screen.getByText("h1 cp-0")).toBeVisible();
});

it("starts reading fork points when a click handler first reads parentCheckpointId, which gives none on that click", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  server.threadHistory.set("t1", [
    {
      checkpoint: { checkpoint_id: "t1-cp" },
      parent_checkpoint: { checkpoint_id: "cp-1" },
      tasks: [],
    },
    {
      checkpoint: { checkpoint_id: "cp-1" },
      parent_checkpoint: { checkpoint_id: "cp-0" },
      tasks: [{ id: "input", result: { messages: [human("h1", "hi")] } }],
    },
    { checkpoint: { checkpoint_id: "cp-0" }, tasks: [] },
  ]);
  const readsHistory = () => server.calls.includes("getHistory t1");
  const forkedFrom: (string | undefined)[] = [];
  function EditButton({ stream }: { stream: ReturnType<typeof useStream> }) {
    const metadata = useMessageMetadata(stream, "h1");
    return (
      <button onClick={() => forkedFrom.push(metadata?.parentCheckpointId)}>
        edit
      </button>
    );
  }
  function Chat() {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return (
      <>
        <span>{stream.messages.length}</span>
        <EditButton stream={stream} />
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.element(screen.getByText("1")).toBeVisible();
  await tick();
  expect(readsHistory()).toBe(false);

  await screen.getByRole("button").click();
  await expect.poll(readsHistory).toBe(true);
  await expect
    .poll(async () => {
      await screen.getByRole("button").click();
      return forkedFrom.at(-1);
    })
    .toBe("cp-1");
  expect(forkedFrom[0]).toBeUndefined();
});

function ForkPoint({
  stream,
  id,
}: {
  stream: ReturnType<typeof useStream>;
  id: string;
}) {
  const metadata = useMessageMetadata(stream, id);
  return (
    <span>{`${id} ${metadata?.parentCheckpointId ?? "no fork point"}`}</span>
  );
}

const historyReads = (
  server: ReturnType<typeof fakeServer>,
  threadId: string
) =>
  server.calls.filter((call) => call === `getHistory ${threadId}`).length;

it("keeps reading fork points after a thread switch for a hook that read parentCheckpointId", async () => {
  const server = fakeServer({
    t1: { messages: [human("h1", "hi")] },
    t2: { messages: [human("h2", "hello")] },
  });
  function Chat() {
    const [threadId, setThreadId] = useState("t1");
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId,
    });
    return (
      <>
        <button onClick={() => setThreadId("t2")}>switch</button>
        <ForkPoint stream={stream} id={threadId === "t1" ? "h1" : "h2"} />
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.poll(() => historyReads(server, "t1")).toBeGreaterThan(0);

  await screen.getByRole("button").click();
  await expect.poll(() => historyReads(server, "t2")).toBeGreaterThan(0);
});

it("reads no fork points after a run once the hook that read parentCheckpointId unmounts", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  function Chat() {
    const [shown, setShown] = useState(true);
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return (
      <>
        <button onClick={() => setShown(false)}>hide</button>
        <button
          onClick={() =>
            void stream.submit({ messages: [human("h2", "again")] })
          }
        >
          send
        </button>
        <span>{stream.isLoading ? "running" : "idle"}</span>
        {shown && <ForkPoint stream={stream} id="h1" />}
      </>
    );
  }
  const screen = await render(<Chat />);
  await expect.poll(() => historyReads(server, "t1")).toBeGreaterThan(0);
  await tick();
  const readsAtLoad = historyReads(server, "t1");

  await screen.getByText("hide").click();
  await screen.getByText("send").click();
  await expect.poll(() => server.runs.length).toBe(1);
  server.runs[0].finish({
    messages: [human("h1", "hi"), human("h2", "again"), ai("a2", "ok")],
  });
  await expect.element(screen.getByText("idle")).toBeVisible();
  await tick();

  expect(historyReads(server, "t1")).toBe(readsAtLoad);
});

it("reads fork points once the run ends for a parentCheckpointId first read during it", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  function Chat() {
    const [shown, setShown] = useState(false);
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return (
      <>
        <button onClick={() => setShown(true)}>show</button>
        <button
          onClick={() =>
            void stream.submit({ messages: [human("h2", "again")] })
          }
        >
          send
        </button>
        {shown && <ForkPoint stream={stream} id="h1" />}
      </>
    );
  }
  const screen = await render(<Chat />);
  await screen.getByText("send").click();
  await expect.poll(() => server.runs.length).toBe(1);
  await screen.getByText("show").click();
  await expect.element(screen.getByText("h1 no fork point")).toBeVisible();
  await tick();
  expect(historyReads(server, "t1")).toBe(0);

  server.runs[0].finish({
    messages: [human("h1", "hi"), human("h2", "again"), ai("a2", "ok")],
  });
  await expect.poll(() => historyReads(server, "t1")).toBeGreaterThan(0);
});

it("lists a submit queued during a run and cancels it", async () => {
  const server = fakeServer({ t1: { messages: [] } });
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return { stream, queue: useSubmissionQueue(stream) };
  });
  await expect.poll(() => result.current.stream.isThreadLoading).toBe(false);
  void result.current.stream.submit({ messages: [human("h1", "first")] });
  await expect.poll(() => result.current.stream.isLoading).toBe(true);
  void result.current.stream.submit({ messages: [human("h2", "second")] });

  await expect.poll(() => result.current.queue.size).toBe(1);
  const [entry] = result.current.queue.entries;
  expect(entry.runId).toBe(entry.id);
  await result.current.queue.cancel(entry.id);
  await expect.poll(() => result.current.queue.size).toBe(0);
  expect(server.calls).toContain(`cancel ${entry.id}`);
});

it("suspends until the first load, reading the thread once, and works with the selector hooks", async () => {
  const server = fakeServer({ t1: { messages: [human("h1", "hi")] } });
  function Chat() {
    const stream = useSuspenseStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
    });
    return <span>{useMessages(stream).length} message</span>;
  }
  const screen = await render(
    <Suspense fallback={<span>loading</span>}>
      <Chat />
    </Suspense>
  );
  await expect.element(screen.getByText("1 message")).toBeVisible();
  expect(server.calls.filter((call) => call === "getState t1")).toHaveLength(1);
});

it("says what to pass when a selector hook gets something that isn't a stream", () => {
  expect(() => engineOf({} as never)).toThrow(
    "pass the selector hooks the result of useStream or useSuspenseStream"
  );
});

it("doesn't narrow a subagent's values to the root's stateKeys", async () => {
  const server = subagentThread();
  server.history.set("tools:abc", {
    messages: [human("s1", "look")],
    notes: ["tires"],
  });
  const { result } = await renderHook(() => {
    const stream = useStream({
      assistantId: "agent",
      client: server.client,
      threadId: "t1",
      stateKeys: [],
    });
    return useValues<{ notes?: string[] }>(
      stream,
      stream.subagents.get("call-1")
    );
  });

  await expect.poll(() => result.current?.notes).toEqual(["tires"]);
});
