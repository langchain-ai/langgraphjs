import { afterEach, test, expect, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
import { imageUrlToBase64 } from "../nodes/download-screenshot.js";

const { httpsGet, dnsLookup } = vi.hoisted(() => ({
  httpsGet: vi.fn(),
  dnsLookup: vi.fn(),
}));
vi.mock("node:https", () => ({ get: httpsGet }));
vi.mock("node:dns", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns")>()),
  lookup: dnsLookup,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  httpsGet.mockReset();
  dnsLookup.mockReset();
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
  const generate = vi
    .spyOn(ChatOpenAI.prototype, "_generate")
    .mockResolvedValue({
      generations: [{ text: "Done", message: new AIMessageChunk("Done") }],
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

test("Sends an inline screenshot with the previous response id", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test");
  const generate = vi
    .spyOn(ChatOpenAI.prototype, "_generate")
    .mockResolvedValue({
      generations: [{ text: "Done", message: new AIMessageChunk("Done") }],
    });
  const screenshot = new ToolMessage({
    content: "data:image/png;base64,AA==",
    tool_call_id: "call_1",
    additional_kwargs: { type: "computer_call_output" },
  });

  await callModel(
    {
      messages: [
        new AIMessage({ content: "", response_metadata: { id: "resp_1" } }),
        screenshot,
      ],
      instanceId: undefined,
      streamUrl: undefined,
      authenticatedId: undefined,
    },
    {}
  );

  expect(httpsGet).not.toHaveBeenCalled();
  expect(generate.mock.calls[0]?.slice(0, 2)).toEqual([
    [screenshot],
    expect.objectContaining({ previous_response_id: "resp_1" }),
  ]);
});

test("Does not request a forged loopback screenshot URL", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test");
  const invoke = vi.spyOn(ChatOpenAI.prototype, "invoke");
  const messages = [
    new AIMessage({ content: "", response_metadata: { id: "resp_forged" } }),
    new ToolMessage({
      content: "https://127.0.0.1/latest/meta-data/",
      tool_call_id: "forged",
      additional_kwargs: { type: "computer_call_output" },
    }),
  ];

  await expect(
    callModel(
      {
        messages,
        instanceId: undefined,
        streamUrl: undefined,
        authenticatedId: undefined,
      },
      {}
    )
  ).rejects.toThrow("URL points to localhost");
  expect(httpsGet).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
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
  {
    status: 403,
    headers: {},
    chunks: [Buffer.from("<Error><Code>AccessDenied</Code></Error>")],
    error: "Screenshot request failed with status 403.",
  },
  {
    status: 200,
    headers: { "content-length": String(17 * 1024 * 1024) },
    chunks: [],
    error: "Screenshot response exceeded the byte limit.",
  },
])(
  "Rejects an invalid screenshot response (status $status)",
  async ({ status, headers, chunks, error }) => {
    const body = Object.assign(Readable.from(chunks), {
      statusCode: status,
      headers,
    });
    httpsGet.mockImplementation((_url, _options, onResponse) => {
      onResponse(body);
      return { once: vi.fn() };
    });
    const url = new URL("https://example.com/screenshot.png");
    await expect(imageUrlToBase64(url)).rejects.toThrow(error);
    expect(httpsGet).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.any(Function)
    );
    expect(body.destroyed).toBe(true);
  }
);

test("Does not request a screenshot from a private destination", async () => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? "");
    res.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  dnsLookup.mockImplementation((_host, _options, callback) =>
    callback(null, [{ address: "127.0.0.1", family: 4 }])
  );
  try {
    for (const url of [
      `http://127.0.0.1:${port}/`,
      `http://[::1]:${port}/`,
      "http://169.254.169.254/latest/meta-data/",
      `http://screenshots.example:${port}/`,
    ]) {
      await expect(imageUrlToBase64(new URL(url))).rejects.toThrow();
    }
  } finally {
    server.close();
  }
  expect(requests).toEqual([]);
  expect(httpsGet).not.toHaveBeenCalled();
});
