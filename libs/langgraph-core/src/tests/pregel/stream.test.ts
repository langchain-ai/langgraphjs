import { describe, it, expect } from "vitest";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import type { LangGraphRunnableConfig } from "../../pregel/runnable_types.js";
import type { CallbackManager } from "@langchain/core/callbacks/manager";
import type { Serialized } from "@langchain/core/load/serializable";
import { Annotation, StateGraph } from "../../graph/index.js";
import {
  createDuplexStream,
  IterableReadableWritableStream,
  StreamToolsHandler,
} from "../../pregel/stream.js";
import { StreamMessagesHandler } from "../../pregel/messages.js";
import { StreamProtocolMessagesHandler } from "../../pregel/messages-v2.js";
import { getConfig } from "../../pregel/utils/config.js";
import { TAG_HIDDEN } from "../../constants.js";
import { GraphDrained, GraphInterrupt } from "../../errors.js";

describe("StreamToolsHandler", () => {
  it("emits on_tool_start with namespace and toolCallId", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      '{"query":"SF"}',
      "run-1",
      undefined,
      [],
      { langgraph_checkpoint_ns: "a|b" },
      "weather",
      "call_1234"
    );

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual([
      ["a", "b"],
      "tools",
      {
        event: "on_tool_start",
        toolCallId: "call_1234",
        name: "weather",
        input: '{"query":"SF"}',
      },
    ]);
  });

  it("does not emit when metadata is undefined", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      undefined,
      undefined,
      "tool"
    );

    expect(chunks).toHaveLength(0);
  });

  it("does not emit when tags include TAG_HIDDEN", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [TAG_HIDDEN],
      {},
      "tool",
      "call_1"
    );

    expect(chunks).toHaveLength(0);
  });

  it("emits on_tool_event when run is known", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [],
      {},
      "my_tool",
      "call_1"
    );
    handler.handleToolEvent({ partial: "data" }, "run-1");

    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toEqual([
      [],
      "tools",
      {
        event: "on_tool_event",
        toolCallId: "call_1",
        name: "my_tool",
        data: { partial: "data" },
      },
    ]);
  });

  it("emits on_tool_end and clears run", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [],
      {},
      "my_tool",
      "call_1"
    );
    handler.handleToolEnd({ result: 42 }, "run-1");

    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toEqual([
      [],
      "tools",
      {
        event: "on_tool_end",
        toolCallId: "call_1",
        name: "my_tool",
        output: { result: 42 },
      },
    ]);
    handler.handleToolEvent("no-op", "run-1");
    expect(chunks).toHaveLength(2);
  });

  it("emits on_tool_error and clears run", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));
    const err = new Error("tool failed");

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [],
      {},
      "my_tool",
      "call_1"
    );
    handler.handleToolError(err, "run-1");

    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toEqual([
      [],
      "tools",
      {
        event: "on_tool_error",
        toolCallId: "call_1",
        name: "my_tool",
        error: err,
      },
    ]);
  });

  it.each([
    {
      label: "an interrupted tool",
      error: new GraphInterrupt([{ value: "approve?" }]),
    },
    { label: "a drained tool", error: new GraphDrained() },
  ])("does not emit on_tool_error for $label", ({ error }) => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [],
      {},
      "my_tool",
      "call_1"
    );
    handler.handleToolError(error, "run-1");

    expect(chunks).toHaveLength(1);
    expect(handler.runs["run-1"]).toBeUndefined();
  });

  it("clears runs and stops emitting after dispose()", () => {
    const chunks: unknown[] = [];
    const handler = new StreamToolsHandler((chunk) => chunks.push(chunk));

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-1",
      undefined,
      [],
      {},
      "my_tool",
      "call_1"
    );
    expect(handler.runs["run-1"]).toBeDefined();

    handler.dispose();
    expect(handler.runs).toEqual({});

    handler.handleToolStart(
      {} as Serialized,
      "{}",
      "run-2",
      undefined,
      [],
      {},
      "my_tool",
      "call_2"
    );
    expect(chunks).toHaveLength(1);
    expect(handler.runs).toEqual({});
  });
});

describe("Stream handler and duplex stream disposal", () => {
  it("releases passthroughFn closure when IterableReadableWritableStream closes or errors", () => {
    let retainedTarget: object | undefined = { largePayload: "x".repeat(1024) };
    const weakTarget = new WeakRef(retainedTarget);
    const parentStream = new IterableReadableWritableStream({
      modes: new Set(["messages"]),
      passthroughFn: () => {
        void retainedTarget;
      },
    });
    const childStream = new IterableReadableWritableStream({
      modes: new Set(["messages"]),
    });
    const duplex = createDuplexStream(childStream, parentStream);
    retainedTarget = undefined;

    duplex.close();
    parentStream.error(new Error("boom"));

    // Subsequent pushes after close/error are no-ops and do not invoke passthroughFn
    expect(() =>
      duplex.push([[], "messages", [new AIMessage("hi"), {}]])
    ).not.toThrow();
    expect(weakTarget.deref()).toBeDefined();
  });

  it("clears seen messages and streamFn closures when StreamMessagesHandler and StreamProtocolMessagesHandler dispose", () => {
    const chunks: unknown[] = [];
    const msgHandler = new StreamMessagesHandler((c) => chunks.push(c));
    const protoHandler = new StreamProtocolMessagesHandler((c) =>
      chunks.push(c)
    );

    const aiMsg = new AIMessage({ id: "msg-1", content: "hello" });
    msgHandler._emit([["ns"], {}], aiMsg, "run-1");
    protoHandler.emitFinalMessage([["ns"], {}], aiMsg, "run-1");

    expect(msgHandler.seen["msg-1"]).toBe(aiMsg);
    expect(protoHandler.seen["msg-1"]).toBe(aiMsg);
    expect(chunks.length).toBeGreaterThan(0);

    const countBeforeDispose = chunks.length;
    msgHandler.dispose();
    protoHandler.dispose();

    expect(msgHandler.seen).toEqual({});
    expect(msgHandler.metadatas).toEqual({});
    expect(protoHandler.seen).toEqual({});
    expect(protoHandler.metadatas).toEqual({});

    // Late emissions after dispose are safely ignored and do not re-populate `seen`
    const lateMsg = new AIMessage({ id: "msg-2", content: "late" });
    msgHandler._emit([["ns"], {}], lateMsg, "run-2");
    protoHandler.emitFinalMessage([["ns"], {}], lateMsg, "run-2");
    expect(chunks).toHaveLength(countBeforeDispose);
    expect(msgHandler.seen).toEqual({});
    expect(protoHandler.seen).toEqual({});
  });

  it("disposes stream handlers and releases retained messages/streams when Pregel stream completes or breaks early", async () => {
    const MessagesAnnotation = Annotation.Root({
      messages: Annotation<Array<HumanMessage | AIMessage>>({
        reducer: (left, right) => left.concat(right),
        default: () => [],
      }),
    });

    let retainedNodeConfig: LangGraphRunnableConfig | undefined;

    const childGraph = new StateGraph(MessagesAnnotation)
      .addNode("childNode", async (_state, config) => {
        config.writer?.({ step: "from-child" });
        return {
          messages: [
            new AIMessage({ id: "child-ai-1", content: "child reply" }),
          ],
        };
      })
      .addEdge("__start__", "childNode")
      .compile();

    const parentGraph = new StateGraph(MessagesAnnotation)
      .addNode("sub", childGraph)
      .addNode("final", async () => {
        retainedNodeConfig = getConfig();
        return {
          messages: [
            new AIMessage({ id: "parent-ai-1", content: "parent reply" }),
          ],
        };
      })
      .addEdge("__start__", "sub")
      .addEdge("sub", "final")
      .compile();

    const emittedCustom: unknown[] = [];
    const emittedMessageIds: Array<string | undefined> = [];

    const stream = await parentGraph.stream(
      { messages: [new HumanMessage({ id: "human-1", content: "hi" })] },
      {
        streamMode: ["messages", "tools", "custom"],
        subgraphs: true,
      }
    );

    for await (const [, mode, payload] of stream) {
      if (mode === "custom") {
        emittedCustom.push(payload);
      } else if (mode === "messages") {
        const [msg] = payload as [AIMessage, Record<string, unknown>];
        emittedMessageIds.push(msg.id);
      }
    }

    // Subgraph custom writer and messages streaming still work end-to-end
    expect(emittedCustom).toEqual([{ step: "from-child" }]);
    expect(emittedMessageIds).toContain("child-ai-1");
    expect(emittedMessageIds).toContain("parent-ai-1");

    // Even if an external reference retains the node's RunnableConfig/CallbackManager,
    // all internal stream handlers have disposed their `seen` caches and stream closures.
    expect(retainedNodeConfig).toBeDefined();
    const cbManager = retainedNodeConfig?.callbacks as
      | CallbackManager
      | undefined;
    const msgHandlers = (cbManager?.handlers ?? []).filter(
      (h): h is StreamMessagesHandler => h.name === "StreamMessagesHandler"
    );
    expect(msgHandlers.length).toBeGreaterThan(0);
    for (const h of msgHandlers) {
      expect(h.seen).toEqual({});
      expect(h.metadatas).toEqual({});
    }

    // Also verify early consumer `break` triggers cleanup in `_streamIterator`'s finally block
    let earlyBreakConfig: LangGraphRunnableConfig | undefined;
    const twoStepGraph = new StateGraph(MessagesAnnotation)
      .addNode("step1", async () => {
        earlyBreakConfig = getConfig();
        return {
          messages: [new AIMessage({ id: "step1-msg", content: "one" })],
        };
      })
      .addNode("step2", async () => ({
        messages: [new AIMessage({ id: "step2-msg", content: "two" })],
      }))
      .addEdge("__start__", "step1")
      .addEdge("step1", "step2")
      .compile();

    const earlyStream = await twoStepGraph.stream(
      { messages: [new HumanMessage({ id: "h-early", content: "go" })] },
      { streamMode: ["messages", "values"] }
    );
    for await (const [mode] of earlyStream) {
      if (mode === "values") {
        break;
      }
    }

    const earlyCbManager = earlyBreakConfig?.callbacks as
      | CallbackManager
      | undefined;
    const earlyMsgHandlers = (earlyCbManager?.handlers ?? []).filter(
      (h): h is StreamMessagesHandler => h.name === "StreamMessagesHandler"
    );
    expect(earlyMsgHandlers.length).toBeGreaterThan(0);
    for (const h of earlyMsgHandlers) {
      expect(h.seen).toEqual({});
    }

    // Inherited parent `writer` (e.g. passed down to a subgraph via config) is preserved and not deleted on exit
    const customChunks: unknown[] = [];
    const callerWriter = (chunk: unknown) => {
      customChunks.push(chunk);
    };
    const callerConfig: LangGraphRunnableConfig = {
      writer: callerWriter,
    };
    const writerGraph = new StateGraph(MessagesAnnotation)
      .addNode("writeNode", async (_state, config) => {
        config.writer?.("hello-writer");
        return { messages: [] };
      })
      .addEdge("__start__", "writeNode")
      .compile();

    for await (const _ of await writerGraph.stream(
      { messages: [] },
      callerConfig as Parameters<typeof writerGraph.stream>[1]
    )) {
      // drain
    }
    expect(customChunks).toEqual(["hello-writer"]);
    expect(callerConfig.writer).toBe(callerWriter);

    // Deterministic V8 heap reclamation check when run with `--expose-gc`:
    // Retaining `CallbackManager` (which carries `StreamMessagesHandler` and
    // `StreamToolsHandler`) must NOT pin either emitted `BaseMessage` instances
    // (`handler.seen`) or the `IterableReadableWritableStream` (`handler.streamFn`).
    const gcFn = (globalThis as { gc?: () => void }).gc;
    if (typeof gcFn === "function") {
      let retainedCallbacks: unknown;
      const callerOptions = {
        streamMode: ["messages", "tools", "custom"] as Array<
          "messages" | "tools" | "custom"
        >,
        subgraphs: true,
      };
      const runIsolatedStream = async () => {
        let bigMessage: AIMessage | undefined = new AIMessage({
          id: "gc-msg-1",
          content: "y".repeat(64 * 1024),
        });
        const weakMsg = new WeakRef(bigMessage);
        const gcGraph = new StateGraph(MessagesAnnotation)
          .addNode("emitBig", async () => {
            retainedCallbacks = getConfig()?.callbacks;
            const out = { messages: [bigMessage!] };
            bigMessage = undefined;
            return out;
          })
          .addEdge("__start__", "emitBig")
          .compile();

        let s: AsyncGenerator | undefined = await gcGraph.stream(
          { messages: [] },
          callerOptions
        );
        const weakStream = new WeakRef(s);
        for await (const _ of s) {
          // consume without retaining chunks
        }
        s = undefined;
        return { weakMsg, weakStream };
      };

      const { weakMsg, weakStream } = await runIsolatedStream();
      expect(retainedCallbacks).toBeDefined();
      expect(callerOptions).toBeDefined();
      await new Promise((r) => setTimeout(r, 20));
      gcFn();
      await new Promise((r) => setTimeout(r, 20));
      gcFn();
      expect(weakMsg.deref()).toBeUndefined();
      expect(weakStream.deref()).toBeUndefined();
    }
  });
});
