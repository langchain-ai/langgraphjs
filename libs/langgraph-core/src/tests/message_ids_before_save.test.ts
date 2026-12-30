import { describe, expect, it, vi } from "vitest";
import { AIMessage, BaseMessage, HumanMessage } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { Annotation } from "../graph/index.js";
import {
  inputMessageId,
  type Messages,
  messagesDeltaReducer,
  messagesStateReducer,
} from "../graph/messages_reducer.js";
import { MessageGraph } from "../graph/message.js";
import { StateGraph } from "../graph/state.js";
import { Command, Overwrite, START } from "../constants.js";
import { DeltaChannel } from "../channels/delta.js";
import { interrupt } from "../interrupt.js";

const stateChannel = () =>
  Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  });

const channels: [string, () => unknown][] = [
  ["messagesStateReducer", stateChannel],
  [
    "DeltaChannel(messagesDeltaReducer)",
    () => new DeltaChannel(messagesDeltaReducer),
  ],
];

function stateFor(messages: unknown) {
  return Annotation.Root({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: messages as any,
    other: Annotation<unknown>,
  });
}

async function messageIds(
  graph: { getState(config: RunnableConfig): Promise<{ values: unknown }> },
  config: RunnableConfig
) {
  const { values } = await graph.getState(config);
  return (values as { messages: BaseMessage[] }).messages.map((m) => m.id);
}

async function inputCheckpoint(
  graph: {
    getStateHistory(
      config: RunnableConfig
    ): AsyncIterableIterator<{ config: RunnableConfig; metadata?: unknown }>;
  },
  config: RunnableConfig
) {
  for await (const snapshot of graph.getStateHistory(config)) {
    if ((snapshot.metadata as { source?: string })?.source === "input") {
      return snapshot.config;
    }
  }
  throw new Error("no input checkpoint");
}

const rolePair: [string, string] = ["user", "b"];

describe.each(channels)("input to a %s channel", (_, channel) => {
  it.each([
    ["a message", () => [new HumanMessage("a")]],
    ["a plain object", () => [{ role: "user", content: "a" }]],
    ["a bare plain object", () => ({ role: "user", content: "a" })],
    ["a string", () => ["a"]],
    ["a [role, content] pair", () => [rolePair]],
    ["an Overwrite", () => new Overwrite(["a", new HumanMessage("b")])],
  ])("keeps its ids when %s is replayed", async (_, input) => {
    const graph = new StateGraph(stateFor(channel()))
      .addNode("noop", () => ({}))
      .addEdge(START, "noop")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "t" } };
    await graph.invoke({ messages: input() }, config);
    const ids = await messageIds(graph, config);
    expect(ids.every((id) => typeof id === "string" && id !== "")).toBe(true);

    await graph.invoke(null, await inputCheckpoint(graph, config));
    expect(await messageIds(graph, config)).toEqual(ids);
  });

  it("leaves the caller's input and other channels as they were", async () => {
    const graph = new StateGraph(stateFor(channel()))
      .addNode("noop", () => ({}))
      .addEdge(START, "noop")
      .compile({ checkpointer: new MemorySaver() });
    const other = [{ role: "user", content: "a" }];
    const input = { messages: [{ role: "user", content: "a" }], other };
    await graph.invoke(input, { configurable: { thread_id: "t" } });
    expect(input).toEqual({
      messages: [{ role: "user", content: "a" }],
      other: [{ role: "user", content: "a" }],
    });
    expect(input.other).toBe(other);
  });
});

describe("input to a StateGraph with a narrower input schema", () => {
  it.each([
    ["a message object", () => new HumanMessage("ignored")],
    ["a tool message without a tool call ID", () => ({
      role: "tool",
      content: "ignored",
    })],
  ])("leaves %s on an excluded channel untouched", async (_, excluded) => {
    const Input = Annotation.Root({
      messages: Annotation({
        reducer: messagesStateReducer,
        default: () => [],
      }),
    });
    const Output = Annotation.Root({
      ...Input.spec,
      internalMessages: new DeltaChannel(messagesDeltaReducer),
    });
    const State = Annotation.Root({
      ...Output.spec,
      topic: Annotation<string>(),
    });
    const checkpointer = new MemorySaver();
    const graph = new StateGraph({ state: State, input: Input, output: Output })
      .addNode("noop", () => ({}))
      .addEdge(START, "noop")
      .compile({ checkpointer });
    const config = { configurable: { thread_id: "t" } };
    const ignored = excluded();
    const input = {
      messages: [{ role: "user", content: "hello" }],
      internalMessages: [ignored],
    };
    const { messages, internalMessages } = await graph.invoke(input, config);
    expect(internalMessages ?? []).toEqual([]);
    const id = messages[0].id;
    expect(id).toEqual(expect.any(String));

    const inputConfig = await inputCheckpoint(graph, config);
    const saved = await checkpointer.getTuple(inputConfig);
    const savedInput = saved?.checkpoint.channel_values[START];
    expect(savedInput).toMatchObject({
      messages: [{ content: "hello", id }],
      internalMessages: [{ content: "ignored" }],
    });
    const savedIgnored = (
      savedInput as { internalMessages: { id?: string }[] }
    ).internalMessages[0];
    expect(savedIgnored.id).toBeUndefined();
    expect((ignored as { id?: string }).id).toBeUndefined();

    await graph.invoke(null, inputConfig);
    expect(await messageIds(graph, config)).toEqual([id]);
  });
});

describe("input to a root messages channel", () => {
  it("keeps its ids when replayed", async () => {
    const graph = new MessageGraph()
      .addNode("noop", () => [])
      .addEdge(START, "noop")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "t" } };
    // @ts-expect-error MessageGraph's input type doesn't accept message-likes
    await graph.invoke([{ role: "user", content: "a" }, "b"], config);
    const ids = (
      (await graph.getState(config)).values as unknown as BaseMessage[]
    ).map((m) => m.id);

    await graph.invoke(null, await inputCheckpoint(graph, config));
    expect(
      ((await graph.getState(config)).values as unknown as BaseMessage[]).map(
        (m) => m.id
      )
    ).toEqual(ids);
  });
});

describe("a node's write to a messagesStateReducer channel", () => {
  const State = stateFor(stateChannel());

  it.each([
    ["a message", () => new HumanMessage("b")],
    ["a plain object", () => ({ role: "user", content: "b" })],
    ["a string", () => "b"],
    ["a [role, content] pair", () => [rolePair]],
    ["an Overwrite", () => new Overwrite([{ role: "user", content: "b" }])],
  ])(
    "streams %s with the id that is saved, and keeps it on resume",
    async (_, write) => {
      // "ask" interrupts after "write" saved its write, so the resume applies
      // that saved write again.
      const graph = new StateGraph(State)
        .addNode("write", () => ({ messages: write() }))
        .addNode("ask", () => {
          interrupt("?");
          return {};
        })
        .addEdge(START, "write")
        .addEdge(START, "ask")
        .compile({ checkpointer: new MemorySaver() });
      const config = { configurable: { thread_id: "t" } };

      const streamed: unknown[] = [];
      for await (const chunk of await graph.stream(
        { messages: [] },
        { ...config, streamMode: "updates" }
      )) {
        const update = (chunk as Record<string, { messages?: unknown }>)
          .write;
        if (update?.messages !== undefined) streamed.push(update.messages);
      }
      expect(streamed).toHaveLength(1);
      const [written] = streamed;
      const items = Array.isArray(written)
        ? written
        : written instanceof Overwrite
          ? (written.value as unknown[])
          : [written];
      const streamedIds = items.map((item) => (item as { id?: string }).id);
      expect(streamedIds.every((id) => typeof id === "string")).toBe(true);

      await graph.invoke(new Command({ resume: "!" }), config);
      expect(await messageIds(graph, config)).toEqual(streamedIds);
    }
  );

  it("streams a plain object as a plain object with an id", async () => {
    const graph = new StateGraph(State)
      .addNode("write", () => ({ messages: [{ role: "user", content: "b" }] }))
      .addEdge(START, "write")
      .compile();
    const chunks = [];
    for await (const chunk of await graph.stream(
      { messages: [] },
      { streamMode: "updates" }
    )) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([
      {
        write: {
          messages: [{ role: "user", content: "b", id: expect.any(String) }],
        },
      },
    ]);
  });

  it("is recognized from another copy of the package", async () => {
    const copy = (left: BaseMessage[], right: Messages) =>
      messagesStateReducer(left, right);
    Object.defineProperty(copy, Symbol.for("langgraph.messages_state_reducer"), {
      value: true,
    });
    const graph = new StateGraph(
      stateFor(Annotation<BaseMessage[]>({ reducer: copy, default: () => [] }))
    )
      .addNode("write", () => ({ messages: [{ role: "user", content: "b" }] }))
      .addEdge(START, "write")
      .compile();
    const chunks = [];
    for await (const chunk of await graph.stream(
      { messages: [] },
      { streamMode: "updates" }
    )) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([
      {
        write: {
          messages: [{ role: "user", content: "b", id: expect.any(String) }],
        },
      },
    ]);
  });

  it.each([
    ["a node", { messages: [] }, [new HumanMessage({ content: "b", id: "" })]],
    ["the input", { messages: [{ role: "user", content: "a", id: "" }] }, []],
  ])("keeps an empty id from %s", async (_, input, written) => {
    const graph = new StateGraph(State)
      .addNode("write", () => ({ messages: written }))
      .addEdge(START, "write")
      .compile();
    const { messages } = await graph.invoke(input);
    expect(messages.map((m: BaseMessage) => m.id)).toEqual([""]);
  });

  it("keeps ids the node set", async () => {
    const graph = new StateGraph(State)
      .addNode("write", () => ({
        messages: [new HumanMessage({ content: "b", id: "mine" })],
      }))
      .addEdge(START, "write")
      .compile();
    const { messages } = await graph.invoke({ messages: [] });
    expect(messages.map((m: BaseMessage) => m.id)).toEqual(["mine"]);
  });
});

const RUN_ID = "0190c5d2-7f3a-7c11-8a5e-2b9d4e6f1a03";

const inputId = (key: string, index: number) =>
  inputMessageId(RUN_ID, key, index);

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4/;

function replyGraph(channel: unknown) {
  return new StateGraph(stateFor(channel))
    .addNode("agent", () => ({ messages: [new AIMessage("reply")] }))
    .addEdge(START, "agent")
    .compile({ checkpointer: new MemorySaver() });
}

const thread = { configurable: { thread_id: "t" } };
const run = { configurable: { thread_id: "t", run_id: RUN_ID } };

describe("inputMessageId", () => {
  it("gives the id Python's uuid5 gives", () => {
    // uuid.uuid5(UUID(RUN_ID), f"input:{key}:{index}") in Python.
    expect(inputId("messages", 0)).toBe("0c7842db-233a-5f61-ba71-2129f8461750");
    expect(inputId("messages", 1)).toBe("a80c9ba1-8186-56f1-9789-b70b213bf1c8");
    expect(inputId("__root__", 0)).toBe("8922e1cf-8bd1-584e-ae65-6b180150bb0d");
  });

  it("refuses a run id that is not a UUID", () => {
    expect(() => inputMessageId("run-1", "messages", 0)).toThrow();
  });
});

describe.each(channels)("input to a %s channel with a run id", (_, channel) => {
  it.each([
    ["a plain object", () => ({ role: "user", content: "hello" })],
    ["a developer object", () => ({ role: "developer", content: "hello" })],
    ["a user-typed object", () => ({ type: "user", content: "hello" })],
    ["a string", () => "hello"],
    ["a [role, content] pair", () => [["user", "hello"]]],
    ["a message", () => new HumanMessage("hello")],
  ])("gives %s an id from the run id", async (_, input) => {
    const out = await replyGraph(channel()).invoke({ messages: input() }, run);
    expect(out.messages[0].id).toBe(inputId("messages", 0));
  });

  it("keeps the messages of a run whose run id is reused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const graph = replyGraph(channel());
    const runWith = (runId: string) => ({
      configurable: { thread_id: "t", run_id: runId },
    });
    await graph.invoke({ messages: "first" }, run);
    await graph.invoke({ messages: "second" }, runWith(crypto.randomUUID()));
    const out = await graph.invoke({ messages: "third" }, run);
    const warnings = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();

    expect(out.messages.map((m: BaseMessage) => m.content)).toEqual([
      "first",
      "reply",
      "second",
      "reply",
      "third",
      "reply",
    ]);
    expect(out.messages[0].id).toBe(inputId("messages", 0));
    expect(warnings).toContainEqual(
      expect.stringContaining("reuses an earlier run's id")
    );
  });
});

describe("input with a run id", () => {
  it("gives messages ids by their index, keeping ids they have", async () => {
    const out = await replyGraph(stateChannel()).invoke(
      {
        messages: [
          { role: "user", content: "a" },
          { role: "user", content: "b", id: "kept" },
          { role: "user", content: "c", id: "" },
          "d",
          ["user", "e"],
        ],
      },
      run
    );
    expect(out.messages.slice(0, 5).map((m: BaseMessage) => m.id)).toEqual([
      inputId("messages", 0),
      "kept",
      inputId("messages", 2),
      inputId("messages", 3),
      inputId("messages", 4),
    ]);
  });

  it("gives a root channel's input ids from the run id", async () => {
    const graph = new MessageGraph()
      .addNode("agent", () => [new AIMessage("reply")])
      .addEdge(START, "agent")
      .compile({ checkpointer: new MemorySaver() });
    // @ts-expect-error MessageGraph's input type doesn't accept message-likes
    const out = await graph.invoke(["hello", "world"], run);
    expect(
      (out as unknown as BaseMessage[]).slice(0, 2).map((m) => m.id)
    ).toEqual([inputId("__root__", 0), inputId("__root__", 1)]);
  });

  it("gives a Command update random ids", async () => {
    const graph = replyGraph(stateChannel());
    await graph.invoke({ messages: [] }, thread);
    const out = await graph.invoke(
      new Command({ update: { messages: "hello" } }),
      run
    );
    const hello = out.messages.find((m: BaseMessage) => m.content === "hello");
    expect(hello?.id).toMatch(V4);
  });
});

describe("input without a usable run id", () => {
  it.each([
    ["no run id", thread],
    ["a run id that is not a UUID", { configurable: { thread_id: "t", run_id: "run-1" } }],
  ])("gets random ids with %s", async (_, config) => {
    const out = await replyGraph(stateChannel()).invoke(
      { messages: ["hello", "world"] },
      config
    );
    const [first, second] = out.messages.map((m: BaseMessage) => m.id);
    expect(first).toMatch(V4);
    expect(second).toMatch(V4);
    expect(first).not.toBe(second);
  });

  it("keeps the messages of turns that reuse a trace runId", async () => {
    const graph = replyGraph(stateChannel());
    const config = { ...thread, runId: RUN_ID };
    await graph.invoke({ messages: "first" }, config);
    const out = await graph.invoke({ messages: "second" }, config);
    expect(out.messages.map((m: BaseMessage) => m.content)).toEqual([
      "first",
      "reply",
      "second",
      "reply",
    ]);
  });
});

describe.each([
  ["as a subgraph", undefined],
  ["on its own thread", { configurable: { thread_id: "c" } }],
])("a graph a node invokes %s", (_, childConfig) => {
  it("does not get the caller's input ids", async () => {
    const child = replyGraph(stateChannel());
    const childIds: (string | undefined)[] = [];
    const parent = new StateGraph(stateFor(stateChannel()))
      .addNode("callChild", async () => {
        const out = await child.invoke({ messages: "task" }, childConfig);
        childIds.push(out.messages[0].id);
        return {};
      })
      .addEdge(START, "callChild")
      .compile({ checkpointer: new MemorySaver() });

    const out = await parent.invoke({ messages: "hello" }, run);

    expect(out.messages[0].id).toBe(inputId("messages", 0));
    expect(childIds).toHaveLength(1);
    expect(childIds[0]).toEqual(expect.any(String));
    expect(childIds[0]).not.toBe(inputId("messages", 0));
  });
});
