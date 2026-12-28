import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@langchain/langgraph-sdk";

const STREAM_EVENTS_V3_WARNING =
  'streamEvents({ version: "v3" }) was called on a graph in this process. ' +
  "Event streaming is deprecated and will be removed in @langchain/langgraph 2.0. " +
  "If your code makes this call, use graph.stream() with streamMode instead. " +
  "If a server makes it for a client, move that client off event streaming. " +
  "See https://docs.langchain.com/oss/javascript/migrate/event-streaming";

const REMOTE_STREAM_EVENTS_V3_WARNING =
  'RemoteGraph.streamEvents({ version: "v3" }) was called in this process. ' +
  "Event streaming on a RemoteGraph is deprecated and will be removed in @langchain/langgraph 1.9.0. " +
  "Use RemoteGraph.stream() with streamMode instead. " +
  "See https://docs.langchain.com/oss/javascript/migrate/event-streaming";

const transformer = () => ({ init: () => ({}), process: () => true });

async function freshCounterGraph() {
  vi.resetModules();
  const { Annotation, StateGraph } = await import("../graph/index.js");
  const { START, END } = await import("../constants.js");
  return new StateGraph(Annotation.Root({ count: Annotation<number> }))
    .addNode("increment", (state) => ({ count: state.count + 1 }))
    .addEdge(START, "increment")
    .addEdge("increment", END);
}

async function freshRemoteGraph() {
  vi.resetModules();
  const { RemoteGraph } = await import("../pregel/remote.js");
  const thread = {
    threadId: "thread_1",
    extensions: {},
    run: { start: async () => ({ run_id: "run_1" }) },
  };
  const client = { threads: { stream: () => thread } } as unknown as Client;
  return new RemoteGraph({ graphId: "agent", client });
}

function captureWarnings() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => warn.mock.calls.map(([message]) => String(message));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v3 streaming deprecation warnings", () => {
  it("warns once across two streamEvents v3 calls", async () => {
    const graph = (await freshCounterGraph()).compile();
    const warnings = captureWarnings();

    const first = await graph.streamEvents({ count: 0 }, { version: "v3" });
    await first.output;
    const second = await graph.streamEvents({ count: 0 }, { version: "v3" });
    await second.output;

    expect(warnings()).toEqual([STREAM_EVENTS_V3_WARNING]);
  });

  it("warns only for v3 when the graph runs a subgraph", async () => {
    const counter = (await freshCounterGraph()).compile();
    const { Annotation, StateGraph } = await import("../graph/index.js");
    const { START, END } = await import("../constants.js");
    const graph = new StateGraph(Annotation.Root({ count: Annotation<number> }))
      .addNode("counter", counter)
      .addEdge(START, "counter")
      .addEdge("counter", END)
      .compile();
    const warnings = captureWarnings();

    const chunks: unknown[] = [];
    for await (const chunk of await graph.stream(
      { count: 0 },
      { subgraphs: true }
    )) {
      chunks.push(chunk);
    }
    for await (const event of graph.streamEvents(
      { count: 0 },
      { version: "v2" }
    )) {
      chunks.push(event);
    }
    expect(chunks).not.toHaveLength(0);
    expect(warnings()).toEqual([]);

    const run = await graph.streamEvents({ count: 0 }, { version: "v3" });
    expect(await run.output).toEqual({ count: 1 });
    expect(warnings()).toEqual([STREAM_EVENTS_V3_WARNING]);
  });

  it("does not warn when compile or withConfig gets stream transformers", async () => {
    const builder = await freshCounterGraph();
    const warnings = captureWarnings();

    builder
      .compile({ transformers: [transformer] })
      .withConfig({ streamTransformers: [transformer] });

    expect(warnings()).toEqual([]);
  });

  it("warns once across two RemoteGraph streamEvents v3 calls", async () => {
    const remote = await freshRemoteGraph();
    const warnings = captureWarnings();

    await remote.streamEvents({}, { version: "v3" });
    await remote.streamEvents({}, { version: "v3" });

    expect(warnings()).toEqual([REMOTE_STREAM_EVENTS_V3_WARNING]);
  });
});
