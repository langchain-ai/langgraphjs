import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";
import type { AssembledToolCall } from "./tool-payload.js";
import {
  reconcileToolCallsFromMessages,
  seedToolCallsFromMessages,
  upsertToolCall,
} from "./tool-calls.js";

describe("seedToolCallsFromMessages", () => {
  it("fails a call whose tool message has status error, with its text as the error", () => {
    const toolCalls = seedToolCallsFromMessages(
      [],
      [
        new AIMessage({
          content: "",
          tool_calls: [{ id: "call-1", name: "search", args: {} }],
        }),
        new ToolMessage({
          content: "Error: boom",
          tool_call_id: "call-1",
          status: "error",
        }),
      ]
    );

    expect(toolCalls).toMatchObject([
      { callId: "call-1", status: "error", error: "Error: boom", output: null },
    ]);
  });

  const oneOfTwoAnswered = [
    new AIMessage({
      content: "",
      tool_calls: [
        { id: "call-1", name: "search", args: {} },
        { id: "call-2", name: "search", args: {} },
      ],
    }),
    new ToolMessage({ content: "found", tool_call_id: "call-1" }),
  ];

  it("marks a call with no result incomplete when no run streams", () => {
    expect(
      seedToolCallsFromMessages([], oneOfTwoAnswered, { isLoading: false })
    ).toMatchObject([
      { callId: "call-1", status: "finished", output: "found" },
      { callId: "call-2", status: "incomplete", output: null },
    ]);
  });

  it("marks a call incomplete once a later message closed its turn, even while a run streams", () => {
    const later = [...oneOfTwoAnswered, new HumanMessage("try again")];
    for (const options of [{ isLoading: true }, undefined]) {
      expect(seedToolCallsFromMessages([], later, options)).toMatchObject([
        { callId: "call-1", status: "finished" },
        { callId: "call-2", status: "incomplete" },
      ]);
    }
  });

  it("keeps a call with no result running while a run streams, or when isLoading is left out", () => {
    for (const options of [{ isLoading: true }, undefined]) {
      expect(
        seedToolCallsFromMessages([], oneOfTwoAnswered, options)
      ).toMatchObject([
        { callId: "call-1", status: "finished" },
        { callId: "call-2", status: "running" },
      ]);
    }
  });

  it("marks calls up to newTurnAfter incomplete and keeps later ones running", () => {
    const messages = [
      new AIMessage({
        id: "a1",
        content: "",
        tool_calls: [{ id: "call-1", name: "search", args: {} }],
      }),
      new AIMessage({
        id: "a2",
        content: "",
        tool_calls: [{ id: "call-2", name: "search", args: {} }],
      }),
    ];

    expect(
      seedToolCallsFromMessages([], messages.slice(0, 1), {
        newTurnAfter: "a1",
      })
    ).toMatchObject([{ callId: "call-1", status: "incomplete" }]);
    expect(
      seedToolCallsFromMessages([], messages, { newTurnAfter: "a1" })
    ).toMatchObject([
      { callId: "call-1", status: "incomplete" },
      { callId: "call-2", status: "running" },
    ]);
    expect(
      seedToolCallsFromMessages([], messages.slice(1), {
        newTurnAfter: "a1",
      }),
      "an id no message has changes nothing"
    ).toMatchObject([{ callId: "call-2", status: "running" }]);
  });

  it("caches parsed ToolMessage outputs across repeated builds and preserves output identity", () => {
    const messages = [
      new AIMessage({
        id: "a1",
        content: "",
        tool_calls: [{ id: "call-1", name: "search", args: { q: "langgraph" } }],
      }),
      new ToolMessage({
        id: "tm-1",
        content: JSON.stringify({ results: [1, 2, 3], total: 3 }),
        tool_call_id: "call-1",
      }),
    ];

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const first = seedToolCallsFromMessages([], messages);
      const second = seedToolCallsFromMessages([], messages);

      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(second[0].output).toBe(first[0].output);
      expect(second[0].output).toEqual({ results: [1, 2, 3], total: 3 });
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("invalidates cached output when a ToolMessage content reference changes", () => {
    const toolMessage = new ToolMessage({
      id: "tm-1",
      content: JSON.stringify({ version: 1 }),
      tool_call_id: "call-1",
    });
    const aiMessage = new AIMessage({
      id: "a1",
      content: "",
      tool_calls: [{ id: "call-1", name: "search", args: {} }],
    });

    const first = seedToolCallsFromMessages([], [aiMessage, toolMessage]);
    expect(first[0].output).toEqual({ version: 1 });

    toolMessage.content = JSON.stringify({ version: 2 });
    const second = seedToolCallsFromMessages([], [aiMessage, toolMessage]);
    expect(second[0].output).toEqual({ version: 2 });
    expect(second[0].output).not.toBe(first[0].output);
  });

  it("handles duplicate call ids, out-of-order ToolMessages, and scoped task filtering", () => {
    const messages = [
      new ToolMessage({
        id: "tm-early",
        content: JSON.stringify({ early: true }),
        tool_call_id: "call-1",
      }),
      new AIMessage({
        id: "a1",
        content: "",
        tool_calls: [
          { id: "call-1", name: "search", args: { step: 1 } },
          { id: "task-1", name: "task", args: { subagent_type: "worker" } },
          { id: "call-2", name: "fetch", args: { url: "a" } },
        ],
      }),
      new AIMessage({
        id: "a2",
        content: "",
        tool_calls: [{ id: "call-1", name: "search", args: { step: 2 } }],
      }),
      new ToolMessage({
        id: "tm-err",
        content: "temporary failure",
        tool_call_id: "call-2",
        status: "error",
      }),
      new ToolMessage({
        id: "tm-ok",
        content: JSON.stringify({ recovered: true }),
        tool_call_id: "call-2",
      }),
    ];

    const calls = seedToolCallsFromMessages(["subagent:1"], messages);
    expect(calls).toMatchObject([
      {
        callId: "call-1",
        input: { step: 2 },
        namespace: ["subagent:1", "tools:call-1"],
        status: "finished",
        output: { early: true },
      },
      {
        callId: "call-2",
        namespace: ["subagent:1", "tools:call-2"],
        status: "finished",
        output: { recovered: true },
        error: undefined,
      },
    ]);
  });

  it("scales cleanly to hundreds of tool calls without re-parsing cached payloads", () => {
    const count = 250;
    const payloadChunk = "x".repeat(4096);
    const messages: (AIMessage | ToolMessage)[] = [];
    for (let i = 0; i < count; i += 1) {
      messages.push(
        new AIMessage({
          id: `a-${i}`,
          content: "",
          tool_calls: [{ id: `call-${i}`, name: "search", args: { i } }],
        }),
        new ToolMessage({
          id: `tm-${i}`,
          tool_call_id: `call-${i}`,
          content: JSON.stringify({ i, data: payloadChunk }),
        })
      );
    }

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const first = seedToolCallsFromMessages([], messages, { isLoading: false });
      expect(first).toHaveLength(count);
      expect(parseSpy).toHaveBeenCalledTimes(count);

      parseSpy.mockClear();
      const second = seedToolCallsFromMessages([], messages, { isLoading: false });
      expect(second).toHaveLength(count);
      expect(parseSpy).toHaveBeenCalledTimes(0);
      expect(second[count - 1].output).toBe(first[count - 1].output);
    } finally {
      parseSpy.mockRestore();
    }
  });
});

describe("reconcileToolCallsFromMessages", () => {
  const runningCall: AssembledToolCall = {
    name: "memory_put",
    callId: "toolu_018cV6Rpn1Fc3PStvtyoB8cv",
    id: "toolu_018cV6Rpn1Fc3PStvtyoB8cv",
    namespace: ["tools:a206a533-1cb5-5d3d-8ab1-c044ea65754d"],
    input: { key: "user_name", value: "Alex" },
    args: { key: "user_name", value: "Alex" },
    output: null,
    status: "error",
    error: "interrupt pending",
  };

  it("finishes an existing errored tool call from a ToolMessage result", () => {
    const result = reconcileToolCallsFromMessages(
      [runningCall],
      [
        new ToolMessage({
          content: JSON.stringify({
            toolu_018cV6Rpn1Fc3PStvtyoB8cv: {
              success: true,
              action: "updated",
              key: "user_name",
              message: 'Memory "user_name" updated',
            },
          }),
          tool_call_id: "toolu_018cV6Rpn1Fc3PStvtyoB8cv",
        }),
      ]
    );

    expect(result[0]).toMatchObject({
      status: "finished",
      error: undefined,
      output: {
        toolu_018cV6Rpn1Fc3PStvtyoB8cv: {
          message: 'Memory "user_name" updated',
        },
      },
    });
  });

  it("keeps the error of a call that already failed", () => {
    const current = [runningCall];
    const result = reconcileToolCallsFromMessages(current, [
      new ToolMessage({
        content: "Error: boom",
        tool_call_id: "toolu_018cV6Rpn1Fc3PStvtyoB8cv",
        status: "error",
      }),
    ]);

    expect(result).toBe(current);
  });

  it("does not overwrite a finished tool call", () => {
    const finished: AssembledToolCall = {
      ...runningCall,
      output: { original: true },
      status: "finished",
      error: undefined,
    };

    const current = [finished];
    const result = reconcileToolCallsFromMessages(
      current,
      [
        new ToolMessage({
          content: '{"changed":true}',
          tool_call_id: "toolu_018cV6Rpn1Fc3PStvtyoB8cv",
        }),
      ]
    );

    expect(result).toBe(current);
  });

  it("reconciles many tool calls in a single pass without mutating input", () => {
    const count = 200;
    const calls: AssembledToolCall[] = Array.from({ length: count }, (_, i) => ({
      name: "search",
      callId: `call-${i}`,
      id: `call-${i}`,
      namespace: [`tools:call-${i}`],
      input: { i },
      args: { i },
      output: null,
      status: "running",
      error: undefined,
    }));
    const messages = Array.from(
      { length: count },
      (_, i) =>
        new ToolMessage({
          id: `tm-${i}`,
          tool_call_id: `call-${i}`,
          content: JSON.stringify({ result: i }),
        })
    );

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const first = reconcileToolCallsFromMessages(calls, messages);
      expect(first).not.toBe(calls);
      expect(calls.every((call) => call.status === "running")).toBe(true);
      expect(
        first.every(
          (call, i) =>
            call.status === "finished" &&
            (call.output as { result: number }).result === i
        )
      ).toBe(true);
      expect(parseSpy).toHaveBeenCalledTimes(count);

      parseSpy.mockClear();
      const second = reconcileToolCallsFromMessages(calls, messages);
      expect(parseSpy).toHaveBeenCalledTimes(0);
      expect(second[0].output).toBe(first[0].output);

      expect(reconcileToolCallsFromMessages(first, messages)).toBe(first);
    } finally {
      parseSpy.mockRestore();
    }
  });
});

describe("upsertToolCall", () => {
  it("replaces existing tool calls with a fresh object snapshot", () => {
    const current: AssembledToolCall = {
      name: "memory_put",
      callId: "toolu_01",
      id: "toolu_01",
      namespace: ["tools:one"],
      input: { key: "user_role" },
      args: { key: "user_role" },
      output: null,
      status: "running",
      error: undefined,
    };
    const next: AssembledToolCall = {
      ...current,
      output: { success: true },
      status: "finished",
    };

    const result = upsertToolCall([current], next);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(next);
    expect(result[0]).not.toBe(next);
    expect(result[0]).not.toBe(current);
  });
});
