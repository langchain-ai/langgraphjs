import { afterEach, test, expect, vi } from "vitest";
import { Readable } from "node:stream";
import { Annotation } from "@langchain/langgraph";
import { CUAState, CUAUpdate } from "../types.js";
import { createCua } from "../index.js";
import { imageUrlToBase64 } from "../nodes/download-screenshot.js";

const { httpsGet } = vi.hoisted(() => ({ httpsGet: vi.fn() }));
vi.mock("node:https", () => ({ get: httpsGet }));

afterEach(() => httpsGet.mockReset());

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
