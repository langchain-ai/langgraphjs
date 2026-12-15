import { afterEach, test, expect, vi } from "vitest";
import { Readable } from "node:stream";
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { Annotation } from "@langchain/langgraph";
import { CUAState, CUAUpdate } from "../types.js";
import { createCua } from "../index.js";
import { callModel } from "../nodes/call-model.js";

const { httpsGet } = vi.hoisted(() => ({ httpsGet: vi.fn() }));
vi.mock("node:https", () => ({ get: httpsGet }));

afterEach(() => {
  vi.restoreAllMocks();
  httpsGet.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("Can extend the state with a custom annotation", () => {
  const CustomAnnotation = Annotation.Root({
    foo: Annotation<string>,
  });

  type CustomState = CUAState & typeof CustomAnnotation.State;
  type CustomStateUpdate = CUAUpdate & typeof CustomAnnotation.Update;

  const beforeNode = async (
    _state: CustomState
  ): Promise<CustomStateUpdate> => {
    return {};
  };

  const afterNode = async (_state: CustomState): Promise<CustomStateUpdate> => {
    return {};
  };

  // Ensure this does not throw a type error
  const graph = createCua({
    stateModifier: CustomAnnotation,
    nodeBeforeAction: beforeNode,
    nodeAfterAction: afterNode,
  });

  expect(graph).toBeDefined();
});

test("Calls the computer-use model with automatic truncation", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test");
  const response = new AIMessageChunk("Done");
  const generate = vi
    .spyOn(ChatOpenAI.prototype, "_generate")
    .mockResolvedValue({
      generations: [{ text: "Done", message: response }],
    });
  const message = new HumanMessage("Take a screenshot");

  const result = await callModel(
    {
      messages: [message],
      instanceId: undefined,
      streamUrl: undefined,
      authenticatedId: undefined,
    },
    {}
  );

  expect(result.messages.content).toBe("Done");
  expect(generate.mock.calls[0]?.slice(0, 2)).toEqual([
    [message],
    expect.objectContaining({ truncation: "auto" }),
  ]);
});

test("Does not download screenshots without a preceding computer call", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test");
  const invoke = vi
    .spyOn(ChatOpenAI.prototype, "invoke")
    .mockResolvedValue(new AIMessageChunk("Done"));
  const unexpectedRequest = vi.fn(() => {
    throw new Error("Unexpected screenshot request");
  });
  httpsGet.mockImplementation(unexpectedRequest);
  vi.stubGlobal("fetch", unexpectedRequest);
  const message = new ToolMessage({
    content: "https://example.com/screenshot.png",
    tool_call_id: "unmatched",
    additional_kwargs: { type: "computer_call_output" },
  });

  await callModel(
    {
      messages: [message],
      instanceId: undefined,
      streamUrl: undefined,
      authenticatedId: undefined,
    },
    {}
  );

  expect(unexpectedRequest).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith([message]);
});

test.each([
  {
    status: 200,
    headers: {},
    chunks: Array<Buffer>(17).fill(Buffer.alloc(1024 * 1024)),
    error: "Screenshot response exceeded the byte limit.",
  },
  {
    status: 302,
    headers: { location: "data:image/png;base64,AA==" },
    chunks: [],
    error: "URL missing hostname.",
  },
])(
  "Rejects an invalid screenshot response (status $status)",
  async ({ status, headers, chunks, error }) => {
    vi.stubEnv("OPENAI_API_KEY", "test");
    const invoke = vi
      .spyOn(ChatOpenAI.prototype, "invoke")
      .mockResolvedValue(new AIMessageChunk("Done"));
    const body = Object.assign(Readable.from(chunks), {
      statusCode: status,
      headers,
    });
    httpsGet.mockImplementation((_url, _options, onResponse) => {
      onResponse(body);
      return { once: vi.fn() };
    });
    const call = new AIMessage({
      content: "",
      additional_kwargs: {
        tool_outputs: [{ type: "computer_call", call_id: "screenshot" }],
      },
    });
    const message = new ToolMessage({
      content: "https://example.com/screenshot.png",
      tool_call_id: "screenshot",
      additional_kwargs: { type: "computer_call_output" },
    });

    await expect(
      callModel(
        {
          messages: [call, message],
          instanceId: undefined,
          streamUrl: undefined,
          authenticatedId: undefined,
        },
        {}
      )
    ).rejects.toThrow(error);
    expect(httpsGet).toHaveBeenCalledExactlyOnceWith(
      new URL("https://example.com/screenshot.png"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.any(Function)
    );
    expect(body.destroyed).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  }
);
