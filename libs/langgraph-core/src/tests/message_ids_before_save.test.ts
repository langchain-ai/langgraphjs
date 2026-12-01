import { describe, expect, it } from "vitest";
import { BaseMessage, HumanMessage } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { Annotation } from "../graph/index.js";
import {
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
